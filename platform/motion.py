"""Event windows and retention of closed, native MediaMTX segments."""
import datetime as dt
import http.client
import json
import os
import selectors
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

from motion_events import hikvision, onvif
from ramvolume import ram_volume
from store import motion_options

STAMP = "%Y-%m-%d_%H-%M-%S-%f%z"
W, H = 96, 54


def completed_duration(path):
    # 1.21.4 writes mvhd duration only after writing the last fMP4 part.
    with path.open("rb") as f:
        header = f.read(8)
        if header[4:] != b"ftyp":
            return 0
        f.seek(int.from_bytes(header[:4], "big"))
        h = f.read(36)
        if len(h) != 36 or h[4:8] != b"moov" or h[12:16] != b"mvhd" or h[16]:
            return 0
        scale, ticks = struct.unpack(">II", h[28:])
        return ticks/scale if scale else 0


def intact_parts(path):
    """Validate closed fragments before exposing a disk-full/truncated copy."""
    with path.open("rb") as stream:
        size=os.fstat(stream.fileno()).st_size
        pending=False
        parts=0
        while stream.tell()<size:
            start=stream.tell()
            h=stream.read(8)
            if len(h)!=8:
                return False
            length,kind=struct.unpack(">I4s",h)
            if length<8 or start+length>size:
                return False
            if kind==b"moof":
                if pending:return False
                pending=True
            elif kind==b"mdat":
                if not pending:return False
                parts+=1
                pending=False
            stream.seek(start+length)
        return bool(parts) and not pending


def segment_identity(path):
    # Native mtxi v0 carries the stream UUID and segment sequence number.
    # Limit the read to the moov metadata, never the video payload.
    with path.open("rb") as stream:
        stream.seek(int.from_bytes(stream.read(4),"big"))
        size=int.from_bytes(stream.read(4),"big")
        if size<8 or size>1024*1024 or stream.read(4)!=b"moov":
            return None
        metadata=stream.read(size-8)
        marker=metadata.find(b"\x00\x00\x00\x34mtxi\x00\x00\x00\x00")
        if marker<0 or len(metadata)<marker+52:
            return None
        return metadata[marker+12:marker+28],int.from_bytes(metadata[marker+28:marker+36],"big")


def extend(store, ident, kind, start, end, last_motion=None):
    with store.db() as db:
        db.execute("BEGIN IMMEDIATE")
        args = ident, kind, start, end
        a,b = db.execute("SELECT MIN(start),MAX(end) FROM motion_log WHERE camera=? AND kind=? AND end>=? AND start<=?",args).fetchone()
        if a is not None:
            db.execute("DELETE FROM motion_log WHERE camera=? AND kind=? AND end>=? AND start<=?",args)
            start,end = min(a,start),max(b,end)
        db.execute("INSERT INTO motion_log VALUES (?,?,?,?)",(ident,kind,start,end))
        if last_motion is not None:
            db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)",("last-motion-"+ident,str(last_motion)))


def history(store, ident, start, end):
    with store.db() as db:
        return [dict(r) for r in db.execute("SELECT kind,start,end FROM motion_log WHERE camera=? AND end>=? AND start<=? ORDER BY start",
                                             (ident,start,end))]


class Difference:
    def __init__(self, options):
        self.old = None
        self.pixels = [y*W+x for y in range(H) for x in range(W)
                       if not any(l <= (x+.5)*100/W < r and t <= (y+.5)*100/H < b for l,t,r,b in options["masks"])]
        self.threshold = max(2,round(len(self.pixels)*(101-options["sensitivity"])/1500))

    def update(self, frame):
        old,self.old = self.old,frame
        return old is not None and sum(abs(frame[i]-old[i])>=18 for i in self.pixels)>=self.threshold


