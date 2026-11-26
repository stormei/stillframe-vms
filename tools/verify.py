"""Validate the TypeScript ranker against decoded workshop pixels.
Usage: python3 tools/verify.py DIRECTORY_WITH_150_FFMPEG_PNGS
Requires Pillow and Node 22.18 or newer. Decode: ffmpeg -i web/static/workbench.webm /tmp/frames/%03d.png
"""
import json, subprocess, sys
from pathlib import Path
from PIL import Image, ImageChops, ImageStat
frames=Path(sys.argv[1])
root=Path(__file__).resolve().parents[1]
def sample(t, rect, brightness=False):
    with Image.open(frames/f'{int(t*5)+1:03d}.png') as im:
        crop=im.convert('RGB').crop(rect).resize((32,24))
        return crop.point(lambda p: min(255,int(p*1.1))) if brightness and t>=7 else crop
def verify(label, ref, rect, expected, brightness=False):
    target=sample(ref,rect,brightness)
    values=[]
    for n in range(int(ref*2)+1):
        t=n/2
        mean=ImageStat.Stat(ImageChops.difference(target,sample(t,rect,brightness))).mean
        values.append(dict(t=t,d=sum(mean)/3))
    program="import {rankChanges} from './web/angular/recorder/rank-changes.ts';import fs from 'node:fs';console.log(JSON.stringify(rankChanges(JSON.parse(fs.readFileSync(0,'utf8')),.5)))"
    out=subprocess.check_output(['node','--input-type=module','-e',program],cwd=root,input=json.dumps(values).encode())
    times=[hit['t'] for hit in json.loads(out)]
    assert times==expected,(label,times,expected)
    print(label,times)
rect=(346,297,615,437)
verify('Arrival',15,rect,[10])
verify('Removal',25,rect,[20])
verify('Brief obstruction only',8,rect,[])
verify('Unchanged wall',25,(10,10,90,110),[])
verify('Arrival with 10% brightness shift',15,rect,[10],True)
