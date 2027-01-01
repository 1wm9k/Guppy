"""Original synthetic speech + deterministic noise, no external recordings."""
import argparse, array, random, subprocess, sys, tempfile, wave
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument("output",type=Path);args=parser.parse_args();out=args.output;out.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    voice=Path(tmp)/"speech.wav"
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","flite=text='Hello there. A small boat is on the quiet river today.':voice=slt","-ar","24000","-ac","1","-c:a","pcm_s16le",str(voice)],check=True)
    with wave.open(str(voice),"rb") as f:
        assert f.getframerate()==24000 and f.getnchannels()==1 and f.getsampwidth()==2
        clean=array.array('h');clean.frombytes(f.readframes(f.getnframes()))
    if sys.byteorder!='little':clean.byteswap()
    clean=array.array('h',[0]*12000+[int(v*.75) for v in clean]+[0]*12000)
    rng=random.Random(571)
    mixed=array.array('h',[max(-32768,min(32767,v+rng.randint(-3500,3500))) for v in clean])
    def save(name,samples,rate,channels):
        samples=array.array('h',samples)
        if sys.byteorder!='little':samples.byteswap()
        with wave.open(str(out/name),"wb") as f:f.setnchannels(channels);f.setsampwidth(2);f.setframerate(rate);f.writeframes(samples.tobytes())
    save('clean24.wav',clean,24000,1);save('noisy24.wav',mixed,24000,1)
    # Stereo input retains channels and is passed unchanged to the engine.
    stereo=array.array('h')
    for value in mixed:stereo.extend([value,int(value*.85)])
    save('noisy-stereo24.wav',stereo,24000,2)
    save('silence48.wav',[0]*24000,48000,1)
