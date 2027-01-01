"""Original synthetic single-voice clips: two utterances in one preset and
one utterance in a different preset. No real people or external recordings."""
import argparse,subprocess,wave
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument("output",type=Path);args=parser.parse_args();out=args.output;out.mkdir(parents=True,exist_ok=True)
for name,voice,text,rate,channels in [('a-slt.wav','slt','The small boat is waiting beside the quiet river today.',16000,1),('b-slt.wav','slt','We should follow the narrow path until the old wooden bridge.',24000,2),('c-rms.wav','rms','The small boat is waiting beside the quiet river today.',16000,1)]:
    p=out/name;subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i',f"flite=text='{text}':voice={voice}",'-ar',str(rate),'-ac',str(channels),'-c:a','pcm_s16le',str(p)],check=True)
    with wave.open(str(p),'rb') as f:assert f.getsampwidth()==2 and f.getframerate()==rate and f.getnchannels()==channels
