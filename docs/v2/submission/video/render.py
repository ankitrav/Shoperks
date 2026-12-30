import cv2,numpy as np,subprocess,sys,json
from PIL import Image,ImageDraw,ImageFont
from scenes import *
FPS=30;W,H=1920,1080;VH=1003;PH=1536
durs=json.load(open(sys.argv[2])) if len(sys.argv)>2 else None
F='/usr/share/fonts/truetype/'
import glob
def font(b,s):
    c=[p for p in glob.glob(F+'**/*.ttf',recursive=True) if (('Inter-SemiBold' in p or 'LiberationSans-Bold.' in p or 'DejaVuSans-Bold.' in p) if b else ('Inter-Regular' in p or 'LiberationSans-Regular' in p or 'DejaVuSans.ttf' in p))]
    c.sort(key=lambda p:('Inter' not in p,'Liberation' not in p)); return ImageFont.truetype(c[0],s)
def strip(i,t,w):
    im=Image.new('RGB',(W,H-VH),(15,20,32));d=ImageDraw.Draw(im)
    d.text((36,38),f"{i}",font=font(1,32),fill=(94,214,160),anchor='lm');d.text((92,38),t,font=font(1,32),fill='white',anchor='lm')
    d.text((W-36,38),w,font=font(0,26),fill=(170,180,196),anchor='rm');return np.array(im)[:,:,::-1]
def card(a,b):
    im=Image.new('RGB',(W,H),(15,20,32));d=ImageDraw.Draw(im)
    d.text((W/2,480),a,font=font(1,84),fill='white',anchor='mm');d.text((W/2,590),b,font=font(0,36),fill=(170,180,196),anchor='mm');return np.array(im)[:,:,::-1]
cap=cv2.VideoCapture('raw.mov',cv2.CAP_FFMPEG)
cur=[-1.0,None]
def grab(t):
    # sequential by timestamp
    if cur[1] is None or t<cur[0]-.02 or t>cur[0]+4:
        cap.set(cv2.CAP_PROP_POS_MSEC,max(0,t-.5)*1000);cur[0]=-1
    while cur[0]<t-1/120:
        ok=cap.grab()
        if not ok:break
        cur[0]=cap.get(cv2.CAP_PROP_POS_MSEC)/1000;cur[1]=None
    if cur[1] is None or cur[1] is False:
        cur[1]=cap.retrieve()[1]
    f=cur[1]
    p=f[248:248+PH].copy()
    if 170.5<t<187:  # browser info bar pushed the page down by 112 px
        q=np.zeros_like(p);q[:PH-112]=p[112:];p=q
    if 211.6<t<219:  # postcode on the confirmation page
        for x0,x1 in((480,980),(1000,1500)):
            r=p[560:1130,x0:x1];p[560:1130,x0:x1]=cv2.resize(cv2.resize(r,(14,20),interpolation=cv2.INTER_AREA),(x1-x0,570),interpolation=cv2.INTER_LINEAR)
    return p
def fit(p,z=None,k=0):
    if z and k>0:
        k=k*k*(3-2*k);x,y,w=Z[z];h=w*PH/2940
        x,y,w,h=x*k,y*k,2940+(w-2940)*k,PH+(h-PH)*k
        M=np.array([[W/w,0,-x*W/w],[0,VH/h,-y*VH/h]],dtype=np.float32)
        if W/w<.75: p=p
        return cv2.warpAffine(p,M,(W,VH),flags=cv2.INTER_AREA if W/w<1 else cv2.INTER_CUBIC)
    return cv2.resize(p,(W,VH),interpolation=cv2.INTER_AREA)
enc=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','bgr24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-an','-c:v','libx264','-preset','medium','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',sys.argv[1]],stdin=subprocess.PIPE)
n=0;last=None;fade=0
def put(fr):
    global n,last,fade
    out=fr
    if fade>0 and prev is not None:
        a=fade/9;out=cv2.addWeighted(prev,a,fr,1-a,0);fade-=1
    enc.stdin.write(out.tobytes());n+=1;last=fr
prev=None
def cut():
    global prev,fade
    prev=last;fade=8 if last is not None else 0
def cardf(a,b,s):
    cut();c=card(a,b)
    for _ in range(int(s*FPS)):put(c)
cardf('Shoperks','App review walkthrough',3)
times=[]
for i,(t,w,vo,segs) in enumerate(SCENES,1):
    st=strip(i,t,w);t0=n/FPS
    target=durs[i-1] if durs else len(vo.split())/2.25+2.0
    clip=sum((s[2]-s[1])/s[3] for s in segs if s[0]=='c');nh=sum(s[1] for s in segs if s[0]=='h')
    rest=max(target-clip,nh*(2.5 if nh else 0));page=None;after=False
    for s in segs:
        if s[0]=='c':
            if not after or s[1]!=lastend: cut()
            m=max(1,round((s[2]-s[1])/s[3]*FPS))
            for k in range(m):
                page=grab(s[1]+k/FPS*s[3]);put(np.vstack([fit(page),st]))
            lastend=s[2];after=True
        elif s[0]=='s':
            cut();im=cv2.imread(s[1]);page=cv2.resize(im,(2940,PH),interpolation=cv2.INTER_CUBIC);after=False
        else:
            m=round(rest*s[1]/nh*FPS);base=np.vstack([fit(page),st])
            for k in range(m):
                if s[2]:
                    lead=12;e=min(1,max(0,(k-lead)/24),max(0,(m-1-k)/20))
                    put(np.vstack([fit(page,s[2],e),st]) if e>0 else base)
                else: put(base)
    times.append((i,t,round(t0,2),round(n/FPS,2),vo));print(i,t,round(t0,1),round(n/FPS,1),'clip',round(clip,1),'target',round(target,1),flush=True)
cardf('Thank you','www.shoperks.in',3)
enc.stdin.close();enc.wait();json.dump(times,open('times.json','w'));print('total',n/FPS)
