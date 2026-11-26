import argparse
import base64
import datetime as dt
import getpass
import hashlib
import http.cookies
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
from socket import create_connection
import subprocess
import threading
import time
import urllib.error
import urllib.parse as url
import urllib.request as request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from discovery import addresses, discover
from store import AdministrativeAccessDenied, ACCOUNT_ROLES, CAMERA_RIGHTS, Store, required, motion_options
from motion import MotionManager, history

ROOT=Path(__file__).resolve().parents[1]
STATIC=ROOT/"web/static/platform"
class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None
OPENER=request.build_opener(request.ProxyHandler({}),NoRedirect())

def camera_snapshot(camera):
    address="http://"+camera["host"]+"/ISAPI/Streaming/channels/"+camera["channel"]+"/picture"
    passwords=request.HTTPPasswordMgrWithDefaultRealm()
    passwords.add_password(None,address,camera["username"],camera["password"])
    opener=request.build_opener(request.ProxyHandler({}),NoRedirect(),request.HTTPDigestAuthHandler(passwords))
    with opener.open(address,timeout=4) as response:
        data=response.read(8*1024*1024+1)
    if len(data)>8*1024*1024 or not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):raise ValueError("Camera did not return a JPEG snapshot.")
    return data

def media(store,port,path,range_header=None):
    auth=base64.b64encode(("platform:"+store.media_key()).encode()).decode()
    headers={"Authorization":"Basic "+auth}
    if range_header and re.fullmatch(r"bytes=\d*-\d*",range_header):headers["Range"]=range_header
    return OPENER.open(request.Request(f"http://127.0.0.1:{port}"+path,headers=headers),timeout=8)

def playback_media(store, port, path, range_header=None):
    try:
        return media(store, port, path, range_header)
    except urllib.error.HTTPError as exc:
        if port != 8888 or exc.code != 302:
            raise
        target = url.urlsplit(exc.headers.get("Location", ""))
        original = url.urlsplit(path)
        if (target.scheme or target.netloc or target.path != original.path
                or not original.path.endswith("/index.m3u8") or target.fragment
                or "cookieCheck" not in url.parse_qs(target.query)):
            raise
        exc.close()
    return media(store, port, target.geturl(), range_header)

