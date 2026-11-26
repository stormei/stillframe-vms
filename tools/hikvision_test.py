"""Read-only LAN smoke test for the Stillframe Hikvision integration."""
import datetime
import getpass
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
CAMERA = "192.168.1.64"
CHANNEL = "101"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def reserve_ports(count):
    sockets = []
    try:
        for _ in range(count):
            listener = socket.socket()
            sockets.append(listener)
            listener.bind(("127.0.0.1", 0))
        return [s.getsockname()[1] for s in sockets]
    finally:
        for listener in sockets:
            listener.close()


def require_tools():
    missing = [cmd for cmd in ("mediamtx", "ffmpeg", "ffprobe") if not shutil.which(cmd)]
    if not missing:
        return
    brew = shutil.which("brew")
    if not brew:
        raise RuntimeError("Install Homebrew or provide MediaMTX, FFmpeg and ffprobe on PATH.")
    packages = ["mediamtx"] if "mediamtx" in missing else []
    if any(x in missing for x in ("ffmpeg", "ffprobe")):
        packages.append("ffmpeg")
    subprocess.run([brew, "install", *packages], check=True)


def media_config(username, password, path, ports, channel):
    hls, playback = ports
    credentials = ":".join(urllib.parse.quote(s, safe="") for s in (username, password))
    return {
        "logLevel": "warn", "rtsp": False, "rtmp": False, "srt": False, "webrtc": False, "moq": False,
        "hls": True, "hlsAddress": f"127.0.0.1:{hls}", "hlsVariant": "fmp4",
        "hlsAlwaysRemux": True, "hlsAllowOrigins": [f"http://127.0.0.1:{hls}"],
        "playback": True, "playbackAddress": f"127.0.0.1:{playback}", "playbackAllowOrigins": [],
        "paths": {"hikvision": {
            "source": f"rtsp://{credentials}@{CAMERA}:554/Streaming/Channels/{channel}",
            "rtspTransport": "tcp", "record": True, "recordFormat": "fmp4",
            "recordPath": str(path / "%path" / "%Y-%m-%d_%H-%M-%S-%f%z"), "recordSegmentDuration": "5s",
            "recordDeleteAfter": "5m"
        }}
    }


def recorded_span(port, media):
    endpoint = f"http://127.0.0.1:{port}/list?path=hikvision"
    deadline = time.monotonic() + 75
    while time.monotonic() < deadline:
        if media.poll() is not None:
            raise RuntimeError("MediaMTX stopped before a recording was available. Check the installed version and free space.")
        try:
            with OPENER.open(endpoint, timeout=3) as response:
                spans = json.load(response)
            for span in spans:
                if float(span["duration"]) >= 5:
                    return span
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(1)
    raise RuntimeError("No five-second recording appeared. Check camera login, RTSP permission, channel and codec.")


def verify_decode(source, timeout=30):
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(source),
               "-map", "0:v:0", "-frames:v", "2", "-an", "-f", "framemd5", "pipe:1"]
    result = subprocess.run(command, capture_output=True, timeout=timeout)
    frames = [line for line in result.stdout.splitlines() if line and not line.startswith(b"#")]
    if result.returncode or len(frames) < 2:
        raise RuntimeError("Video decoder did not produce two frames.")


def build_view(directory, live):
    src = ROOT / "web/src"
    view = (src / "view.html").read_text()
    view = view.replace('<nav id="workspaceNav" aria-label="Workspace">', '<nav id="workspaceNav" aria-label="Workspace"><a class="liveLink" target="_blank" rel="noopener" href="'+live+'">Live camera ↗</a>')
    style = (ROOT / "web/static/platform/inter.css").read_text() + (src / "style.css").read_text() + (ROOT / "web/static/platform/theme.css").read_text() + ".liveLink{align-self:center;color:white;text-decoration:none}"
    controller = (src / "review.js").read_text()
    source = {"name": "Hikvision · test capture", "url": "./capture.mp4", "demo": False}
    page = ('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stillframe · Hikvision</title>'
            + '<script>'+(ROOT/'web/static/platform/suite-ui.js').read_text()+'</script><style>'+style+'</style><body>'+view+'<script type="module">'+controller
            +'\nmountReview(null,'+json.dumps(source)+');</script></body></html>')
    (directory / "index.html").write_text(page)


def run(report):
    with socket.create_connection((CAMERA, 554), timeout=4):
        pass
    report["rtsp_tcp"] = "passed"
    require_tools()
    username = input("Camera user [admin]: ").strip() or "admin"
    channel = input("Channel [101 main, 102 sub; default 101]: ").strip() or CHANNEL
    if channel not in {"101", "102"}:
        raise RuntimeError("Select channel 101 or 102.")
    password = getpass.getpass("Camera password (hidden): ")
    with tempfile.TemporaryDirectory(prefix="stillframe-camera-") as temporary:
        private = Path(temporary)
        public = private / "viewer"
        public.mkdir()
        ports = reserve_ports(2)
        config = private / "mediamtx.yml"
        config.write_text(json.dumps(media_config(username, password, private / "segments", ports, channel)))
        config.chmod(0o600)
        report["channel"] = channel
        live = f"http://127.0.0.1:{ports[0]}/hikvision/"
        media = subprocess.Popen(["mediamtx", str(config)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            print("Waiting for actual camera footage (up to 75 seconds)…", flush=True)
            span = recorded_span(ports[1], media)
            report["recorded_seconds"] = span["duration"]
            query = urllib.parse.urlencode(dict(path="hikvision", start=span["start"], duration=min(10,span["duration"]), format="mp4"))
            capture = public / "capture.mp4"
            with OPENER.open(f"http://127.0.0.1:{ports[1]}/get?{query}", timeout=30) as response, capture.open("wb") as stream:
                shutil.copyfileobj(response, stream)
            verify_decode(capture)
            report["recorded_playback"] = "passed"
            metadata = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,width,height", "-of", "json", str(capture)], timeout=10)
            report["video"] = json.loads(metadata)["streams"][0]
            try:
                verify_decode(live+"index.m3u8")
                report["live_hls"] = "passed"
            except (RuntimeError, subprocess.TimeoutExpired):
                report["live_hls"] = "failed to decode"
            build_view(public, live)
            with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(public))) as server:
                url = f"http://127.0.0.1:{server.server_port}/"
                print(json.dumps(report, indent=2))
                print("Review captured footage:", url, "\nUse Live camera to inspect ongoing video. Ctrl+C ends the test.", flush=True)
                webbrowser.open(url)
                server.serve_forever()
        finally:
            media.terminate()
            try:
                media.wait(timeout=5)
            except subprocess.TimeoutExpired:
                media.kill()
                media.wait()


if __name__ == "__main__":
    report = {"camera": CAMERA, "started": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "rtsp_tcp": "untested", "live_hls": "untested", "recorded_playback": "untested"}
    try:
        run(report)
    except KeyboardInterrupt:
        print("Test stopped.")
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError) as error:
        report["error"] = str(error)
        print("Test incomplete:", error)
    finally:
        dest = ROOT / "hikvision-test-result.json"
        dest.write_text(json.dumps(report, indent=2)+"\n")
        print("Test report:", dest)
    raise SystemExit(0 if report["live_hls"] == report["recorded_playback"] == "passed" else 1)