def decode(camera, path, stop, receive):
    quote = lambda v: urllib.parse.quote(v,safe="")
    uri = f"rtsp://{quote(camera['username'])}:{quote(camera['password'])}@{camera['host']}:{camera['port']}{path}"
    # Pass credentials through stdin so they do not appear in process listings.
    spec = "ffconcat version 1.0\nfile '"+uri+"'\noption rtsp_transport tcp\noption timeout 4000000\n"
    cmd = ["ffmpeg","-loglevel","error","-f","concat","-safe","0","-protocol_whitelist",
           "pipe,file,rtsp,tcp,udp,rtp","-i","pipe:0","-an","-vf",f"fps=3,scale={W}:{H}",
           "-threads","1","-pix_fmt","gray","-f","rawvideo","pipe:1"]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
        try:
            proc.stdin.write(spec.encode())
            proc.stdin.close()
            with selectors.DefaultSelector() as sel:
                sel.register(proc.stdout,selectors.EVENT_READ)
                pending = bytearray()
                deadline = time.monotonic()+12
                while not stop.is_set() and time.monotonic()<deadline:
                    if not sel.select(.25):
                        continue
                    data = os.read(proc.stdout.fileno(),W*H-len(pending))
                    if not data:
                        return
                    pending.extend(data)
                    if len(pending)==W*H:
                        receive(bytes(pending))
                        pending.clear()
                        deadline = time.monotonic()+8
        finally:
            proc.kill()


