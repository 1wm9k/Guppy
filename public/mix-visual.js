// Display-only decorations for a validated montage timeline. The native
// joined WAV's frame offsets, not take metadata or the player's clock, define
// speech and pause geometry. The generic wave renderer still paints progress.
function drawMixTimeline(ctx,canvas,width,height,timeline,frame,layer){
  if(!timeline||!Number.isSafeInteger(timeline.frames)||timeline.frames<=0||
      !Array.isArray(timeline.segments)||width<=0||height<=0)return;
  const frameX=offset=>offset/timeline.frames*width,style=getComputedStyle(canvas);
  ctx.save();
  if(layer==="background"){
    for(const {end,gapEnd} of timeline.segments){
      if(gapEnd<=end)continue;
      ctx.fillStyle=style.getPropertyValue(frame>=end&&frame<gapEnd?"--mix-gap-active":"--mix-gap").trim();
      ctx.fillRect(frameX(end),1,frameX(gapEnd)-frameX(end),Math.max(0,height-2));
    }
  }else if(layer==="foreground"){
    // Adjacent zero-gap segments share one divider. Every real nonzero pause
    // has two edges, even when the viewport is too narrow to show its width.
    const cuts=new Set(),adjacent=new Set();
    for(const {start,end,gapEnd} of timeline.segments){
      for(const offset of [start,end,gapEnd])if(offset>0&&offset<timeline.frames)cuts.add(offset);
      if(end===gapEnd&&end<timeline.frames)adjacent.add(end);
    }
    const ordered=[...cuts].sort((a,b)=>a-b);
    // A one-pixel divider alone can merge visually into an otherwise
    // continuous waveform. At an actual zero-gap boundary, leave a tiny
    // transparent notch, bounded by the neighbouring intervals so densely
    // packed dialogue on a narrow screen isn't obscured.
    for(const [i,offset] of ordered.entries())if(adjacent.has(offset)){
      const x=frameX(offset),room=Math.min(x-frameX(ordered[i-1]??0),frameX(ordered[i+1]??timeline.frames)-x);
      const notch=Math.min(4,room*.4);
      if(notch>=2)ctx.clearRect(x-notch/2,0,notch,height);
    }
    ctx.strokeStyle=style.getPropertyValue("--mix-boundary").trim();
    ctx.lineWidth=1;
    ctx.beginPath();
    for(const offset of ordered){
      const x=Math.round(frameX(offset)*2)/2;
      ctx.moveTo(x,2);ctx.lineTo(x,Math.max(2,height-2));
    }
    ctx.stroke();
  }
  ctx.restore();
}

// The accessible global seek value can identify the exact line or following
// pause using the same frame interval as the visual decorations.
function mixTimelineLabel(timeline,frame){
  if(!timeline?.segments?.length||!Number.isFinite(frame))return "";
  if(frame>=timeline.frames)return tr("Конец диалога","End of dialogue");
  const part=timeline.segments.find(({start,gapEnd})=>frame>=start&&frame<gapEnd);
  if(!part)return "";
  return frame<part.end?tr("Реплика ","Line ")+part.rowNumber:tr("Пауза после реплики ","Pause after line ")+part.rowNumber;
}
