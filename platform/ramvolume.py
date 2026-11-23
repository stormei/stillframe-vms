"""Allocate volatile MediaMTX storage only when a motion camera needs it."""
import hashlib
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys


def command(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=45)


def swap_safe(path):
    if sys.platform != "linux":
        return True
    if len(Path("/proc/swaps").read_text().splitlines())<=1:
        return True
    device=path.stat().st_dev
    number=f"{os.major(device)}:{os.minor(device)}"
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        before,after=line.split(" - ",1)
        if before.split()[2]==number and "noswap" in after.split()[2].split(","):
            return True
    return False


def ram_volume(store, create=True):
    if sys.platform == "linux":
        path = Path(os.environ.get("STILLFRAME_RAM", "/dev/shm")).resolve()
        if command("stat", "-f", "-c", "%T", str(path)).strip() != b"tmpfs":
            raise OSError("Motion storage requires tmpfs")
        if not swap_safe(path):
            raise OSError("Motion storage requires a noswap tmpfs while swap is active")
    elif sys.platform == "darwin":
        # The volume name is private to this recorder; verify its backing device
        # before using an existing mount. Never format an existing device.
        label = "SF-" + hashlib.sha256(str(store.root).encode()).hexdigest()[:12]
        path = Path("/Volumes") / label
        if not path.exists():
            if not create:return None
            raw = command("hdiutil", "attach", "-nobrowse", "-nomount", "ram://1048576").decode().strip()
            if not re.fullmatch(r"/dev/disk[0-9]+", raw):
                raise OSError("RAM device unavailable")
            try:
                command("diskutil", "eraseVolume", "HFS+", label, raw)
            except Exception:
                command("hdiutil", "detach", raw)
                raise
        info = plistlib.loads(command("diskutil", "info", "-plist", str(path)))
        images = plistlib.loads(command("hdiutil", "info", "-plist"))["images"]
        if info.get("MountPoint") != str(path) or not any(
            str(image.get("image-path", "")).startswith("ram://")
            and any(e.get("dev-entry") == info.get("DeviceNode") for e in image["system-entities"])
            for image in images
        ):
            raise OSError("Motion volume is not RAM-backed")
    else:
        raise OSError("Motion volume unavailable on this platform")
    parent = path
    path = parent / ("stillframe-" + hashlib.sha256(store.media_key().encode()).hexdigest()[:20])
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    elif not path.exists():
        return None
    info=path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid()
            or info.st_dev != parent.stat().st_dev):
        raise OSError("Invalid motion staging directory")
    return path
