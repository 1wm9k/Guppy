// Volatile microphone capture only. This node never sends audio to speakers,
// the model or the network. The main thread builds a PCM16 WAV after stop.
class GuppyMicCapture extends AudioWorkletProcessor {
  constructor(options){
    super();this.limit=options.processorOptions.maxFrames;this.frames=0;this.used=0;this.finished=false;
    if(!Number.isSafeInteger(this.limit)||this.limit<=0||this.limit>(25*1024*1024-44)/2)throw Error("Invalid microphone frame limit");
    this.allocate();this.port.onmessage=e=>{if(e.data==="stop")this.finish("stop");};
  }
  allocate(){this.buffer=new ArrayBuffer(8192);this.view=new DataView(this.buffer);}
  flush(){if(!this.used)return;const data=this.used===4096?this.buffer:this.buffer.slice(0,this.used*2);this.port.postMessage({type:"pcm",data},[data]);this.used=0;this.allocate();}
  finish(reason){if(this.finished)return;this.finished=true;this.flush();this.port.postMessage({type:"done",frames:this.frames,reason});}
  process(inputs,outputs){
    for(const channel of outputs[0]||[])channel.fill(0);
    if(this.finished)return false;
    const channels=inputs[0];if(!channels?.length)return true;
    const n=channels[0].length;
    for(let i=0;i<n&&this.frames<this.limit;i++){
      let x=0;for(const c of channels){if(!Number.isFinite(c[i])){this.finished=true;this.port.postMessage({type:"error"});return false;}x+=c[i];}
      x=Math.max(-1,Math.min(1,x/channels.length));
      this.view.setInt16(this.used*2,Math.round(x<0?x*32768:x*32767),true);this.used++;this.frames++;
      if(this.used===4096)this.flush();
    }
    if(this.frames===this.limit){this.finish("limit");return false;}
    return true;
  }
}
registerProcessor("guppy-mic-capture",GuppyMicCapture);
