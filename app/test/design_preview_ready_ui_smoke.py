"""Actual two-tab design enqueue with real selected/ready load receipt and
owned technical protocol fixture. No real model weights or inference.
A completed status response cannot authorize an implicit load after unload/ABA.
"""
import os,json,socket,subprocess,tempfile,time,struct,shutil,sys,sqlite3
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];sys.path.insert(0,str(repo/'app/test'))
from nav_ui import click_route
server=Path(os.environ.get('GUPPY_TEST_PACKAGED_APP',str(repo/'app')))/'server.mjs'
def port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def ggufs(v):
    b=v.encode();return struct.pack('<Q',len(b))+b
def meta(k,v):return ggufs(k)+struct.pack('<I',8)+ggufs(v)
with tempfile.TemporaryDirectory(prefix='keel-voice-ready-race-') as td,sync_playwright() as pw:
    td=Path(td);browser=pw.chromium.launch(executable_path=os.environ['GUPPY_TEST_CHROMIUM'])
    for loc in ('ru-RU','en-US'):
        f=td/loc;f.mkdir();root=f/'data';modelsdir=f/'models';modelsdir.mkdir();file=modelsdir/'technical-metadata.gguf';file.write_bytes(b'GGUF'+struct.pack('<IQQ',3,1,2)+meta('general.architecture','audiocpp')+meta('audiocpp.model_spec.family','fish_drama3'));engine=f/'engine.mjs';shutil.copyfile(repo/'app/test/fixtures/diagnostics-engine.mjs',engine);engine.chmod(0o700);control=f/'control.json';control.write_text('{}');trace=f/'trace.ndjson';guard=f/'offline.mjs';guard.write_text("const actual=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('offline synthetic QA');return actual(i,o)}")
        base='http://127.0.0.1:'+str(port());app=subprocess.Popen(['node','--import',str(guard),str(server)],env={**os.environ,'STUDIO_DATA':str(root),'PORT':base.split(':')[-1],'DRAMA_URL':'','DRAMA_BIN':str(engine),'GUPPY_ENGINE_PORT':str(port()),'GUPPY_TEST_DIAG_TRACE':str(trace),'GUPPY_TEST_DIAG_CONTROL':str(control)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        context=None
        def req(route,body=None):
            r=Request(base+'/api/'+route,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'});return json.load(urlopen(r,timeout=8))
        def wait_status(phase):
            for i in range(250):
                try:
                    s=req('status')
                    if s['phase']==phase and not s['changing']:return s
                except OSError:pass
                time.sleep(.035)
            raise AssertionError(('status',phase,s))
        def counts():
            a=[json.loads(line) for line in trace.read_text().splitlines()];return {k:sum(r['method']=='POST'and r['url']==k for r in a) for k in ('/v1/models/load','/v1/models/unload','/v1/audio/speech')}
        try:
            for i in range(250):
                try:
                    if req('install')['ready']:break
                except OSError:pass
                time.sleep(.03)
            else:raise AssertionError('app not ready')
            req('model',{'action':'settings','auto':False,'backend':'cpu','dir':str(modelsdir),'idle':0});req('model',{'action':'use','path':str(file)});selected=wait_status('ready');key=selected['active'];assert selected['ready'] and selected['auto'] is False
            initial=counts();assert initial=={'/v1/models/load':1,'/v1/models/unload':0,'/v1/audio/speech':0},initial
            context=browser.new_context(locale=loc,viewport={'width':1366,'height':768});a=context.new_page();b=context.new_page();errors=[];held=[];a_posts=[];b_posts=[];acks=[]
            for p in (a,b):p.set_default_timeout(12000);p.on('pageerror',lambda e:errors.append(str(e)));p.goto(base);p.wait_for_function("typeof modelInfo!=='undefined'&&modelInfo?.ready")
            a.on('request',lambda r:a_posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and '/api/' in r.url else None)
            b.on('request',lambda r:b_posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and '/api/' in r.url else None)
            a.on('response',lambda r:acks.append(r.status) if r.url.endswith('/api/enqueue') else None)
            a.route('**/api/enqueue',lambda r:held.append(r))
            click_route(a,'design');a.locator('#desc').fill('Synthetic technical voice description');a.locator('#script').fill('Synthetic technical nonmusical test.');a.wait_for_function("document.querySelector('#go').dataset.action==='generate'")
            def ready_token():return req('status').get('designPreviewReceipt')
            def explicit_load():
                b.locator('.taskModel').click();b.locator(f'#modelPicker .modelOption[value="{key}"]').click();s=wait_status('ready');b.wait_for_function("modelInfo.ready&&!modelInfo.changing");return s['designPreviewReceipt']
            def refocus_a():
                a.evaluate('refreshModel()');a.wait_for_function("document.querySelector('#go').dataset.action==='generate'")
            for mode in ('idle','aba'):
                refocus_a();before=counts();token=ready_token();assert token
                held.clear();acks.clear();a_posts.clear();b_posts.clear()
                a.locator('#go').click()
                for i in range(240):
                    if held:break
                    a.wait_for_timeout(25)
                assert len(held)==1;payload=held[0].request.post_data_json;assert payload['body']['modelKey']==key and payload['dest']=='preview' and payload['readyOnly'] is True and payload['readyReceipt']==token
                assert req('status')['ready'] and counts()==before
                b.locator('.taskModel').click();b.locator('#release').click();idle=wait_status('idle');assert idle['active']==key and not idle['ready'] and not idle.get('designPreviewReceipt');b.wait_for_function("modelInfo.phase==='idle' && !modelInfo.changing")
                if mode=='aba':assert explicit_load()!=token
                before_delivery=counts();held[0].continue_()
                a.wait_for_function('!busy');assert acks==[409],acks
                with sqlite3.connect(root/'guppy.db') as d:
                    assert not d.execute('SELECT value FROM jobs WHERE id=?',(payload['id'],)).fetchone();assert not d.execute("SELECT 1 FROM media WHERE kind='takes'").fetchone()
                assert counts()==before_delivery and counts()['/v1/audio/speech']==0 and not [x for x in a_posts if x[0]=='model'] and not errors
                expected=[{'action':'unload'}]+([{'action':'load','id':key}] if mode=='aba' else [])
                assert [x[1] for x in b_posts if x[0]=='model']==expected,b_posts
                assert a.locator('#desc').input_value()=='Synthetic technical voice description' and a.locator('#script').input_value()=='Synthetic technical nonmusical test.'
                if mode=='idle':
                    a.wait_for_function("modelInfo.phase==='idle'&&document.querySelector('#go').dataset.action==='choose'");assert explicit_load()!=token
                print('PASS',loc,mode,'actual delayed enqueue HTTP409, no job/take/native load/speech, unchanged draft, explicit model actions only',flush=True)
            # A fresh explicitly requested preview on the current ready
            # load succeeds with the exact current receipt and no extra load.
            refocus_a();held.clear();acks.clear();a_posts.clear();before=counts();token=ready_token();a.locator('#go').click()
            for i in range(240):
                if held:break
                a.wait_for_timeout(25)
            assert len(held)==1;payload=held[0].request.post_data_json;assert payload['readyReceipt']==token and payload['readyOnly'] is True;held[0].continue_()
            job=None
            for i in range(400):
                with sqlite3.connect(root/'guppy.db') as d:
                    row=d.execute('SELECT value FROM jobs WHERE id=?',(payload['id'],)).fetchone()
                if row:
                    job=json.loads(row[0]);
                    if job['state'] in ('done','error','stopped'):break
                a.wait_for_timeout(30)
            assert job and job['state']=='done' and job['readyOnly'] is True and job['readyReceipt']==token,job
            a.wait_for_function('!busy');after=counts();assert acks==[200] and after['/v1/models/load']==before['/v1/models/load'] and after['/v1/audio/speech']==before['/v1/audio/speech']+1 and not [x for x in a_posts if x[0]=='model'] and not errors
            with sqlite3.connect(root/'guppy.db') as d:
                m=d.execute("SELECT value FROM media WHERE kind='takes' AND id=?",(job['results'][0]['id'],)).fetchone();assert m and json.loads(m[0])['description']=='Synthetic technical voice description'
            print('PASS',loc,'fresh ready preview exact one controlled PCM receipt, no implicit load',flush=True)
        finally:
            if context:context.close()
            app.terminate();app.wait(timeout=10)
    browser.close()
