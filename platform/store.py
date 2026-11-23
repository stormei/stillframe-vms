from contextlib import contextmanager
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import threading
from ramvolume import ram_volume, swap_safe
import time
import urllib.parse

def password_hash(password, salt):
    return "pbkdf2_sha256$600000$" + hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600000).hex()

def required(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("Required field is empty or too long.")
    return value.strip()

MOTION_DEFAULTS = dict(pre=5, post=20, sensitivity=50, masks=[], preview=False, substream="")


def motion_options(changes, previous):
    if not isinstance(changes, dict) or changes.keys() - MOTION_DEFAULTS.keys():
        raise ValueError("Invalid motion settings.")
    options = {**MOTION_DEFAULTS, **previous, **changes}
    for name, low, high in (("pre", 0, 30), ("post", 1, 120), ("sensitivity", 1, 100)):
        if type(options[name]) is not int or not low <= options[name] <= high:
            raise ValueError(f"{name} must be between {low} and {high}.")
    masks = options["masks"]
    if not isinstance(masks, list) or len(masks) > 12:
        raise ValueError("Use up to 12 exclusion rectangles.")
    for rect in masks:
        if (not isinstance(rect, list) or len(rect) != 4
            or any(type(v) not in (int, float) or not 0 <= v <= 100 for v in rect)
            or rect[0] >= rect[2] or rect[1] >= rect[3]):
            raise ValueError("Use left, top, right, bottom percentages for each exclusion.")
    path = options["substream"]
    if not isinstance(path,str) or (path and (path.startswith("//") or not re.fullmatch(r"/[A-Za-z0-9_./%?=&+~-]{1,512}",path))):
        raise ValueError("Enter a local low-resolution RTSP path beginning with /.")
    if type(options["preview"]) is not bool:
        raise ValueError("Invalid preview selection.")
    return options


class Store:
    def __init__(self, directory):
        self.root = Path(directory).resolve()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = self.root / "platform.sqlite"
        self.ram = None
        self.ram_fd = None
        self.ram_lock = threading.RLock()
        self.latest = {}
        self.lock = threading.RLock()
        with self.db() as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, salt BLOB, digest TEXT, role TEXT, cameras TEXT);
            CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, name TEXT, expires REAL);
            CREATE TABLE IF NOT EXISTS cameras(id TEXT PRIMARY KEY, name TEXT, host TEXT, port INTEGER,
                channel TEXT, username TEXT, password TEXT, record INTEGER, days INTEGER);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
            """)
            db.execute("BEGIN IMMEDIATE")
            user_columns = {r["name"] for r in db.execute("PRAGMA table_info(users)")}
            if "enabled" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1")
            if "revision" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
            if "stream_path" not in {r["name"] for r in db.execute("PRAGMA table_info(cameras)")}:
                db.execute("ALTER TABLE cameras ADD COLUMN stream_path TEXT NOT NULL DEFAULT ''")
            columns = {r["name"] for r in db.execute("PRAGMA table_info(cameras)")}
            if "mode" not in columns:
                db.execute("ALTER TABLE cameras ADD COLUMN mode TEXT NOT NULL DEFAULT 'off'")
                db.execute("UPDATE cameras SET mode=CASE WHEN record=1 THEN 'continuous' ELSE 'off' END")
            if "motion" not in columns:
                db.execute("ALTER TABLE cameras ADD COLUMN motion TEXT NOT NULL DEFAULT '{}'")
            db.execute("""CREATE TABLE IF NOT EXISTS motion_log(
                camera TEXT, kind TEXT, start REAL, end REAL, PRIMARY KEY(camera,kind,start))""")
            db.execute("INSERT OR IGNORE INTO settings VALUES ('media_key',?)",(secrets.token_urlsafe(32),))
        self.path.chmod(0o600)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def users_exist(self):
        with self.db() as db: return bool(db.execute("SELECT 1 FROM users LIMIT 1").fetchone())

    def accounts(self):
        with self.db() as db:
            rows = db.execute("SELECT name,role,cameras,enabled,revision FROM users ORDER BY role,name")
            return [{**dict(r), "enabled": bool(r["enabled"]), "cameras": json.loads(r["cameras"])} for r in rows]

    @staticmethod
    def grants(db, cameras):
        if not isinstance(cameras, list) or any(not isinstance(c, str) for c in cameras):
            raise ValueError("Select cameras from the inventory.")
        if set(cameras) - {row[0] for row in db.execute("SELECT id FROM cameras")}:
            raise ValueError("Unknown camera.")
        return json.dumps(sorted(set(cameras)))

    @staticmethod
    def credentials(password):
        if not isinstance(password, str) or not 10 <= len(password) <= 256:
            raise ValueError("Choose a password of 10–256 characters.")
        salt = secrets.token_bytes(16)
        return salt, password_hash(password, salt)

    def create_user(self, name, password, role, cameras):
        name = required(name, 60)
        if role == "owner" and self.users_exist():
            raise ValueError("Setup already completed.")
        salt, digest = self.credentials(password)
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if role == "owner" and db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
                raise ValueError("Setup already completed.")
            grants = self.grants(db, cameras)
            try:
                db.execute("INSERT INTO users(name,salt,digest,role,cameras) VALUES (?,?,?,?,?)",
                           (name, salt, digest, role, grants))
            except sqlite3.IntegrityError:
                raise ValueError("That username is already in use.")

    def update_viewer(self, data):
        name = required(data.get("name"), 60)
        enabled, revision = data.get("enabled"), data.get("revision")
        if type(enabled) is not bool or type(revision) is not int:
            raise ValueError("Invalid account status or revision.")
        credentials = self.credentials(data["password"]) if "password" in data else None
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            grants = self.grants(db, data.get("cameras"))
            updated = db.execute("UPDATE users SET enabled=?,cameras=?,revision=revision+1 "
                                 "WHERE name=? AND role='viewer' AND revision=?",
                                 (enabled, grants, name, revision))
            if updated.rowcount != 1:
                return False
            if credentials:
                db.execute("UPDATE users SET salt=?,digest=? WHERE name=?", (*credentials, name))
            if credentials or not enabled:
                db.execute("DELETE FROM sessions WHERE name=?", (name,))
            return True

    def change_password(self, name, current, replacement):
        with self.db() as db:
            row = db.execute("SELECT * FROM users WHERE name=? AND enabled=1", (name,)).fetchone()
            if not row or not self.matches(current, row):
                return False
            credentials = self.credentials(replacement)
            changed = db.execute("UPDATE users SET salt=?,digest=?,revision=revision+1 "
                                 "WHERE name=? AND enabled=1 AND revision=?",
                                 (*credentials, name, row["revision"]))
            if changed.rowcount != 1:
                return False
            db.execute("DELETE FROM sessions WHERE name=?", (name,))
            return True

    @staticmethod
    def matches(password, row):
        return isinstance(password, str) and len(password) <= 256 and hmac.compare_digest(
            password_hash(password, row["salt"] if row else bytes(16)), row["digest"] if row else "")

    def login(self, name, password):
        with self.db() as db:
            row = db.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()
            if not self.matches(password, row) or not row["enabled"]:
                return None
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT digest,enabled,revision FROM users WHERE name=?", (name,)).fetchone()
            if not current or not current["enabled"] or current["digest"] != row["digest"] or current["revision"] != row["revision"]:
                return None
            token=secrets.token_urlsafe(32)
            db.execute("DELETE FROM sessions WHERE expires<=?",(time.time(),))
            db.execute("INSERT INTO sessions VALUES (?,?,?)",(hashlib.sha256(token.encode()).hexdigest(),name,time.time()+43200))
            return token

    def session(self, token):
        with self.db() as db:
            row=db.execute("SELECT u.name,u.role,u.cameras FROM users u JOIN sessions s ON s.name=u.name WHERE u.enabled=1 AND token=? AND expires>?",(hashlib.sha256(token.encode()).hexdigest(),time.time())).fetchone()
            return dict(row) if row else None

    def cameras(self):
        with self.db() as db: return [dict(r) for r in db.execute("SELECT * FROM cameras ORDER BY name,id")]

    def save_camera(self, data, ident=None):
        name=required(data.get("name"),80)
        host=str(ipaddress.IPv4Address(required(data.get("host"),64)))
        if not any(ipaddress.ip_address(host) in ipaddress.ip_network(n) for n in ("192.168.0.0/16","172.16.0.0/12","10.0.0.0/8")):
            raise ValueError("Enter a private LAN IPv4 address.")
        channel=required(data.get("channel"),6)
        if not re.fullmatch(r"[1-9]\d{0,3}0[12]",channel): raise ValueError("Use a Hikvision channel such as 101 or 102.")
        port=int(data.get("port",554));days=int(data.get("days",1))
        if not 0<port<65536 or not 1<=days<=90: raise ValueError("Check the port and retention period (1–90 days).")
        stream_path = data.get("stream_path", "")
        if stream_path and (not stream_path.startswith("/") or stream_path.startswith("//") or
                            not re.fullmatch(r"/[A-Za-z0-9_./%?=&+~-]{1,512}", stream_path)):
            raise ValueError("Enter the RTSP path beginning with /.")
        requested=data.get("mode")
        if requested is None and ident and "record" not in data:
            with self.db() as db:
                old_mode=db.execute("SELECT mode FROM cameras WHERE id=?",(ident,)).fetchone()
            requested=old_mode[0] if old_mode else None
        if requested=="motion":
            motion_options(data.get("motion",{}),{})
            self.ensure_ram()
        with self.lock, self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM cameras WHERE host=? AND port=? AND channel=? AND stream_path=? AND id<>?",
                          (host,port,channel,stream_path,ident or "")).fetchone():
                raise ValueError("This camera stream is already configured.")
            old=db.execute("SELECT password,mode,motion FROM cameras WHERE id=?",(ident,)).fetchone()
            if ident and not old: raise ValueError("Camera no longer exists.")
            if not ident and len(self.cameras())>=10: raise ValueError("Ten cameras are already configured.")
            secret=data.get("password") or (old[0] if old else "")
            if not secret or len(secret)>256: raise ValueError("Enter the camera password.")
            ident=ident or secrets.token_hex(8)
            mode = data.get("mode", ("continuous" if data["record"] is True else "off")
                            if "record" in data else old["mode"] if old else "off")
            if mode not in ("off", "continuous", "motion"):
                raise ValueError("Unknown recording mode.")
            motion = motion_options(data.get("motion", {}), json.loads(old["motion"]) if old else {})
            db.execute("INSERT OR REPLACE INTO cameras (id,name,host,port,channel,username,password,record,days,stream_path,mode,motion) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (ident,name,host,port,channel,required(data.get("username"),80),secret,int(mode=="continuous"),days,stream_path,mode,json.dumps(motion)))
            # Publish the candidate configuration while rollback is still possible.
            # A failed filesystem write must preserve the previous camera policy.
            cameras=[dict(row) for row in db.execute("SELECT * FROM cameras ORDER BY name,id")]
            self.configure_media(cameras)
        return ident

    def media_key(self):
        with self.db() as db: return db.execute("SELECT value FROM settings WHERE key='media_key'").fetchone()[0]

    def ram_valid(self):
        with self.ram_lock:
            if self.ram_fd is None:
                return self.ram is not None
            try:
                return os.path.samestat(os.fstat(self.ram_fd),self.ram.lstat()) and swap_safe(self.ram)
            except OSError:
                return False

    def release_ram(self):
        with self.ram_lock:
            if self.ram_fd is not None:
                os.close(self.ram_fd)
                self.ram_fd=None
            self.ram=None

    def ensure_ram(self):
        with self.ram_lock:
            if self.ram_valid():
                return
            self.release_ram()
            try:
                path=ram_volume(self)
                # Pin the verified filesystem across normal unmount attempts.
                self.ram_fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                self.ram=path
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                raise ValueError("Motion storage unavailable. Check the recorder RAM volume and retry.") from exc

    def last_motion(self,ident):
        with self.db() as db:
            row=db.execute("SELECT value FROM settings WHERE key=?",("last-motion-"+ident,)).fetchone()
            return float(row[0]) if row else None

    def latest_write(self, ident):
        folder = self.root/"recordings"/ident
        with self.lock:
            try:
                change = folder.stat().st_mtime_ns
                old,path = self.latest.get(ident,(None,None))
                if change != old:
                    path = max(folder.glob("*.mp4"),default=None)
                    self.latest[ident] = change,path
                return path.stat().st_mtime if path else 0
            except FileNotFoundError:
                return 0

    def configure_media(self, cameras=None):
        with self.lock:
            key=self.media_key()
            ports={"apiAddress":9997,"hlsAddress":8888,"playbackAddress":9996}
            config={k:"127.0.0.1:"+str(v) for k,v in ports.items()}
            config.update(api=True, hls=True, playback=True, rtsp=False, rtmp=False, srt=False, webrtc=False, moq=False,
                hlsVariant="fmp4", hlsAllowOrigins=[], playbackAllowOrigins=[], logLevel="warn",
                authInternalUsers=[{"user":"platform","pass":key,"ips":["127.0.0.1"],"permissions":[{"action":x} for x in ("read","playback","api")]}], paths={})
            cameras = self.cameras() if cameras is None else cameras
            if self.ram and any(c["mode"] == "motion" for c in cameras):
                config.update(rtsp=True, rtspAddress="127.0.0.1:8554", rtspTransports=["tcp"])
            for c in cameras:
                quote=lambda v:urllib.parse.quote(v,safe="")
                path=c["stream_path"] or f"/Streaming/Channels/{c['channel']}"
                source=f"rtsp://{quote(c['username'])}:{quote(c['password'])}@{c['host']}:{c['port']}{path}"
                config["paths"][c["id"]]=dict(source=source,rtspTransport="tcp",record=c["mode"]=="continuous",recordFormat="fmp4",
                    recordPath=str(self.root/"recordings"/"%path"/"%Y-%m-%d_%H-%M-%S-%f%z"),recordSegmentDuration="10s",recordDeleteAfter=f"{c['days']*24}h")
                if self.ram and c["mode"] == "motion":
                    config["paths"]["buffer-"+c["id"]] = dict(
                        source=f"rtsp://platform:{key}@127.0.0.1:8554/{c['id']}",
                        rtspTransport="tcp", record=True, recordFormat="fmp4",
                        recordPath=str(self.ram / "%path" / "%Y-%m-%d_%H-%M-%S-%f%z"),
                        recordSegmentDuration="1s", recordPartDuration="250ms",
                        recordDeleteAfter="2m")
            target=self.root/"mediamtx.yml"
            payload=json.dumps(config,indent=2)
            if target.exists() and target.read_text()==payload:return
            temp=self.root/"mediamtx.tmp"
            temp.write_text(payload);temp.chmod(0o600);os.replace(temp,target)
