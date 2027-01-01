"""Actual Guppy Chromium and real restorationStudio DB/CAS/Jobs/Library.
Controlled model status and native PCM response only; actual pinned model test
is separate. No real user recording or copyrighted music.
"""
import base64,io,json,os,socket,sqlite3,struct,subprocess,tempfile,time,uuid,wave
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
from nav_ui import click_route,click_page,mobile_task
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS');key='0123456789abcdef0fed'
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
def freeport():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def http(url,body=None):
    request=Request(url,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'})
    try:
        with urlopen(request,timeout=10) as r:return r.status,r.read(),r.headers.get('Content-Type','')
    except HTTPError as e:return e.code,e.read(),e.headers.get('Content-Type','')
def req(url,body=None):
    status,data,_=http(url,body);assert status==200,(url,status,data);return json.loads(data)
def wav(rate,channels,seconds=1):
    pcm=bytearray()
    for i in range(round(rate*seconds)):
        for ch in range(channels):pcm.extend(struct.pack('<h',400 if (i+ch*17)%173<80 else -250))
    buf=io.BytesIO()
    with wave.open(buf,'wb') as w:w.setparams((channels,2,rate,0,'NONE','not compressed'));w.writeframes(pcm)
    return buf.getvalue()
A,C=wav(24000,2),wav(16000,1)
for lang in ('ru','en'):
    ru=lang=='ru'
    with tempfile.TemporaryDirectory(prefix='guppy-restoration-ui-') as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/'state';root.mkdir();fp=freeport();furl=f'http://127.0.0.1:{fp}'
        fixture=subprocess.Popen(['node',str(repo/'app/test/fixtures/restoration-ui-service.mjs'),str(root),str(fp)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE);app=None
        try:
            for i in range(250):
                try:req(furl+'/api/tools/restoration');break
                except OSError:time.sleep(.04)
            else:raise RuntimeError('Restoration fixture unavailable')
            port=freeport();url=f'http://127.0.0.1:{port}';offline=temp/'offline.mjs'
            offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline restoration UI fixture');};")
            env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(temp/'no-engine')}
            app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:
                    if req(url+'/api/install')['ready']:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError('Guppy unavailable')
            initial=req(url+'/api/status');rows=[]
            for family,id in [('overtone',key),('cosyvoice3','1'*20),('voice_isolator','2'*20),('tinyasr','3'*20),('pulsevad','4'*20),('mossformer2','5'*20),('meanvc2','6'*20)]:
                c=next(c for c in initial['catalog'] if c['family']==family);rows.append(dict(id=id,family=family,variant=c.get('variant'),quant=c['quant'],name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='verified'))
            status={**initial,'items':rows,'active':'1'*20,'family':'cosyvoice3','variant':None,'task':'tts','ready':True,'phase':'ready','changing':False,'external':False};models=[];writes=[];errors=[]
            def snapshot():return req(furl+'/api/tools/restoration')
            def action(name,body):return req(furl+'/api/tools/restoration/'+name,{**body,'draftToken':snapshot()['draftToken']})
            def proxy(route):
                parsed=urlsplit(route.request.url);endpoint=parsed.path+('?' + parsed.query if parsed.query else '')
                if parsed.path.endswith('/upload-wav'):return route.continue_()
                body=route.request.post_data_json if route.request.method=='POST' else None
                if body is not None:writes.append((parsed.path,body))
                code,data,content_type=http(furl+endpoint,body);route.fulfill(status=code,body=data,content_type=content_type)
            def model_status(route):
                job=snapshot()['draft']['job'];overview=req(furl+'/api/jobs-overview');status['busy']=bool(job and job['state'] in ('running','cancelling'));status['jobSummary']=overview['summary']
                gate=req(url+'/api/status')['generationRecovery'];route.fulfill(json={**status,'generationRecovery':gate,'ready':status['ready'] and not gate,'phase':'error' if gate else status['phase']})
            def model_action(route):
                body=route.request.post_data_json;models.append(body);assert body['action']=='load',body;row=next(r for r in rows if r['id']==body['id']);task={'overtone':'s2s','voice_isolator':'s2s','mossformer2':'sep','meanvc2':'vc','cosyvoice3':'tts','tinyasr':'asr','pulsevad':'vad'}[row['family']];status.update(active=row['id'],family=row['family'],variant=row['variant'],task=task,ready=True,phase='ready');req(furl+'/fixture/model',{'ready':row['family']=='overtone'});route.fulfill(json={})
            browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));context=browser.new_context(locale='ru-RU' if ru else 'en-US',color_scheme='light' if ru else 'dark',viewport={'width':1366,'height':768},accept_downloads=True);p=context.new_page();p.set_default_timeout(12000);p.on('pageerror',lambda e:errors.append(str(e)))
            p.route('**/api/status',model_status);p.route('**/api/model',model_action);p.route('**/api/catalog',lambda r:r.fulfill(json={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0}));p.route('**/api/tools/restoration**',proxy);p.route('**/api/jobs-overview?*',proxy)
            def wait_state(state):p.wait_for_function("restorationSnapshot?.draft?.job?.state==="+json.dumps(state))
            def tool(next):
                click_route(p,next)
            def restoration():
                tool('restore');p.locator('#restorationRun').wait_for();p.wait_for_function('!restorationBusy&&!restorationReading')
            def speech():
                click_route(p,"tts");p.locator('#turns textarea').first.wait_for()
            def upload(name,data):
                p.locator('#restorationFile').set_input_files({'name':name,'mimeType':'audio/wav','buffer':data});p.wait_for_function('!restorationBusy&&!restorationReading')
            def snap(name):
                assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert p.locator('#restorationDraft').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                if p.viewport_size['width']<600:
                    for selector in ['.asrChooseFile:has(#restorationFile)','#restorationRun']:
                        assert p.locator(selector).bounding_box()['height']>=44,(selector,p.viewport_size)
                    assert mobile_task(p).is_visible() and mobile_task(p).inner_text()==p.evaluate("routeTitle()"),(lang,p.viewport_size,"current tool title absent")
                if shots:p.screenshot(path=str(Path(shots)/f'{lang}-{p.viewport_size["width"]}-{name}.png'))
            p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function("modelInfo?.active==="+json.dumps('1'*20));draft='Мой черновик' if ru else 'My original draft';p.locator('#turns textarea').first.fill(draft);p.evaluate('storage.flush()')
            restoration();assert p.locator('#restorationRun').is_disabled();snap('empty');assert not models
            assert ('длительные записи' if ru else 'long recordings') in p.locator('#restorationDraft').inner_text() and ('артефакты' if ru else 'artifacts') in p.locator('#restorationDraft').inner_text()
            upload('bad.wav',b'not a wav');p.locator('#restorationNotice').wait_for(state='visible');assert not snapshot()['source'] and not models
            # Actual browser file selection above both legacy bounds.
            # Sparse local technical PCM: no copied user material, no model.
            large=temp/'long-recording.wav'
            with wave.open(str(large),'wb') as w:
                w.setparams((2,2,192000,0,'NONE','not compressed'));w._ensure_header_written(192000*2*2*36)
            with large.open('r+b') as out:
                out.seek(4);out.write(struct.pack('<I',36+192000*2*2*36))
                out.seek(40);out.write(struct.pack('<I',192000*2*2*36))
                out.seek(44);out.write(b"\x01\x02");out.truncate(44+192000*2*2*36)
            p.locator('#restorationFile').set_input_files(str(large));p.wait_for_function('restorationSnapshot.source?.name==="long-recording.wav"&&!restorationBusy')
            loaded=snapshot();assert loaded['source']['duration']==36 and loaded['source']['size']>25*1024*1024 and not models
            assert (root/'tool-inputs'/f"{loaded['source']['id']}.wav").stat().st_size==large.stat().st_size
            snap('long-source')
            upload('Original technical stereo.wav',A);p.wait_for_function('restorationSnapshot.source?.name==="Original technical stereo.wav"');p.locator('#restorationNotice').wait_for(state='hidden');assert p.locator('#restorationRun').is_disabled();first=snapshot();assert first['source']['rate']==24000 and first['source']['channels']==2 and http(url+'/tool-inputs/'+first['source']['id']+'.wav')[1]==A
            p.locator('#restorationDraft .taskModel').click();p.locator('#modelPicker .modelOption[value="'+key+'"]').wait_for();assert p.locator('#modelPicker .modelOption').count()==1 and 'Overtone' in p.locator('#modelPicker').inner_text()
            p.locator('#modelPicker .modelOption[value="'+key+'"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(key));assert models==[{'action':'load','id':key}]
            assert p.locator('#restorationDraft .taskModel span').inner_text()=='Overtone Small'
            p.locator('#restorationDraft .taskModel').click();assert 'Overtone Small Small' not in p.locator('#modelPicker').inner_text();p.keyboard.press('Escape')
            # Exact model integrity and external mode must never appear ready.
            rows[0]['integrity']='invalid';p.evaluate('refreshModel()');p.wait_for_function('document.querySelector("#restorationRun").disabled');assert ('Проверьте' if ru else 'Verify or repair') in p.locator('#restorationModelHint').inner_text()
            rows[0]['integrity']='verified';status['external']=True;p.evaluate('refreshModel()');p.wait_for_function('modelInfo.external===true');assert p.locator('#restorationRun').is_disabled()
            status['external']=False;p.evaluate('refreshModel()');p.wait_for_function('modelInfo.external===false && !document.querySelector("#restorationRun").disabled')
            # Actual durable SQLite barrier, projected onto the controlled
            # loaded model. No native request, new source or implicit model
            # selection; real acknowledgement restores only manual readiness.
            barrier={'version':1,'id':str(uuid.uuid4()),'jobId':str(uuid.uuid4()),'kind':'managed','scope':'restore','fileOwnerToken':str(uuid.uuid4()),'state':'unconfirmed','time':int(time.time()*1000),'ownerPid':os.getpid(),'ownerToken':str(uuid.uuid4())}
            with sqlite3.connect(root/'guppy.db') as db:db.execute('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)',('generationStopRecovery',json.dumps(barrier,separators=(',',':'))))
            before=len(writes);unchanged=snapshot();p.evaluate('refreshModel()');p.wait_for_function('generationRecoveryBlocked() && document.querySelector("#restorationRun").disabled')
            assert p.locator('#generationRecoveryStudio').is_visible() and p.locator('#restorationFile').is_enabled()
            assert ('Состояние сервера не подтверждено' if ru else 'Engine state unconfirmed') in p.locator('#restorationModelHint').inner_text()
            p.locator('#restorationRun').evaluate('e=>e.click()');assert len(writes)==before and snapshot()==unchanged
            wrong=p.request.post(url+'/api/stop-recovery',data={'id':str(uuid.uuid4()),'confirm':True});assert wrong.status==409
            p.locator('#generationRecoveryStudio button').click();dialog=p.locator('dialog.generationRecoveryConfirm');dialog.wait_for();assert ('аудиооперации' if ru else 'audio request') in dialog.inner_text();dialog.locator('input').check()
            with p.expect_request(lambda r:r.method=='POST' and r.url.endswith('/api/stop-recovery')) as ack:dialog.locator('button[type=submit]').click()
            assert ack.value.post_data_json=={'id':barrier['id'],'confirm':True}
            p.wait_for_function('!generationRecoveryBlocked() && !document.querySelector("#restorationRun").disabled')
            assert len(writes)==before and snapshot()==unchanged and models==[{'action':'load','id':key}]
            # Both profiles use native s2s, but distinct UI model/workspace.
            assert p.evaluate('taskModels("restore").map(x=>x.family)')==['overtone'] and p.evaluate('taskModels("s2s").map(x=>x.family)')==['voice_isolator'];tool('s2s');p.locator('#isolationRun').wait_for();assert p.locator('#isolationRun').is_disabled() and 'Overtone' not in p.locator('#isolationDraft .taskModel').inner_text();restoration()
            changed=action('upload',{'name':'Original refreshed stereo.wav','audio':base64.b64encode(A).decode()});before=len(writes);p.locator('#restorationRun').click();p.locator('#restorationNotice').wait_for(state='visible');p.wait_for_function('restorationSnapshot.source?.name==="Original refreshed stereo.wav"');assert len(writes)==before+1 and snapshot()['draft']['job'] is None
            p.locator('#restorationRun').focus();p.keyboard.press('Enter');wait_state('running');p.wait_for_function("document.activeElement.id==='restorationCancel'");assert p.locator('#restorationFile').is_disabled()
            p.locator('#queueBadge').click();p.locator('[data-job-task=restore][data-job-state=running]').wait_for();assert ('Восстановление аудио' if ru else 'Audio restoration') in p.locator('#jobsActiveList').inner_text();p.keyboard.press('Escape')
            done=req(furl+'/fixture/settle',{});wait_state('ready');result=done['result'];output=result['output'];rid=result['id'];assert output['id']==rid and result['task']=='s2s' and result['operation']=='audio-restoration' and output['rate']==48000 and output['channels']==2
            player=p.locator('#restorationOutputAudio');player.wait_for();p.wait_for_function('document.querySelector("#restorationOutputAudio")?.readyState>=1');assert player.evaluate('e=>e.duration')==1 and player.get_attribute('src')=='/tool-outputs/'+rid+'.wav';exact=http(url+'/tool-outputs/'+rid+'.wav')[1]
            with p.expect_download() as downloaded:p.locator('#restorationExport').click()
            assert downloaded.value.suggested_filename=='Original refreshed stereo-restored.wav' and Path(downloaded.value.path()).read_bytes()==exact
            assert http(url+'/tool-inputs/'+changed['source']['id']+'.wav')[1]==A and http(url+'/tool-inputs/'+first['source']['id']+'.wav')[1]==A
            p.locator('#restorationSourceAudio').evaluate('e=>e.play()');player.evaluate('e=>e.play()');p.wait_for_function('document.querySelector("#restorationSourceAudio").paused');player.evaluate('e=>e.pause()');assert ('48 кГц' if ru else '48 kHz') in p.locator('#restorationResult').inner_text() and ('стерео' if ru else 'stereo') in p.locator('#restorationResult').inner_text();assert not p.locator('#restorationResult [onclick*="Asr"]').count()
            snap('ready');p.locator('#queueBadge').click();p.locator('#jobsFileTab').click();p.locator('[data-job-task=restore][data-job-state=done]').wait_for();p.keyboard.press('Escape')
            p.locator('#restorationRun').click();wait_state('running');p.locator('#restorationCancel').click();wait_state('cancelling');assert p.locator('#restorationCancel').is_disabled() and p.locator('#restorationExport').is_enabled()
            cancelled=req(furl+'/fixture/settle',{});wait_state('cancelled');assert cancelled['result']['id']==rid
            p.locator('#restorationRun').click();wait_state('running');failed=req(furl+'/fixture/settle',{'bad':True});wait_state('error');assert failed['result']['id']==rid and p.locator('#restorationJob').evaluate('e=>e.classList.contains("asrError")') and p.locator('#restorationExport').is_enabled()
            p.evaluate("""() => {const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(f){if(f.name==='late.wav'){const self=this;window.releaseLate=()=>real.call(self,f);return;}return real.call(this,f);};}""")
            before=len(writes);p.locator('#restorationFile').set_input_files({'name':'late.wav','mimeType':'audio/wav','buffer':C});p.wait_for_function('typeof releaseLate==="function"');tool('vc');p.locator('#conversionRun').wait_for();restoration();p.evaluate('releaseLate()');p.wait_for_timeout(200);assert len(writes)==before and snapshot()['source']['id']==changed['source']['id']
            speech();assert p.locator('#turns textarea').first.input_value()==draft;restoration();assert snapshot()['result']['id']==rid and len(models)==1
            def recent():
                if not p.locator('#restorationRecent').evaluate('e=>e.open'):p.locator('#restorationRecent summary').click()
                p.locator('#restorationRecent button').first.click();p.wait_for_function('!restorationBusy')
            src=root/'tool-inputs'/f"{changed['source']['id']}.wav";kept=src.with_suffix('.keep');src.rename(kept);tool('vad');restoration();p.locator('#restorationSourceStatus').wait_for(state='visible');assert p.locator('#restorationRun').is_disabled() and p.locator('#restorationExport').is_enabled();kept.rename(src);recent();assert p.locator('#restorationRun').is_enabled()
            out=root/'tool-outputs'/f"{rid}.wav";kept=out.with_suffix('.keep');out.rename(kept);tool('vad');restoration();p.locator('#restorationOutputStatus').wait_for(state='visible');assert p.locator('#restorationExport').is_disabled() and p.locator('#restorationRun').is_enabled();kept.rename(out);recent();p.wait_for_function('!restorationOutputMissing()')
            # The reselected native player and the optional waveform also
            # validate this owner. Wait for both verified reads before
            # deliberately corrupting it, so this test isolates the explicit
            # download's integrity check rather than racing a native error.
            restored_player=p.locator('#restorationOutputAudio');restored_player.wait_for();restored_player.evaluate("e=>{e.preload='auto';e.load()}")
            p.wait_for_function("(()=>{const a=document.querySelector('#restorationOutputAudio');return a?.readyState>=2&&a.buffered.length&&a.buffered.end(a.buffered.length-1)>=a.duration-.01})()")
            preview=p.locator('#restorationResult .toolWaveOverview');preview.scroll_into_view_if_needed();preview.locator('svg:not([hidden])').wait_for()
            assert p.locator('#restorationExport').is_enabled()
            out.write_bytes(exact[:-1]+bytes([exact[-1]^1]));p.locator('#restorationExport').click();p.locator('#restorationOutputStatus').wait_for(state='visible');assert p.locator('#restorationExport').is_disabled();out.write_bytes(exact);recent();p.wait_for_function('!restorationOutputMissing()')
            # Library result reveals the correct workspace using fresh CAS, not isolation.
            click_page(p,"history");p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('tools');row=p.locator('[data-media-key="tool-outputs/'+rid+'"]');row.wait_for();assert ('Восстановленная запись' if ru else 'Restored recording') in row.inner_text()
            with p.expect_download() as download:row.locator('[data-media-action=download]').click()
            assert download.value.suggested_filename=='Original refreshed stereo-restored.wav' and Path(download.value.path()).read_bytes()==exact
            row.locator('[data-media-action=result]').click();p.locator('#restorationRun').wait_for();p.wait_for_function('restorationSnapshot?.result?.id==='+json.dumps(rid)+'&&!restorationBusy');assert p.locator('#restorationExport').is_enabled()
            click_page(p,"models");p.locator('#modelTaskFilter').select_option('restore');assert p.locator('#modelList .mmItem').count()==1 and 'Overtone' in p.locator('#modelList').inner_text();p.locator('#catalogTab').click();p.locator('#catalogResults [data-family=overtone]').wait_for();assert p.locator('#catalogResults .mmItem').count()==1
            p.locator('#modelTaskFilter').select_option('s2s');p.locator('#catalogResults [data-family=voice_isolator]').wait_for();assert p.locator('#catalogResults [data-family=overtone]').count()==0
            click_page(p,"speech");p.locator('#restorationRun').wait_for();assert p.locator('#restorationDraft input[type=range],#restorationDraft textarea,#restorationDraft input[type=number]').count()==0
            for width in (390,320):
                p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(100);p.locator('#restorationFile').scroll_into_view_if_needed();snap('inputs');p.locator('#restorationExport').scroll_into_view_if_needed();snap('output');assert p.locator('#restorationExport').bounding_box()['height']>=44
            assert models==[{'action':'load','id':key}] and not errors,(models,errors);print('PASS',lang,'1366/390/320: separate s2s model/workspace, upload/one 48k stereo result/download, CAS/cancel/error/missing files, real Jobs/Library, preserved TTS draft',flush=True)
            context.close();browser.close()
        finally:
            if app:app.terminate();app.wait(timeout=10)
            fixture.terminate();fixture.wait(timeout=10)
print('PASS Overtone Restoration actual Chromium with controlled native PCM; real native test separate')
