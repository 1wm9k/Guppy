"""Actual browser streaming UX for exact Qwen Base 0.6B Q8.
Local Guppy server, real Web Audio and player; deterministic delayed job
NDJSON/JSON and model status/tune fixtures. No weights or native inference.
Original technical PCM tests scheduling, not subjective audio quality.
GUPPY_TEST_CHROMIUM=/path/to/chrome python app/test/qwen_streaming_ui_smoke.py
Optional GUPPY_TEST_UI_SCREENSHOTS stores actual RU/EN captures.
"""
import base64, io, json, os, random, socket, struct, subprocess, tempfile, time, wave
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
def uid(n):return f'00000000-0000-4000-8000-{n:012d}'
ref,bare=uid(1),uid(2);rng=random.Random(78);pcm=b''.join(struct.pack('<h',rng.randint(-2000,2000)) for _ in range(4800))
with io.BytesIO() as buf:
 with wave.open(buf,'wb') as w:w.setparams((1,2,24000,0,'NONE','not compressed'));w.writeframes(pcm)
 audio=buf.getvalue()
chunk1,chunk2=[base64.b64encode(x).decode() for x in (pcm[:4800],pcm[4800:])]
# Only job-take is instrumented. Real browser fetch stream reader, Web Audio,
# buffer source nodes and final HTML audio player run. No fake AudioContext.
init=r"""
window.qaScenario='normal';window.qaEvents=[];window.qaRequests=[];window.qaDetached=new Map();window.qaStopped=new Set();window.qaRecoveryLost=new Set();
window.qaAudioStarts=[];window.qaAudioStops=[];window.qaMediaPlays=[];
const start0=AudioBufferSourceNode.prototype.start,stop0=AudioBufferSourceNode.prototype.stop;
AudioBufferSourceNode.prototype.start=function(...args){const result=start0.apply(this,args);qaAudioStarts.push({when:args[0],rate:this.buffer.sampleRate,frames:this.buffer.length});return result;};
AudioBufferSourceNode.prototype.stop=function(...args){qaAudioStops.push({rate:this.buffer?.sampleRate});return stop0.apply(this,args);};
const play0=HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play=function(...args){qaMediaPlays.push(this.src);return play0.apply(this,args);};
const fetch0=window.fetch;
window.fetch=async (input,init)=>{
 const url=new URL(typeof input==='string'?input:input.url,location.href);
 if(url.pathname==='/api/stop'){
   const response=await fetch0(input,init),reply=await response.clone().json();
   if(reply.mode==='now'&&['stopping','stopped'].includes(reply.state))qaStopped.add(reply.id);
   return response;
 }
 if(url.pathname!=='/api/job-take')return fetch0(input,init);
 const payload=JSON.parse(init.body),scenario=qaScenario,key=payload.id+':'+payload.index;qaRequests.push(payload);
 const wait=ms=>new Promise(r=>setTimeout(r,ms)),stopped=()=>({error:'Stopped',code:'JOB_STOPPED',jobId:payload.id});
 const detached=scenario.startsWith('detach');
 if(payload.live&&detached){
   // A slow subscriber can be disconnected while the backend still renders
   // and commits this exact job/index independently of the preview transport.
   qaDetached.set(key,wait(1600).then(()=>qaStopped.has(payload.id)?stopped():window.qaFinalize(payload)).then(take=>{qaEvents.push('detached-final');return take;}));
 }
 // A real Chromium request aborted before headers, not a mocked terminal NDJSON error.
 if(payload.live&&scenario==='detach-headers')return fetch0(input,init);
 if(payload.live&&scenario==='header-terminal-error')return new Response(JSON.stringify({error:'Native streaming error: Fixture HTTP terminal failure'}),{status:409,headers:{'content-type':'application/json'}});
 if(!payload.live||scenario==='late-json'){
   if(scenario==='detach-recover-loss'&&!qaRecoveryLost.has(key)){qaRecoveryLost.add(key);throw new TypeError('Controlled recovery transport loss');}
   if(scenario==='disconnect')return new Response(JSON.stringify({error:'Native streaming error: Fixture final take failed'}),{status:409,headers:{'content-type':'application/json'}});
   const take=detached?await qaDetached.get(key):qaStopped.has(payload.id)?stopped():await window.qaFinalize(payload);qaEvents.push('json');
   return new Response(JSON.stringify(take),{status:take.code==='JOB_STOPPED'?409:200,headers:{'content-type':'application/json'}});
 }
 const enc=new TextEncoder();let canceled=false;
 const stream=new ReadableStream({
  start(controller){(async()=>{
   const send=o=>{if(!canceled){controller.enqueue(enc.encode(JSON.stringify(o)+'\n'));return true;}return false;};
   const close=()=>{if(!canceled)controller.close();};
   try{
    await wait(100);if(!send({pcm:'',rate:24000,channels:1}))return;qaEvents.push('empty');
    if(scenario==='bad-rate'||scenario==='bad-channels'){await wait(250);send({pcm:CHUNK1,rate:scenario==='bad-rate'?44100:24000,channels:scenario==='bad-channels'?2:1});qaEvents.push('invalid');close();return;}
    if(scenario==='noaudio'){await wait(850);if(canceled)return;const take=await window.qaFinalize(payload);send({take});qaEvents.push('terminal');close();return;}
    if(scenario==='detach-noaudio'){await wait(250);qaEvents.push('detached');close();return;}
    await wait(scenario==='slow'?700:420);if(canceled)return;
    const line=JSON.stringify({pcm:CHUNK1,rate:24000,channels:1})+'\n';
    controller.enqueue(enc.encode(line.slice(0,39)));await wait(50);if(canceled)return;controller.enqueue(enc.encode(line.slice(39)));qaEvents.push('first');
    if(scenario==='error'||scenario==='oversize'){await wait(100);send({error:scenario==='oversize'?'Task SSE take audio limit exceeded':'Native streaming error: Fixture native streaming failure'});qaEvents.push('error');close();return;}
    if(scenario==='raw-truncated'){await new Promise(ok=>window.releaseRawTail=ok);if(!canceled){controller.enqueue(enc.encode('{"pcm":'));qaEvents.push('truncated');close();}return;}
    if(scenario==='raw-malformed'){await wait(150);if(!canceled){controller.enqueue(enc.encode('{broken}\n'));qaEvents.push('malformed');close();}return;}
    if(scenario==='disconnect'){await wait(100);qaEvents.push('disconnect');close();return;}
    if(detached){if(scenario==='detach-recover-loss')await new Promise(ok=>window.releaseRecoveryDetach=ok);else await wait(350);qaEvents.push('detached');if(scenario==='detach-read')controller.error(new TypeError('Fixture transport disconnected'));else close();return;}
    await wait(300);if(qaStopped.has(payload.id)){send(stopped());qaEvents.push('stopped');close();return;}if(!send({pcm:CHUNK2,rate:24000,channels:1}))return;qaEvents.push('second');
    await wait(500);if(canceled)return;if(qaStopped.has(payload.id)){send(stopped());qaEvents.push('stopped');close();return;}const take=await window.qaFinalize(payload);send({take});qaEvents.push('terminal');close();
   }catch(e){if(!canceled)controller.error(e);}
  })();},cancel(){canceled=true;qaEvents.push('cancelled');}
 });
 return new Response(stream,{headers:{'content-type':'application/x-ndjson'}});
};
""".replace('CHUNK1',json.dumps(chunk1)).replace('CHUNK2',json.dumps(chunk2))
for loc in ('ru-RU','en-US'):
 ru=loc.startswith('ru');print(loc,flush=True)
 with tempfile.TemporaryDirectory(prefix='guppy-qwen-stream-ui-') as d,sync_playwright() as pw:
  root=Path(d);data=root/'data';(data/'voices').mkdir(parents=True);(data/'takes').mkdir()
  for id in (ref,bare):(data/'voices'/f'{id}.wav').write_bytes(audio)
  seed=[dict(id=ref,name='QA reference with transcript',text='Original reference test phrase.',source='import',description='',time=1767225600000),dict(id=bare,name='QA WAV only',text='',source='import',description='',time=1767225601000)]
  js="import {database} from './app/database.mjs';const db=database(process.argv[1]);for(const v of JSON.parse(process.argv[2]))db.save('voices',v);"
  subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps(seed)],cwd=repo,check=True)
  offline=root/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline Qwen streaming UI fixture');};")
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-runtime'),'DRAMA_URL':''};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   for _ in range(160):
    try:initial=json.load(urlopen(url+'/api/status',timeout=1));break
    except OSError:time.sleep(.05)
   else:raise RuntimeError('No Guppy')
   rows=[]
   for id,family,variant in [('base6','qwen3_tts','0.6B-Base'),('unknown','qwen3_tts','0.6B-Base'),('base17','qwen3_tts','1.7B-Base'),('custom','qwen3_tts','0.6B-CustomVoice'),('design','qwen3_tts','1.7B-VoiceDesign'),('fish','fish_audio',None),('drama','fish_drama3',None)]:
    c=next(c for c in initial['catalog'] if c['family']==family and c.get('variant')==variant);rows.append(dict(id=id,family=family,variant=variant,quant=c.get('quant'),name=c['name'] if id!='unknown' else 'unknown-base.gguf',file='/QA/Models/'+id+'.gguf',catalogId=c['id'] if id!='unknown' else None,size=c['size'],tuning={**initial['tuning'],'stream':id=='unknown'},integrity='verified' if id=='base6' else 'unchecked'))
   status={**initial,'generationRecovery':None,'items':rows,'active':'base6','family':'qwen3_tts','variant':'0.6B-Base','task':'tts','phase':'ready','ready':True,'changing':False,'external':False,'streamingAvailable':True,'tuning':rows[0]['tuning']};cat={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0};model_calls=[];queue=[];stops=[];created=[];errors=[];early_aborts=[];tune_fail={'next':False}
   def model(r):
    body=r.request.post_data_json;model_calls.append(body);row=next(x for x in rows if x['id']==body['id'])
    if body['action']=='tune':
     if tune_fail['next']:tune_fail['next']=False;r.fulfill(status=409,json={'error':'Streaming is not verified for this model artifact'});return
     row['tuning']=body['tuning']
    else:assert body['action']=='load',body
    status.update(active=row['id'],family=row['family'],variant=row['variant'],tuning=row['tuning'],streamingAvailable=row['id'] in ('base6','drama'));r.fulfill(json={})
   def enqueue(r):body=r.request.post_data_json;assert body['interruptible'] is True;queue.append(body);r.fulfill(json={'id':body['id']})
   def stop(r):
    body=r.request.post_data_json;stops.append(body);j=next(j for j in queue if j['id']==body['id']);assert body['mode']=='now';r.fulfill(json={'id':j['id'],'state':'stopping','mode':'now','completed':sum(x['job']==j['id'] for x in created),'total':j['copies']})
   def abort_before_headers(r):
    payload=r.request.post_data_json;assert payload.get('live') is True;early_aborts.append(payload);r.abort('connectionreset')
   def finalize(payload):
    j=next(j for j in queue if j['id']==payload['id']);b=j['body'];row=next(r for r in rows if r['id']==b['modelKey']);id=uid(100+len(created));(data/'takes'/f'{id}.wav').write_bytes(audio)
    item=dict(id=id,family=row['family'],variant=row['variant'],quant=row['quant'],modelKey=row['id'],time=int(time.time()*1000),context={'name':'QA workspace','number':payload['index']+1},metrics={'elapsed':1.0,'duration':.2,'rtf':5.0},description=b.get('description') or '',lines=b['lines'],seed=123,sampling=b['sampling']);ids=[x['id'] for x in created if x['job']==j['id']]+[id]
    script="import {database} from './app/database.mjs';const db=database(process.argv[1]);const [t,w,d,ids]=JSON.parse(process.argv[2]);db.save('takes',t);const cursor=db.record(w,{take:t.id,dest:d,ids});console.log(JSON.stringify({...t,cursor}));"
    out=subprocess.check_output(['node','--input-type=module','-e',script,str(data),json.dumps([item,j['workspace'],j['dest'],ids])],cwd=repo,text=True);created.append({'id':id,'job':j['id']});return json.loads(out.strip())
   br=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));ctx=br.new_context(locale=loc,viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark');p=ctx.new_page();p.set_default_timeout(12000);p.on('pageerror',lambda e: errors.append(str(e)));p.expose_function('qaFinalize',finalize);p.add_init_script("localStorage.setItem('studio', JSON.stringify({live:false,autoplay:true}));"+init);p.route('**/api/status',lambda r:r.fulfill(json=status));p.route('**/api/catalog',lambda r:r.fulfill(json=cat));p.route('**/api/model',model);p.route('**/api/enqueue',enqueue);p.route('**/api/stop',stop);p.route('**/api/job-take',abort_before_headers)
   def snap(n):
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');box=p.locator('#qwenLiveMonitor')
    if box.count():assert box.evaluate('e=>{const b=e.getBoundingClientRect();const controls=[document.querySelector("#go"),document.querySelector("#queueNext"),document.querySelector("#player .listen")].filter(x=>x&&x.getBoundingClientRect().width>0);return b.left>=0&&b.right<=innerWidth+1&&b.top>=0&&b.bottom<=innerHeight+1&&e.scrollWidth<=e.clientWidth+1&&controls.every(x=>{const a=x.getBoundingClientRect();return b.right<=a.left+1||b.left>=a.right-1||b.bottom<=a.top+1||b.top>=a.bottom-1})}')
    if shots:p.screenshot(path=str(Path(shots)/f'{loc}-{p.viewport_size["width"]}-{n}.png'))
   def engine():click_page(p,"settings");p.locator('.prefNav button[aria-controls=prefEngine]').click();p.locator('#perf h2').first.wait_for()
   def speech():click_page(p,"speech");p.locator('#turns textarea').first.wait_for()
   def choose(id):p.locator('#turns button.select').first.click();p.locator(f'#choices button.select[onclick="choose(\'{id}\')"]').click()
   def pick(id):
    speech()
    if p.viewport_size['width']<851:p.locator('#mobileTags').click()
    p.locator('aside .taskModel').click();p.locator(f'#modelPicker .modelOption[value="{id}"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(id))
   def apply(stream,live=None):
    engine();p.locator('#qwenStream').set_checked(stream)
    if live is not None:p.locator('#qwenListen').set_checked(live)
    before=len(model_calls);p.locator('#cpuSave').click();p.wait_for_function('modelInfo.tuning.stream==='+json.dumps(stream)+(f' && prefs.live==={json.dumps(live)}' if live is not None else ''));p.wait_for_function("document.querySelector('#cpuSave')&&!document.querySelector('#cpuSave').disabled");assert len(model_calls)==before+1 and p.locator('#qwenStream').is_checked()==stream
   def wait_monitor(state):p.locator(f'#qwenLiveMonitor[data-state="{state}"]').wait_for()
   def count(name):return p.evaluate('window.'+name+'.length')
   def begin(scenario):
    p.evaluate('(s)=>{window.qaScenario=s;window.qaEvents=[];delete window.releaseRawTail;delete window.releaseRecoveryDetach;}',scenario);before=count('qaRequests');p.locator('#go').click();p.wait_for_function(f'window.qaRequests.length>{before}');return before
   def done(before,expected=True,requests=1):
    p.wait_for_function('!busy');assert count('qaRequests')==before+requests,'Preview detach must recover this exact job/index without restarting inference'
    if expected:assert p.evaluate('result?.id')==created[-1]['id'];p.locator(f'#player [data-take="{created[-1]["id"]}"]').wait_for()
    p.locator('#qwenLiveMonitor').wait_for(state='detached')
   def last_request():return p.evaluate('qaRequests.at(-1)')
   p.goto(url);p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='base6'");p.locator('#turns textarea').first.fill('An original test phrase.');choose(ref)
   engine();assert not p.locator('#qwenStream').is_checked();assert p.locator('#qwenListen').is_disabled();snap('settings-offline');speech();before=begin('normal');done(before);assert not last_request().get('live',False) and not p.evaluate('result.monitored===true');assert count('qaAudioStarts')==0
   # Failed apply must not save either mode/listening; streaming with listening off remains ordinary final JSON.
   engine();p.locator('#qwenStream').check();p.locator('#qwenListen').check();tune_fail['next']=True;p.locator('#cpuSave').click();p.wait_for_function("document.querySelector('#qwenStreamStatus')?.textContent.length>0");assert p.evaluate('prefs.live') is False and status['tuning']['stream'] is False;assert p.locator('#qwenStreamStatus').inner_text()==('Потоковый режим не проверен для этого файла модели' if ru else 'Streaming is not verified for this model artifact')
   p.locator('#qwenListen').uncheck();p.locator('#cpuSave').click();p.wait_for_function('modelInfo.tuning.stream===true');speech();before=begin('normal');done(before);assert not last_request().get('live',False) and count('qaAudioStarts')==0
   apply(True,True);assert p.evaluate('prefs.live') is True;snap('settings-streaming')
   for id in ('unknown','base17','custom','design','fish','drama'):
    pick(id);engine();assert p.locator('#qwenStream').count()==0 and p.locator('#qwenListen').count()==0
    if id=='drama':
     assert p.locator('#pf_stream').is_visible();p.locator('#pf_stream').check();p.locator('#pf_live').check();p.locator('#pfApply').click();p.wait_for_function('modelInfo.tuning.stream===true');speech();choose(ref);starts=count('qaAudioStarts');before=begin('slow');p.locator('.rawLiveControl').wait_for();assert not p.locator('#qwenLiveMonitor').count() and last_request().get('live') is True;done(before);p.locator('.rawLiveControl').wait_for(state='detached');assert count('qaAudioStarts')>starts and p.evaluate('result.monitored===true')
     # Raw live preview cannot float over Stop on a 320px phone. Actual
     # scheduled nodes stop promptly after the exact now-Stop acknowledgment.
     p.set_viewport_size({'width':320,'height':844});p.wait_for_timeout(100);old=p.evaluate('result.id');saved=len(created);starts=count('qaAudioStarts');stopped=count('qaAudioStops');before=begin('slow');p.locator('.rawLiveControl').wait_for();p.wait_for_function(f'qaAudioStarts.length>{starts}')
     assert p.locator('.rawLiveControl').evaluate('e=>{const a=e.getBoundingClientRect();return a.left>=0&&a.right<=innerWidth+1&&a.top>=0&&a.bottom<=innerHeight+1&&["#go","#queueNext"].every(s=>{const b=document.querySelector(s).getBoundingClientRect();return a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1})}');snap('raw-mobile-stop')
     p.locator('#go').click();done(before,False);assert p.evaluate('result.id')==old and len(created)==saved and count('qaAudioStops')>stopped and p.evaluate('jobs.at(-1).state==="stopped"');p.locator('.rawLiveControl').wait_for(state='detached');p.set_viewport_size({'width':1366,'height':768});p.wait_for_timeout(100)
     # The raw response loses its terminal with a truncated tail. Recover
     # the exact existing WAV, never a new inference or duplicate autoplay.
     for muted in (False,True):
      jobs_before=len(queue);saved=len(created);starts=count('qaAudioStarts');stopped=count('qaAudioStops');media=count('qaMediaPlays');before=begin('raw-truncated');p.wait_for_function(f'qaAudioStarts.length>{starts}')
      if muted:p.locator('.rawLiveControl').click()
      p.wait_for_function('typeof releaseRawTail==="function"');p.evaluate('releaseRawTail()')
      done(before,True,2);assert len(queue)==jobs_before+1 and len(created)==saved+1 and last_request()['index']==0 and last_request().get('live') is False and p.evaluate('result.monitored===true') and p.evaluate('result.monitorMuted===true')==muted and count('qaAudioStops')>stopped and count('qaMediaPlays')==media
     # A complete malformed row is an explicit protocol failure, not a
     # recoverable truncated transport. No ordinary re-subscription.
     old=p.evaluate('result.id');saved=len(created);before=begin('raw-malformed');done(before,False,1);assert len(created)==saved and p.evaluate('result.id')==old

    else:assert p.locator('#pf_stream').count()==0
   pick('unknown');choose(ref);before=begin('normal');done(before);assert not last_request().get('live',False)
   pick('base6');choose(ref);engine();assert p.locator('#qwenStream').is_checked() and p.locator('#qwenListen').is_checked();p.evaluate('storage.flush()');p.reload();p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='base6'");p.locator('#qwenStream').wait_for();assert p.locator('#qwenStream').is_checked() and p.locator('#qwenListen').is_checked();speech()
   # ICL and WAV-only both use browser AudioContext with the validated mono 24k chunks.
   for wav_only in (False,True):
    p.locator('#x_vector_only_mode').select_option('wav' if wav_only else 'icl');choose(bare if wav_only else ref);starts=count('qaAudioStarts');media=count('qaMediaPlays');before=begin('slow');assert last_request().get('live') is True
    wait_monitor('waiting');p.wait_for_function("qaEvents.includes('empty')");assert not p.evaluate("qaEvents.includes('first')") and count('qaAudioStarts')==starts;snap('wait-first-'+str(wav_only))
    wait_monitor('audio');assert p.evaluate("qaEvents.includes('first')&&!qaEvents.includes('terminal')") and count('qaAudioStarts')>starts;assert p.evaluate('qaAudioStarts.at(-1).rate')==24000;snap('first-audio-'+str(wav_only));done(before);assert p.evaluate('result.monitored===true') and not p.evaluate('result.monitorMuted===true');assert count('qaMediaPlays')==media;assert queue[-1]['body']['sampling']['x_vector_only_mode'] is wav_only
   # Navigating during a slow stream keeps one mute control; other pages use the floating fallback, speech returns to inline.
   before=begin('slow');wait_monitor('waiting');assert p.locator('#qwenLiveMonitor.qwenLiveInline').count()==1;click_page(p,"history");p.locator('#qwenLiveMonitor.liveStop').wait_for();assert p.locator('#qwenLiveMonitor').count()==1;speech();p.locator('.bar #qwenLiveMonitor.qwenLiveInline').wait_for();done(before)
   # Before headers: actual browser fetch rejects; backend independently commits this very take. One canonical nonlive read and normal final autoplay.
   old=p.evaluate('result.id');media=count('qaMediaPlays');starts=count('qaAudioStarts');jobs_before=len(queue);aborts_before=len(early_aborts);before=begin('detach-headers');wait_monitor('detached');assert p.locator('#qwenLiveStatus').inner_text()==('Не удалось подключить прослушивание. Ждём готовый дубль…' if ru else 'Preview could not connect. Waiting for the finished take…');assert p.locator('#qwenMutePreview').is_disabled();snap('detached-before-headers');p.wait_for_function("qaEvents.includes('detached-final')");assert len(early_aborts)==aborts_before+1;done(before,True,2);assert len(queue)==jobs_before+1 and p.evaluate('result.id')!=old and last_request()['id']==early_aborts[-1]['id'] and last_request()['index']==early_aborts[-1]['index'] and last_request().get('live') is False;assert count('qaAudioStarts')==starts and count('qaMediaPlays')>media and not p.evaluate('result.monitored===true') and not p.evaluate('result.monitorMuted===true')
   # An explicit HTTP/JSON terminal response is not a network detach, never recover it.
   old=p.evaluate('result.id');before=begin('header-terminal-error');done(before,False);assert p.evaluate('result.id')==old and ('Ошибка потоковой генерации: ' if ru else 'Native streaming error: ') in p.locator('#toast').inner_text()
   # A genuine transport drop recovers the exact already-running job/index once. EOF and read failure, with/without PCM or intentional mute.
   for scenario,had_audio,mute in [('detach',True,False),('detach-read',True,False),('detach-noaudio',False,False),('detach',False,True)]:
    old=p.evaluate('result.id');media=count('qaMediaPlays');starts=count('qaAudioStarts');stopped=count('qaAudioStops');jobs_before=len(queue);before=begin(scenario);assert last_request().get('live') is True;wait_monitor('waiting')
    if mute:p.locator('#qwenMutePreview').click();wait_monitor('muted')
    wait_monitor('detached');assert p.locator('#qwenMutePreview').is_disabled();assert p.locator('#qwenLiveStatus').inner_text()==('Прослушивание прервано. Ждём готовый дубль…' if ru else 'Preview disconnected. Waiting for the finished take…');assert p.evaluate('busy');snap('detached-'+scenario+'-'+str(mute));p.wait_for_function("qaEvents.includes('detached-final')");done(before,True,2)
    assert p.evaluate('result.id')!=old and len(queue)==jobs_before+1 and last_request()['id']==p.evaluate('qaRequests.at(-2).id') and last_request()['index']==p.evaluate('qaRequests.at(-2).index') and last_request().get('live') is False
    assert p.evaluate('result.monitored===true')==had_audio and p.evaluate('result.monitorMuted===true')==mute
    if had_audio:assert count('qaAudioStarts')>starts and count('qaAudioStops')>stopped
    else:assert count('qaAudioStarts')==starts
    if had_audio or mute:assert count('qaMediaPlays')==media
    else:assert count('qaMediaPlays')>media
   # Late JSON and no live PCM retain normal final autoplay; no false audio status.
   for scenario in ('late-json','noaudio'):
    starts=count('qaAudioStarts');media=count('qaMediaPlays');before=begin(scenario)
    if scenario=='noaudio':wait_monitor('waiting');assert not p.locator('#qwenLiveMonitor[data-state=audio]').count()
    done(before);assert count('qaAudioStarts')==starts and not p.evaluate('result.monitored===true');assert count('qaMediaPlays')>media
   starts=count('qaAudioStarts');media=count('qaMediaPlays');prior_stops=len(stops);before=begin('slow');wait_monitor('waiting');p.locator('#qwenMutePreview').click();wait_monitor('muted');assert len(stops)==prior_stops;snap('muted');done(before);assert count('qaAudioStarts')==starts and count('qaMediaPlays')==media;assert p.evaluate('result.monitorMuted===true') and not p.evaluate('result.monitored===true')
   starts=count('qaAudioStarts');stopped=count('qaAudioStops');media=count('qaMediaPlays');before=begin('slow');wait_monitor('audio');first=count('qaAudioStarts');p.locator('#qwenMutePreview').click();wait_monitor('muted');done(before);assert first>starts and count('qaAudioStarts')==first and count('qaAudioStops')>stopped and count('qaMediaPlays')==media and p.evaluate('result.monitorMuted===true') and p.evaluate('result.monitored===true')
   # Mute does not cancel; errors/disconnect actually stop scheduled preview nodes. Next stream recovers.
   for scenario in ('bad-rate','bad-channels','error','oversize','disconnect'):
    old=p.evaluate('result.id');starts=count('qaAudioStarts');stopped=count('qaAudioStops');before=begin(scenario);wait_monitor('waiting');done(before,False,2 if scenario=='disconnect' else 1);assert p.evaluate('result.id')==old
    if scenario in ('bad-rate','bad-channels'):assert count('qaAudioStarts')==starts
    else:assert count('qaAudioStarts')>starts and count('qaAudioStops')>stopped
    if scenario in ('error','disconnect'):assert ('Ошибка потоковой генерации: ' if ru else 'Native streaming error: ') in p.locator('#toast').inner_text()
    if scenario=='oversize':assert ('Разделите диалог' if ru else 'Split the dialogue') in p.locator('#toast').inner_text()
   # The first Qwen final-recovery HTTP read itself loses transport after
   # real Web Audio was scheduled. The same-tab path retains mute/monitor
   # state across fresh status and an exact second final read.
   jobs_before=len(queue);saved=len(created);starts=count('qaAudioStarts');stopped=count('qaAudioStops');media=count('qaMediaPlays');before=begin('detach-recover-loss');wait_monitor('audio');p.locator('#qwenMutePreview').click();p.wait_for_function('typeof releaseRecoveryDetach==="function"');p.evaluate('releaseRecoveryDetach()');done(before,True,3);assert len(queue)==jobs_before+1 and len(created)==saved+1 and count('qaAudioStarts')>starts and count('qaAudioStops')>stopped and count('qaMediaPlays')==media and p.evaluate('result.monitored===true&&result.monitorMuted===true') and last_request()['index']==0 and last_request().get('live') is False
   p.locator('#takeCount').select_option('2');old=p.evaluate('result.id');saved=len(created);before=begin('slow');wait_monitor('audio');first=count('qaAudioStarts');stopped=count('qaAudioStops');p.locator('#go').click();wait_monitor('stopping');done(before,False);assert p.evaluate('result.id')==old and len(created)==saved and count('qaAudioStarts')==first and count('qaAudioStops')>stopped and stops[-1]=={'id':queue[-1]['id'],'mode':'now'} and p.evaluate('jobs.at(-1).state==="stopped"');p.locator('#takeCount').select_option('1')
   p.locator('#takeCount').select_option('2');jobs_before=len(queue);old=p.evaluate('result.id');saved=len(created);before=begin('detach');wait_monitor('detached');p.locator('#go').click();done(before,False,2);assert len(queue)==jobs_before+1 and len(created)==saved and p.evaluate('result.id')==old and p.evaluate('jobs.at(-1).state==="stopped"') and stops[-1]=={'id':queue[-1]['id'],'mode':'now'} and last_request()['index']==0 and last_request().get('live') is False;p.locator('#takeCount').select_option('1')
   for width in (390,320):
    p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(120);engine();assert p.locator('#qwenStream').is_visible();snap('mobile-settings');speech();before=begin('slow');wait_monitor('waiting');snap('mobile-waiting');wait_monitor('audio');snap('mobile-first-valid');done(before)
   apply(False);assert p.locator('#qwenListen').is_disabled();speech();before=begin('normal');done(before);assert not last_request().get('live',False);assert not errors,errors;ctx.close();br.close();print('PASS',loc,'exact Qwen switch, artifact guard, reload, actual Web Audio first valid frame, ICL/WAV, mute before/after, Drama raw regression, same-job detached recovery incl actual before-headers Chrome abort, explicit HTTP/native/oversize errors, now Stop including detached native response; raw truncated/terminal distinction and repeated exact Qwen final transport recovery without duplicate autoplay, all widths',flush=True)
  finally:app.terminate();app.wait(timeout=10)
print('PASS Qwen streaming UI real browser + deterministic NDJSON fixture; no native inference')
