"""Actual Guppy Chromium + real conversionStudio CAS/storage/Jobs fixture.
The model load/status and native output are controlled; technical PCM WAV, not
native speech synthesis or conversion. Native Q4 proof is a separate test.
"""
import base64,io,json,math,os,socket,struct,subprocess,tempfile,time,wave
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
    with tempfile.TemporaryDirectory(prefix='guppy-conversion-ui-') as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/'state';root.mkdir();fixture_port=freeport();furl=f'http://127.0.0.1:{fixture_port}'
        fixture=subprocess.Popen(['node',str(repo/'app/test/fixtures/conversion-ui-service.mjs'),str(root),str(fixture_port)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        app=None
        try:
            for i in range(250):
                try:req(furl+'/api/tools/conversion');break
                except OSError:time.sleep(.04)
            else:raise RuntimeError('Conversion fixture unavailable')
            port=freeport();url=f'http://127.0.0.1:{port}';offline=temp/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline conversion UI fixture');};")
            env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(temp/'no-engine')};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:
                    if req(url+'/api/install')['ready']:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError('Guppy unavailable')
            initial=req(url+'/api/status');rows=[]
            for family,id in [('meanvc2',key),('cosyvoice3','1'*20),('tinyasr','2'*20),('pulsevad','3'*20),('wespeaker','4'*20),('voice_isolator','5'*20)]:
                c=next(c for c in initial['catalog'] if c['family']==family);rows.append(dict(id=id,family=family,variant=c.get('variant'),quant=c['quant'],name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='unchecked'))
            status={**initial,'items':rows,'active':'1'*20,'family':'cosyvoice3','variant':None,'task':'tts','ready':True,'phase':'ready','changing':False,'external':False};models=[];writes=[];errors=[]
            def snapshot():return req(furl+'/api/tools/conversion')
            def action(name,body):return req(furl+'/api/tools/conversion/'+name,{**body,'draftToken':snapshot()['draftToken']})
            def proxy(route):
                parsed=urlsplit(route.request.url);endpoint=parsed.path+('?' + parsed.query if parsed.query else '')
                body=route.request.post_data_json if route.request.method=='POST' else None
                if body is not None:writes.append((parsed.path,body))
                code,data,content_type=http(furl+endpoint,body);route.fulfill(status=code,body=data,content_type=content_type)
            def model_status(route):
                job=snapshot()['draft']['job'];overview=req(furl+'/api/jobs-overview');status['busy']=bool(job and job['state'] in ('running','cancelling'));status['jobSummary']=overview['summary'];route.fulfill(json=status)
            def model_action(route):
                body=route.request.post_data_json;models.append(body);assert body['action']=='load',body;row=next(r for r in rows if r['id']==body['id']);task={'meanvc2':'vc','cosyvoice3':'tts','tinyasr':'asr','pulsevad':'vad','wespeaker':'spk','voice_isolator':'s2s'}[row['family']];status.update(active=row['id'],family=row['family'],variant=row['variant'],task=task,ready=True,phase='ready');req(furl+'/fixture/model',{'ready':task=='vc'});route.fulfill(json={})
            browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));context=browser.new_context(locale='ru-RU' if ru else 'en-US',color_scheme='light' if ru else 'dark',viewport={'width':1366,'height':768},accept_downloads=True);p=context.new_page();p.set_default_timeout(12000);p.on('pageerror',lambda e:errors.append(str(e)))
            p.route('**/api/status',model_status);p.route('**/api/model',model_action);p.route('**/api/catalog',lambda r:r.fulfill(json={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0}));p.route('**/api/tools/conversion**',proxy);p.route('**/api/jobs-overview?*',proxy)
            def wait_state(state):p.wait_for_function("conversionSnapshot?.draft?.job?.state==="+json.dumps(state))
            def tool(next):
                click_route(p,next)
            def vc():
                tool('vc');p.locator('#conversionRun').wait_for();p.wait_for_function('!conversionBusy&&!conversionReading')
            def speech():
                click_route(p,"tts");p.locator('#turns textarea').first.wait_for()
            def upload(slot,name,data):
                p.locator('#conversionFile'+slot.upper()).set_input_files({'name':name,'mimeType':'audio/wav','buffer':data});p.wait_for_function('!conversionBusy&&!conversionReading')
            def snap(name):
                assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert p.locator('.asrStudio').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert p.locator('#conversionDraft').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                if p.viewport_size['width']<851:
                    for sel in ['.asrChooseFile:has(#conversionFileA)','.asrChooseFile:has(#conversionFileB)','#conversionRun','#conversionAdvanced summary']:
                        assert p.locator(sel).bounding_box()['height']>=44,(sel,p.viewport_size)
                    assert mobile_task(p).is_visible() and mobile_task(p).inner_text()==p.evaluate("routeTitle()"),(lang,p.viewport_size,"current tool title absent")
                if shots:p.screenshot(path=str(Path(shots)/f'{lang}-{p.viewport_size["width"]}-{name}.png'))
            p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function("modelInfo?.active==="+json.dumps('1'*20));draft='Мой черновик' if ru else 'My original draft';p.locator('#turns textarea').first.fill(draft);p.evaluate('storage.flush()')
            vc();assert p.locator('#conversionRun').is_disabled() and not p.locator('#conversionAdvanced').evaluate('e=>e.open');snap('empty');assert not models
            # Explicit roles, no automatic model load. Strict bad input scoped notice.
            assert ('Исходная речь' if ru else 'Source speech') in p.locator('#conversionFileA').get_attribute('aria-label') and ('Референс' if ru else 'Target voice') in p.locator('#conversionFileB').get_attribute('aria-label')
            upload('a','bad.wav',b'not a wav');p.locator('#conversionNotice').wait_for(state='visible');assert not snapshot()['sourceA'] and not models
            upload('a','Source long stereo.wav',A);p.wait_for_function('conversionSnapshot.sourceA?.name==="Source long stereo.wav"');p.locator('#conversionNotice').wait_for(state='hidden');assert p.locator('#conversionRun').is_disabled();p.locator('#conversionAdvanced summary').click();seed=p.locator('#conversionSeed');assert seed.input_value()=='42';seed.fill('0')
            upload('b','Target voice.wav',B);p.wait_for_function('conversionSnapshot.sourceB?.name==="Target voice.wav"');assert seed.input_value()=='0' and p.locator('#conversionRun').is_disabled();first=snapshot();assert first['sourceA']['rate']==32000 and first['sourceA']['channels']==2 and first['sourceB']['rate']==16000
            assert http(url+'/tool-inputs/'+first['sourceA']['id']+'.wav')[1]==A and http(url+'/tool-inputs/'+first['sourceB']['id']+'.wav')[1]==B
            # Explicit model selection via task-filtered picker, not navigation.
            p.locator('#conversionDraft .taskModel').click();p.locator('#modelPicker .modelOption[value="'+key+'"]').wait_for();assert p.locator('#modelPicker .modelOption').count()==1;p.locator('#modelPicker .modelOption[value="'+key+'"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(key));assert models==[{'action':'load','id':key}]
            seed.fill('-1');assert p.locator('#conversionRun').is_disabled();p.locator('#conversionSeedError').wait_for(state='visible');seed.fill('4294967296');assert p.locator('#conversionRun').is_disabled();seed.fill('0');assert p.locator('#conversionRun').is_enabled()
            # A different writer changes a real backend draft. Stale submit
            # fails, gets one fresh GET, never auto-starts or overwrites inputs.
            changed=action('upload',{'slot':'b','name':'New target.wav','audio':base64.b64encode(C).decode()});before=len(writes);p.locator('#conversionRun').click();p.locator('#conversionNotice').wait_for(state='visible');p.wait_for_function('conversionSnapshot.sourceB?.name==="New target.wav"');assert len(writes)==before+1 and writes[-1][0].endswith('/start');assert snapshot()['draft']['job'] is None and seed.input_value()=='0'
            p.locator('#conversionRun').focus();p.keyboard.press('Enter');wait_state('running');p.wait_for_function("document.activeElement.id==='conversionCancel'");assert p.locator('#conversionFileA').is_disabled() and p.locator('#conversionFileB').is_disabled() and seed.is_disabled();assert writes[-1][1]['seed']==0 and writes[-1][1]['sourceAId']==first['sourceA']['id'] and writes[-1][1]['sourceBId']==changed['sourceB']['id'];p.locator('#conversionNotice').wait_for(state='hidden')
            p.locator('#queueBadge').click();p.locator('[data-job-task=vc][data-job-state=running]').wait_for();assert ('Преобразование голоса' if ru else 'Voice conversion') in p.locator('#jobsActiveList').inner_text();p.keyboard.press('Escape')
            done=req(furl+'/fixture/settle',{});wait_state('ready');result=done['result'];assert result['seed']==0 and result['output']['rate']==16000 and result['output']['channels']==1;assert p.locator('#conversionResult').evaluate('e=>{const r=e.getBoundingClientRect(),v=e.closest(".asrStudio").getBoundingClientRect();return r.top>=v.top-1&&r.bottom<=v.bottom+1}');player=p.locator('#conversionOutputAudio');player.wait_for();p.wait_for_function('document.querySelector("#conversionOutputAudio")?.readyState>=1');assert player.evaluate('e=>e.duration')==1
            out=http(url+'/tool-outputs/'+result['id']+'.wav')[1];assert http(url+'/tool-inputs/'+first['sourceA']['id']+'.wav')[1]==A and http(url+'/tool-inputs/'+changed['sourceB']['id']+'.wav')[1]==C
            with p.expect_download() as downloaded:p.locator('#conversionExport').click()
            assert downloaded.value.suggested_filename=='Source long stereo-converted.wav' and Path(downloaded.value.path()).read_bytes()==out
            p.locator('.conversionWorkspace').evaluate('e=>e.scrollTop=0');snap('ready');p.locator('#queueBadge').click();p.locator('#jobsFileTab').click();p.locator('[data-job-task=vc][data-job-state=done]').wait_for();assert p.locator('#jobsFileList .jobsRow').count()==6;p.keyboard.press('Escape')
            # Cancellation waits for current native request, then old valid
            # result remains; bad native output also preserves that result.
            seed.fill('42');p.locator('#conversionRun').click();wait_state('running');p.locator('#conversionCancel').click();wait_state('cancelling');assert p.locator('#conversionCancel').is_disabled() and p.locator('#conversionExport').is_enabled();p.locator('#queueBadge').click();p.locator('[data-job-task=vc][data-job-state=cancelling]').wait_for();p.keyboard.press('Escape');cancelled=req(furl+'/fixture/settle',{});wait_state('cancelled');assert cancelled['result']['id']==result['id'];assert p.locator('#conversionExport').is_enabled()
            p.locator('#conversionRun').click();wait_state('running');failed=req(furl+'/fixture/settle',{'bad':True});wait_state('error');assert failed['result']['id']==result['id'] and p.locator('#conversionExport').is_enabled() and p.locator('#conversionJob').evaluate('e=>e.classList.contains("asrError")')
            # A late FileReader on a detached view cannot submit into the new view.
            p.evaluate("""() => {const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(f){if(f.name==='late.wav'){const self=this;window.releaseLate=()=>real.call(self,f);return;}return real.call(this,f);};}""");before=len(writes);p.locator('#conversionFileA').set_input_files({'name':'late.wav','mimeType':'audio/wav','buffer':C});p.wait_for_function('typeof releaseLate==="function"');tool('spk');p.locator('#similarityRun').wait_for();vc();p.evaluate('releaseLate()');p.wait_for_timeout(200);assert len(writes)==before and snapshot()['sourceA']['id']==first['sourceA']['id']
            # Existing file tasks and TTS draft remain independent; no model actions.
            tool('vad');p.locator('#toolRun').wait_for();vc();speech();assert p.locator('#turns textarea').first.input_value()==draft;vc();assert snapshot()['result']['id']==result['id'] and len(models)==1
            # Missing input does not disable a separately valid derived output.
            source_path=root/'tool-inputs'/f"{changed['sourceB']['id']}.wav";kept=source_path.with_suffix('.keep');source_path.rename(kept);tool('spk');vc();p.locator('#conversionSourceStatusB').wait_for(state='visible');assert p.locator('#conversionRun').is_disabled() and p.locator('#conversionExport').is_enabled();kept.rename(source_path)
            # Explicit recent selection rechecks media and restores stored Seed 0.
            p.locator('#conversionRecent summary').click();p.locator('#conversionRecent button').first.click();p.wait_for_function('conversionSnapshot.result?.id==='+json.dumps(result['id'])+'&&!conversionBusy');assert seed.input_value()=='0' and p.locator('#conversionRun').is_enabled()
            out_path=root/'tool-outputs'/f"{result['id']}.wav";kept=out_path.with_suffix('.keep');out_path.rename(kept);tool('spk');vc();p.locator('#conversionOutputStatus').wait_for(state='visible');assert p.locator('#conversionExport').is_disabled();kept.rename(out_path);p.locator('#conversionRecent summary').click();p.locator('#conversionRecent button').first.click();p.wait_for_function('!conversionBusy&&!conversionOutputMissing()');assert p.locator('#conversionExport').is_enabled()
            # Actual media owners/typed links from Guppy's server, first History
            # reveal after reload must fetch a fresh CAS token before selecting.
            p.evaluate('window.releaseLate=undefined');p.locator('#conversionFileA').set_input_files({'name':'late.wav','mimeType':'audio/wav','buffer':C});p.wait_for_function('typeof releaseLate==="function"');before=len(writes)
            click_page(p,"history");p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('tools');row=p.locator('[data-media-key="tool-outputs/'+result['id']+'"]');row.wait_for();assert row.count()==1 and ('Референс: ' if ru else 'Target: ') in row.inner_text()
            row.locator('[data-media-action=result]').click();p.locator('#conversionRun').wait_for();p.wait_for_function('!conversionBusy&&!conversionReading');p.evaluate('releaseLate()');p.wait_for_timeout(200);assert len(writes)==before+1 and writes[-1][0].endswith('/select') and snapshot()['sourceA']['id']==first['sourceA']['id']
            click_page(p,"history");p.locator('.historyModes button').nth(1).click() if not p.locator('#mediaFiles').count() else None;p.locator('#mediaFilter').select_option('tools');row.wait_for()
            with p.expect_download() as download:row.locator('[data-media-action=download]').click()
            assert download.value.suggested_filename=='Source long stereo-converted.wav' and Path(download.value.path()).read_bytes()==out
            p.reload();p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('tools');row.wait_for();row.locator('[data-media-action=result]').click();p.locator('#conversionRun').wait_for();p.wait_for_function('conversionSnapshot?.result?.id==='+json.dumps(result['id'])+'&&!conversionBusy');assert p.locator('#conversionSeed').input_value()=='0'
            # Real model manager installed/catalog filters isolate vc and show no
            # inappropriate synthesis/clone capability.
            click_page(p,"models");p.locator('#modelTaskFilter').select_option('vc');assert p.locator('#modelList .mmItem').count()==1 and 'MeanVC2' in p.locator('#modelList').inner_text();p.locator('#catalogTab').click();p.locator('#catalogResults [data-family=meanvc2]').wait_for();assert p.locator('#catalogResults .mmItem').count()==1;assert not models[1:]
            click_page(p,"speech");p.locator('#conversionRun').wait_for();forbidden=p.locator('#conversionDraft input[type=range],#conversionDraft textarea,#conversionDraft [name=style]');assert forbidden.count()==0
            for width in (390,320):
                p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(100);p.locator('#conversionFileA').scroll_into_view_if_needed();snap('inputs');p.locator('#conversionExport').scroll_into_view_if_needed();snap('output');assert p.locator('#conversionExport').bounding_box()['height']>=44
            assert not errors,errors;print('PASS',lang,'actual conversion CAS, dual original owners, controlled native result, cancellation/error/missing media, History/Jobs/model filter, draft and 1366/390/320',flush=True);context.close();browser.close()
        finally:
            if app:app.terminate();app.wait(timeout=10)
            fixture.terminate();fixture.wait(timeout=10)
print('PASS MeanVC2 real browser with controlled technical-WAV native fixture; no model inference')