class Handler(BaseHTTPRequestHandler):
    server_version="Stillframe"
    def log_message(self,*args):pass
    def respond(self,code,data=b"",kind="application/json",cookie=None):
        if not isinstance(data,bytes):data=json.dumps(data).encode()
        self.send_response(code);self.send_header("Content-Type",kind);self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","same-origin");self.send_header("X-Frame-Options","SAMEORIGIN")
        if cookie:self.send_header("Set-Cookie",cookie)
        self.end_headers();self.wfile.write(data)
    def err(self,code,msg): self.respond(code,{"error":msg})
    @property
    def store(self):return self.server.store
    def token(self):
        jar=http.cookies.SimpleCookie();jar.load(self.headers.get("Cookie",""))
        return jar["stillframe"].value if "stillframe" in jar else ""
    def do_GET(self):self.dispatch(False)
    def do_POST(self):self.dispatch(True)
    def dispatch(self,post):
        try:self.route(post)
        except (BrokenPipeError,ConnectionResetError):pass
        except AdministrativeAccessDenied as exc:self.err(403,str(exc))
        except (ValueError,TypeError,KeyError) as exc:self.err(400,str(exc))
        except urllib.error.HTTPError as exc:self.err(502,"Upstream request failed (HTTP %s)."%exc.code)
        except (OSError,urllib.error.URLError):self.err(503,"Camera or media service unreachable from this host.")
    def route(self,post):
        host=self.headers.get("Host","")
        if host not in self.server.hosts:return self.err(403,"Unknown host.")
        if post and (self.headers.get("Origin") not in (None,"http://"+host) or self.headers.get_content_type()!="application/json"):
            return self.err(403,"Same-origin JSON required.")
        parts=url.urlsplit(self.path);path=parts.path
        if not post and path in self.server.assets:
            asset=self.server.assets[path];return self.respond(200,asset.read_bytes(),mimetypes.guess_type(asset)[0] or "application/octet-stream")
        data={}
        if post:
            size=int(self.headers.get("Content-Length",0))
            if not 0<size<=16384:return self.err(400,"Invalid request size.")
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError("Expected an object.")
        user=self.store.session(self.token())
        if path=="/api/session" and not post:return self.respond(200,dict(motionRecording=True,setup=not self.store.users_exist(),user={"name":user["name"],"role":user["role"]} if user else None))
        if post and path in ("/api/setup","/api/login"):
            with self.server.auth_lock:
                now=time.monotonic()
                self.server.failures=[t for t in self.server.failures if now-t<60]
                if len(self.server.failures)>=10:return self.err(429,"Too many attempts. Retry in one minute.")
                if path=="/api/setup":self.store.create_user(data["name"],data["password"],"owner",[])
                token=self.store.login(data["name"],data["password"])
                if not token:
                    self.server.failures.append(now);return self.err(401,"Invalid sign-in.")
            return self.respond(200,{"ok":True},cookie=f"stillframe={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200")
        if path=="/api/logout" and post:
            with self.store.db() as db:db.execute("DELETE FROM sessions WHERE token=?",(hashlib.sha256(self.token().encode()).hexdigest(),))
            return self.respond(200,{},cookie="stillframe=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")
        if not user:return self.err(401,"Sign in to continue.")
        admin=user["role"] in ("owner", "administrator")
        if path == "/api/groups":
            if not admin:
                return self.err(403, "Administrator access required.")
            if not post:
                return self.respond(200, self.store.groups())
            ident = self.store.save_group(data, self.token())
            if not ident:
                return self.err(409, "Group changed. Reload before editing.")
            return self.respond(200, {"id": ident})
        if path == "/api/users" or path == "/api/users/update":
            if not admin:
                return self.err(403, "Administrator access required.")
            if path == "/api/users" and not post:
                return self.respond(200, self.store.accounts())
            if path == "/api/users" and post:
                role = data.get("role")
                if role not in ACCOUNT_ROLES:
                    raise ValueError("Choose Administrator, Operator or Viewer.")
                self.store.create_user(data["name"], data["password"], role, None, access=data, actor_token=self.token())
                return self.respond(201, {"ok": True})
            if path == "/api/users/update" and post:
                if user["role"] == "administrator" and required(data.get("name"), 60) == user["name"]:
                    return self.err(403, "Use your profile to change your own password.")
                if not self.store.update_account(data, self.token()):
                    return self.err(409, "Account changed or unavailable. Reload accounts before editing.")
                return self.respond(200, {"ok": True})
            return self.err(405, "Unsupported method.")
        if path == "/api/password" and post:
            with self.server.auth_lock:
                now = time.monotonic()
                attempts = [t for t in self.server.password_failures.get(user["name"], []) if now-t < 60]
                if len(attempts) >= 10:
                    return self.err(429, "Too many attempts. Retry in one minute.")
                if not self.store.change_password(user["name"], data.get("current"), data.get("password")):
                    self.server.password_failures[user["name"]] = attempts + [now]
                    return self.err(400, "Current password incorrect or account changed.")
                self.server.password_failures.pop(user["name"], None)
            return self.respond(200, {"ok": True}, cookie="stillframe=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")
        permitted=[c for c in self.store.cameras() if admin or c["id"] in user["permissions"]]
        if path=="/api/discover" and post:
            if not admin:return self.err(403,"Administrator access required.")
            hosts=addresses(required(data.get("start"),15),required(data.get("end"),15))
            username=required(data.get("username"),80)
            password=data.get("password")
            if not isinstance(password,str) or not 1<=len(password)<=256:
                return self.err(400,"Enter the camera password.")
            if not self.server.discovery_lock.acquire(blocking=False):
                return self.err(409,"A camera search is already running.")
            try:
                found=discover(hosts,username,password)
            except PermissionError:
                return self.err(503,"The Stillframe server needs local network access to search for cameras.")
            finally:
                self.server.discovery_lock.release()
            return self.respond(200,found)
        if path=="/api/cameras":
            if not post:
                keys=("id","name","mode","record","days","host","channel","username","port","stream_path") if admin else ("id","name","mode","record")
                rows=[{k:c[k] for k in keys} for c in permitted]
                for row in rows:
                    row["permissions"] = CAMERA_RIGHTS if admin else user["permissions"][row["id"]]
                if admin:
                    for row,c in zip(rows,permitted):
                        row["motion"]=motion_options({},json.loads(c["motion"]))
                return self.respond(200,rows)
            if not admin:return self.err(403,"Administrator access required.")
            ident=self.store.save_camera(data,data.get("id"))
            self.server.motion.reconcile()
            return self.respond(200,{"id":ident})
        if path=="/api/viewers" and post:
            if not admin:return self.err(403,"Administrator access required.")
            self.store.create_user(data["name"],data["password"],"viewer",None,access=data, actor_token=self.token())
            return self.respond(201,{"ok":True})
        match=re.fullmatch(r"/api/cameras/([a-f0-9]{16})/(status|snapshot|recordings|clip|playback|test|detector-test|motion-history|live)(?:/(.*))?",path)
        if not match:return self.err(404,"Unknown route.")
        ident,action,suffix=match.groups()
        c=next((c for c in permitted if c["id"]==ident),None)
        if not c:return self.err(404,"Camera unavailable.")
        if post != (action in ("test","detector-test")):return self.err(405,"Unsupported method.")
        needed = {"live": "live", "snapshot": "live", "status": "live", "playback": "playback",
                  "recordings": "playback", "motion-history": "playback", "clip": "export"}
        operator_test = user["role"] == "operator" and action == "test"
        if not admin and not operator_test and needed.get(action) not in user["permissions"].get(ident, []):
            return self.err(403, "Permission required for this action.")
        if action=="detector-test":
            if not admin:return self.err(403,"Administrator access required.")
            self.server.motion.reconcile(test=ident)
            return self.respond(200,{"ok":True})
        if action=="motion-history":
            q=url.parse_qs(parts.query)
            end=float(q.get("end",[time.time()])[0])
            start=float(q.get("start",[end-86400])[0])
            if not 0 < end-start <= 86400:raise ValueError("Choose up to one day.")
            items=history(self.store,ident,start,end)
            projected=sum(max(0,min(end,r["end"])-max(start,r["start"])) for r in items if r["kind"]=="preview")
            return self.respond(200,dict(intervals=items,projectedSeconds=projected))
        if action=="test":
            report={}
            try:
                with create_connection((c["host"],c["port"]),timeout=3):pass
                report["rtsp"]="TCP connection established"
            except OSError as e:report["rtsp"]="Unreachable: "+str(e)
            try:camera_snapshot(c);report["snapshot"]="Authenticated JPEG received"
            except urllib.error.HTTPError as e:report["snapshot"]=f"Camera returned HTTP {e.code}"
            except (OSError,ValueError):report["snapshot"]="No snapshot received"
            return self.respond(200,report)
        if action=="snapshot":return self.respond(200,camera_snapshot(c),"image/jpeg")
        if action=="status":
            try:
                with media(self.store,9997,"/v3/paths/get/"+ident) as resp:state=json.load(resp)
                status="Receiving" if state.get("online",state.get("ready")) else "Waiting for camera"
            except urllib.error.HTTPError as exc:
                status = {401: "Media service authentication failed", 403: "Media service access denied", 404: "Camera path not loaded"}.get(exc.code, "Media service error")
            except OSError:
                status = "Media service unreachable"
            except ValueError:
                status = "Invalid response from media service"
            worker=self.server.motion.workers.get(ident)
            if worker:
                details=worker.status()
            else:
                last=self.store.latest_write(ident)
                activity={"off":"Recording off","continuous":"Recording continuous" if time.time()-last<12 else "Recording stopped",
                          "motion":"Waiting for recording buffer"}[c["mode"]]
                details=dict(activity=activity,detector="Detector inactive",lastMotion=self.store.last_motion(ident),lastWrite=last or None,actualLead=None)
            return self.respond(200,dict(source=status,record=bool(c["record"]),**details))
        if action=="recordings":
            try:
                with media(self.store,9996,"/list?path="+ident) as resp:items=json.load(resp)
            except urllib.error.HTTPError as e:
                if e.code!=404 and not (e.code==400 and not (self.store.root/"recordings"/ident).exists()):raise
                items=[]
            return self.respond(200,[{"start":i["start"],"duration":i["duration"]} for i in items])
        if action in ("clip", "playback"):
            query=url.parse_qs(parts.query);start=query["start"][0]
            when=dt.datetime.fromisoformat(start.replace("Z","+00:00"))
            if when.tzinfo is None:raise ValueError("Timezone required.")
            duration=float(query["duration"][0])
            if not 0<duration<=3600:raise ValueError("Choose up to one hour.")
            if action == "playback" and duration > 60:raise ValueError("Playback requests are limited to 60 seconds.")
            upstream="/get?"+url.urlencode(dict(path=ident,start=start,duration=duration,format="mp4"));port=9996
        else:
            if suffix is None:return self.err(404,"Missing stream path.")
            if suffix and (not re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:m3u8|mp4|m4s|ts|js|css)",suffix)):
                return self.err(404,"Unknown media item.")
            upstream="/"+ident+"/"+suffix;port=8888
            if parts.query:upstream+="?"+parts.query
        with playback_media(self.store,port,upstream,self.headers.get("Range")) as resp:
            self.send_response(resp.status)
            for key in ("Content-Type","Content-Length","Content-Range","Accept-Ranges"):
                if resp.headers.get(key):self.send_header(key,resp.headers[key])
            self.send_header("Cache-Control","no-store");self.send_header("X-Frame-Options","SAMEORIGIN")
            self.end_headers();shutil.copyfileobj(resp,self.wfile)

