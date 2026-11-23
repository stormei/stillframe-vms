"""Generate original, labeled workshop footage for regression testing."""
from PIL import Image, ImageDraw, ImageFont
import random, subprocess, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
random.seed(24)
wall=Image.new("RGB",(960,540))
d=ImageDraw.Draw(wall)
for y in range(540):
    d.line((0,y,960,y),fill=(105+y//12,115+y//14,106+y//15))
for x in range(0,960,24):
    for y in range(0,355,24):
        d.ellipse((x,y,x+3,y+3),fill="#515d55")
d.rectangle((0,350,960,540),fill="#b59874")
for i in range(2300):
    x=random.randrange(960);y=random.randrange(352,540)
    d.line((x,y,x+random.randrange(3,48),y),fill=random.choice(["#ac8f6b","#bd9f7a","#bfa483"]))
for x in (0,290,740): d.line((x,350,x-80,540),fill="#927758",width=2)
# Tool rack and wrenches
d.rounded_rectangle((96,65,382,85),5,fill="#494f49")
for i in range(6):
    x=119+i*46; h=126+i*15
    d.rounded_rectangle((x,59,x+10,h),5,fill="#b1b5a9")
    d.ellipse((x-5,49,x+16,68),fill="#bfc3b8")
    d.rectangle((x+1,48,x+9,57),fill="#67726a")
    d.ellipse((x+2,h-10,x+8,h-4),fill="#647069")
# Storage drawers
for i in range(3):
    for j in range(4):
        x=638+j*57;y=96+i*37
        d.rectangle((x,y,x+54,y+34),fill="#3e4d48",outline="#79857a",width=2)
        d.rectangle((x+14,y+12,x+41,y+21),fill="#cbccb6")
def case(d):
    d.ellipse((340,411,635,451),fill="#927d61")
    d.rounded_rectangle((356,306,604,429),14,fill="#274860",outline="#233747",width=4)
    d.rounded_rectangle((358,306,602,391),13,fill="#527888",outline="#345463",width=4)
    for x in range(376,592,21): d.rounded_rectangle((x,321,x+7,379),3,fill="#628391")
    d.rounded_rectangle((444,399,519,417),5,outline="#172c34",width=5)
    for x in (384,568):d.rectangle((x,383,x+17,403),fill="#b5b8a7",outline="#474f4b",width=2)
f=Path(sys.argv[1]);out=root/'web/static/workbench.webm'
p=subprocess.Popen([str(f),'-hide_banner','-loglevel','error','-y','-f','image2pipe','-c:v','mjpeg','-framerate','5','-i','pipe:0','-c:v','libvpx-vp9','-b:v','450k',str(out)],stdin=subprocess.PIPE)
for n in range(150):
    im=wall.copy();d=ImageDraw.Draw(im)
    if 50<=n<100: case(d)
    if 18<=n<24 or 80<=n<85:
        x=(n%10)*84
        d.rounded_rectangle((x,165,x+160,540),50,fill="#575d51")
    im.save(p.stdin,format="JPEG",quality=85)
p.stdin.close();sys.exit(p.wait())