class CameraMotion:
    def __init__(self,store,camera,ready):
        self.store,self.camera,self.ident,self.ready = store,camera,camera["id"],ready
        self.options = motion_options({},json.loads(camera["motion"]))
        self.stop = threading.Event()
        self.lock = threading.RLock()
        self.threads = []
        self.test_until = 0
        self.first = self.last = self.local = self.buffer = 0
        self.saved = store.latest_write(self.ident)
        self.error = ""
        self.local_source = "Local"
        self.native_seen = {}
        self.active_native = set()
        self.lead = None
        self.promoted = {}
        self.health = None
        self.health_start = 0
        self.connected = None
        self.last=store.last_motion(self.ident) or 0

    @property
    def monitoring(self):
        return self.camera["mode"]=="motion" or (self.camera["mode"]=="continuous" and self.options["preview"])

    def trigger(self, source, now=None, held=False):
        now = time.time() if now is None else now
        with self.lock:
            if self.stop.is_set():
                return
            if source.startswith("Camera"):
                if not held:self.native_seen[source] = now
            elif self.verified(now):
                return
            if not self.first or now-self.last > self.options["post"]:
                self.first,self.lead = now,None
            self.last = now
            if self.monitoring:
                kind = "motion" if self.camera["mode"]=="motion" else "preview"
                extend(self.store,self.ident,kind,now-self.options["pre"],now+self.options["post"],last_motion=now)
            else:
                with self.store.db() as db:
                    db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)",("last-motion-"+self.ident,str(now)))

    def verified(self,now):
        with self.lock:
            return next((s for s,t in self.native_seen.items() if now-t < (38 if "Hikvision" in s else 9)),None)

    def heartbeat(self,source):
        with self.lock:
            if source in self.native_seen:
                self.native_seen[source]=time.time()

    def set_active(self,source,active):
        with self.lock:
            if active:
                self.active_native.add(source)
            else:
                self.active_native.discard(source)

    def local_reader(self):
        main = self.camera["stream_path"] or "/Streaming/Channels/"+self.camera["channel"]
        low = self.options["substream"] or (main[:-1]+"2" if not self.camera["stream_path"] else main)
        while not self.stop.is_set():
            for path in dict.fromkeys((low,main)):
                if self.stop.is_set():
                    return
                diff = Difference(self.options)
                def receive(frame):
                    self.local,self.local_source = time.time(),"Local · "+("main stream" if path==main else "substream")
                    if diff.update(frame):
                        self.trigger(self.local_source)
                try:
                    decode(self.camera,path,self.stop,receive)
                except (OSError,ValueError,sqlite3.Error):
                    pass
            self.stop.wait(3)

    def camera_reader(self, reader):
        while not self.stop.is_set():
            try:
                reader(self.camera,self.stop,self.trigger,self.heartbeat,self.set_active)
            except (OSError,ValueError,ET.ParseError,http.client.HTTPException,sqlite3.Error):
                pass
            finally:
                with self.lock:
                    source="Camera · Hikvision" if reader is hikvision else "Camera · ONVIF"
                    self.native_seen.pop(source,None)
                    self.active_native.discard(source)
            self.stop.wait(15)

    def harvest(self, now):
        stage=self.store.ram
        if stage is None or not self.store.ram_valid():
            raise OSError("RAM unavailable")
        dest = self.store.root/"recordings"/self.ident
        windows = [r for r in history(self.store,self.ident,now-130,now+120) if r["kind"]=="motion"]
        current = set()
        corrupt = False
        for p in sorted((stage/("buffer-"+self.ident)).glob("*.mp4")):
            try:
                start = dt.datetime.strptime(p.stem,STAMP).timestamp()
                duration = completed_duration(p)
                if not duration:
                    continue
                self.buffer = max(self.buffer,p.stat().st_mtime)
                end = start+duration
                if p.name not in self.promoted and any(w["start"]<end and start<w["end"] for w in windows):
                    identity=segment_identity(p)
                    if not identity or not intact_parts(p):
                        corrupt=True
                        continue
                    dest.mkdir(mode=0o700,parents=True,exist_ok=True)
                    target = dest/p.name
                    if not target.exists():
                        with tempfile.NamedTemporaryFile(dir=dest,prefix=".motion-",delete=False) as temp:
                            try:
                                with p.open("rb") as src:
                                    shutil.copyfileobj(src,temp)
                                temp.flush()
                                os.fsync(temp.fileno())
                                os.replace(temp.name,target)
                            finally:
                                Path(temp.name).unlink(missing_ok=True)
                    self.saved = now
                    self.promoted[p.name]=(start,end,*identity)
                if end<now-self.options["pre"]-6:
                    p.unlink(missing_ok=True)
                else:
                    current.add(p.name)
            except (FileNotFoundError,ValueError):
                continue
        previous=None
        earliest=None
        for start,end,stream,sequence in sorted(self.promoted.values()):
            if previous!=(stream,sequence-1):
                earliest=start
            if start<=self.first<end:
                self.lead=max(self.lead or 0,self.first-earliest)
            previous=stream,sequence
        self.promoted={k:v for k,v in self.promoted.items() if k in current}
        if corrupt:
            raise OSError("Incomplete motion segment")

    def status(self, now=None):
        now = time.time() if now is None else now
        source = self.verified(now) or (self.local_source if now-self.local<8 else "Detector unavailable")
        mode = self.camera["mode"]
        if mode=="off":
            activity = "Recording off"
        elif mode=="continuous":
            activity = "Recording continuous" if now-self.saved<12 else "Recording stopped"
        elif self.connected is False:
            activity = "Waiting for camera"
        elif self.error or now-self.buffer>8:
            activity = self.error or "Waiting for recording buffer"
        elif now<=self.last+self.options["post"]:
            activity = "Recording motion" if self.saved>=self.first and now-self.saved<8 else "Motion · saving segment"
        else:
            activity = "Recording stopped" if source=="Detector unavailable" else "Armed · waiting for motion"
        return dict(detector=source,activity=activity,lastMotion=self.last or None,lastWrite=self.saved or None,actualLead=self.lead)

    def checkpoint(self,now):
        if not self.monitoring:
            return
        if self.connected is None:
            health = "source unknown"
        elif not self.connected:
            health = "camera outage"
        elif self.status(now)["detector"]=="Detector unavailable":
            health = "detector outage"
        elif (self.camera["mode"]=="motion" and (self.error or now-self.buffer>8)) or (self.camera["mode"]=="continuous" and now-self.saved>12):
            health = "recorder outage"
        else:
            health = "monitored"
        if self.health and (self.health!=health or now-self.health_start>=10):
            extend(self.store,self.ident,self.health,self.health_start,now)
            self.health_start=now
        if not self.health:
            self.health_start=now
        self.health=health

    def run(self):
        checked = 0
        while not self.stop.is_set():
            now=time.time()
            try:
                with self.lock:
                    for source in self.active_native:
                        if now-self.native_seen.get(source,0)<9 and now-self.last>=.5:
                            self.trigger(source,now,held=True)
                if self.camera["mode"]=="motion":
                    try:
                        self.harvest(now)
                        self.error=""
                    except OSError:
                        self.error="Recording buffer or storage unavailable"
                else:
                    self.saved=self.store.latest_write(self.ident)
                if now-checked>=4:
                    self.connected=self.ready(self.ident)
                    checked=now
                self.checkpoint(now)
            except (sqlite3.Error,OSError):
                self.error="Recording storage unavailable"
            self.stop.wait(.5)
        if self.health:
            extend(self.store,self.ident,self.health,self.health_start,time.time())

    def start(self):
        for target,args in ((self.run,()),(self.local_reader,()),(self.camera_reader,(hikvision,)),(self.camera_reader,(onvif,))):
            thread=threading.Thread(target=target,args=args,daemon=True)
            self.threads.append(thread)
            thread.start()


