"""Actual browser -> real Guppy HTTP/manager/SQLite shared model command ordering.
Pinned ASR weights are unavailable by design. Build a disposable *test-only*
source archive with ONE synthetic catalog row size+SHA matching harmless
GGUF metadata fixtures, so real verifier/manager can exercise normal success
against existing owned controlled native protocol child. All executable
product code and UI byte-identical; no real weight, engine inference, outside
network, external system or user content. Stock catalog unmodified and checked.
"""
import os,sys,json,socket,subprocess,tempfile,time,sqlite3,hashlib,struct,io,zipfile,shutil
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];runtime_source=Path(os.environ.get("GUPPY_TEST_RELEASE_ROOT",repo)).resolve();sys.path.insert(0,str(repo/'app/test'))
from nav_ui import click_route
def port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def sha(b):return hashlib.sha256(b).hexdigest()
def ggufs(v):b=v.encode();return struct.pack('<Q',len(b))+b
def meta(k,v):return ggufs(k)+struct.pack('<I',8)+ggufs(v)
stock_catalog=(runtime_source/'app/catalog.json').read_bytes()
tuning=json.loads(subprocess.check_output(['node','--input-type=module','-e',f"import {{defaults}} from {json.dumps((repo/'app/performance.mjs').as_uri())};console.log(JSON.stringify(defaults))"],text=True))
with tempfile.TemporaryDirectory(prefix='keel-ASR-load-order-') as td,sync_playwright() as pw:
    td=Path(td);runtime=td/'synthetic-runtime';runtime.mkdir()
    for name in ('app','public'):
        shutil.copytree(runtime_source/name,runtime/name,ignore=shutil.ignore_patterns('node_modules','test','__pycache__'))
    art=b'GGUF'+struct.pack('<IQQ',3,1,3)+meta('general.name','TinyASR en-ru-uk')+meta('general.architecture','audiocpp')+meta('audiocpp.model_spec.family','tinyasr')
    cat=json.loads(stock_catalog);entry=next(c for c in cat if c['id']=='tinyasr-en-ru-uk-q4_0');entry['size']=len(art);entry['sha']=sha(art);(runtime/'app/catalog.json').write_text(json.dumps(cat,ensure_ascii=False))
    # ONLY synthetic manifest metadata changed. All app/public executable
    # code from exact Git archive; actual browser assets from shared pinned cache.
    for p in (runtime/'app').rglob('*.mjs'):assert sha(p.read_bytes())==sha((runtime_source/p.relative_to(runtime)).read_bytes()),p
    for p in (runtime/'public').glob('*'):
        if p.is_file():assert sha(p.read_bytes())==sha((runtime_source/p.relative_to(runtime)).read_bytes()),p
    (runtime/'app/node_modules').symlink_to((runtime_source/'app/node_modules').resolve(),target_is_directory=True)
    browser=pw.chromium.launch(executable_path=os.environ['GUPPY_TEST_CHROMIUM'])
    for loc,fail in [(locale,failed) for locale in ('ru-RU','en-US') for failed in (False,True)]:
        f=td/(loc+('-failed' if fail else '-success'));f.mkdir();data=f/'data';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/subtitles-state.mjs'),str(data)]));result=fixture['result'];models=f/'models';models.mkdir();paths=[models/'copy-A.gguf',models/'copy-B.gguf'];mods=[]
        for p in paths:
            p.write_bytes(art);mods.append(dict(id=sha(str(p).encode())[:20],family='tinyasr',variant='EN-RU-UK',quant='Q4_0',name=p.name,file=str(p),size=len(art),catalogId=entry['id'],tuning=tuning))
        A,B=[m['id'] for m in mods]
        # Seed exact synthetic saved result provenance matching A; no model inference.
        with sqlite3.connect(data/'guppy.db') as d:
            result['modelKey']=A;d.execute("UPDATE media SET value=? WHERE kind='transcripts' AND id=?",(json.dumps(result),result['id']));draft=json.loads(d.execute("SELECT value FROM config WHERE key='asrDraft'").fetchone()[0]);draft['job']=dict(id=fixture['silent']['id'],state='ready',sourceId=result['sourceId'],modelKey=A,language='en',time=result['time']);d.execute("UPDATE config SET value=? WHERE key='asrDraft'",(json.dumps(draft),));d.execute("INSERT OR REPLACE INTO config VALUES ('model',?)",(json.dumps(dict(version=5,auto=False,items=mods,file=str(paths[0]),idle=0,backend='cpu',dir=str(models))),))
        with sqlite3.connect(data/'guppy.db') as d:before=d.execute("SELECT kind,id,value FROM media ORDER BY kind,id").fetchall();draft_before=d.execute("SELECT value FROM config WHERE key='asrDraft'").fetchone()[0]
        original=sha((data/'asr-inputs'/(result['sourceId']+'.wav')).read_bytes());engine=f/'engine.mjs';trace=f/'trace.ndjson';control=f/'control.json';shutil.copyfile(repo/'app/test/fixtures/diagnostics-engine.mjs',engine);engine.chmod(0o700);control.write_text('{}');guard=f/'offline.mjs';guard.write_text("const actual=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('offline synthetic QA');return actual(i,o)}")
        base='http://127.0.0.1:'+str(port());app=subprocess.Popen(['node','--import',str(guard),str(runtime/'app/server.mjs')],env={**os.environ,'STUDIO_DATA':str(data),'PORT':base.split(':')[-1],'GUPPY_ENGINE_PORT':str(port()),'DRAMA_URL':'','DRAMA_BIN':str(engine),'GUPPY_TEST_DIAG_TRACE':str(trace),'GUPPY_TEST_DIAG_CONTROL':str(control)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);context=None
        def req(route):return json.load(urlopen(base+'/api/'+route,timeout=8))
        def wait_ready(id):
            for i in range(350):
                s=req('status')
                if s['phase']=='error':raise AssertionError(s['error'])
                if s['phase']=='ready' and s['active']==id and not s['changing'] and not s.get('target'):return s
                time.sleep(.025)
            raise AssertionError(('not ready',id,s))
        def loads():
            a=[json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
            return [x for x in a if x['method']=='POST']
        try:
            for i in range(250):
                try:
                    s=req('status')
                    if req('install')['ready'] and s['phase']=='idle' and not s['changing']:break
                except OSError:pass
                time.sleep(.025)
            else:raise AssertionError('local app not ready')
            assert s['active']==A and not s['ready'] and not loads()
            context=browser.new_context(locale=loc,viewport={'width':1366,'height':768});p=context.new_page();p.set_default_timeout(12000);errors=[];model_actions=[];asr_writes=[];held=[];responses=[]
            p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:model_actions.append(r.post_data_json) if r.method=='POST' and r.url.endswith('/api/model') else asr_writes.append(r.url.split('/api/')[-1]) if r.method=='POST' and '/api/asr/' in r.url else None);p.on('response',lambda r:responses.append((r.status,r.request.post_data_json)) if r.url.endswith('/api/model') else None)
            def hold(r):
                if r.request.post_data_json=={'action':'load','id':A} and not held:held.append(r)
                else:r.continue_()
            p.route('**/api/model',hold);p.goto(base);p.wait_for_function("typeof modelInfo!=='undefined'&&modelInfo?.phase==='idle'")
            if not p.locator('#asrDraft').count():click_route(p,'asr')
            text=p.locator('#asrText');text.wait_for();p.wait_for_function("document.querySelector('#asrAudio')?.readyState>=1");text.fill('Exact unsaved technical draft '+loc);p.evaluate("window.qaText=document.querySelector('#asrText');window.qaPlayer=document.querySelector('#asrAudio')")
            # The direct A command owns model selection synchronously, before
            # any actual POST reaches the server. Keep ordinary viewing usable,
            # but neither picker nor badge/manager can dispatch another load.
            p.locator('#asrLoad').click()
            for i in range(200):
                if held:break
                p.wait_for_timeout(25)
            assert len(held)==1 and model_actions==[{'action':'load','id':A}] and req('status')['phase']=='idle' and not loads()
            assert p.locator('#asrRun').is_disabled() and p.locator('#asrLoad').is_hidden()
            picker=p.locator('#asrDraft .taskModel');picker.click();b=p.locator(f'#modelPicker .modelOption[value="{B}"]');assert b.is_disabled()
            # Explicit handler attempt must not dispatch despite bypassing DOM
            # disabled state. The independently owned newer modal stays open.
            p.evaluate('(id)=>pickModel(id)',B);assert model_actions==[{'action':'load','id':A}]
            p.keyboard.press('Escape');p.wait_for_function('!dlg.open')
            badge=p.locator('#modelState')
            if badge.is_visible():badge.click()
            else:badge.evaluate('e=>e.onclick()') # existing idle layout hides this opener
            assert p.locator(f'#modelPicker .modelOption[value="{B}"]').is_disabled();p.keyboard.press('Escape');p.wait_for_function('!dlg.open')
            if fail:
                # Actual HTTP400 from the real manager: only the disposable
                # fixture rewrites A's held request to a nonexistent ID. No
                # native load starts; the same user intent may explicitly retry.
                held[0].continue_(post_data=json.dumps({'action':'load','id':'f'*20}))
                p.wait_for_function('!modelCommandPending()&&modelInfo.phase==="idle"')
                assert len(responses)==1 and responses[0][0]==400 and not loads() and p.locator('#asrLoad').is_enabled()
                p.locator('#asrLoad').click();s=wait_ready(A);p.wait_for_function('(id)=>!modelCommandPending()&&modelInfo.active===id&&modelInfo.ready&&!modelInfo.changing',arg=A)
                assert responses[-1]==(200,{'action':'load','id':A}) and s['items'][0]['integrity']=='verified'
            else:
                # Remount through Models while the older request has not even
                # arrived. Existing manager buttons and a direct handler are
                # blocked; return to ASR must retain dirty text and owner lock.
                click_route(p,'models');p.locator('#modelList').wait_for()
                # The exact model row button is selected by its actual handler.
                manager=p.locator("#modelList button[onclick^=\"changeModel('load'\"]")
                assert manager.count()>=1 and all(btn.is_disabled() for btn in manager.all())
                p.evaluate('(id)=>changeModel("load",{id},false)',B);assert model_actions==[{'action':'load','id':A}]
                click_route(p,'asr');text.wait_for();assert text.input_value()=='Exact unsaved technical draft '+loc and p.locator('#asrLoad').is_hidden()
                p.locator('#asrDraft .taskModel').click();assert p.locator(f'#modelPicker .modelOption[value="{B}"]').is_disabled()
                p.evaluate('window.laterPicker=document.querySelector("#modelPicker")')
                held[0].continue_();s=wait_ready(A);p.wait_for_function('(id)=>!modelCommandPending()&&modelInfo.active===id&&modelInfo.ready&&!modelInfo.changing',arg=A)
                assert s['items'][0]['integrity']=='verified' and responses==[(200,{'action':'load','id':A})]
                assert p.evaluate('dlg.open && document.querySelector("#modelPicker")===window.laterPicker')
                p.keyboard.press('Escape');p.wait_for_function('!dlg.open')
            # The later B action is now a new explicit request after the first
            # command's accepted status. It succeeds normally and persists B.
            p.evaluate("window.qaText=document.querySelector('#asrText');window.qaPlayer=document.querySelector('#asrAudio')")
            p.locator('#asrDraft .taskModel').click();b=p.locator(f'#modelPicker .modelOption[value="{B}"]');assert b.is_enabled();b.click()
            s=wait_ready(B);p.wait_for_function('(id)=>!modelCommandPending()&&modelInfo.active===id&&modelInfo.ready&&!modelInfo.changing',arg=B)
            assert s['items'][1]['integrity']=='verified' and req('diagnostics')['selected']['key']==B
            expected=[{'action':'load','id':A}]+([{'action':'load','id':A}] if fail else [])+[{'action':'load','id':B}]
            assert model_actions==expected and responses[-1]==(200,{'action':'load','id':B})
            with sqlite3.connect(data/'guppy.db') as d:
                assert json.loads(d.execute("SELECT value FROM config WHERE key='model'").fetchone()[0])['file']==str(paths[1]);assert d.execute('SELECT kind,id,value FROM media ORDER BY kind,id').fetchall()==before and d.execute("SELECT value FROM config WHERE key='asrDraft'").fetchone()[0]==draft_before
            assert len([r for r in loads() if r['url']=='/v1/models/load'])==2 and not [r for r in loads() if 'speech' in r['url'] or 'transcription' in r['url']]
            assert p.locator('#asrDifferentModel').is_visible() and text.input_value()=='Exact unsaved technical draft '+loc and p.evaluate("qaText===document.querySelector('#asrText')&&qaPlayer===document.querySelector('#asrAudio')") and not errors and not asr_writes
            assert sha((data/'asr-inputs'/(result['sourceId']+'.wav')).read_bytes())==original and (runtime_source/'app/catalog.json').read_bytes()==stock_catalog
            print('PASS',loc,'refusal/retry' if fail else 'held success/remount','actual model HTTP/verified engine: no conflicting dispatch before accepted receipt, explicit B persists, exact saved result/draft/PCM; two controlled loads, zero ASR/synthesis/hidden writes.',flush=True)
        finally:
            if context:context.close()
            app.terminate();app.wait(timeout=10)
    browser.close()
