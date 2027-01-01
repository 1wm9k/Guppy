"""Regression gates for two real updater defects: surviving editable tabs and reordered Cancel receipts.
Run against the already built release ZIP; no external traffic or actual installation.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time,uuid,zipfile,shutil,shlex,io,wave,threading,http.client
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from urllib.parse import urlencode
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
import sys
repo=Path(__file__).resolve().parents[2];sys.path.insert(0,str(repo/"app/test"))
from nav_ui import click_route
shots=os.environ.get('GUPPY_TEST_SHOTS');api='https://api.github.com/repos/1wm9k/Guppy/releases/latest';current_version=json.loads((repo/'app/package.json').read_text())['version'];parts=current_version.split('.');assert len(parts)==3 and all(x.isdecimal() for x in parts);next_version='.'.join([*parts[:2],str(int(parts[2])+1)]);asset=f'https://github.com/1wm9k/Guppy/releases/download/v{next_version}/Guppy-x64.zip'
assert (repo/'dist/Guppy-x64.zip').is_file()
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

with tempfile.TemporaryDirectory(prefix='guppy-update-tab-races-') as tmp,sync_playwright() as pw:
    temp=Path(tmp);next_zip=temp/'future.zip';future(next_zip)
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru','en'):
        base=temp/loc;base.mkdir()
        with zipfile.ZipFile(archive) as z:z.extractall(base)
        install=base/'Guppy';data=install/'data';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-library-state.mjs'),str(data),'0']))
        with sqlite3.connect(data/'guppy.db') as db:
            db.execute('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)',('asrDraft',json.dumps({'language':'ru','sourceId':fixture['files']['asr']['id'],'resultId':fixture['results']['asr'],'job':None})))
        control=base/'control.json';control.write_text('{}');log=base/'fetch.log';log.write_text('')
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_URL':'','DRAMA_BIN':str(base/'no-engine'),'GUPPY_TEST_UPDATE_VERSION':next_version,'GUPPY_TEST_UPDATE_ZIP':str(next_zip),'GUPPY_TEST_UPDATE_LOG':str(log),'GUPPY_TEST_UPDATE_CONTROL':str(control)}
        def launch():return subprocess.Popen(['node','--import',str(repo/'app/test/fixtures/update-release-fetch.mjs'),str(install/'app/server.mjs'),'--portable-launch'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        app=launch();context=browser.new_context(locale='ru-RU' if loc=='ru' else 'en-US',viewport={'width':320 if loc=='ru' else 1366,'height':844});a=context.new_page();a.set_default_timeout(12000)
        errors=[];a.on('pageerror',lambda e:errors.append(str(e)))
        pending_file=install/'.guppy-update'/'pending.json';editors=install/'.guppy-update'/'editors'
        def requests():return [json.loads(x)['url'] for x in log.read_text().splitlines()]
        def backup_count():return len(list((data/'backups').glob('*/complete.txt')))
        def settings(page):
            click_route(page,'settings');page.locator('[aria-controls=prefUpdate]').click();page.locator('#updateStateText').wait_for()
        def phase():return req(url,'/api/update/status')['phase']
        def prepare(page):
            page.locator('#updatePrepare').click()
        def idle(page):
            page.wait_for_function('!appUpdateBusy&&!document.querySelector("#updateProgressDialog")')
        def cancel(page):
            page.locator('#updateCancel').click();idle(page);assert phase()=='idle' and not pending_file.exists()
        def verify_no_update(before,before_backups):assert phase()=='idle' and not pending_file.exists() and requests()==before and backup_count()==before_backups
        try:
            poll(lambda:req(url,'/api/install')['ready']);a.goto(url);a.locator('#updateBanner').wait_for();click_route(a,'asr');a.locator('#asrText').wait_for()
            draft='Retained old tab draft '+loc;a.locator('#asrText').fill(draft);a.wait_for_function('asrEdits.size===1')
            aid=a.evaluate('storage.updateTab');assert (editors/(aid+'.json')).exists()
            # Simulate a suspended/hidden old tab: proactive revalidation
            # unavailable but its actual browser lock and durable registration survive.
            a.route('**/api/update/touch',lambda r:r.abort())
            app.terminate();app.wait(timeout=10);app=launch();poll(lambda:req(url,'/api/install')['ready'])
            b=context.new_page();b.on('pageerror',lambda e:errors.append(str(e)));b.set_default_timeout(12000);b.goto(url);b.locator('#updateBanner').wait_for();settings(b)
            bid=b.evaluate('storage.updateTab');assert bid!=aid and aid in b.evaluate('storage.updateKnownOpenTabs()')
            before=requests();backups=backup_count();prepare(b);idle(b);verify_no_update(before,backups)
            assert ('вкладки' if loc=='ru' else 'tabs') in b.locator('#updateActionMessage').inner_text();assert a.locator('#asrText').input_value()==draft and a.evaluate('asrEdits.size')==1
            b.locator('#updateRecoverTabs').click();b.wait_for_function('!appUpdateBusy')
            assert not b.locator('#updateRecoveryConfirm').is_visible() and (editors/(aid+'.json')).exists()
            assert ('открыта' if loc=='ru' else 'still open') in b.locator('#updateActionMessage').inner_text();verify_no_update(before,backups)
            # Original user's actual save is available without canceling or
            # restarting any update because preparation refused before freeze.
            with a.expect_response(lambda r:r.url.endswith('/api/asr/edit')) as response:a.locator('#asrSave').click()
            assert response.value.status==200;a.wait_for_function('asrEdits.size===0');assert req(url,'/api/asr')['result']['editedText']==draft
            a.close();poll(lambda:not (editors/(aid+'.json')).exists())
            prepare(b);b.wait_for_function('appUpdateState.phase==="prepared"');assert phase()=='prepared';cancel(b)
            print('PASS',loc,'real dirty old editor after restart (heartbeat blocked) kept durable record + browser lock; new Prepare refused before any metadata/download/backup; explicit recovery blocked live old tab; old Save200 persists; closed A then actual explicit retry and Cancel',flush=True)

            # Legitimate stale registration: browser closed while stopped,
            # so leave cannot reach server. Existing B also outlives restart.
            c=context.new_page();c.goto(url);c.wait_for_function('typeof appUpdateState!=="undefined"&&appUpdateState!==null');cid=c.evaluate('storage.updateTab')
            assert (editors/(cid+'.json')).exists();app.terminate();app.wait(timeout=10);c.close();assert (editors/(cid+'.json')).exists()
            app=launch();poll(lambda:req(url,'/api/install')['ready']);before=requests();backups=backup_count();prepare(b);idle(b);verify_no_update(before,backups)
            b.locator('#updateRecoverTabs').click();b.locator('#updateRecoveryConfirm').wait_for();assert b.locator('#updateRecoveryCancel').is_visible()
            assert b.evaluate('document.documentElement.scrollWidth<=innerWidth') and b.locator('#updateRecoveryConfirm').bounding_box()['width']<=b.viewport_size['width'];shot(b,loc+'-confirm-stale.png')
            b.locator('#updateRecoveryCancel').click();assert (editors/(cid+'.json')).exists();verify_no_update(before,backups)
            b.locator('#updateRecoverTabs').click();b.locator('#updateRecoveryConfirm').click();b.wait_for_function('!appUpdateBusy&&!document.querySelector("#dialog")?.open');poll(lambda:not (editors/(cid+'.json')).exists())
            verify_no_update(before,backups);assert (editors/(bid+'.json')).exists() and req(url,'/api/asr')['result']['editedText']==draft
            prepare(b);b.wait_for_function('appUpdateState.phase==="prepared"');cancel(b)
            print('PASS',loc,'legitimate offline close retained stale C, existing B revalidated explicitly, Cancel confirmation changed nothing, explicit saved/closed confirmation cleared only C without network/download/backup, normal subsequent Prepare + Cancel',flush=True)

            # Both real server receipts arrive in intentionally reversed
            # orders. Never show Ready after Cancel intent, never discard the
            # newer cancellation receipt, and leave the user able to retry.
            held=[]
            def hold(route):held.append((route,route.fetch()))
            def take(name):
                for _ in range(250):
                    if held:
                        route,res=held.pop(0);assert route.request.url.endswith('/'+name);return route,res
                    b.wait_for_timeout(40)
                raise AssertionError('missing receipt '+name)
            for order in ('prepare-first','cancel-first','refused'):
                b.route('**/api/update/prepare',hold);b.route('**/api/update/cancel',hold)
                prepare(b);pr,pa=take('prepare');assert pa.status==200 and pa.json()['phase']=='prepared' and pending_file.exists()
                lock=install/'.guppy-update'/'lock.json'
                if order=='refused':lock.write_text(json.dumps({'pid':os.getpid(),'token':str(uuid.uuid4())})+'\n')
                b.locator('#updateCancel').click();cr,ca=take('cancel')
                if order=='refused':
                    assert ca.status==409 and phase()=='prepared' and pending_file.exists()
                    cr.fulfill(response=ca);b.wait_for_function('appUpdateCancelFailed');pr.fulfill(response=pa);b.wait_for_timeout(100)
                    assert b.locator('#updateCancel').is_enabled() and b.locator('#updateProgressDialog').is_visible() and b.evaluate('appUpdateIntent?.cancelled') and ('готово' if loc=='ru' else 'ready') not in b.locator('#updateProgressTitle').inner_text().lower()
                    lock.unlink();b.locator('#updateCancel').click();rr,ra=take('cancel');assert ra.status==200 and ra.json()['phase']=='idle';rr.fulfill(response=ra);idle(b)
                elif order=='prepare-first':
                    assert ca.status==200 and ca.json()['phase']=='idle' and not pending_file.exists()
                    pr.fulfill(response=pa);b.wait_for_timeout(150);assert b.evaluate('appUpdateIntent?.cancelled&&appUpdateCancelRunning') and b.locator('#updateProgressDialog').is_visible() and ('готово' if loc=='ru' else 'ready') not in b.locator('#updateProgressTitle').inner_text().lower()
                    cr.fulfill(response=ca);idle(b)
                else:
                    assert ca.status==200 and ca.json()['phase']=='idle' and not pending_file.exists()
                    cr.fulfill(response=ca);idle(b);pr.fulfill(response=pa);b.wait_for_timeout(150);idle(b)
                assert phase()=='idle' and not pending_file.exists() and b.evaluate('appUpdateState.phase==="idle"&&appUpdateIntent===null&&appUpdateRequest===null&&!appUpdateBusy')
                b.unroute('**/api/update/prepare');b.unroute('**/api/update/cancel')
                print('PASS',loc,'real server prepare+Cancel receipt ordering',order,'actual idle/no pending, no phantom Ready, retry enabled',flush=True)
            assert req(url,'/api/asr')['result']['editedText']==draft and json.loads((install/'app/package.json').read_text())['version']==current_version and not errors,errors
        finally:
            try:req(url,'/api/update/cancel',{})
            except Exception:pass
            try:context.close()
            except Exception:pass
            if app.poll() is None:app.terminate();app.wait(timeout=10)
    browser.close()
