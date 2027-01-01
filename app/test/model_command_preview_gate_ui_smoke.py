"""Actual same-window pending unload blocks new Design, Clone and TTS generation.
Use harmless technical GGUF metadata + owned controlled protocol child and
actual Guppy HTTP/SQLite. No real weights, user content, network, inference."""
import os,sys,json,socket,subprocess,tempfile,time,struct,shutil,sqlite3,hashlib
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];runtime=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',repo)).resolve();sys.path.insert(0,str(repo/'app/test'))
from nav_ui import click_route
def port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def ggufs(v):b=v.encode();return struct.pack('<Q',len(b))+b
def meta(k,v):return ggufs(k)+struct.pack('<I',8)+ggufs(v)
with tempfile.TemporaryDirectory(prefix='keel-command-preview-') as td,sync_playwright() as pw:
    td=Path(td);browser=pw.chromium.launch(executable_path=os.environ['GUPPY_TEST_CHROMIUM'])
    for loc in ('ru-RU','en-US'):
        f=td/loc;f.mkdir();data=f/'data';models=f/'models';models.mkdir();file=models/'technical-metadata.gguf';file.write_bytes(b'GGUF'+struct.pack('<IQQ',3,1,2)+meta('general.architecture','audiocpp')+meta('audiocpp.model_spec.family','fish_drama3'));file_sha=hashlib.sha256(file.read_bytes()).hexdigest()
        engine=f/'engine.mjs';trace=f/'trace.ndjson';control=f/'control.json';shutil.copyfile(repo/'app/test/fixtures/diagnostics-engine.mjs',engine);engine.chmod(0o700);control.write_text('{}');guard=f/'offline.mjs';guard.write_text("const actual=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('offline synthetic QA');return actual(i,o)}")
        base='http://127.0.0.1:'+str(port());app=subprocess.Popen(['node','--import',str(guard),str(runtime/'app/server.mjs')],env={**os.environ,'STUDIO_DATA':str(data),'PORT':base.split(':')[-1],'GUPPY_ENGINE_PORT':str(port()),'DRAMA_URL':'','DRAMA_BIN':str(engine),'GUPPY_TEST_DIAG_TRACE':str(trace),'GUPPY_TEST_DIAG_CONTROL':str(control)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);ctx=None
        def req(route,body=None):return json.load(urlopen(Request(base+'/api/'+route,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'}),timeout=8))
        def wait_status(phase):
            for i in range(250):
                try:
                    s=req('status')
                    if s['phase']==phase and not s['changing']:return s
                except OSError:pass
                time.sleep(.035)
            raise AssertionError(('status',phase,s))
        def counts():
            a=[json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
            return {k:sum(r['method']=='POST'and r['url']==k for r in a) for k in ('/v1/models/load','/v1/models/unload','/v1/audio/speech')}
        try:
            for i in range(250):
                try:
                    if req('install')['ready']:break
                except OSError:pass
                time.sleep(.025)
            else:raise AssertionError('local app not ready')
            req('model',{'action':'settings','auto':False,'backend':'cpu','dir':str(models),'idle':0});req('model',{'action':'use','path':str(file)});selected=wait_status('ready');key=selected['active'];assert selected['ready'];initial=counts();assert initial=={'/v1/models/load':1,'/v1/models/unload':0,'/v1/audio/speech':0},initial
            ctx=browser.new_context(locale=loc,viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000);errors=[];held=[];posts=[];acks=[]
            p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and r.url.startswith(base+'/api/') else None);p.on('response',lambda r:acks.append((r.status,r.request.post_data_json)) if r.url.endswith('/api/model') else None)
            def hold(r):
                if r.request.post_data_json.get('action')=='unload' and not held:held.append(r)
                else:r.continue_()
            p.route('**/api/model',hold);p.goto(base);p.wait_for_function("typeof modelInfo!=='undefined'&&modelInfo?.ready")
            # Normal installed model manager user clicks Unload, then visits
            # Design while the actual request is still in-flight to server.
            click_route(p,'models');p.locator(f'#modelList button[onclick^="changeModel(\'unload\'"][onclick*="{key}"]').click()
            for i in range(200):
                if held:break
                p.wait_for_timeout(25)
            assert len(held)==1 and held[0].request.post_data_json=={'action':'unload','id':key};assert p.evaluate('modelCommandPending()') and counts()==initial and req('status')['ready']
            # No new job or native preview may be admitted from another route
            # while the older command has not even arrived at the server.
            click_route(p,'tts');p.locator('#turns textarea').first.wait_for();p.locator('#turns textarea').first.fill('Synthetic technical text.')
            assert p.locator('#go').is_disabled() and p.locator('#turns textarea').first.is_editable()
            p.evaluate('generate()');p.evaluate('runBatch([{text:"Synthetic direct batch",voice:""}],false)')
            assert not [x for x in posts if x[0]=='enqueue'] and counts()==initial
            print('PASS pending TTS blocked',loc,flush=True)
            click_route(p,'design');p.locator('#desc').fill('Synthetic technical voice description');p.locator('#script').fill('Synthetic technical nonmusical test.')
            assert p.locator('#go').is_disabled() and p.evaluate('modelCommandPending() && voicePreviewGate("design").action==="wait"')
            for size in ({'width':390,'height':844},{'width':320,'height':640}):
                p.set_viewport_size(size);assert p.locator('#go').is_disabled() and p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
            p.set_viewport_size({'width':1366,'height':768});p.evaluate('generate()');p.evaluate('runBatch([{text:"Synthetic direct design",voice:""}],true)')
            assert not [x for x in posts if x[0]=='enqueue'] and counts()==initial
            p.evaluate('createTab("clone")');p.locator('#cloneTest').wait_for();form=p.locator('.cloneForm')
            assert p.locator('#cloneTest').is_disabled() and p.evaluate('voicePreviewGate("clone").action==="wait"')
            p.locator('.cloneForm input[name=title]').fill('Synthetic voice draft');p.locator('.cloneForm input[name=sample]').fill('Synthetic sample text')
            assert p.locator('.cloneForm input[name=sample]').is_editable() and form.locator('button.primary').is_enabled()
            p.evaluate('()=>{const f=document.querySelector(".cloneForm");return f.onsubmit({preventDefault(){},target:f,submitter:document.querySelector("#cloneTest")})}')
            assert p.locator('.cloneForm input[name=sample]').input_value()=='Synthetic sample text' and not [x for x in posts if x[0] in ('enqueue','clone-preview')]
            # Restore only our own empty synthetic form, then return to the
            # existing design. Editing/Save was not blocked by the model owner.
            p.evaluate('()=>{const f=document.querySelector(".cloneForm");for(const name of ["title","sample"])f.elements[name].value=f.elements[name].defaultValue;}')
            assert p.evaluate('!voiceDraftChanged(document.querySelector(".cloneForm"))')
            p.locator('.createHeader button[onclick="createTab(\'design\')"]').click();p.locator('#desc').wait_for()
            assert p.locator('#desc').input_value()=='Synthetic technical voice description' and p.locator('#script').input_value()=='Synthetic technical nonmusical test.'
            assert p.locator('#go').is_disabled() and counts()==initial and len([x for x in posts if x[0]=='model'])==1
            print('PASS pending Design/Clone blocked and draft retained',loc,flush=True)
            # The original unload now really executes and is accepted. An
            # idle selected model must require a distinct explicit load.
            held[0].continue_();idle=wait_status('idle');p.wait_for_function('!modelCommandPending()&&modelInfo.phase==="idle"')
            assert idle['active']==key and len(acks)==1 and acks[0][0]==200 and counts()=={'/v1/models/load':1,'/v1/models/unload':1,'/v1/audio/speech':0}
            assert p.evaluate('voicePreviewGate("design").action==="choose"') and p.locator('#go').is_enabled()
            p.locator('#go').click();p.locator(f'#modelPicker [value="{key}"]').click();ready=wait_status('ready');p.wait_for_function('!modelCommandPending()&&modelInfo.ready&&!modelInfo.changing')
            # The existing native load transition includes its own cleanup unload.
            assert counts()=={'/v1/models/load':2,'/v1/models/unload':2,'/v1/audio/speech':0} and p.evaluate('voicePreviewGate("design").action==="preview"') and p.locator('#go').is_enabled(), (counts(),p.evaluate('voicePreviewGate("design")'),p.locator('#go').is_enabled(),p.evaluate('modelInfo.phase'))
            # Only now is one new explicit ready-only preview admitted. The
            # controlled technical speech is held briefly to assert Stop remains
            # available under the ordinary queue semantics, then finishes.
            control.write_text(json.dumps({'holdSpeech':True}));p.locator('#go').click()
            for i in range(300):
                if counts()['/v1/audio/speech']==1:break
                p.wait_for_timeout(25)
            assert counts()['/v1/audio/speech']==1 and req('status')['busy'];jobs=[v for name,v in posts if name=='enqueue'];assert len(jobs)==1 and jobs[0]['readyOnly'] is True and jobs[0]['readyReceipt']==ready['designPreviewReceipt']
            assert p.locator('#go').get_attribute('data-action')=='stop' and p.locator('#go').is_enabled() and not p.evaluate('modelCommandPending()')
            control.write_text('{}');p.wait_for_function('!busy');status=wait_status('ready');assert status['active']==key and counts()=={'/v1/models/load':2,'/v1/models/unload':2,'/v1/audio/speech':1}
            with sqlite3.connect(data/'guppy.db') as d:
                job=json.loads(d.execute('SELECT value FROM jobs WHERE id=?',(jobs[0]['id'],)).fetchone()[0]);assert job['state']=='done',job
                assert d.execute("SELECT 1 FROM media WHERE kind='takes' AND id=?",(job['results'][0]['id'],)).fetchone()
            assert [v for name,v in posts if name=='model']==[{'action':'unload','id':key},{'action':'load','id':key}] and not [x for x in posts if x[0]=='clone-preview'] and not errors and hashlib.sha256(file.read_bytes()).hexdigest()==file_sha
            print('PASS',loc,'held true Unload blocks TTS/direct batch/Design/Clone preview while editing/Save remain; unload200 then explicit load200 and one ready-only controlled preview, ordinary Stop available, no hidden posts.',flush=True)
        finally:
            control.write_text('{}')
            if ctx:ctx.close()
            app.terminate();app.wait(timeout=10)
    browser.close()
