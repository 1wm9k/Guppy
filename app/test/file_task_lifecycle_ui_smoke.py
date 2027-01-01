"""Actual Guppy HTTP/Chromium, two processes sharing disposable SQLite.
Only the owner service's native replies and model readiness are controlled.
No model artifacts or user recordings. Tests all four older tool clients.
"""
import io,json,os,socket,sqlite3,struct,subprocess,tempfile,time,uuid,wave
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2];runtime=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',repo)).resolve();key='1234567890abcdef1234';shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
configs=[('vad','tool','refreshTools','/api/tools','pulsevad','toolDraft:vad'),('s2s','isolation','refreshIsolation','/api/tools/isolation','voice_isolator','toolDraft:isolation'),('diar','diar','refreshDiar','/api/tools/diarization','nemotron_3_diar','toolDraft:diar'),('spk','similarity','refreshSimilarity','/api/tools/similarity','wespeaker','toolDraft:similarity')]
def freeport():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def http(url,body=None):
    q=Request(url,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'})
    try:
        with urlopen(q,timeout=10) as r:return r.status,r.read(),r.headers.get('Content-Type','')
    except HTTPError as e:return e.code,e.read(),e.headers.get('Content-Type','')
def req(url,body=None):
    code,data,_=http(url,body);assert code==200,(url,code,data);return json.loads(data)
def wav(value):
    out=io.BytesIO()
    with wave.open(out,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(struct.pack('<h',value)*16000)
    return out.getvalue()
A,B=wav(400),wav(600)
with tempfile.TemporaryDirectory(prefix='guppy-file-life-ui-') as tmp,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for lang in ('ru','en'):
        ru=lang=='ru';root=Path(tmp)/lang;root.mkdir();fp,port=freeport(),freeport();furl,url=f'http://127.0.0.1:{fp}',f'http://127.0.0.1:{port}';fixture=None;app=None
        offline=root/'offline.mjs';offline.write_text("const f=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return f(u,o);throw Error('offline tool lifecycle UI fixture');};")
        try:
            fixture=subprocess.Popen(['node',str(repo/'app/test/fixtures/file-task-lifecycle-ui-service.mjs'),str(root),str(fp)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:req(furl+'/api/tools');break
                except OSError:time.sleep(.03)
            else:raise RuntimeError('Fixture unavailable')
            app=subprocess.Popen(['node','--import',str(offline),str(runtime/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine')},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:
                    if req(url+'/api/install')['ready']:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError('Guppy unavailable')
            initial=req(url+'/api/status');status={**initial,'active':key,'items':[],'ready':True,'phase':'ready','changing':False,'external':False};errors=[];actions=[]
            ctxA=browser.new_context(locale='ru-RU' if ru else 'en-US',viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark');ctxB=browser.new_context(locale='ru-RU' if ru else 'en-US',viewport={'width':390,'height':844})
            owner,other=ctxA.new_page(),ctxB.new_page()
            for page in (owner,other):
                page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:actions.append(r.url) if r.method=='POST' and r.url.endswith('/api/model') else None)
            def proxy(route):
                parsed=urlsplit(route.request.url);endpoint=parsed.path+('?' +parsed.query if parsed.query else '');body=route.request.post_data_json if route.request.method=='POST' else None
                code,data,mime=http(furl+endpoint,body);route.fulfill(status=code,body=data,content_type=mime)
            def model_status(route):
                overview=req(furl+'/api/jobs-overview');route.fulfill(json={**status,'busy':bool(overview['summary']['total']),'jobSummary':overview['summary']})
            owner.route('**/api/status',model_status);owner.route('**/api/tools',proxy);owner.route('**/api/tools/**',proxy);owner.route('**/api/jobs-overview?*',proxy)
            # Select the actual model profile for each tool without any native
            # load. The other browser always uses the real Guppy server.
            for which,prefix,refresh,route,family,config in configs:
                c=next(c for c in initial['catalog'] if c['family']==family)
                status.update(task=which,family=family,variant=c.get('variant'),items=[dict(id=key,family=family,variant=c.get('variant'),quant=c['quant'],name=c['name'],file='/QA/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='verified')])
                for page in (owner,other):
                    if page.url=='about:blank':
                        page.goto(url);page.wait_for_selector('#turns textarea')
                    click_route(page,which);page.wait_for_function(f'{prefix}Snapshot?.draftToken?.length===64');page.evaluate(f'{refresh}()')
                owner.evaluate('refreshModel()')
                file_id=f'#{prefix}File'+('A' if which=='spk' else '')
                slot='sourceAId' if which=='spk' else 'sourceId'
                def draft(base):return req(base+route)
                def upload(page,name,data,selector=file_id):
                    page.locator(selector).set_input_files({'name':name,'mimeType':'audio/wav','buffer':data})
                def wait_owner_name(name,source='sourceA' if which=='spk' else 'source'):
                    owner.wait_for_function(f'{prefix}Snapshot?.{source}?.name==='+json.dumps(name))
                upload(owner,'Older original.wav',A);wait_owner_name('Older original.wav');older=draft(furl)
                # Both views now have identical selection. The owner replaces
                # it. The stale other browser's upload must fail and refresh,
                # not silently register/replace with its outdated selection.
                other.evaluate(f'{refresh}()');other.wait_for_function(f'{prefix}Snapshot?.draft?.{slot}==='+json.dumps(older['draft'][slot]));old_token=other.evaluate(f'{prefix}Snapshot.draftToken')
                upload(owner,'Newer original.wav',B);wait_owner_name('Newer original.wav');newer=draft(furl);assert newer['draftToken']!=old_token
                with sqlite3.connect(root/'guppy.db') as db:before=db.execute("SELECT count(*) FROM media WHERE kind='tool-inputs'").fetchone()[0]
                upload(other,'Stale rejected.wav',A);other.locator(f'#{prefix}Notice').wait_for(state='visible');assert ('Выбор записи изменился' if ru else 'Recording selection changed') in other.locator(f'#{prefix}Notice').inner_text();other.wait_for_function(f'{prefix}Snapshot?.draft?.{slot}==='+json.dumps(newer['draft'][slot]));
                with sqlite3.connect(root/'guppy.db') as db:assert db.execute("SELECT count(*) FROM media WHERE kind='tool-inputs'").fetchone()[0]==before
                if which=='spk':upload(owner,'Reference.wav',A,'#similarityFileB');wait_owner_name('Reference.wav','sourceB')
                owner.wait_for_function(f'!document.querySelector("#{prefix}Run").disabled');owner.locator(f'#{prefix}Run').click();owner.wait_for_function(f'{prefix}Snapshot?.activeJob?.state==="running"');run=draft(furl);calls=req(furl+'/fixture/calls')['calls'];assert run['canCancel']
                other.evaluate(f'{refresh}()');other.wait_for_function(f'{prefix}Snapshot?.draft?.job?.state==="running"&&{prefix}Snapshot.activeJob===null');assert other.locator(file_id).is_disabled() and other.locator(f'#{prefix}Run').is_disabled() and other.locator(f'#{prefix}Cancel').count()==0
                assert ('другой копии Guppy' if ru else 'another Guppy instance') in other.locator(f'#{prefix}Job').inner_text()
                for width in (1366,390,320):
                    other.set_viewport_size({'width':width,'height':768 if width>500 else 844});assert other.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert other.locator(f'#{prefix}Draft').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                if shots:Path(shots).mkdir(parents=True,exist_ok=True);other.screenshot(path=str(Path(shots)/f'{which}-{lang}-other-320.png'))
                # The Jobs drawer must distinguish a retained live external
                # owner from a crashed owner: do not claim local inference.
                other.locator('#queueBadge').click()
                row=other.locator('#jobsActiveList .jobsRow[data-job-id="'+run['activeJob']['id']+'"]')
                row.wait_for();assert row.get_attribute('data-job-state')=='running'
                assert ('В другой копии Guppy' if ru else 'In another Guppy instance') in row.inner_text()
                assert ('В этой копии нет активных заданий' if ru else 'No active jobs on this server') in other.locator('#jobsOverviewNotice').inner_text()
                if shots:other.screenshot(path=str(Path(shots)/f'{which}-{lang}-other-jobs-320.png'))
                other.keyboard.press('Escape');other.wait_for_selector('#jobsOverview',state='detached')
                # Actual owner completes; other instance sees same typed result
                # and can act again without restarting. No second native call
                # for the other client; similarity alone has its two vectors.
                req(furl+'/fixture/settle',{});owner.wait_for_function(f'{prefix}Snapshot?.draft?.job?.state==="ready"');result=draft(furl)['result'];other.wait_for_function(f'{prefix}Snapshot?.result?.id==='+json.dumps(result['id']));assert not other.locator(file_id).is_disabled()
                assert req(furl+'/fixture/calls')['calls']==calls+(1 if which=='spk' else 0)
                owner.locator(f'#{prefix}Run').click();owner.wait_for_function(f'{prefix}Snapshot?.activeJob?.state==="running"');running=draft(furl)
                # A genuine newer SQLite selection, while old owner awaits the
                # controlled native response. The older source remains a valid
                # registered owner; this emulates another/legacy writer.
                with sqlite3.connect(root/'guppy.db') as db:
                    saved=json.loads(db.execute('SELECT value FROM config WHERE key=?',(config,)).fetchone()[0]);saved.update({slot:older['draft'][slot],'resultId':None,'job':None,'revision':str(uuid.uuid4())});db.execute('UPDATE config SET value=? WHERE key=?',(json.dumps(saved),config))
                owner.wait_for_function(f'{prefix}Snapshot?.draft?.{slot}==='+json.dumps(older['draft'][slot])+f'&&{prefix}Snapshot.activeJob?.id==='+json.dumps(running['activeJob']['id']));assert ('Предыдущий запрос' if ru else 'previous request') in owner.locator(f'#{prefix}Job').inner_text();assert owner.locator(f'#{prefix}Cancel').is_enabled()
                owner.locator(f'#{prefix}Cancel').click();owner.wait_for_function(f'{prefix}Snapshot?.activeJob?.state==="cancelling"');assert owner.locator(f'#{prefix}Cancel').is_disabled()
                req(furl+'/fixture/settle',{});owner.wait_for_function(f'{prefix}Snapshot?.activeJob===null');assert draft(furl)['draft'][slot]==older['draft'][slot] and draft(furl)['draft']['job'] is None
                with sqlite3.connect(root/'guppy.db') as db:stored=json.loads(db.execute("SELECT value FROM media WHERE kind='tool-results' AND id=?",(result['id'],)).fetchone()[0]);assert stored==result
                assert (root/'tool-inputs'/(older['draft'][slot]+'.wav')).read_bytes()==A
                assert (root/'tool-inputs'/(newer['draft'][slot]+'.wav')).read_bytes()==B
                # Return other viewport to normal mobile for subsequent task.
                other.set_viewport_size({'width':390,'height':844});print(f'PASS {lang} {which} actual Chromium 1366/390/320: stale upload rejected, live other owner no cancel, exact external Jobs row, prior result retained, detached exact local cancel and source preservation',flush=True)
            assert not errors and not actions,(errors,actions);ctxA.close();ctxB.close()
        finally:
            for proc in (app,fixture):
                if proc is not None:proc.terminate();proc.wait(timeout=10)
    browser.close()
