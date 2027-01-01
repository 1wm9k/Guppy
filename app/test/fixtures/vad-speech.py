"""Create original non-musical synthetic speech and silence on a local QA machine.

Uses a caller-supplied FFmpeg supporting its built-in Flite voice filter;
no downloaded recordings, model weights, or new external dependencies.
Usage: vad-speech.py <ffmpeg> <output folder>
"""
import subprocess, sys, wave
from pathlib import Path
ffmpeg=sys.argv[1];out=Path(sys.argv[2]);out.mkdir(parents=True,exist_ok=True)
rate=16000
subprocess.run([ffmpeg,'-hide_banner','-loglevel','error','-f','lavfi','-i',"flite=text='Hello there. A small boat is on the quiet river today.':voice=slt",'-ac','1','-ar',str(rate),'-c:a','pcm_s16le','-y',str(out/'speech.wav')],check=True)
with wave.open(str(out/'speech.wav')) as spoken:
    assert spoken.getframerate()==rate and spoken.getnchannels()==1 and spoken.getsampwidth()==2
    pcm=spoken.readframes(spoken.getnframes())
    assert len(pcm)>rate*2 and any(pcm)
for name,data in [('mixed.wav',bytes(rate*2*2)+pcm+bytes(rate*2*2)+pcm+bytes(rate*2*2)),('silence.wav',bytes(rate*2*3)),('short.wav',pcm[:3200])]:
    with wave.open(str(out/name),'wb') as f:f.setnchannels(1);f.setsampwidth(2);f.setframerate(rate);f.writeframes(data)
    print(name,len(data)/2/rate)
subprocess.run([ffmpeg,'-hide_banner','-loglevel','error','-i',str(out/'mixed.wav'),'-ac','2','-ar','24000','-c:a','pcm_s16le','-y',str(out/'mixed-stereo24.wav')],check=True)
