import datetime as dt
import io
import json
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"platform"))
from motion import CameraMotion, Difference, STAMP, W, H, completed_duration, history, intact_parts
from store import Store, motion_options
from motion_events import hikvision, onvif


class MotionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.store=Store(self.root/"state")
        # Isolated staging stand-in; production independently verifies tmpfs/RAM disk.
        self.store.ram=self.root/"stage"

    def worker(self, host="192.168.2.1",mode="motion",**options):
        camera=dict(host=host,name="Synthetic",port=554,channel="101",username="test",
                    password="fixture-password",days=3,mode=mode,motion=options)
        ident=self.store.save_camera(camera)
        saved=next(c for c in self.store.cameras() if c["id"]==ident)
        return CameraMotion(self.store,saved,lambda _:True)

    def test_migration_reopen_and_failure_keeps_original(self):
        folder=self.root/"legacy"
        folder.mkdir()
        with sqlite3.connect(folder/"platform.sqlite") as db:
            db.execute("CREATE TABLE cameras(id TEXT PRIMARY KEY,name,host,port,channel,username,password,record,days)")
            for i in (0,1):
                db.execute("INSERT INTO cameras VALUES (?,?,?,?,?,?,?,?,?)",
                           (str(i),"Synthetic","192.168.2."+str(i+1),554,"101","test","fixture",i,13))
        store=Store(folder)
        store.create_user("viewer","fixture-password","viewer",["1"])
        token=store.login("viewer","fixture-password")
        reopened=Store(folder)
        self.assertEqual([(c["id"],c["mode"],c["days"]) for c in reopened.cameras()],
                         [("0","off",13),("1","continuous",13)])
        self.assertEqual(json.loads(reopened.session(token)["cameras"]),["1"])
        c=reopened.cameras()[1]
        with patch("store.ram_volume",side_effect=OSError),self.assertRaises(ValueError):
            reopened.save_camera(dict(c,mode="motion",motion={}),c["id"])
        self.assertEqual(reopened.cameras()[1],c)

    def test_config_write_failure_rolls_back_policy(self):
        worker=self.worker(mode="continuous")
        original=(self.store.root/"mediamtx.yml").read_bytes()
        with patch("store.os.replace",side_effect=OSError("fixture storage failure")),self.assertRaises(OSError):
            self.store.save_camera(dict(worker.camera,mode="motion",motion={}),worker.ident)
        self.assertEqual(self.store.cameras()[0]["mode"],"continuous")
        self.assertEqual((self.store.root/"mediamtx.yml").read_bytes(),original)

    def test_difference_exclusions_and_camera_handoff(self):
        blank=bytes(W*H)
        changed=bytes(200 if i%W<W//2 else 0 for i in range(W*H))
        diff=Difference(motion_options({},{}))
        self.assertFalse(diff.update(blank))
        self.assertTrue(diff.update(changed))
        self.assertFalse(diff.update(changed))
        mask=Difference(motion_options(dict(masks=[[0,0,50,100]]),{}))
        mask.update(blank)
        self.assertFalse(mask.update(changed))
        w=self.worker()
        w.local=100
        w.trigger("Camera · ONVIF",100)
        w.trigger("Local",102)
        self.assertEqual(w.last,100)
        w.local=111
        self.assertEqual(w.status(111)["detector"],"Local")
        w.trigger("Local",111)
        self.assertEqual(w.last,111)
        self.assertEqual(w.status(130)["detector"],"Detector unavailable")

    def test_decoder_failure_reconnects_without_cross_stream_false_motion(self):
        worker=self.worker()
        streams=[]
        def replay(camera,path,stop,receive):
            streams.append(path)
            if len(streams)==1:
                receive(bytes(W*H))
                raise OSError("fixture disconnect")
            receive(bytes([200])*(W*H))
            self.assertEqual(worker.last,0)
            receive(bytes(W*H))
            stop.set()
        with patch("motion.decode",side_effect=replay):
            worker.local_reader()
        self.assertEqual(streams,["/Streaming/Channels/102","/Streaming/Channels/101"])
        self.assertEqual(worker.local_source,"Local · main stream")
        self.assertGreater(worker.last,0)

    def test_health_outages_and_reconnection(self):
        w=self.worker()
        w.connected=True
        w.local=w.buffer=100
        w.checkpoint(100)
        w.checkpoint(110)
        w.connected=False
        w.checkpoint(115)
        w.connected=True
        w.local=w.buffer=120
        w.checkpoint(120)
        w.checkpoint(125)
        rows=history(self.store,w.ident,90,130)
        self.assertEqual([(r["kind"],r["start"],r["end"]) for r in rows],
                         [("monitored",100,110),("detector outage",110,115),("camera outage",115,120)])
        self.assertEqual(w.status(125)["activity"],"Armed · waiting for motion")

    def test_preview_union_restart_and_independent_cameras(self):
        a=self.worker(mode="continuous",preview=True)
        b=self.worker("192.168.2.2")
        for t in (100,110,126):
            a.trigger("Local",t)
        b.trigger("Local",119)
        self.assertEqual(history(self.store,a.ident,0,200),[dict(kind="preview",start=95,end=146)])
        self.assertEqual(history(self.store,b.ident,0,200),[dict(kind="motion",start=114,end=139)])
        reopened=Store(self.store.root)
        other=CameraMotion(reopened,b.camera,lambda _:True)
        self.assertEqual(other.last,119)
        self.assertEqual(history(reopened,a.ident,0,200)[0]["end"],146)
        self.assertFalse((self.store.root/"recordings").exists())

    def test_hikvision_uses_actual_stream_channel(self):
        camera=self.worker().camera
        camera["stream_path"]="/Streaming/Channels/201"
        def alert(channel):
            return f"<EventNotificationAlert><channelID>{channel}</channelID><eventType>VMD</eventType><eventState>active</eventState></EventNotificationAlert>".encode()
        triggered=[]
        with patch("motion_events.client") as client:
            client.return_value.open.return_value=io.BytesIO(alert(1)+alert(2))
            hikvision(camera,threading.Event(),triggered.append,lambda _:None,lambda *_:None)
            self.assertEqual(triggered,["Camera · Hikvision"])
            camera["stream_path"]="/custom/multichannel"
            hikvision(camera,threading.Event(),triggered.append,lambda _:None,lambda *_:None)
            self.assertEqual(len(triggered),1)

    def test_onvif_requires_matching_profile_and_delivered_state(self):
        c=self.worker().camera
        host="http://"+c["host"]
        stop=threading.Event()
        def note(source,value):
            return f'<NotificationMessage><Topic>RuleEngine/Motion</Topic><Message><Source><SimpleItem Name="VideoSourceToken" Value="{source}"/></Source><Data><SimpleItem Name="IsMotion" Value="{value}"/></Data></Message></NotificationMessage>'
        responses=[f'<Events><XAddr>{host}/events</XAddr></Events>',f'<Media><XAddr>{host}/media</XAddr></Media>',
                   '<Profiles token="p"><VideoSourceConfiguration token="config"><SourceToken>selected</SourceToken></VideoSourceConfiguration></Profiles>',
                   f'<Uri>rtsp://{c["host"]}/Streaming/Channels/101</Uri>',
                   f'<SubscriptionReference><Address>{host}/pull</Address></SubscriptionReference>',
                   note("other","true")+note("selected","true")+note("selected","false"),""]
        def reply(req,timeout):
            body=responses.pop(0)
            if not responses:stop.set()
            return io.BytesIO(("<Envelope>"+body+"</Envelope>").encode())
        received=[]
        def event(source,value):
            received.append((source,value))
            if not value:stop.set()
        with patch("motion_events.client") as client:
            client.return_value.open.side_effect=reply
            onvif(c,stop,lambda _:None,lambda _:None,event)
        self.assertEqual(received,[("Camera · ONVIF",True),("Camera · ONVIF",False)])
        self.assertEqual(responses,[])

    @unittest.skipUnless(shutil.which("mediamtx"),"MediaMTX executable required")
    def test_installed_media_and_fixture_archive(self):
        w=self.worker(pre=3,post=2)
        self.store.configure_media()
        subprocess.run(["mediamtx","--validate-conf",str(self.store.root/"mediamtx.yml")],
                       check=True,capture_output=True)
        archive=self.store.root/"recordings"/w.ident
        stage=self.store.ram/("buffer-"+w.ident)
        control=self.root/"continuous"
        # Drive real MediaMTX from a synthetic MP4 without a network listener.
        options=dict(alwaysAvailable=True,alwaysAvailableFile=str(ROOT/"fixtures/motion-pattern.mp4"),
                     record=True,recordSegmentDuration="1s",recordPartDuration="250ms")
        cfg={k:False for k in ("api","playback","rtsp","rtmp","webrtc","srt","hls","moq")}
        cfg["paths"]={name:dict(options,recordPath=str(folder/"%path"/"%Y-%m-%d_%H-%M-%S-%f%z"))
                      for name,folder in (("buffer-"+w.ident,self.store.ram),("control",control))}
        config=self.root/"isolated.yml"
        config.write_text(json.dumps(cfg))
        proc=subprocess.Popen(["mediamtx",str(config)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            deadline=time.monotonic()+12
            while len(list(stage.glob("*.mp4")))<9:
                self.assertIsNone(proc.poll(),"Fixture media service exited")
                self.assertLess(time.monotonic(),deadline,"Fixture media did not arrive")
                time.sleep(.1)
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
                proc.wait(timeout=5)
        files=sorted(stage.glob("*.mp4"))
        t=dt.datetime.strptime(files[0].stem,STAMP).timestamp()
        self.assertGreaterEqual(len(list(control.rglob("*.mp4"))),8)
        w.harvest(t+5)
        self.assertFalse(list(archive.glob("*.mp4")))
        w.trigger("Local",t+5)
        w.trigger("Local",t+6)
        # Recover persisted windows after a worker restart.
        w=CameraMotion(self.store,w.camera,lambda _:True)
        w.harvest(t+8)
        saved=sorted(archive.glob("*.mp4"))
        self.assertGreaterEqual(len(saved),6)
        times=[dt.datetime.strptime(p.stem,STAMP).timestamp() for p in saved]
        self.assertLessEqual(times[0],t+2.001)
        self.assertGreaterEqual(times[-1]+completed_duration(saved[-1]),t+7.99)
        for p in saved:
            self.assertTrue(intact_parts(p))
            self.assertEqual(p.read_bytes(),(stage/p.name).read_bytes())
        w.harvest(t+300)
        self.assertEqual(sorted(archive.glob("*.mp4")),saved)
        self.assertEqual(list(stage.glob("*.mp4")),[])
