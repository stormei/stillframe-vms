"""Exercise motion detection, native recording and authenticated MP4 export on loopback."""
import argparse
import contextlib
import json
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from unittest.mock import patch
from urllib import parse, request

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"platform"))
import server
from motion import CameraMotion, decode, Difference
from store import Store


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        return sock.getsockname()[1]


def verify():
    if not all(shutil.which(tool) for tool in ("mediamtx","ffmpeg")):
        raise SystemExit("Install MediaMTX 1.21.4 and FFmpeg to run the loopback verification.")
    with tempfile.TemporaryDirectory(prefix="stillframe-motion-check-") as tmp, contextlib.ExitStack() as stack:
        root=Path(tmp)
        store=Store(root/"state")
        store.ensure_ram()
        if sys.platform=="darwin":
            stack.callback(subprocess.run,["hdiutil","detach",str(store.ram.parent)],check=True)
        else:
            stack.callback(shutil.rmtree,store.ram)
        stack.callback(store.release_ram)
        ident=store.save_camera(dict(host="192.168.1.2",port=554,channel="101",name="Synthetic pattern",
            username="fixture",password="fixture",mode="motion",motion=dict(pre=2,post=2,sensitivity=90)))
        store.configure_media()
        config=json.loads((store.root/"mediamtx.yml").read_text())
        ports={old:available_port() for old in (8554,8888,9996,9997)}
        for key,old in (("rtspAddress",8554),("hlsAddress",8888),("playbackAddress",9996),("apiAddress",9997)):
            config[key]=f"127.0.0.1:{ports[old]}"
        # Replace the fixture's physical input with a repeating synthetic source.
        cam=config["paths"][ident]
        cam.update(source="publisher",alwaysAvailable=True,alwaysAvailableFile=str(ROOT/"fixtures/motion-pattern.mp4"))
        cam.pop("rtspTransport")
        buffer=config["paths"]["buffer-"+ident]
        buffer["source"]=buffer["source"].replace(":8554/",":"+str(ports[8554])+"/")
        conf=root/"synthetic.yml"
        conf.write_text(json.dumps(config))
        proc=subprocess.Popen(["mediamtx",str(conf)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        def stop_media():
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
                proc.wait(timeout=10)
        stack.callback(stop_media)
        # Only test inputs and port mappings change. Use the real detector,
        # worker, application handlers, auth checks, playback server and exporter.
        fixture=dict(host="127.0.0.1",port=ports[8554],username="platform",password=store.media_key())
        def local_reader(worker):
            diff=Difference(worker.options)
            def receive(frame):
                worker.local=time.time()
                if diff.update(frame):worker.trigger("Local · fixture")
            while not worker.stop.is_set():
                decode(fixture,"/"+ident,worker.stop,receive)
                worker.stop.wait(.25)
        stack.enter_context(patch.object(CameraMotion,"local_reader",local_reader))
        stack.enter_context(patch.object(CameraMotion,"camera_reader",lambda w,r:None))
        original=server.media
        stack.enter_context(patch.object(server,"media",lambda s,p,path,r=None:original(s,ports[p],path,r)))
        http=server.make_server(store.root,port=0)
        thread=threading.Thread(target=http.serve_forever,daemon=True)
        thread.start()
        def stop_server():
            http.shutdown()
            http.server_close()
            thread.join()
        stack.callback(stop_server)
        client=request.build_opener(request.ProxyHandler({}),request.HTTPCookieProcessor())
        base=f"http://127.0.0.1:{http.server_port}/api/"
        def get(path,data=None):
            req=request.Request(base+path,None if data is None else json.dumps(data).encode(),{"Content-Type":"application/json"})
            with client.open(req,timeout=12) as response:return response.read()
        get("setup",dict(name="fixture",password="fixture-owner-login"))
        target="cameras/"+ident+"/"
        deadline=time.monotonic()+65
        spans=[]
        while time.monotonic()<deadline:
            if proc.poll() is not None:raise RuntimeError("Synthetic media service stopped.")
            spans=json.loads(get(target+"recordings"))
            state=json.loads(get(target+"status"))
            if state.get("lastMotion") and time.time()-state["lastMotion"]>4 and any(span["duration"]>=5 for span in spans):break
            time.sleep(.5)
        else:raise RuntimeError("No five-second motion clip reached the authenticated timeline.")
        span=next(s for s in spans if s["duration"]>=5)
        clip=get(target+"clip?"+parse.urlencode(dict(start=span["start"],duration=span["duration"])))
        frames=subprocess.run(["ffmpeg","-v","error","-i","pipe:0","-map","0:v:0","-pix_fmt","gray","-f","rawvideo","pipe:1"],
                              input=clip,capture_output=True,check=True).stdout
        phases=[max(frames[i:i+256])>140 for i in range(0,len(frames),256)]
        if not phases or phases[0] or not any(phases) or phases[-1]:
            raise RuntimeError("Export did not decode to quiet, moving and quiet frames.")
        print(f"Authenticated MP4 exported and decoded ({len(phases)} frames, {span['duration']:.2f} s).")


if __name__=="__main__":
    argparse.ArgumentParser(description=__doc__).parse_args()
    verify()
