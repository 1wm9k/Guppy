"""Actual Guppy Chromium + real separationStudio CAS/storage/Jobs fixture.
The model load/status and native output are controlled; technical PCM WAV, not
native speech separation. Native F16 proof is a separate test.
"""
import base64,io,json,math,os,socket,sqlite3,struct,subprocess,tempfile,time,uuid,wave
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
def wav(rate,channels,freq):
    pcm=b''.join(struct.pack('<h',round(500*math.sin(2*math.pi*freq*i/rate)))*channels for i in range(rate))
    buf=io.BytesIO()
    with wave.open(buf,'wb') as w:w.setparams((channels,2,rate,0,'NONE','not compressed'));w.writeframes(pcm)
    return buf.getvalue()
A,B,C=wav(32000,2,167),wav(16000,1,191),wav(24000,1,231)
for lang in ('ru','en'):
    ru=lang=='ru';print(lang,flush=True)
    with tempfile.TemporaryDirectory(prefix='guppy-separation-ui-') as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/'state';root.mkdir();fixture_port=freeport();furl=f'http://127.0.0.1:{fixture_port}'
        fixture=subprocess.Popen(['node',str(repo/'app/test/fixtures/separation-ui-service.mjs'),str(root),str(fixture_port)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        app=None
        try:
            for i in range(250):
                try:req(furl+'/api/tools/separation');break
                except OSError:time.sleep(.04)
            else:raise RuntimeError('Conversion fixture unavailable')
            port=freeport();url=f'http://127.0.0.1:{port}';offline=temp/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline separation UI fixture');};")
            env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(temp/'no-engine')};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:
                    if req(url+'/api/install')['ready']:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError('Guppy unavailable')
            initial=req(url+'/api/status');rows=[]
            for family,id in [('mossformer2',key),('cosyvoice3','1'*20),('tinyasr','2'*20),('pulsevad','3'*20),('wespeaker','4'*20),('voice_isolator','5'*20),('meanvc2','6'*20)]:
                c=next(c for c in initial['catalog'] if c['family']==family);rows.append(dict(id=id,family=family,variant=c.get('variant'),quant=c['quant'],name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='unchecked'))
            status={**initial,'items':rows,'active':'1'*20,'family':'cosyvoice3','variant':None,'task':'tts','ready':True,'phase':'ready','changing':False,'external':False};models=[];writes=[];errors=[]
            def snapshot():return req(furl+'/api/tools/separation')
            def action(name,body):return req(furl+'/api/tools/separation/'+name,{**body,'draftToken':snapshot()['draftToken']})
            def proxy(route):
                parsed=urlsplit(route.request.url);endpoint=parsed.path+('?' + parsed.query if parsed.query else '')
                if parsed.path.endswith('/upload-wav'):return route.continue_()
                body=route.request.post_data_json if route.request.method=='POST' else None
                if body is not None:writes.append((parsed.path,body))
                code,data,content_type=http(furl+endpoint,body);route.fulfill(status=code,body=data,content_type=content_type)
            def model_status(route):
                job=snapshot()['draft']['job'];overview=req(furl+'/api/jobs-overview');status['busy']=bool(job and job['state'] in ('running','cancelling'));status['jobSummary']=overview['summary'];status['generationRecovery']=req(url+'/api/status')['generationRecovery'];route.fulfill(json=status)
            def model_action(route):
                body=route.request.post_data_json;models.append(body);assert body['action']=='load',body;row=next(r for r in rows if r['id']==body['id']);task={'mossformer2':'sep','meanvc2':'vc','cosyvoice3':'tts','tinyasr':'asr','pulsevad':'vad','wespeaker':'spk','voice_isolator':'s2s'}[row['family']];status.update(active=row['id'],family=row['family'],variant=row['variant'],task=task,ready=True,phase='ready');req(furl+'/fixture/model',{'ready':task=='sep'});route.fulfill(json={})
            browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));context=browser.new_context(locale='ru-RU' if ru else 'en-US',color_scheme='light' if ru else 'dark',viewport={'width':1366,'height':768},accept_downloads=True);p=context.new_page();p.set_default_timeout(12000);p.on('pageerror',lambda e:errors.append(str(e)))
            p.route('**/api/status',model_status);p.route('**/api/model',model_action);p.route('**/api/catalog',lambda r:r.fulfill(json={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0}));p.route('**/api/tools/separation**',proxy);p.route('**/api/jobs-overview?*',proxy)
            def wait_state(state):p.wait_for_function("separationSnapshot?.draft?.job?.state==="+json.dumps(state))
            def tool(next):
                click_route(p,next)
            def sep():
                tool('sep');p.locator('#separationRun').wait_for();p.wait_for_function('!separationBusy&&!separationReading')
            def speech():
                click_route(p,"tts");p.locator('#turns textarea').first.wait_for()
            def upload(name,data):
                p.locator('#separationFile').set_input_files({'name':name,'mimeType':'audio/wav','buffer':data});p.wait_for_function('!separationBusy&&!separationReading')
            def snap(name):
                assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert p.locator('.asrStudio').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert p.locator('#separationDraft').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                if p.viewport_size['width']<851:
                    for sel in ['.asrChooseFile:has(#separationFile)','#separationRun']:
                        assert p.locator(sel).bounding_box()['height']>=44,(sel,p.viewport_size)
                    assert mobile_task(p).is_visible() and mobile_task(p).inner_text()==p.evaluate("routeTitle()"),(lang,p.viewport_size,"current tool title absent")
                if shots:p.screenshot(path=str(Path(shots)/f'{lang}-{p.viewport_size["width"]}-{name}.png'))
            p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function("modelInfo?.active==="+json.dumps('1'*20));draft='Мой черновик' if ru else 'My original draft';p.locator('#turns textarea').first.fill(draft);p.evaluate('storage.flush()')
            sep();assert p.locator('#separationRun').is_disabled();snap('empty');assert not models
            assert ('Исходная запись' if ru else 'Source recording') in p.locator('#separationFile').get_attribute('aria-label')
            assert ('длительные записи' if ru else 'long recordings') in p.locator('#separationDraft').inner_text()
            upload('bad.wav',b'not a wav');p.locator('#separationNotice').wait_for(state='visible');assert not snapshot()['source'] and not models
            # Actual browser file selection above both legacy bounds.
            # Sparse local technical PCM: no copied user material, no model.
            large=temp/'long-recording.wav'
            with wave.open(str(large),'wb') as w:
                w.setparams((2,2,192000,0,'NONE','not compressed'));w._ensure_header_written(192000*2*2*36)
            with large.open('r+b') as out:
                out.seek(4);out.write(struct.pack('<I',36+192000*2*2*36))
                out.seek(40);out.write(struct.pack('<I',192000*2*2*36))
                out.seek(44);out.write(b"\x01\x02");out.truncate(44+192000*2*2*36)
            p.locator('#separationFile').set_input_files(str(large));p.wait_for_function('separationSnapshot.source?.name==="long-recording.wav"&&!separationBusy')
            loaded=snapshot();assert loaded['source']['duration']==36 and loaded['source']['size']>25*1024*1024 and not models
            assert (root/'tool-inputs'/f"{loaded['source']['id']}.wav").stat().st_size==large.stat().st_size
            snap('long-source')
            upload('Original mixed speech.wav',A);p.wait_for_function('separationSnapshot.source?.name==="Original mixed speech.wav"');p.locator('#separationNotice').wait_for(state='hidden');assert p.locator('#separationRun').is_disabled();first=snapshot();assert first['source']['rate']==32000 and first['source']['channels']==2
            assert http(url+'/tool-inputs/'+first['source']['id']+'.wav')[1]==A
            p.locator('#separationDraft .taskModel').click();picker=p.locator('#modelPicker .modelOption[value="'+key+'"]').wait_for();assert p.locator('#modelPicker .modelOption').count()==1
            assert p.locator('#modelPicker section h3').inner_text()=='MossFormer2' and 'SS 16K' in p.locator('#modelPicker .modelOption').inner_text()
            if shots:p.screenshot(path=str(Path(shots)/f'{lang}-1366-picker.png'))
            p.locator('#modelPicker .modelOption[value="'+key+'"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(key));assert models==[{'action':'load','id':key}]
            assert p.locator('#separationDraft .taskModel span').inner_text()=='MossFormer2 SS 16K'
            # Real durable scoped recovery barrier, projected onto the
            # controlled model readiness. Actual ACK may clear this exact
            # receipt, no implicit native request/action from the UI.
            barrier={'version':1,'id':str(uuid.uuid4()),'jobId':str(uuid.uuid4()),'kind':'managed','scope':'sep','fileOwnerToken':str(uuid.uuid4()),'state':'unconfirmed','time':int(time.time()*1000),'ownerPid':os.getpid(),'ownerToken':str(uuid.uuid4())}
            with sqlite3.connect(root/'guppy.db') as db:db.execute('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)',('generationStopRecovery',json.dumps(barrier,separators=(',',':'))))
            before=len(writes);unchanged=snapshot();p.evaluate('refreshModel()');p.wait_for_function('generationRecoveryBlocked() && document.querySelector("#separationRun").disabled')
            assert p.locator('#generationRecoveryStudio').is_visible() and p.locator('#separationFile').is_enabled()
            assert ('Состояние сервера не подтверждено' if ru else 'Engine state unconfirmed') in p.locator('#separationModelHint').inner_text()
            p.locator('#separationRun').evaluate('e=>e.click()');assert len(writes)==before and snapshot()==unchanged
            p.locator('#generationRecoveryStudio button').click();dialog=p.locator('dialog.generationRecoveryConfirm');dialog.wait_for();assert ('аудиооперации' if ru else 'audio request') in dialog.inner_text();assert dialog.locator('button[type=submit]').is_disabled();dialog.locator('input').check()
            with p.expect_request(lambda r:r.method=='POST' and r.url.endswith('/api/stop-recovery')) as ack:dialog.locator('button[type=submit]').click()
            assert ack.value.post_data_json=={'id':barrier['id'],'confirm':True}
            p.wait_for_function('!generationRecoveryBlocked() && !document.querySelector("#separationRun").disabled')
            assert len(writes)==before and snapshot()==unchanged and models==[{'action':'load','id':key}]
            # Competing writer stale CAS must refresh, never auto-start.
            changed=action('upload',{'name':'Original mixture stereo.wav','audio':base64.b64encode(A).decode()});before=len(writes);p.locator('#separationRun').click();p.locator('#separationNotice').wait_for(state='visible');p.wait_for_function('separationSnapshot.source?.name==="Original mixture stereo.wav"');assert len(writes)==before+1 and writes[-1][0].endswith('/start');assert snapshot()['draft']['job'] is None
            p.locator('#separationRun').focus();p.keyboard.press('Enter');wait_state('running');p.wait_for_function("document.activeElement.id==='separationCancel'");assert p.locator('#separationFile').is_disabled();assert writes[-1][1]['sourceId']==changed['source']['id'];p.locator('#separationNotice').wait_for(state='hidden')
            p.locator('#queueBadge').click();p.locator('[data-job-task=sep][data-job-state=running]').wait_for();assert ('Разделение речи' if ru else 'Speech separation') in p.locator('#jobsActiveList').inner_text();p.keyboard.press('Escape')
            done=req(furl+'/fixture/settle',{});wait_state('ready');result=done['result'];outputs=result['outputs'];ids=[o['id'] for o in outputs];assert [o['lane'] for o in outputs]==['speaker_1','speaker_2'] and len(set(ids+[result['id'],changed['source']['id']]))==4
            assert all(o['rate']==16000 and o['channels']==1 for o in outputs);assert p.locator('#separationResult').evaluate('e=>{const r=e.getBoundingClientRect(),v=e.closest(".asrStudio").getBoundingClientRect();return r.top>=v.top-1&&r.bottom<=v.bottom+1}')
            exact=[]
            for n,o in enumerate(outputs,1):
                player=p.locator('#separationTrackAudio'+str(n));player.wait_for();p.wait_for_function('document.querySelector("#separationTrackAudio'+str(n)+'")?.readyState>=1');assert player.evaluate('e=>e.duration')==1 and player.get_attribute('src')=='/tool-outputs/'+o['id']+'.wav'
                exact.append(http(url+'/tool-outputs/'+o['id']+'.wav')[1])
                with p.expect_download() as downloaded:p.locator('#separationExport'+str(n)).click()
                assert downloaded.value.suggested_filename=='Original mixture stereo-track-'+str(n)+'.wav' and Path(downloaded.value.path()).read_bytes()==exact[-1]
            assert exact[0]!=exact[1] and http(url+'/tool-outputs/'+result['id']+'.wav')[0]==404
            assert http(url+'/tool-inputs/'+changed['source']['id']+'.wav')[1]==A and http(url+'/tool-inputs/'+first['source']['id']+'.wav')[1]==A
            p.locator('#separationTrackAudio1').evaluate('e=>e.play()');p.locator('#separationTrackAudio2').evaluate('e=>e.play()');p.wait_for_function('document.querySelector("#separationTrackAudio1").paused');p.locator('#separationTrackAudio2').evaluate('e=>e.pause()')
            assert ('не идентификация' if ru else 'not speaker identities') in p.locator('#separationResult').inner_text()
            p.locator('.separationWorkspace').evaluate('e=>e.scrollTop=0');snap('ready');p.locator('#queueBadge').click();p.locator('#jobsFileTab').click();p.locator('[data-job-task=sep][data-job-state=done]').wait_for();assert p.locator('#jobsFileList .jobsRow').count()==7;p.keyboard.press('Escape')
            # Cancel and malformed single lane retain both last complete owners.
            p.locator('#separationRun').click();wait_state('running');p.locator('#separationCancel').click();wait_state('cancelling');assert p.locator('#separationCancel').is_disabled();assert all(p.locator('#separationExport'+str(n)).is_enabled() for n in (1,2));p.locator('#queueBadge').click();p.locator('[data-job-task=sep][data-job-state=cancelling]').wait_for();p.keyboard.press('Escape')
            cancelled=req(furl+'/fixture/settle',{});wait_state('cancelled');assert cancelled['result']['id']==result['id']
            p.locator('#separationRun').click();wait_state('running');failed=req(furl+'/fixture/settle',{'bad':True});wait_state('error');assert failed['result']['id']==result['id'] and p.locator('#separationJob').evaluate('e=>e.classList.contains("asrError")');assert all(p.locator('#separationExport'+str(n)).is_enabled() for n in (1,2))
            # Late FileReader cannot overwrite a detached/new tool view.
            p.evaluate("""() => {const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(f){if(f.name==='late.wav'){const self=this;window.releaseLate=()=>real.call(self,f);return;}return real.call(this,f);};}""");before=len(writes);p.locator('#separationFile').set_input_files({'name':'late.wav','mimeType':'audio/wav','buffer':C});p.wait_for_function('typeof releaseLate==="function"');tool('vc');p.locator('#conversionRun').wait_for();sep();p.evaluate('releaseLate()');p.wait_for_timeout(200);assert len(writes)==before and snapshot()['source']['id']==changed['source']['id']
            tool('vad');p.locator('#toolRun').wait_for();sep();speech();assert p.locator('#turns textarea').first.input_value()==draft;sep();assert snapshot()['result']['id']==result['id'] and len(models)==1
            # Missing source leaves both independently valid outputs; one missing
            # lane does not hide, substitute, or disable the other.
            source_path=root/'tool-inputs'/f"{changed['source']['id']}.wav";kept=source_path.with_suffix('.keep');source_path.rename(kept);tool('spk');sep();p.locator('#separationSourceStatus').wait_for(state='visible');assert p.locator('#separationRun').is_disabled() and p.locator('#separationExport1').is_enabled() and p.locator('#separationExport2').is_enabled();kept.rename(source_path)
            def recent():
                if not p.locator('#separationRecent').evaluate('e=>e.open'):p.locator('#separationRecent summary').click()
                p.locator('#separationRecent button').first.click();p.wait_for_function('!separationBusy')
            recent();assert p.locator('#separationRun').is_enabled()
            out_path=root/'tool-outputs'/f"{ids[1]}.wav";kept=out_path.with_suffix('.keep');out_path.rename(kept);tool('spk');sep();p.locator('#separationTrackStatus2').wait_for(state='visible');assert p.locator('#separationExport2').is_disabled() and p.locator('#separationExport1').is_enabled()
            with p.expect_download() as download:p.locator('#separationExport1').click()
            assert Path(download.value.path()).read_bytes()==exact[0]
            kept.rename(out_path);recent();p.wait_for_function('!separationOutputMissing("speaker_2")');assert p.locator('#separationExport2').is_enabled()
            # Same-size physical corruption is caught by actual protected GET,
            # even if the status poll only checked presence/size.
            out_path.write_bytes(exact[1][:-1]+bytes([exact[1][-1]^1]));p.locator('#separationExport2').click();p.locator('#separationTrackStatus2').wait_for(state='visible');assert p.locator('#separationExport2').is_disabled() and p.locator('#separationExport1').is_enabled();out_path.write_bytes(exact[1]);recent();p.wait_for_function('!separationOutputMissing("speaker_2")')
            # Broken pair lineage is not a valid single output. Both players
            # disappear, while the source stays and the explicit rerun is safe.
            with sqlite3.connect(root/'guppy.db') as db:
                original=db.execute("SELECT value FROM media WHERE kind='tool-results' AND id=?",(result['id'],)).fetchone()[0];broken=json.loads(original);broken['outputs']=[broken['outputs'][0]];db.execute("UPDATE media SET value=? WHERE kind='tool-results' AND id=?",(json.dumps(broken),result['id']))
            tool('spk');sep();p.wait_for_function('separationSnapshot.resultUnavailable===true');assert p.locator('#separationResult .asrError').is_visible() and p.locator('#separationResult audio,#separationResult button').count()==0 and p.locator('#separationRun').is_enabled()
            with sqlite3.connect(root/'guppy.db') as db:db.execute("UPDATE media SET value=? WHERE kind='tool-results' AND id=?",(original,result['id']))
            tool('spk');sep();p.wait_for_function('separationSnapshot.result?.id==='+json.dumps(result['id']));recent();assert p.locator('#separationExport1').is_enabled() and p.locator('#separationExport2').is_enabled()
            # A second valid pair (including a silent lane) is still two owners,
            # and the first pair remains in History. Capture exact clicked ID
            # even if a different pair gets selected before download settles.
            p.locator('#separationRun').click();wait_state('running');second=req(furl+'/fixture/settle',{'silent':True});wait_state('ready');r2=second['result'];assert r2['id']!=result['id'] and len(second['recent'])==2 and all(p.locator('#separationExport'+str(n)).is_enabled() for n in (1,2))
            p.evaluate("""() => {const actual=fetch;window.fetch=(url,options)=>String(url).includes('/tool-outputs/')&&options?.cache==="no-store"&&!options?.signal?new Promise((resolve,reject)=>{window.releaseTrack=()=>actual(url,options).then(resolve,reject);}):actual(url,options)}""")
            p.locator('#separationExport2').click();p.wait_for_function('typeof releaseTrack==="function"');p.locator('#separationRecent button').last.click();p.wait_for_function('separationSnapshot.result.id==='+json.dumps(result['id'])+'&&!separationBusy')
            with p.expect_download() as download:p.evaluate('releaseTrack()')
            expected_silent=http(url+'/tool-outputs/'+r2['outputs'][1]['id']+'.wav')[1];assert expected_silent!=exact[1] and Path(download.value.path()).read_bytes()==expected_silent
            # Exact actual Library rows and lane filenames, typed pair link,
            # fresh CAS on initial reveal after page reload.
            p.evaluate('window.releaseLate=undefined');p.locator('#separationFile').set_input_files({'name':'late.wav','mimeType':'audio/wav','buffer':C});p.wait_for_function('typeof releaseLate==="function"');before=len(writes)
            click_page(p,"history");p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('tools');row=p.locator('[data-media-key="tool-outputs/'+ids[0]+'"]');row.wait_for();assert row.count()==1 and ('Дорожка 1' if ru else 'Track 1') in row.inner_text()
            row2=p.locator('[data-media-key="tool-outputs/'+ids[1]+'"]');row2.wait_for();assert ('Дорожка 2' if ru else 'Track 2') in row2.inner_text()
            row.locator('[data-media-action=result]').click();p.locator('#separationRun').wait_for();p.wait_for_function('!separationBusy&&!separationReading');p.evaluate('releaseLate()');p.wait_for_timeout(200);assert len(writes)==before+1 and writes[-1][0].endswith('/select') and snapshot()['result']['id']==result['id']
            click_page(p,"history");p.locator('.historyModes button').nth(1).click() if not p.locator('#mediaFiles').count() else None;p.locator('#mediaFilter').select_option('tools');row.wait_for()
            p.reload();p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('tools');row.wait_for()
            with p.expect_download() as download:row.locator('[data-media-action=download]').click()
            assert download.value.suggested_filename=='Original mixture stereo-track-1.wav' and Path(download.value.path()).read_bytes()==exact[0]
            row2.wait_for();row2.locator('[data-media-action=result]').click();p.locator('#separationRun').wait_for();p.wait_for_function('separationSnapshot?.result?.id==='+json.dumps(result['id'])+'&&!separationBusy');assert p.locator('#separationExport1').is_enabled() and p.locator('#separationExport2').is_enabled()
            click_page(p,"models");p.locator('#modelTaskFilter').select_option('sep');assert p.locator('#modelList .mmItem').count()==1 and 'MossFormer2' in p.locator('#modelList').inner_text();p.locator('#catalogTab').click();p.locator('#catalogResults [data-family=mossformer2]').wait_for();assert p.locator('#catalogResults .mmItem').count()==1;assert not models[1:]
            click_page(p,"speech");p.locator('#separationRun').wait_for();assert p.locator('#separationDraft input[type=range],#separationDraft textarea,#separationDraft [name=style],#separationDraft input[type=number]').count()==0
            for width in (390,320):
                p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(100);p.locator('#separationFile').scroll_into_view_if_needed();snap('inputs');p.locator('#separationExport1').scroll_into_view_if_needed();snap('output');p.locator('#separationExport2').scroll_into_view_if_needed();snap('track2')
                assert all(p.locator('#separationExport'+str(n)).bounding_box()['height']>=44 for n in (1,2))
            assert not errors,errors;print('PASS',lang,'actual separation CAS, independent two owners, controlled PCM, stale/cancel/error/missing media, exact pair History/Jobs/model filter, draft and 1366/390/320',flush=True);context.close();browser.close()
        finally:
            if app:app.terminate();app.wait(timeout=10)
            fixture.terminate();fixture.wait(timeout=10)
print('PASS MossFormer2 real browser with controlled technical-WAV native fixture; no model inference')
