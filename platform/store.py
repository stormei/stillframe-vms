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

class AdministrativeAccessDenied(Exception):
    pass


ACCOUNT_ROLES = ("administrator", "operator", "viewer")
CAMERA_RIGHTS = ("live", "playback", "export")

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
            if "permissions" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}'")
                for row in db.execute("SELECT name,cameras FROM users").fetchall():
                    legacy = {c: CAMERA_RIGHTS for c in json.loads(row["cameras"])}
                    db.execute("UPDATE users SET permissions=? WHERE name=?", (json.dumps(legacy), row["name"]))
            db.execute("CREATE TABLE IF NOT EXISTS access_groups(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,"
                       "permissions TEXT NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS memberships(name TEXT NOT NULL,group_id TEXT NOT NULL,"
                       "PRIMARY KEY(name,group_id),FOREIGN KEY(name) REFERENCES users(name),"
                       "FOREIGN KEY(group_id) REFERENCES access_groups(id))")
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
        db.execute("PRAGMA foreign_keys=ON")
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
            db.execute("BEGIN")
            members = {}
            for m in db.execute("SELECT name,group_id FROM memberships ORDER BY group_id"):
                members.setdefault(m["name"], []).append(m["group_id"])
            rows = db.execute("SELECT name,role,cameras,enabled,revision,permissions FROM users ORDER BY role,name")
            return [{**dict(r), "enabled": bool(r["enabled"]), "cameras": json.loads(r["cameras"]),
                     "permissions": json.loads(r["permissions"]), "groups": members.get(r["name"], [])} for r in rows]

    @staticmethod
    def checked_permissions(db, values):
        if not isinstance(values, dict):
            raise ValueError("Expected camera permissions.")
        if values.keys() - {r[0] for r in db.execute("SELECT id FROM cameras")}:
            raise ValueError("Unknown camera.")
        grants = {}
        for camera, rights in values.items():
            if not isinstance(rights, list) or any(r not in CAMERA_RIGHTS for r in rights):
                raise ValueError("Unknown camera permission.")
            if rights:
                grants[camera] = [r for r in CAMERA_RIGHTS if r in rights or (r == "playback" and "export" in rights)]
        return grants

    @classmethod
    def user_access(cls, db, data, role):
        if "permissions" in data:
            if "cameras" in data:
                raise ValueError("Use one camera permission format.")
            values = data["permissions"]
        else:
            cameras = data.get("cameras", [] if role == "administrator" else None)
            if not isinstance(cameras, list) or any(not isinstance(c, str) for c in cameras):
                raise ValueError("Select cameras from the inventory.")
            values = {c: list(CAMERA_RIGHTS) for c in cameras}
        grants = cls.checked_permissions(db, values)
        groups = data.get("groups", [])
        if not isinstance(groups, list) or any(not isinstance(g, str) for g in groups):
            raise ValueError("Select groups from the list.")
        if set(groups) - {r[0] for r in db.execute("SELECT id FROM access_groups")}:
            raise ValueError("Unknown group.")
        if role == "administrator" and (groups or grants):
            raise ValueError("Administrators have full access. Remove scoped grants and groups.")
        # Older binaries can safely honor only full direct grants.
        legacy = [c for c, rights in grants.items() if set(rights) == set(CAMERA_RIGHTS)]
        return json.dumps(legacy), json.dumps(grants), sorted(set(groups))

    def groups(self):
        with self.db() as db:
            return [{**dict(r), "enabled": bool(r["enabled"]), "permissions": json.loads(r["permissions"])}
                    for r in db.execute("SELECT * FROM access_groups ORDER BY name")]

    @staticmethod
    def check_admin_session(db, token):
        digest = hashlib.sha256(token.encode()).hexdigest()
        row = db.execute("SELECT u.role FROM sessions s JOIN users u ON u.name=s.name "
                         "WHERE s.token=? AND s.expires>? AND u.enabled=1", (digest, time.time())).fetchone()
        if not row or row["role"] not in ("owner", "administrator"):
            raise AdministrativeAccessDenied("Administrator access required.")

    def save_group(self, data, actor_token):
        name = required(data.get("name"), 60)
        enabled = data.get("enabled")
        if type(enabled) is not bool:
            raise ValueError("Select a group status.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.check_admin_session(db, actor_token)
            grants = json.dumps(self.checked_permissions(db, data.get("permissions")))
            try:
                if "id" not in data:
                    ident = secrets.token_hex(8)
                    db.execute("INSERT INTO access_groups VALUES (?,?,?,?,0)", (ident, name, grants, enabled))
                else:
                    ident = required(data["id"], 16)
                    if type(data.get("revision")) is not int:
                        raise ValueError("Missing group revision.")
                    result = db.execute("UPDATE access_groups SET name=?,permissions=?,enabled=?,revision=revision+1 "
                                        "WHERE id=? AND revision=?", (name, grants, enabled, ident, data["revision"]))
                    if not result.rowcount:
                        return None
            except sqlite3.IntegrityError:
                raise ValueError("That group name is already in use.")
            return ident

    @staticmethod
    def credentials(password):
        if not isinstance(password, str) or not 10 <= len(password) <= 256:
            raise ValueError("Choose a password of 10–256 characters.")
        salt = secrets.token_bytes(16)
        return salt, password_hash(password, salt)

    def create_user(self, name, password, role, cameras, access=None, actor_token=None):
        name = required(name, 60)
        if role not in (*ACCOUNT_ROLES, "owner"):
            raise ValueError("Choose a valid account role.")
        if role == "owner" and self.users_exist():
            raise ValueError("Setup already completed.")
        salt, digest = self.credentials(password)
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if role == "owner" and db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
                raise ValueError("Setup already completed.")
            if actor_token is not None:
                self.check_admin_session(db, actor_token)
            data = access if access is not None else {"cameras": cameras}
            enabled = data.get("enabled", True)
            if type(enabled) is not bool:
                raise ValueError("Select an account status.")
            legacy, grants, groups = self.user_access(db, data, role)
            try:
                db.execute("INSERT INTO users(name,salt,digest,role,cameras,permissions,enabled) VALUES (?,?,?,?,?,?,?)",
                           (name, salt, digest, role, legacy, grants, enabled))
            except sqlite3.IntegrityError:
                raise ValueError("That username is already in use.")
            db.executemany("INSERT INTO memberships VALUES (?,?)", [(name, g) for g in groups])

    def update_account(self, data, actor_token):
        name = required(data.get("name"), 60)
        enabled, revision = data.get("enabled"), data.get("revision")
        if type(enabled) is not bool or type(revision) is not int:
            raise ValueError("Invalid account status or revision.")
        credentials = self.credentials(data["password"]) if "password" in data else None
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.check_admin_session(db, actor_token)
            target = db.execute("SELECT role FROM users WHERE name=?", (name,)).fetchone()
            if not target or target["role"] == "owner":
                return False
            role = data.get("role", target["role"])
            if role not in ACCOUNT_ROLES:
                raise ValueError("Choose Administrator, Operator or Viewer.")
            if "role" not in data and target["role"] != "viewer":
                raise ValueError("Reload the account editor to manage this role.")
            if "permissions" not in data:
                old = db.execute("SELECT permissions FROM users WHERE name=?", (name,)).fetchone()
                if old and (any(set(v) != set(CAMERA_RIGHTS) for v in json.loads(old[0]).values())
                            or db.execute("SELECT 1 FROM memberships WHERE name=?", (name,)).fetchone()):
                    raise ValueError("Reload the updated account editor to manage this viewer.")
            legacy, grants, groups = self.user_access(db, data, role)
            updated = db.execute("UPDATE users SET enabled=?,cameras=?,permissions=?,role=?,revision=revision+1 "
                                 "WHERE name=? AND revision=?",
                                 (enabled, legacy, grants, role, name, revision))
            if updated.rowcount != 1:
                return False
            db.execute("DELETE FROM memberships WHERE name=?", (name,))
            db.executemany("INSERT INTO memberships VALUES (?,?)", [(name, g) for g in groups])
            if credentials:
                db.execute("UPDATE users SET salt=?,digest=? WHERE name=?", (*credentials, name))
            if credentials or not enabled or role != target["role"]:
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
            db.execute("BEGIN")
            row=db.execute("SELECT u.name,u.role,u.cameras,u.permissions FROM users u JOIN sessions s ON s.name=u.name WHERE u.enabled=1 AND token=? AND expires>?",(hashlib.sha256(token.encode()).hexdigest(),time.time())).fetchone()
            if not row:
                return None
            effective = json.loads(row["permissions"])
            for group in db.execute("SELECT g.permissions FROM access_groups g JOIN memberships m ON g.id=m.group_id "
                                    "WHERE m.name=? AND g.enabled=1", (row["name"],)):
                for camera, rights in json.loads(group[0]).items():
                    effective[camera] = sorted(set(effective.get(camera, [])) | set(rights))
            return {**dict(row), "permissions": effective}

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