class RecorderHTTPServer(ThreadingHTTPServer):
    def server_close(self):
        if hasattr(self,"motion"):
            self.motion.close()
            self.store.release_ram()
        super().server_close()


def make_server(directory,bind="127.0.0.1",port=7080):
    http=RecorderHTTPServer((bind,port),Handler)
    try:
        db=Store(directory)
        if any(c["mode"]=="motion" for c in db.cameras()):
            try:db.ensure_ram()
            except ValueError:pass  # Live and continuous paths can start independently.
        db.configure_media()
    except Exception:
        http.server_close()
        raise
    http.store=db;http.password_failures={};http.failures=[];http.auth_lock=threading.Lock();http.discovery_lock=threading.Lock()
    port=http.server_port
    http.hosts={f"127.0.0.1:{port}",f"localhost:{port}"}
    http.assets={"/gridstack-all.js":STATIC/"vendor/gridstack/gridstack-all.js","/gridstack.min.css":STATIC/"vendor/gridstack/gridstack.min.css","/review":STATIC/"review-page.html","/":STATIC/"index.html","/platform.js":STATIC/"platform.js","/platform.css":STATIC/"platform.css",
                 "/review.js":ROOT/"web/src/review.js","/suite-ui.js":STATIC/"suite-ui.js","/inter.css":STATIC/"inter.css","/theme.css":STATIC/"theme.css","/review.css":ROOT/"web/src/style.css","/review.html":ROOT/"web/src/view.html","/workbench.webm":ROOT/"web/static/workbench.webm"}
    def ready(ident):
        try:
            with media(db,9997,"/v3/paths/get/"+ident) as resp:
                state=json.load(resp)
                return bool(state.get("online",state.get("ready")))
        except (OSError,ValueError):
            return None
    http.motion=MotionManager(db,ready)
    http.motion.thread.start()
    return http

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--data",default=os.environ.get("STILLFRAME_DATA",str(Path.home()/".stillframe")))
    parser.add_argument("--bind",default="127.0.0.1");parser.add_argument("--port",type=int,default=7080)
    parser.add_argument("--seed-hikvision",action="store_true");parser.add_argument("--native-media",action="store_true")
    args=parser.parse_args();os.umask(0o077)
    server=make_server(args.data,args.bind,args.port)
    if args.seed_hikvision:
        old=next((c for c in server.store.cameras() if c["host"]=="192.168.1.64"),None)
        if not old:
            pw=getpass.getpass("Hikvision password (hidden): ")
            server.store.save_camera(dict(name="Hikvision",host="192.168.1.64",channel="101",username="admin",password=pw,record=True,days=1))
            server.store.configure_media()
    child=None
    if args.native_media and shutil.which("mediamtx"):
        child=subprocess.Popen(["mediamtx",str(server.store.root/"mediamtx.yml")],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    print(f"Stillframe ready at http://127.0.0.1:{server.server_port}",flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:
        server.server_close()
        if child:child.terminate();child.wait(timeout=8)
