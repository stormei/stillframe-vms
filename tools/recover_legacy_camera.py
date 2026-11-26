"""Recover one saved camera from an earlier Stillframe recorder database."""
import argparse
from pathlib import Path
import re
import sqlite3
from contextlib import closing


def recover(source, target, name, apply=False):
    if source.resolve() == target.resolve():
        raise ValueError("Choose two different recorder databases.")
    endpoint = ("host", "port", "channel", "stream_path")
    fields = ("id", "name", *endpoint, "username", "password", "record", "days")
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as old:
        old.row_factory = sqlite3.Row
        rows = old.execute("SELECT * FROM cameras WHERE name=?", (name,)).fetchall()
        if len(rows) != 1:
            raise ValueError("Expected exactly one saved camera with that name.")
        camera = dict(rows[0])
    camera.setdefault("stream_path", "")
    if camera.get("mode") not in (None, "continuous", "off") or not re.fullmatch("[a-f0-9]{16}", camera["id"]):
        raise ValueError("This recovery supports legacy Off and Continuous cameras with stable IDs.")
    camera.setdefault("mode", "continuous" if camera["record"] else "off")
    camera.setdefault("motion", "{}")
    mode = "rw" if apply else "ro"
    with closing(sqlite3.connect(target.resolve().as_uri() + "?mode=" + mode, uri=True)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN IMMEDIATE" if apply else "BEGIN")
        current = db.execute("SELECT id,host,port,channel,stream_path FROM cameras").fetchall()
        for row in current:
            same_endpoint = all(row[k] == camera[k] for k in endpoint)
            if same_endpoint:
                return "Camera stream already exists in the destination. Kept the current record."
            if row["id"] == camera["id"]:
                raise ValueError("Camera ID already belongs to a different stream.")
        if len(current) >= 10:
            raise ValueError("The destination already has ten cameras.")
        if not apply:
            return f"Ready to restore {name} with its original ID and {camera['mode']} recording."
        cols = (*fields, "mode", "motion")
        db.execute(f"INSERT INTO cameras ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})",
                   [camera[k] for k in cols])
        return f"Restored {name}. Restart Stillframe to load the saved media configuration."


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("name")
    parser.add_argument("--apply", action="store_true", help="Insert the missing camera. Default is read-only.")
    args = parser.parse_args()
    try:
        print(recover(args.source, args.target, args.name, args.apply))
    except (ValueError, sqlite3.Error) as exc:
        parser.exit(1, f"Camera recovery failed: {exc}\n")
