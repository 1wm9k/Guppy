import { setTimeout as delay } from "node:timers/promises";
import {recordingId} from "./asr-source.mjs";
import {GenerationStopped,throwIfGenerationStopped,GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {TASK_SSE_PENDING_LIMIT,TASK_SSE_LIVE_LIMIT,TASK_SSE_FRAME_OVERHEAD,taskSseFrame,writeTaskSse,detachTaskSse} from "./tts/live-stream.mjs";
export function generationQueue(store, models, render, lock, {replayLimit = 8 * 1024 * 1024,pendingLimit = TASK_SSE_PENDING_LIMIT,liveLimit = TASK_SSE_LIVE_LIMIT,recovery=null} = {}) {
  const jobs = new Map(),
    listeners = new Set(), taskSseOutputs = new Set();
  // One bounded, ephemeral prefix for the current validated task-SSE take.
  // Late live listeners can hear from the beginning, not a missing prefix;
  // when the prefix exceeds the cap they get only the completed WAV instead.
  // Existing raw-stream models retain their previous behavior.
  let running = false, liveTake, activeAttempt;
  const stoppedPart=j=>({error:"Stopped",code:"JOB_STOPPED",jobId:j.id});
  const terminalPart=j=>j.state==="stopped"?stoppedPart(j):{error:j.error||"Stopped"};
  const stopReply=j=>({id:j.id,state:j.state==="running"&&j.stop?"stopping":j.state,mode:j.stopMode||(j.stop?"after":null),completed:j.results.length,total:j.total});
  const notifyTerminal=j=>{for(const listener of listeners)if(listener.id===j.id)listener.send(terminalPart(j));};
  const sameJob=(a,b)=>JSON.stringify(a)===JSON.stringify(b),jobConflict=()=>Object.assign(Error("Job changed; refresh the queue"),{status:409});
  function requireCurrentJob(j){if(recovery&&!sameJob(store.readJob(j.id),j))throw jobConflict();}
  function saveStop(j,next){store.transaction(()=>{requireCurrentJob(j);store.saveJob(next,true);});Object.assign(j,next);}
  const completeReceiptError="Completed generation receipt could not be confirmed";
  function finishComplete(j){
    // Legacy persisted running+all receipts can occur if Guppy exited
    // between final take registration and the old terminal state write.
    // Finalize metadata only, without selecting/loading any model or replay.
    let next;store.transaction(()=>{
      requireCurrentJob(j);
      if(recovery&&(!j.nativeInFlight&&store.jobHasCompleteReceipts(j)))next={...j,state:"done"};
      else if(recovery)next={...j,state:"error",error:completeReceiptError};
      else next={...j,state:"done"};
      store.saveJob(next,true);
    });Object.assign(j,next);notifyTerminal(j);
  }
  function finishStopped(j){if(j.results.length===j.total)return finishComplete(j);saveStop(j,{...j,state:"stopped"});notifyTerminal(j);}
  function publish(j, index, data) {
    const taskSse=liveTake?.id === j.id && liveTake.index === index;
    const frame=taskSse?taskSseFrame(data):null;
    if (taskSse && !liveTake.overflow && typeof data.pcm === "string") {
      const bytes=frame.bytes+TASK_SSE_FRAME_OVERHEAD;
      if (liveTake.bytes + bytes > replayLimit) {
        liveTake.overflow = true;
        liveTake.parts.length = 0;
      } else {
        liveTake.parts.push(data);
        liveTake.bytes += bytes;
      }
    }
    for (const listener of listeners)
      if (listener.id === j.id && listener.index === index) listener.send(data,frame);
  }
  function subscribe({ id, index, live }, res, json) {
    // A reconnect may happen after a process restart or local map pruning.
    // Read exact persisted receipts/outcomes only; never restore/infer here.
    const local=jobs.get(id),persisted=recovery?store.readJob(id):null,j=persisted||local;
    if (!j || !Number.isInteger(index) || index < 0 || index >= j.total)
      throw Error("Unknown job");
    const result = j.results[index];
    if (result){const take=store.read("takes",result.id);if(take.id!==result.id)throw Error("Invalid take receipt");return json({...take,cursor:result.cursor});}
    const terminal=persisted&&["error","stopped","done"].includes(persisted.state)?persisted:j;
    if (terminal.error || terminal.state === "stopped"||terminal.state==="done")
      return json(terminal.state==="done"?{error:"Missing take receipt"}:terminalPart(terminal),409);
    if(!local)throw jobConflict();
    const replay = liveTake?.id === id && liveTake.index === index ? liveTake : null;
    const taskSse=!!replay||models.streamingTransport?.()==="task_sse";
    // A fifth task-SSE observer waits for ordinary final JSON. Track live
    // responses through close, including any terminal bytes still draining.
    const stream = live && !recovery?.blocked() && models.streaming() && !(j.stop&&j.stopMode==="now") && !replay?.overflow && (!taskSse||taskSseOutputs.size<liveLimit);
    const bounded=stream&&taskSse;
    const detach=()=>{listeners.delete(listener);detachTaskSse(res);};
    const listener = {
      id,
      index,
      send(part,frame) {
        if (res.destroyed) {listeners.delete(listener);return false;}
        // If a waiting caller subscribed under a stale raw model selection,
        // never let it bypass the cap when the actual take is task-SSE.
        if(frame&&stream&&!bounded){detach();return false;}
        if (bounded) {
          if(!writeTaskSse(res,frame||taskSseFrame(part),pendingLimit)){detach();return false;}
        } else if (stream) res.write(JSON.stringify(part) + "\n");
        if (part.error || part.take) {
          listeners.delete(listener);
          if (stream) {
            if(bounded)try{res.end();}catch{detach();}
            else res.end();
          } else if(taskSse)try{json(part.take || part, part.error ? 400 : 200);}catch{detach();}
          else json(part.take || part, part.error ? 400 : 200);
        }
        return true;
      },
    };
    // Register the close handler before replay. No await occurs here, so a
    // native callback cannot interleave or duplicate a cached event.
    listeners.add(listener);
    const close=()=>{listeners.delete(listener);if(bounded)taskSseOutputs.delete(res);};
    res.on("close",close);
    if(bounded){
      if(res.destroyed){close();return;}
      taskSseOutputs.add(res);
      res.on("error",detach);
    }
    try {
      if(stream)res.writeHead(200,{"content-type":"application/x-ndjson","cache-control":"no-store"});
      if(bounded)res.flushHeaders?.();
      if(stream&&replay)for(const part of replay.parts)if(!listener.send(part))break;
    }catch(e){if(bounded){detach();return;}listeners.delete(listener);throw e;}
  }
  const active = () =>
    [...jobs.values()].filter((j) => ["waiting", "running"].includes(j.state));
  function submit({ id, workspace, body, tracks, copies, first, retry, dest, interruptible, readyOnly, readyReceipt }) {
    if(recovery?.blocked())throw Object.assign(Error(GENERATION_STOP_UNCONFIRMED),{status:409});
    if (
      !recordingId(id) ||
      jobs.has(id) ||
      (interruptible!==undefined&&typeof interruptible!=="boolean") ||
      (readyOnly!==undefined&&typeof readyOnly!=="boolean") ||
      (readyOnly===true?(!recordingId(readyReceipt)||dest!=="preview"||!!retry||tracks!==undefined||typeof body?.description!=="string"||!body.description.trim()||body.lines?.length!==1):readyReceipt!==undefined) ||
      !["preview", "result"].includes(dest) ||
      !Number.isInteger(copies) ||
      copies < 1 ||
      copies > 8 ||
      !Array.isArray(body.lines) ||
      !body.lines.length ||
      body.lines.length > 80
    )
      throw Error("Invalid job");
    const p = store.getProject(workspace);
    if (
      !p ||
      (tracks &&
        (!Array.isArray(tracks) ||
          tracks.length !== body.lines.length ||
          tracks.some((t) => !p.lines.some((l) => l.uid === t))))
    )
      throw Error("Save workspace before generating");
    if(readyOnly===true)models.requireDesignPreviewReady(body.modelKey,readyReceipt);
    const previous = p[dest + "List"];
    const ids = retry
      ? previous?.includes(retry)
        ? [...previous]
        : [retry]
      : [];
    const j = {
      id,
      workspace,
      workspaceName: p.name,
      positions: tracks?.map(
        (id) => p.lines.findIndex((l) => l.uid === id) + 1,
      ),
      body,
      tracks,
      copies,
      first,
      dest,
      ids,
      total: retry ? 1 : copies * (tracks?.length || 1),
      results: [],
      state: "waiting",
      ...(recovery?{generationProtocol:1}:{}),
      ...(interruptible===true?{interruptible:true}:{}),
      ...(readyOnly===true?{readyOnly:true,readyReceipt}:{}),
    };
    if(recovery)store.transaction(()=>{if(store.readJob(id))throw jobConflict();store.saveJob(j,true);});else store.saveJob(j);
    jobs.set(id, j);
    setImmediate(start);
    return { id };
  }
  function start() {
    drain().catch((e) => console.error("Generation queue", e));
  }
  async function drain() {
    if (running||recovery?.blocked()) return;
    running = true;
    try {
      for (const j of jobs.values()) {
        if(recovery?.blocked())break;
        if (!["waiting", "running"].includes(j.state)) continue;
        // Completion is proven by registered receipts, not current model
        // availability. No new native call for a fully completed old row.
        if(j.results.length===j.total){try{finishComplete(j);}catch(e){j.state="error";j.error=e.message;notifyTerminal(j);}continue;}
        // Persisted stop (including restart) never enters loading/inference.
        if(j.stop){try{finishStopped(j);}catch(e){j.state="error";j.error=e.message;notifyTerminal(j);}continue;}
        while(lock.busy&&["waiting","running"].includes(j.state)&&!j.stop&&!recovery?.blocked())await delay(200);
        if(recovery?.blocked())break;
        if(!["waiting","running"].includes(j.state))continue;
        if(j.stop){try{finishStopped(j);}catch(e){j.state="error";j.error=e.message;notifyTerminal(j);}continue;}
        lock.busy = true;
        let lease,unconfirmed=false,paused=false,claimed=false;
        try {
          // Acquire before leaving this process's synchronous claim. Hold
          // the lease across preparation and all takes of this job, so a
          // second Guppy instance cannot duplicate a restored queued row or
          // overlap between completed takes. A crash while preparing is
          // conservatively unconfirmed; never infer idle from process death.
          if(recovery){let acquired,next;store.transaction(()=>{requireCurrentJob(j);acquired=recovery.acquire(j.id);next={...j,state:"running",nativeInFlight:acquired.id,generationProtocol:1};store.saveJob(next,true);});lease=acquired;Object.assign(j,next);}else{j.state="running";store.saveJob(j);}
          claimed=true;
          // Ready-only design jobs never auto-load or wait for a different
          // load epoch. Legacy jobs keep their established preparation path.
          if(j.readyOnly===true&&!j.stop)models.requireDesignPreviewReady(j.body.modelKey,j.readyReceipt);
          const state = await models.status();
          if(j.readyOnly===true){
            if(!j.stop)models.requireDesignPreviewReady(j.body.modelKey,j.readyReceipt);
          }else{
            if (j.body.modelKey && state.active !== j.body.modelKey)
              throw Error("Model changed");
            if (!j.stop && state.phase === "idle" && state.active)
              await models.action({ action: "load", id: state.active }, false);
            while (!models.canRender()) {
              const s = await models.status();
              if (s.phase !== "loading" && !s.changing) {
                if(j.stop)break;
                throw Error(s.error || "Model not ready");
              }
              await delay(350);
            }
          }
          while (j.results.length < j.total && !j.stop) {
            if(recovery?.blocked()){paused=true;break;}
            if(j.readyOnly===true)models.requireDesignPreviewReady(j.body.modelKey,j.readyReceipt);
            const i = j.results.length,
              slot = Math.floor(i / j.copies),
              track = j.tracks?.[slot];
            const request = {
              ...j.body,
              ...(track
                ? { lines: [j.body.lines[slot]], singlePass: false }
                : {}),
              seed:
                j.first === null
                  ? null
                  : (j.first + (i % j.copies)) % 2147483648,
            };
            liveTake = models.streamingTransport?.() === "task_sse"
              ? {id:j.id,index:i,parts:[],bytes:0,overflow:false} : undefined;
            const controller=new AbortController();activeAttempt={id:j.id,controller};
            const take = await render(
              request,
              (part) => {if(!controller.signal.aborted)publish(j, i, part);},
              false,
              null,
              (item) => {
                let savedIds,savedResults,settled=false,complete=false;
                const registered=store.transaction(() => {
                  throwIfGenerationStopped(controller.signal);requireCurrentJob(j);
                  if(j.readyOnly===true)models.requireDesignPreviewReady(j.body.modelKey,j.readyReceipt);
                  const line =
                    track &&
                    store
                      .getProject(j.workspace)
                      ?.lines.find((l) => l.uid === track);
                  item.context = {
                    name: j.workspaceName,
                    position: j.positions?.[slot],
                    number: track
                      ? (line?.recordings?.length || 0) + 1
                      : j.ids.length + 1,
                  };
                  store.save("takes", item);
                  const ids = track ? [] : [...j.ids, item.id];
                  const event={track,take:item.id,dest:j.dest,ids};
                  const cursor=store.record(j.workspace,event),receipt={id:item.id,cursor};
                  // SQLite RAISE(IGNORE), for example, can report no SQL
                  // exception while silently omitting the owner or event.
                  // Read back this exact newly written take and cursor
                  // before final/partial job registration or lease release.
                  if(recovery&&!store.jobReceiptMatches(j,receipt,i,item,event))throw Error("Could not save generated take receipt");
                  const results = [...j.results, receipt];
                  // Final saved receipt proves no later native turn will
                  // start. For intermediate takes keep the job-wide lease.
                  complete=results.length===j.total;
                  settled=!!lease&&complete;
                  store.saveJob({...j,ids,results,state:complete?"done":j.state,...(settled?{nativeInFlight:null}:{})},!!lease||complete);
                  if(settled)recovery.settle(lease);
                  savedIds=ids;savedResults=results;
                  return { ...item, cursor };
                });
                // The exact committed take belongs to the job as soon as its
                // transaction returns, not only after an awaited response.
                // A late Stop must never erase this committed receipt.
                j.ids=savedIds;j.results=savedResults;if(complete)j.state="done";if(settled){j.nativeInFlight=null;lease=undefined;}
                return registered;
              },
              undefined,{signal:controller.signal,interruptible:j.interruptible===true,...(j.readyOnly===true?{designPreviewReceipt:j.readyReceipt}:{})},
            );
            activeAttempt=undefined;
            publish(j, i, { take });
            liveTake = undefined;
          }
          j.state=paused?"waiting":j.results.length===j.total?"done":"stopped";
        } catch (e) {
          if(!claimed&&recovery){
            // No write or native call belonged to us. Never overwrite the
            // other instance's exact running/terminal receipt on conflict.
            const current=store.readJob(j.id);if(current&&["done","stopped","error"].includes(current.state))Object.assign(j,current);else paused=true;
          }else if(e instanceof GenerationStopped&&j.stop&&j.stopMode==="now")j.state="stopped";
          else if(!lease&&recovery?.blocked()) {paused=true;j.state="waiting";}
          else {j.state="error";j.error=e.message;unconfirmed=!!lease&&e.message===GENERATION_STOP_UNCONFIRMED;}
        } finally {
          activeAttempt=undefined;liveTake=undefined;
          try {
            if(!claimed&&recovery){/* another process owns the row */}
            else if(lease){
              // Known settlement, or durable unconfirmed barrier, and the
              // terminal job state must share one SQLite commit. If this
              // write fails the prior active lease remains, so restart cannot
              // invent native settlement or launch another request.
              store.transaction(()=>{
                if(unconfirmed)recovery.unconfirmed(lease);else recovery.settle(lease);
                store.saveJob({...j,nativeInFlight:null},true);
              });j.nativeInFlight=null;
            }else if(recovery){
              // Final take already committed and released its lease. Do not
              // overwrite a terminal receipt published by another process.
              store.transaction(()=>{const current=store.readJob(j.id);if(current&&["done","stopped","error"].includes(current.state))Object.assign(j,current);else store.saveJob(j,true);});
            }else store.saveJob(j,!!j.stop||paused);
          }catch(e){
            if(lease){recovery.failed(lease);j.error=GENERATION_STOP_UNCONFIRMED;}else j.error=e.message;
            j.state="error";paused=false;
          }
          lock.busy=false;
          if(!paused)notifyTerminal(j);
        }
        if(paused||recovery?.blocked())break;
      }
    } finally {
      running = false;
      for (const [id, j] of jobs)
        if (jobs.size > 100 && !["waiting", "running"].includes(j.state))
          jobs.delete(id);
    }
  }
  return {
    submit,
    subscribe,
    active,
    // Internal observation only: the overview never receives a job body.
    jobSnapshot:()=>[...jobs.values()].map(j=>({
      id:j.id,workspace:j.workspace,workspaceName:j.workspaceName,state:j.state,stop:j.stop,stopMode:j.stopMode,total:j.total,results:j.results,modelKey:j.body?.modelKey,dest:j.dest,error:j.error,
    })),
    restore() {
      recovery?.startup();
      for(const j of store.unfinished()){
        if(jobs.has(j.id)||recovery?.foreignLive(j.id))continue;
        if(recovery&&j.state==="running"&&(j.nativeInFlight||j.stop&&!j.generationProtocol&&!store.jobHasCompleteReceipts(j))){
          // Legacy or lease-tracked unresolved run. Even without a response
          // or saved take, this is NOT a successful stop. Preserve the prior
          // durable row if creating a recovery gate itself failed.
          const durable=recovery.noteLegacy(j),next={...j,state:"error",error:GENERATION_STOP_UNCONFIRMED,nativeInFlight:null};
          let saved=false;if(durable)try{store.transaction(()=>{requireCurrentJob(j);store.saveJob(next,true);});saved=true;}catch{}
          if(saved)Object.assign(j,next);
          else{const current=store.readJob(j.id);if(current&&["done","stopped","error"].includes(current.state))Object.assign(j,current);else{j.state="error";j.error=GENERATION_STOP_UNCONFIRMED;}}
        }else if(j.results.length===j.total){
          // Even if an unrelated recovery barrier pauses inference, an
          // already-complete row can be safely adjudicated from exact
          // registered receipts. A changed foreign row is read, not replaced.
          try{finishComplete(j);}catch(e){const current=recovery?store.readJob(j.id):null;if(current&&["done","stopped","error"].includes(current.state))Object.assign(j,current);else{j.state="error";j.error=completeReceiptError;}}
        }
        jobs.set(j.id,j);
      }
      if(jobs.size)start();
    },
    resume(){setImmediate(start);},
    stop(id,mode="after") {
      if(!["after","now"].includes(mode))throw Error("Invalid stop mode");
      const j=jobs.get(id);if(!j){const persisted=recovery?store.readJob(id):null;if(persisted&&["done","stopped","error"].includes(persisted.state))return stopReply(persisted);throw Error("Unknown job");}
      if(!["waiting","running"].includes(j.state))return stopReply(j);
      // Upgrade a pending legacy after-take request, never downgrade an
      // immediate cancellation. The durable flag precedes the side effect.
      const nextMode=j.stopMode==="now"||mode==="now"?"now":"after";
      if(j.state==="waiting"){
        saveStop(j,{...j,stop:true,stopMode:nextMode,state:j.results.length===j.total?"done":"stopped"});notifyTerminal(j);return stopReply(j);
      }
      if(!j.stop||j.stopMode!==nextMode)saveStop(j,{...j,stop:true,stopMode:nextMode});
      if(nextMode==="now"){
        if(liveTake?.id===id){liveTake.parts.length=0;liveTake.overflow=true;}
        if(activeAttempt?.id===id&&!activeAttempt.controller.signal.aborted)activeAttempt.controller.abort(new GenerationStopped());
      }
      return stopReply(j);
    },
  };
}
