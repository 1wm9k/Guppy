"""Generate original two-voice dialogue and silence for local diarization QA."""
import argparse,array,json,subprocess,sys,tempfile,wave
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument("output",type=Path);args=parser.parse_args();out=args.output;out.mkdir(parents=True,exist_ok=True)
rate=16000
utterances=[('slt','The small boat is waiting beside the quiet river today.'),('rms','I can see the green lantern on the opposite bank tonight.'),('slt','We should follow the narrow path until the old wooden bridge.'),('rms','That sounds good. Let us return before the evening rain.')]
with tempfile.TemporaryDirectory() as tmp:
    parts=[]
    for i,(voice,text) in enumerate(utterances):
        file=Path(tmp)/f'{i}.wav';subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',f"flite=text='{text}':voice={voice}",'-ar',str(rate),'-ac','1','-c:a','pcm_s16le',str(file)],check=True)
        with wave.open(str(file),'rb') as f:
            assert f.getframerate()==rate and f.getnchannels()==1 and f.getsampwidth()==2
            samples=array.array('h');samples.frombytes(f.readframes(f.getnframes()))
        if sys.byteorder!='little':samples.byteswap()
        parts.append((voice,samples))
    # Use distinct voice presets, lead/tail silence, and alternating turns.
    mix=array.array('h',[0]*rate);manifest=[]
    for voice,samples in parts:
        start=len(mix);mix.extend(samples);manifest.append({'voice':voice,'start_sample':start,'end_sample':len(mix)});mix.extend([0]*int(rate*.8))
    def save(name,samples,rate,channels):
        values=array.array('h',samples)
        if sys.byteorder!='little':values.byteswap()
        with wave.open(str(out/name),'wb') as f:f.setnchannels(channels);f.setsampwidth(2);f.setframerate(rate);f.writeframes(values.tobytes())
    save('dialogue16.wav',mix,rate,1);save('silence.wav',[0]*rate*2,rate,1)
    (out/'turns.json').write_text(json.dumps({'sample_rate':rate,'turns':manifest},indent=2))
    subprocess.run(['ffmpeg','-v','error','-i',str(out/'dialogue16.wav'),'-ar','24000','-ac','2','-c:a','pcm_s16le',str(out/'dialogue-stereo24.wav')],check=True)