class MotionManager:
    def __init__(self,store,ready):
        self.store,self.ready=store,ready
        self.workers={}
        self.cleaned=0
        self.lock=threading.RLock()
        self.stop=threading.Event()
        self.thread=threading.Thread(target=self.run,daemon=True)

    def reconcile(self,test=None):
        with self.lock:
            for c in self.store.cameras():
                ident=c["id"]
                worker=self.workers.get(ident)
                if worker and test==ident:
                    worker.test_until=time.monotonic()+90
                if worker and (worker.camera!=c or (not worker.monitoring and time.monotonic()>=worker.test_until)):
                    worker.stop.set()
                    worker.threads[0].join()
                    del self.workers[ident]
                    worker=None
                if worker is None:
                    opts=json.loads(c["motion"])
                    if test!=ident and c["mode"]!="motion" and not (c["mode"]=="continuous" and opts.get("preview")):
                        continue
                    worker=CameraMotion(self.store,c,self.ready)
                    if worker.monitoring or test==ident:
                        if test==ident:
                            worker.test_until=time.monotonic()+90
                        self.workers[ident]=worker
                        worker.start()

    def run(self):
        while not self.stop.is_set():
            try:
                cameras=self.store.cameras()
                if self.store.ram is not None and not self.store.ram_valid():
                    self.store.release_ram()
                    self.store.configure_media()
                if self.store.ram is None and any(c["mode"]=="motion" for c in cameras):
                    try:
                        self.store.ensure_ram()
                        self.store.configure_media()
                    except ValueError:
                        pass
                # Repair a commit interrupted between atomic media-file publication
                # and SQLite commit. An identical configuration incurs no write.
                self.store.configure_media()
                self.reconcile()
                self.expire_staging()
                if time.time()-self.cleaned>=3600:
                    self.prune(cameras)
                    self.cleaned=time.time()
            except (sqlite3.Error,OSError):
                pass
            self.stop.wait(5)

    def prune(self,cameras):
        now=time.time()
        for c in cameras:
            cutoff=now-c["days"]*86400
            with self.store.db() as db:
                db.execute("DELETE FROM motion_log WHERE camera=? AND end<=?",(c["id"],cutoff))
                db.execute("UPDATE motion_log SET start=? WHERE camera=? AND start<?",(cutoff,c["id"],cutoff))
            folder=self.store.root/"recordings"/c["id"]
            for path in folder.glob(".motion-*"):
                try:
                    if path.stat().st_mtime < now-3600:path.unlink()
                except FileNotFoundError:
                    continue

    def expire_staging(self):
        # MediaMTX stops cleaning a helper as soon as its policy is removed.
        # Restrict retirement to expired native filenames inside our RAM volume.
        try:
            stage=self.store.ram or ram_volume(self.store,create=False)
            if not stage:return
            for c in self.store.cameras():
                if c["mode"]=="motion":continue
                folder=stage/("buffer-"+c["id"])
                for path in folder.glob("*.mp4"):
                    try:
                        dt.datetime.strptime(path.stem,STAMP)
                        if path.stat().st_mtime<time.time()-120:path.unlink()
                    except (FileNotFoundError,ValueError):
                        continue
        except (OSError,ValueError,subprocess.SubprocessError):
            pass

    def close(self):
        self.stop.set()
        if self.thread.is_alive():
            self.thread.join()
        with self.lock:
            for w in self.workers.values():
                w.stop.set()
            for w in self.workers.values():
                w.threads[0].join()
