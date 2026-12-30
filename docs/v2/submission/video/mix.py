import json,subprocess
s=json.load(open('sched.json'));T=184.567
f="[0:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,highpass=f=75,acompressor=threshold=-22dB:ratio=2.5:attack=8:release=160:makeup=2,asplit=%d%s;"%(len(s),''.join(f"[s{i}]" for i in range(len(s))))
for i,(a,b,t,_) in enumerate(s):
    a=max(0,a-.08);b=b+.14;d=int(max(0,t-.08)*1000)
    f+=f"[s{i}]atrim={a}:{b},asetpts=PTS-STARTPTS,afade=t=in:d=0.05,afade=t=out:st={b-a-.08:.3f}:d=0.08,adelay={d}[c{i}];"
f+=''.join(f"[c{i}]" for i in range(len(s)))+f"amix=inputs={len(s)}:normalize=0:duration=longest,apad,atrim=0:{T}[m]"
subprocess.run(['ffmpeg','-v','error','-y','-i','vo.m4a','-filter_complex',f,'-map','[m]','mix.wav'],check=True)
