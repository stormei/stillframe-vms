import http.client
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest import TestCase
from unittest.mock import patch
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"platform"))
from server import make_server
from store import Store

class Reply(io.BytesIO):
    status=200
    headers={"Content-Type":"application/octet-stream"}

class PlatformTests(TestCase):
    def setUp(self):
        self.directory=TemporaryDirectory()
        self.http=make_server(self.directory.name,port=0)
        self.thread=Thread(target=self.http.serve_forever,daemon=True);self.thread.start()
        self.code,_,self.cookie=self.call("/api/setup",{"name":"owner","password":"fixture-owner-123"})
        self.assertEqual(self.code,200)
        self.form=dict(name="Workshop",host="192.168.1.64",port=554,channel="101",username="operator",password="secret-fixture",record=True,days=1)
        code,body,_=self.call("/api/cameras",self.form,self.cookie)
        self.assertEqual(code,200);self.ident=json.loads(body)["id"]
    def tearDown(self):
        self.http.shutdown();self.http.server_close();self.directory.cleanup()
    def call(self,path,data=None,cookie=""):
        conn=http.client.HTTPConnection("127.0.0.1",self.http.server_port,timeout=4)
        conn.request("GET" if data is None else "POST",path,None if data is None else json.dumps(data),
                     {"Content-Type":"application/json","Cookie":cookie})
        result=conn.getresponse();out=(result.status,result.read(),(result.getheader("Set-Cookie") or "").split(";")[0])
        conn.close();return out
    def test_persistence_and_secrets(self):
        rows=json.loads(self.call("/api/cameras",cookie=self.cookie)[1])
        self.assertNotIn("password",rows[0])
        update=dict(self.form,id=self.ident,name="Driveway",password="")
        self.assertEqual(self.call("/api/cameras",update,self.cookie)[0],200)
        c=Store(self.directory.name).cameras()[0]
        self.assertEqual((c["id"],c["password"]),(self.ident,self.form["password"]))
    def test_scoped_viewer_and_logout(self):
        self.call("/api/viewers",dict(name="limited",password="fixture-viewer-123",cameras=[]),self.cookie)
        code,_,viewer=self.call("/api/login",dict(name="limited",password="fixture-viewer-123"))
        self.assertEqual(code,200)
        self.assertEqual(json.loads(self.call("/api/cameras",cookie=viewer)[1]),[])
        for path in ("snapshot","clip","recordings","live/index.m3u8","status","motion-history"):
            self.assertEqual(self.call(f"/api/cameras/{self.ident}/{path}",cookie=viewer)[0],404)
        self.assertEqual(self.call("/api/cameras",self.form,viewer)[0],403)
        self.call("/api/logout",{},viewer)
        self.assertEqual(self.call("/api/cameras",cookie=viewer)[0],401)
    def test_authenticated_media_and_review(self):
        root=f"/api/cameras/{self.ident}/"
        for suffix in ("live/index.m3u8","recordings","clip"):
            self.assertEqual(self.call(root+suffix)[0],401)
        with patch("server.media",return_value=Reply(b"#EXTM3U\n")) as media:
            self.assertEqual(self.call(root+"live/index.m3u8",cookie=self.cookie)[:2],(200,b"#EXTM3U\n"))
            self.assertEqual(media.call_args.args[2],"/"+self.ident+"/index.m3u8")
        with patch("server.media",return_value=Reply(b'[{"start":"2026-11-22T09:00:00Z","duration":30,"url":"secret-upstream"}]')):
            code,body,_=self.call(root+"recordings",cookie=self.cookie);self.assertEqual(code,200);self.assertNotIn(b"secret-upstream",body)
        with patch("server.media",return_value=Reply(b"example media bytes")):
            self.assertEqual(self.call(root+"clip?start=2026-11-22T09:00:00Z&duration=120",cookie=self.cookie)[:2],(200,b"example media bytes"))
        self.assertEqual(self.call(root+"clip?start=2026-11-22T09:00:00Z&duration=3601",cookie=self.cookie)[0],400)
        self.assertEqual(self.call("/review")[0],200)

    def test_discover_and_import(self):
        query=dict(start="192.168.1.64",end="192.168.1.66",username="admin",password="fixture")
        found=[dict(name="Driveway",host="192.168.1.66",model="Fixture")]
        with patch("server.discover",return_value=found) as discover:
            code,body,_=self.call("/api/discover",query,self.cookie)
            self.assertEqual((code,json.loads(body)),(200,found))
            discover.assert_called_once_with(["192.168.1.64","192.168.1.65","192.168.1.66"],"admin","fixture")
            for end in ("192.168.3.66","8.8.8.8","192.168.1.63"):
                self.assertEqual(self.call("/api/discover",dict(query,end=end),self.cookie)[0],400)
            self.assertEqual(self.call("/api/discover",query)[0],401)
            self.call("/api/viewers",dict(name="viewer",password="fixture-viewer",cameras=[]),self.cookie)
            _,_,viewer=self.call("/api/login",dict(name="viewer",password="fixture-viewer"))
            self.assertEqual(self.call("/api/discover",query,viewer)[0],403)
        camera=dict(self.form,host=found[0]["host"])
        self.assertEqual(self.call("/api/cameras",camera,self.cookie)[0],200)
        self.assertEqual(self.call("/api/cameras",camera,self.cookie)[0],400)

    def test_motion_history_and_detector_permissions(self):
        from motion import extend
        root=f"/api/cameras/{self.ident}/"
        for start,end in ((100,125),(120,145)):
            extend(self.http.store,self.ident,"preview",start,end)
        code,body,_=self.call(root+"motion-history?start=105&end=155",cookie=self.cookie)
        self.assertEqual(code,200)
        self.assertEqual(json.loads(body)["projectedSeconds"],40)
        self.call("/api/viewers",dict(name="watcher",password="fixture-viewer",cameras=[self.ident]),self.cookie)
        _,_,viewer=self.call("/api/login",dict(name="watcher",password="fixture-viewer"))
        self.assertEqual(self.call(root+"motion-history",cookie=viewer)[0],200)
        self.assertEqual(self.call(root+"detector-test",{},viewer)[0],403)
        with patch.object(self.http.motion,"reconcile") as test:
            self.assertEqual(self.call(root+"detector-test",{},self.cookie)[0],200)
            test.assert_called_once_with(test=self.ident)
        with patch("store.ram_volume",side_effect=OSError):
            self.assertEqual(self.call("/api/cameras",dict(self.form,id=self.ident,mode="motion"),self.cookie)[0],400)
        self.assertEqual(self.http.store.cameras()[0]["mode"],"continuous")

    def test_custom_rtsp_stream(self):
        form=dict(self.form,id=self.ident,stream_path="/live/video1")
        self.assertEqual(self.call("/api/cameras",form,self.cookie)[0],200)
        cfg=json.loads((Path(self.directory.name)/"mediamtx.yml").read_text())
        self.assertTrue(cfg["paths"][self.ident]["source"].endswith(":554/live/video1"))
        self.assertEqual(json.loads(self.call("/api/cameras",cookie=self.cookie)[1])[0]["stream_path"],"/live/video1")

    def test_two_cameras_keep_separate_inventory_and_media_paths(self):
        other = dict(self.form, host="192.168.1.145", name="Cam5")
        code, body, _ = self.call("/api/cameras", other, self.cookie)
        self.assertEqual(code, 200)
        second = json.loads(body)["id"]
        self.assertNotEqual(second, self.ident)
        self.assertEqual(self.call("/api/cameras", dict(other, id=second, name="Garage"), self.cookie)[0], 200)
        inventory = json.loads(self.call("/api/cameras", cookie=self.cookie)[1])
        self.assertEqual({c["id"]: c["host"] for c in inventory}, {self.ident: self.form["host"], second: other["host"]})
        config = json.loads((Path(self.directory.name)/"mediamtx.yml").read_text())
        self.assertEqual(set(config["paths"]), {self.ident, second})

    def test_local_account_lifecycle(self):
        admin = self.cookie
        original = dict(name="operator", password="viewer-fixture1", cameras=[self.ident])
        self.assertEqual(self.call("/api/viewers", original, admin)[0], 201)
        _, _, session = self.call("/api/login", original)
        self.assertEqual(self.call("/api/users", cookie=session)[0], 403)
        self.assertEqual(self.call("/api/users/update", {}, session)[0], 403)
        self.assertEqual(self.call("/api/users")[0], 401)
        accounts = json.loads(self.call("/api/users", cookie=admin)[1])
        viewer = next(a for a in accounts if a["role"] == "viewer")
        self.assertEqual(set(viewer), {"role", "name", "enabled", "cameras", "revision"})
        path = "/api/users/update"
        edit = dict(name=viewer["name"], revision=0, enabled=True, cameras=[])
        self.assertEqual(self.call(path, dict(edit, name="owner", enabled=False), admin)[0], 409)
        self.assertEqual(self.call(path, dict(edit, cameras=["missing"]), admin)[0], 400)
        self.assertEqual(self.call(path, edit, admin)[0], 200)
        self.assertEqual(self.call(path, edit, admin)[0], 409)
        self.assertEqual(json.loads(self.call("/api/cameras", cookie=session)[1]), [])
        self.assertEqual(self.call(path, dict(edit, revision=1, enabled=False), admin)[0], 200)
        self.assertEqual(self.call("/api/login", original)[0], 401)
        self.assertEqual(self.call("/api/cameras", cookie=session)[0], 401)
        self.assertEqual(self.call(path, dict(edit, revision=2, cameras=[self.ident]), admin)[0], 200)
        self.assertEqual(self.call("/api/cameras", cookie=session)[0], 401)
        _, _, restored = self.call("/api/login", original)
        self.assertEqual(json.loads(self.call("/api/cameras", cookie=restored)[1])[0]["id"], self.ident)
        new = "replacement-fixture"
        self.assertEqual(self.call(path, dict(edit, revision=3, password=new), admin)[0], 200)
        self.assertEqual(self.call("/api/cameras", cookie=restored)[0], 401)
        self.assertEqual(self.call("/api/login", original)[0], 401)
        code, _, reset = self.call("/api/login", dict(original, password=new))
        self.assertEqual(code, 200)
        self.assertEqual(self.call("/api/password", dict(current="wrong", password=new), reset)[0], 400)
        self.assertEqual(self.call("/api/password", dict(current=new, password=original["password"]), reset)[0], 200)
        self.assertEqual(self.call("/api/cameras", cookie=reset)[0], 401)
        self.assertEqual(self.call("/api/login", original)[0], 200)


class AccountMigrationTests(TestCase):
    def test_legacy_users_migrate_and_reopen(self):
        import sqlite3
        from store import password_hash
        with TemporaryDirectory() as root:
            with sqlite3.connect(Path(root) / "platform.sqlite") as db:
                db.execute("CREATE TABLE users(name TEXT PRIMARY KEY,salt BLOB,digest TEXT,role TEXT,cameras TEXT)")
                db.execute("INSERT INTO users VALUES (?,?,?,?,?)", ("legacy", bytes(16),
                           password_hash("legacy-fixture", bytes(16)), "viewer", json.dumps(["fixture-camera"])))
            store = Store(root)
            token = store.login("legacy", "legacy-fixture")
            reopened = Store(root)
            self.assertEqual(json.loads(reopened.session(token)["cameras"]), ["fixture-camera"])
            self.assertTrue(reopened.accounts()[0]["enabled"])
