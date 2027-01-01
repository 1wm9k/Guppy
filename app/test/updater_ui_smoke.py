"""Actual packaged Guppy HTTP/SQLite + Chromium and stopped launcher helper.
Only controlled local official-release responses, no actual GitHub downloads.
Future ZIP is the exact current app with a fixture-only version and marker.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time,uuid,zipfile,shutil,shlex,io,wave,threading,http.client
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from urllib.parse import urlencode
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_SHOTS');api='https://api.github.com/repos/1wm9k/Guppy/releases/latest';current_version=json.loads((repo/'app/package.json').read_text())['version'];parts=current_version.split('.');assert len(parts)==3 and all(x.isdecimal() for x in parts);next_version='.'.join([*parts[:2],str(int(parts[2])+1)]);asset=f'https://github.com/1wm9k/Guppy/releases/download/v{next_version}/Guppy-x64.zip'
subprocess.run(['python3',str(repo/'app/pack.py')],check=True)
archive=repo/'dist/Guppy-x64.zip'
def req(url,route,body=None,expect=200,headers=None):
    request=Request(url+route,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json',**(headers or {})})
    try:
        with urlopen(request,timeout=10) as r:assert r.status==expect;return json.load(r)
    except HTTPError as e:
        assert e.code==expect,(e.code,expect,e.read());return json.loads(e.read())
def poll(fn,seconds=12):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            if fn():return
        except OSError:pass
        time.sleep(.025)
    raise AssertionError('timeout')
def future(path):
    with zipfile.ZipFile(archive) as old,zipfile.ZipFile(path,'w') as new:
        m=json.loads(old.read('Guppy/.guppy-release.json'));assert m['version']==current_version;m['version']=next_version
        for entry in old.infolist():
            if entry.filename=='Guppy/.guppy-release.json':continue
            name=entry.filename.removeprefix('Guppy/');b=old.read(entry)
            if name in ('app/package.json','app/package-lock.json'):
                x=json.loads(b);x['version']=next_version
                if 'packages' in x and '' in x['packages']:x['packages']['']['version']=next_version
                b=json.dumps(x,separators=(',',':')).encode()
            if name=='public/index.html':b+=b'\n<!-- local updater fixture marker -->\n'
            m['files'][name]={'size':len(b),'sha256':hashlib.sha256(b).hexdigest()};new.writestr(entry,b,compress_type=zipfile.ZIP_DEFLATED)
        new.writestr(old.getinfo('Guppy/.guppy-release.json'),json.dumps(m,separators=(',',':')).encode(),compress_type=zipfile.ZIP_DEFLATED)
def shot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
def long_guard(base,next_zip):
    """Actual packaged HTTP binary streaming and all three scoped long native
    leases, held cancellation and uncertain transport. No native weights."""
    base.mkdir();
    with zipfile.ZipFile(archive) as z:z.extractall(base)
    install=base/'Guppy';data=install/'data';fixtures=install/'app/test/fixtures';fixtures.mkdir(parents=True)
    for name in ('long-audio-managed-model.mjs','long-audio-model-state.mjs'):
        shutil.copyfile(repo/'app/test/fixtures'/name,fixtures/name)
    control=base/'control.json';control.write_text('{}');log=base/'fetch.log';log.write_text('');calls=[]
    buffer=io.BytesIO()
    with wave.open(buffer,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(b'\x09\x09'*(16000*121))
    wav=buffer.getvalue();expected_sha=hashlib.sha256(wav).hexdigest()
    class Native(BaseHTTPRequestHandler):
        protocol_version='HTTP/1.1'
        def log_message(self,*a):pass
        def do_POST(self):
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))['request'];source=Path(body['audio']);assert source.is_file() and hashlib.sha256(source.read_bytes()).hexdigest()==expected_sha
            call={'socket':self.connection,'release':threading.Event(),'file':source,'active':True,'lost':False};calls.append(call)
            self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Transfer-Encoding','chunked');self.end_headers();prefix=b'{"audio":"AAAA'
            try:
                self.wfile.write(f'{len(prefix):x}\r\n'.encode()+prefix+b'\r\n');self.wfile.flush();call['release'].wait(20);call['active']=False
                if not call['lost']:self.wfile.write(b'2\r\n"}\r\n0\r\n\r\n');self.wfile.flush()
            except OSError:call['active']=False
            finally:self.close_connection=True
    native=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=native.serve_forever,daemon=True).start()
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    url=f'http://127.0.0.1:{port}';tab=str(uuid.uuid4());env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_URL':'','DRAMA_BIN':'fixture-no-weights','GUPPY_ENGINE_PORT':str(native.server_port),'GUPPY_TEST_UPDATE_VERSION':next_version,'GUPPY_TEST_UPDATE_ZIP':str(next_zip),'GUPPY_TEST_UPDATE_LOG':str(log),'GUPPY_TEST_UPDATE_CONTROL':str(control)}
    app=subprocess.Popen(['node','--import',str(fixtures/'long-audio-managed-model.mjs'),'--import',str(repo/'app/test/fixtures/update-release-fetch.mjs'),str(install/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    def count():return [json.loads(x)['url'] for x in log.read_text().splitlines()]
    def state(task):return req(url,'/api/tools/'+task)
    def draft(task,action,body,expect=200):return req(url,'/api/tools/'+task+'/'+action,{**body,'draftToken':state(task)['draftToken']},expect)
    def prepare(expect=200):return req(url,'/api/update/prepare',{'version':next_version,'tab':tab,'requestId':str(uuid.uuid4()),'clean':True},expect)
    def refused():
        assert prepare(409)['code']=='busy' and count()==[api] and req(url,'/api/update/status')['phase']=='idle' and not (install/'.guppy-update'/'pending.json').exists()
    def receipt():
        with sqlite3.connect(data/'guppy.db') as db:
            row=db.execute("SELECT value FROM config WHERE key='generationStopRecovery'").fetchone();return json.loads(row[0]) if row else None
    try:
        poll(lambda:req(url,'/api/install')['ready']);req(url,'/api/bootstrap',{'legacy':{},'marker':None,'ru':False},headers={'X-Guppy-Update-Tab':tab});assert req(url,'/api/update/check',{'manual':True})['release']['verified'] and count()==[api]
        for task,scope in [('separation','sep'),('restoration','restore'),('isolation','s2s')]:
            # Keep an actual binary upload open before its SQLite receipt.
            before=set((data/'tool-inputs').iterdir());q=urlencode({'name':'technical wav.wav','draftToken':state(task)['draftToken']});conn=http.client.HTTPConnection('127.0.0.1',port,timeout=12);conn.putrequest('POST','/api/tools/'+task+'/upload-wav?'+q);conn.putheader('Content-Type','audio/wav');conn.putheader('Content-Length',str(len(wav)));conn.endheaders();conn.send(wav[:64]);poll(lambda:len(set((data/'tool-inputs').iterdir())-before)==1)
            refused();conn.send(wav[64:]);reply=conn.getresponse();assert reply.status==200;source=json.loads(reply.read())['source'];conn.close();assert source['sha']==expected_sha
            # Active native lease AND held cancellation must not start any
            # metadata/download, stop, replace or detach that worker.
            job=draft(task,'start',{'modelKey':'0123456789abcdef0fed','sourceId':source['id']})['draft']['job'];poll(lambda:len(calls)>=1 and calls[-1]['active']);held=calls[-1];lease=receipt();assert lease['state']=='active' and lease['scope']==scope;refused();draft(task,'cancel',{'id':job['id']});assert state(task)['draft']['job']['state']=='cancelling';refused();assert held['active'] and held['file'].exists() and receipt()==lease;held['release'].set();poll(lambda:state(task)['draft']['job']['state']=='cancelled');poll(lambda:receipt() is None);assert not held['file'].exists()
            # A broken transport without EOF frees no native ownership.
            n=len(calls);job=draft(task,'start',{'modelKey':'0123456789abcdef0fed','sourceId':source['id']})['draft']['job'];poll(lambda:len(calls)>n and calls[-1]['active']);lost=calls[-1];lease=receipt();lost['lost']=True;lost['socket'].shutdown(socket.SHUT_RDWR);lost['socket'].close();poll(lambda:state(task)['draft']['job']['state']=='error');poll(lambda:receipt() and receipt()['state']=='unconfirmed');refused();assert lost['active'] and lost['file'].exists() and receipt()['scope']==scope
            lost['release'].set();poll(lambda:not lost['active']);assert req(url,'/api/stop-recovery',{'id':receipt()['id'],'confirm':True})['recovered'];poll(lambda:receipt() is None);assert not lost['file'].exists();print('PASS',task,'actual binary upload, active/held cancellation native lease and uncertain recovery all block updater before any network/backup; only confirmed idle permits retry',flush=True)
        # After all workers truly settle, prepare a real verified local pack.
        ready=prepare();assert ready['phase']=='prepared';backup=Path(ready['prepared']['dataBackup']);assert (backup/'complete.txt').exists();before=set((data/'tool-inputs').iterdir())
        for task in ('separation','restoration','isolation'):
            # Frozen routes reject before consuming any bytes. Sending the
            # whole long upload could race that deliberate early rejection.
            q=urlencode({'name':'blocked.wav','draftToken':state(task)['draftToken']})
            conn=http.client.HTTPConnection('127.0.0.1',port,timeout=12);conn.putrequest('POST','/api/tools/'+task+'/upload-wav?'+q);conn.putheader('Content-Type','audio/wav');conn.putheader('Content-Length',str(len(wav)));conn.endheaders()
            try:
                reply=conn.getresponse();assert reply.status==409 and json.loads(reply.read())['code']=='update-pending'
            finally:conn.close()
            assert set((data/'tool-inputs').iterdir())==before
        for f in before:assert (backup/'tool-inputs'/f.name).read_bytes()==f.read_bytes()
        assert req(url,'/api/update/cancel',{})['phase']=='idle' and not (install/'.guppy-update'/'pending.json').exists();assert count()==[api,api,asset];print('PASS actual cleared long-tool guards: exact verified backup retained; all three binary routes frozen after preparation, Cancel unfreezes without file/draft mutation',flush=True)
    finally:
        for c in calls:c['release'].set()
        if app.poll() is None:app.terminate();app.wait(timeout=10)
        native.shutdown();native.server_close()
with tempfile.TemporaryDirectory(prefix='guppy-official-update-ui-') as tmp,sync_playwright() as pw:
    temp=Path(tmp);next_zip=temp/'future.zip';future(next_zip)
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru','en'):
        base=temp/loc;base.mkdir();
        with zipfile.ZipFile(archive) as z:z.extractall(base)
        install=base/'Guppy';data=install/'data';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-library-state.mjs'),str(data),'0']))
        (install/'runtime').mkdir();(install/'runtime'/'sentinel').write_text('keep runtime');(install/'models').mkdir();(install/'models'/'marker.gguf').write_text('synthetic marker, not weights');(install/'public'/'custom.js').write_text('keep custom owner')
        control=base/'control.json';control.write_text('{"rateLimit":true}' if loc=='en' else '{}');log=base/'fetch.log';log.write_text('')
        with sqlite3.connect(data/'guppy.db') as db:
            db.execute('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)',('asrDraft',json.dumps({'language':'ru','sourceId':fixture['files']['asr']['id'],'resultId':fixture['results']['asr'],'job':None})))
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_URL':'','DRAMA_BIN':str(base/'no-engine'),'GUPPY_TEST_UPDATE_VERSION':next_version,'GUPPY_TEST_UPDATE_ZIP':str(next_zip),'GUPPY_TEST_UPDATE_LOG':str(log),'GUPPY_TEST_UPDATE_CONTROL':str(control)}
        def launch():return subprocess.Popen(['node','--import',str(repo/'app/test/fixtures/update-release-fetch.mjs'),str(install/'app/server.mjs'),'--portable-launch'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        app=launch();context=browser.new_context(locale='ru-RU' if loc=='ru' else 'en-US',viewport={'width':1366,'height':768});page=context.new_page();page.set_default_timeout(12000);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        def requests():return [json.loads(x)['url'] for x in log.read_text().splitlines()]
        def settings():
            click_route(page,'settings');page.locator('[aria-controls=prefUpdate]').click();page.locator('#updateStateText').wait_for()
        def no_overflow():assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        def prepare():page.locator('#updatePrepare').click()
        def phase():return req(url,'/api/update/status')['phase']
        try:
            poll(lambda:req(url,'/api/install')['ready']);page.goto(url)
            if loc=='en':
                page.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState?.error==="rate-limit"&&!appUpdateBusy');assert not page.locator('#updateBanner').is_visible();settings();assert 'limited' in page.locator('#updateStateText').inner_text();control.write_text('{}');page.locator('#updateCheck').click();page.locator('#updateBanner').wait_for();assert requests()==[api,api],requests();click_route(page,'tts')
            else:page.locator('#updateBanner').wait_for();assert requests()==[api],requests()
            initial_count=requests().count(api)
            for width in (1366,390,320):
                page.set_viewport_size({'width':width,'height':844 if width<600 else 768});no_overflow();shot(page,f'{loc}-{width}-notice.png')
                page.locator('#updateDetails').click();page.locator('#updatePrepare').wait_for();no_overflow();shot(page,f'{loc}-{width}-settings.png')
                click_route(page,'tts');page.locator('#updateBanner').wait_for()
            page.locator('#updateDismiss').click();page.wait_for_function('document.querySelector("#updateBanner")?.hidden');assert req(url,'/api/update/status')['dismissed']==next_version;page.reload();page.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState?.dismissed==='+json.dumps(next_version));assert not page.locator('#updateBanner').is_visible() and requests().count(api)==initial_count
            settings();page.locator('#updateReminder').uncheck();page.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState?.never===true');page.locator('#updateCheck').click();page.wait_for_function('!appUpdateBusy');assert requests().count(api)==initial_count+(1 if loc=='ru' else 0);page.reload();page.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState?.never===true');settings();assert page.locator('#updatePrepare').is_visible();assert not page.locator('#updateReminder').is_checked()
            print('PASS',loc,'real portable automatic metadata only, 1366/390/320 notice/settings, persisted dismissal/never through reload, manual check still available',flush=True)
            # Unsaved actual ASR edit remains across route navigation; no
            # download/backup until explicitly saved or discarded.
            click_route(page,'asr');page.locator('#asrText').fill('Unsaved synthetic ASR edit');page.wait_for_function('asrEdits.size===1');settings();prepare();page.wait_for_function('!appUpdateBusy');assert ('черновики' if loc=='ru' else 'drafts') in page.locator('#updateActionMessage').inner_text();assert asset not in requests()
            click_route(page,'asr');assert page.locator('#asrText').input_value()=='Unsaved synthetic ASR edit';page.locator('#asrSave').click();page.wait_for_function('asrEdits.size===0');settings()
            # Another actual browser tab is registered; no network before
            # its acknowledged close. Also reject a durable foreign waiting job.
            second=context.new_page();second.goto(url);second.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState&&storage.updateClean()');prepare();page.wait_for_function('!appUpdateBusy');assert ('вкладки' if loc=='ru' else 'tabs') in page.locator('#updateActionMessage').inner_text();assert asset not in requests();second.close();page.wait_for_timeout(250)
            foreign=str(uuid.uuid4());workspace='fixture workspace'
            with sqlite3.connect(data/'guppy.db') as db:db.execute('INSERT INTO jobs(id,workspace,state,value) VALUES(?,?,?,?)',(foreign,workspace,'waiting',json.dumps({'id':foreign,'workspace':workspace,'state':'waiting','total':1,'results':[]})))
            prepare();page.wait_for_function('!appUpdateBusy');assert ('Дождитесь' if loc=='ru' else 'Wait for') in page.locator('#updateActionMessage').inner_text();assert asset not in requests()
            with sqlite3.connect(data/'guppy.db') as db:db.execute('DELETE FROM jobs WHERE id=?',(foreign,))
            print('PASS',loc,'actual unsaved ASR, registered second tab and durable queued job refuse before archive download; edit retained',flush=True)
            control.write_text('{"delay":4000}');before_assets=requests().count(asset);prepare();poll(lambda:requests().count(asset)>before_assets);page.locator('#updateCancel').click();page.wait_for_function('!document.querySelector("#updateProgressDialog")');poll(lambda:phase()=='idle');assert not (install/'.guppy-update'/'pending.json').exists();control.write_text('{}');page.wait_for_timeout(300);assert not page.locator('#updateProgressDialog').is_visible()
            # Cancel A before its request reaches the server, start B, then
            # deliver the actual late A. Old success/error/finally must not
            # touch B's modal, ownership, choice or busy state.
            held_routes=[]
            def hold_first(route):
                if not held_routes:held_routes.append(route)
                else:route.continue_()
            page.route('**/api/update/prepare',hold_first);prepare();page.wait_for_timeout(200);assert held_routes;old_id=page.evaluate('appUpdateRequest');page.locator('#updateCancel').click();page.wait_for_function('!document.querySelector("#updateProgressDialog")');assert phase()=='idle'
            control.write_text('{"delay":4000}');before_assets=requests().count(asset);prepare()
            # Browser preparation now revalidates the current editor token
            # first. Pump Playwright's route dispatch while waiting for the
            # new real asset request; a blocking urllib poll would starve it.
            for _ in range(250):
                page.wait_for_timeout(40)
                if requests().count(asset)>before_assets:break
            else:raise AssertionError('new prepare never reached controlled official asset')
            new_id=page.evaluate('appUpdateRequest');assert new_id and new_id!=old_id;held_routes[0].continue_();page.wait_for_timeout(300);assert page.evaluate('appUpdateRequest')==new_id and page.evaluate('appUpdateBusy') and page.locator('#updateProgressDialog').is_visible();page.locator('#updateCancel').click();page.wait_for_function('!document.querySelector("#updateProgressDialog")');poll(lambda:phase()=='idle');page.unroute('**/api/update/prepare');control.write_text('{}');assert not (install/'.guppy-update'/'pending.json').exists()
            # Controlled wrong archive: SHA failure, no prepared update or backup.
            control.write_text('{"bad":true}');prepare();page.wait_for_function('!appUpdateBusy');assert phase()=='idle';assert ('SHA-256' in page.locator('#updateActionMessage').inner_text());assert not (install/'.guppy-update'/'pending.json').exists();control.write_text('{}')
            prepare();page.wait_for_function('appUpdateState?.phase==="prepared"');assert phase()=='prepared';page.locator('#updateProgressDialog').wait_for();no_overflow();shot(page,f'{loc}-prepared.png')
            status=req(url,'/api/update/status');backup=Path(status['prepared']['dataBackup']);assert (backup/'complete.txt').exists();assert (install/'.guppy-update'/'pending.json').exists();assert json.loads((install/'app/package.json').read_text())['version']==current_version
            assert req(url,'/api/state',{'changes':[]},409)['code']=='update-pending'
            # A fresh tab opened while staged presents a dedicated read-only
            # pending screen and can cancel without bootstrapping stale data.
            pending=context.new_page();pending.goto(url);pending.locator('#pendingCancel').wait_for();pending.locator('#pendingCancel').click();pending.wait_for_selector('#workspace');pending.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState&&storage.updateClean()');pending.close();page.locator('#updateLocalStatus').click();page.wait_for_function('!document.querySelector("#updateProgressDialog")');assert phase()=='idle' and not (install/'.guppy-update'/'pending.json').exists();assert (backup/'complete.txt').exists()
            print('PASS',loc,'real hash refusal, verified staged backup, all mutation routes frozen, cancel from fresh pending view unfreezes; prior backup retained',flush=True)
            page.wait_for_timeout(250);settings();prepare();page.wait_for_function('appUpdateState?.phase==="prepared"');status=req(url,'/api/update/status');backup=Path(status['prepared']['dataBackup']);before={n:Path(v['file']).read_bytes() for n,v in fixture['files'].items()};context.close();app.terminate();app.wait(timeout=10)
            # Actual stopped portable Linux launcher. The runtime shim
            # simulates only the pinned -v check (available Node is the local
            # test runtime), executes actual Node for helper/server, no curl
            # or xdg-open network/download. Windows launcher is static only.
            runtime=install/'runtime'/'node';runtime.write_text('#!/bin/sh\nif [ "$1" = -v ]; then echo v24.9.0; exit 0; fi\nexec '+shlex.quote(shutil.which('node'))+' "$@"\n');runtime.chmod(0o755)
            shim=base/'bin';shim.mkdir();xdg=shim/'xdg-open';xdg.write_text('#!/bin/sh\nexit 0\n');xdg.chmod(0o755)
            launch_log=base/'launcher.log';launch_out=launch_log.open('wb');launcher_env={**env,'PATH':str(shim)+os.pathsep+env.get('PATH',''),'NODE_OPTIONS':'--import '+str(repo/'app/test/fixtures/update-release-fetch.mjs')}
            app=subprocess.Popen(['sh',str(install/'start.sh')],cwd=install,env=launcher_env,stdout=launch_out,stderr=subprocess.STDOUT);poll(lambda:req(url,'/api/install')['ready']);launch_out.flush();assert ('updated to '+next_version) in launch_log.read_text(),launch_log.read_text()
            assert json.loads((install/'app/package.json').read_text())['version']==next_version and b'local updater fixture marker' in (install/'public/index.html').read_bytes();assert (install/'runtime'/'sentinel').read_text()=='keep runtime' and (install/'models'/'marker.gguf').read_text()=='synthetic marker, not weights' and (install/'public'/'custom.js').read_text()=='keep custom owner'
            for n,v in fixture['files'].items():assert Path(v['file']).read_bytes()==before[n]
            old=list((install/'.guppy-update').glob('backup-*'));assert len(old)==1 and json.loads((old[0]/'app/package.json').read_text())['version']==current_version;assert (backup/'complete.txt').exists();assert not (install/'.guppy-update'/'pending.json').exists()
            # Actual newly installed app opens its original data; the equal
            # stable release won't appear as another available update.
            before_count=requests().count(asset);context=browser.new_context(locale='ru-RU' if loc=='ru' else 'en-US',viewport={'width':390,'height':844});page=context.new_page();page.goto(url);page.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState?.current==='+json.dumps(next_version));settings();assert not page.locator('#updatePrepare').count() and not page.locator('#updateBanner').is_visible();assert requests().count(asset)==before_count;assert req(url,'/api/update/status')['current']==next_version;assert not errors,errors
            print('PASS',loc,'actual stopped Linux start.sh with simulated pinned runtime check installed exact synthetic newer package; old independent code/data backup, model/runtime/user files byte-preserved; new server starts and equal version not offered',flush=True)
        finally:
            try:context.close()
            except Exception:pass
            if app.poll() is None:app.terminate();app.wait(timeout=10)
            if 'launch_out' in locals() and not launch_out.closed:launch_out.close()
    browser.close()
    long_guard(temp/'long-guard',next_zip)
