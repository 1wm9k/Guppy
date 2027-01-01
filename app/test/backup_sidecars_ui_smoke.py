"""Completed local backup archive remains read-only. Actual committed legacy
WAL is not ignored, no verified copy is honestly shown, and retry is explicit.
Synthetic WAVs, real SQLite and Chromium, no model weights.
"""
import hashlib,json,os,shutil,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import Request,urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route

REPO=Path(__file__).resolve().parents[2]
RUNTIME=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',REPO)).resolve()
def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def api(url,end,body=None):
    return json.load(urlopen(Request(url+end,headers={'Content-Type':'application/json'},data=None if body is None else json.dumps(body).encode()),timeout=10))
def files(root):
    return {str(p.relative_to(root)):(hashlib.sha256(p.read_bytes()).hexdigest(),p.stat().st_mtime_ns,p.stat().st_ctime_ns) for p in root.rglob('*') if p.is_file()}

def check_copy(page,lang,path):
    button=page.get_by_role('button',name='Скопировать путь' if lang=='ru' else 'Copy path',exact=True)
    assert page.locator('#backupPath').text_content()==str(path)
    assert page.locator('#backupCopyStatus').text_content()==''
    # Traverse the actual Settings keyboard order from the last section tab.
    page.locator('.prefNav [aria-controls=prefDiagnostics]').focus()
    page.keyboard.press('Tab')
    assert button.evaluate('e=>e===document.activeElement && e.matches(":focus-visible")')
    page.keyboard.press('Enter')
    copied='Путь скопирован' if lang=='ru' else 'Path copied'
    page.wait_for_function('(s)=>document.querySelector("#backupCopyStatus").textContent===s',arg=copied)
    assert page.evaluate('navigator.clipboard.readText()')==str(path)

def check_restore(page,lang):
    page.keyboard.press('Tab')
    assert page.locator('#backup').evaluate('e=>e===document.activeElement')
    page.keyboard.press('Tab')
    assert page.locator('#backupRestore summary').evaluate('e=>e===document.activeElement')
    page.keyboard.press('Space')
    steps=page.locator('#backupRestore ol')
    steps.wait_for()
    text=steps.inner_text()
    for word in ('guppy.db','data/','voices/','takes/','asr-inputs/','tool-inputs/','tool-outputs/','-wal','-shm'):
        assert word in text
    for word in (('Остановите','сохраните','пустую','Запустите') if lang=='ru' else ('Stop','separate copy','empty','Start')):
        assert word in text
    assert not steps.locator('a,button,input').count()
    for width in (1366,850,390,320):
        page.set_viewport_size({'width':width,'height':800})
        page.evaluate('document.fonts.ready')
        assert page.locator('#prefData').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth'),width
        assert page.locator('#copyBackupPath').is_visible() and steps.is_visible()
    page.keyboard.press('Space')
    assert not steps.is_visible()

def run(browser,root,lang):
    root.mkdir();data=root/('Данные & QA  '+('x'*72));offline=root/'loopback.mjs';offline.write_text("const real=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href); if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('outside QA loopback');return real(i,o)}")
    subprocess.run(['node',str(REPO/'app/test/fixtures/media-library-state.mjs'),str(data),'0'],check=True,stdout=subprocess.DEVNULL)
    n=port();url=f'http://127.0.0.1:{n}';env={**os.environ,'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-engine'),'DRAMA_URL':'','PORT':str(n),'GUPPY_ENGINE_PORT':str(port())}
    app=subprocess.Popen(['node','--import',str(offline),str(RUNTIME/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);writer=None;ctx=None
    try:
        for _ in range(250):
            try:
                if api(url,'/api/install')['ready']:break
            except OSError:pass
            time.sleep(.035)
        else:raise RuntimeError('No server')
        good=Path(api(url,'/api/backup',{})['path']);prior=files(good);assert not any(k.startswith('guppy.db-') for k in prior)
        assert any(name.endswith('.wav') for name in prior)
        legacy=good.parent/'Guppy-9999999999999';shutil.copytree(good,legacy);db=legacy/'guppy.db';writer=sqlite3.connect(db)
        writer.execute('PRAGMA journal_mode=WAL');writer.execute('PRAGMA wal_autocheckpoint=0');writer.execute('INSERT INTO config(key,value) VALUES(?,?)',('toolDraft:alignment',json.dumps({'job':{'id':'legacy-pending','state':'running'}})));writer.commit()
        assert (legacy/'guppy.db-wal').stat().st_size>0
        with sqlite3.connect(db.as_uri()+'?immutable=1',uri=True) as main:assert main.execute("SELECT value FROM config WHERE key='toolDraft:alignment'").fetchone() is None
        original=files(legacy);reason={'location':str(legacy),'reason':'sqlite-sidecars'}
        ctx=browser.new_context(locale='ru-RU' if lang=='ru' else 'en-US',viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000);errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
        ctx.grant_permissions(['clipboard-read','clipboard-write'],origin=url)
        requests=[]
        p.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url+'/') else route.abort())
        p.on('request',lambda r:requests.append((r.method,r.url)))
        p.goto(url);p.wait_for_selector('#turns textarea');click_route(p,'settings');p.locator('.prefNav [aria-controls=prefData]').click()
        p.wait_for_function('(path)=>document.querySelector("#backupPath")?.textContent===path',arg=str(good))
        expected='непроверенные файлы SQLite' if lang=='ru' else 'unresolved SQLite sidecar files'
        assert p.locator('#backupIssue').is_visible() and expected in p.locator('#backupIssue').inner_text() and str(legacy) in p.locator('#backupIssue').inner_text()
        info=api(url,'/api/backup-info',{});assert info['location']==str(good) and info['unavailable']==reason
        assert files(legacy)==original and files(good)==prior
        start=len(requests)
        check_copy(p,lang,good)
        check_restore(p,lang)
        # Revoke clipboard access, then exercise the manual keyboard fallback.
        p.evaluate("navigator.clipboard.writeText('untouched')")
        ctx.clear_permissions()
        ctx.grant_permissions([],origin=url)
        p.locator('#copyBackupPath').press('Space')
        unavailable='Буфер обмена недоступен' if lang=='ru' else 'Clipboard unavailable'
        p.wait_for_function('(s)=>document.querySelector("#backupCopyStatus").textContent.includes(s)',arg=unavailable)
        assert p.evaluate('getSelection().toString()')==str(good)
        ctx.grant_permissions(['clipboard-read','clipboard-write'],origin=url)
        assert p.evaluate('navigator.clipboard.readText()')=='untouched'
        p.keyboard.press('Control+c')
        assert p.evaluate('navigator.clipboard.readText()')==str(good)
        assert not [r for r in requests[start:] if r[0]=='POST'],requests[start:]
        assert files(good)==prior and files(legacy)==original
        # Delay a real earlier lookup until the newer empty state is rendered.
        held=[]
        def hold(route):
            held.append((route,route.fetch()))
        p.route('**/api/backup-info',hold,times=1)
        p.locator('.prefNav [aria-controls=prefData]').click()
        for _ in range(100):
            if held:break
            p.wait_for_timeout(25)
        assert len(held)==1 and held[0][1].json()['location']==str(good)
        assert not p.locator('#copyBackupPath').is_visible()
        # Only a synthetic fixture is moved out of the list. The legacy archive
        # remains byte-exact and now no verified backup exists.
        retained=good.parent/'fixture-retained-verified';good.rename(retained)
        p.locator('.prefNav button[aria-controls=prefUI]').click();p.locator('.prefNav button[aria-controls=prefData]').click()
        empty='Нет подтверждённых резервных копий' if lang=='ru' else 'No verified backups'
        p.wait_for_function('(t)=>document.querySelector("#backupStatus")?.textContent===t',arg=empty)
        with p.expect_response('**/api/backup-info'):
            held[0][0].fulfill(response=held[0][1])
        p.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
        assert not p.locator('#copyBackupPath').is_visible() and not p.locator('#backupPath').text_content()
        assert p.locator('#backupStatus').inner_text()==empty
        info=api(url,'/api/backup-info',{});assert 'location' not in info and info['unavailable']==reason and p.locator('#backupIssue').is_visible()
        assert files(legacy)==original and files(retained)==prior
        with p.expect_response(lambda r:r.url.endswith('/api/backup')) as response:p.locator('#backup').click()
        saved=response.value;assert saved.status==200,saved.json();path=saved.json()['path'];p.locator('dialog[open]').wait_for();assert path in p.locator('dialog[open]').inner_text()
        verified=files(Path(path));assert not any(k.startswith('guppy.db-') for k in verified)
        assert api(url,'/api/backup-info',{})['location']==path and files(Path(path))==verified and files(legacy)==original and not errors
        p.keyboard.press('Escape')
        p.locator('dialog[open]').wait_for(state='hidden')
        check_copy(p,lang,path)
        assert str(legacy) in p.locator('#backupIssue').inner_text()
        assert files(legacy)==original and files(retained)==prior and files(Path(path))==verified
        assert all(u.startswith(url+'/') for _,u in requests)
        posts=[u[len(url):] for method,u in requests if method=='POST']
        assert posts.count('/api/backup')==1 and not errors
        assert set(posts)=={'/api/bootstrap','/api/backup-info','/api/backup'},posts
        print(f'PASS {lang}: keyboard, real clipboard before/after create, denied clipboard + manual Ctrl+C, instructions at 1366/850/390/320, stale response ignored, {len(prior)} original files incl WAV unchanged (SHA256/mtime/ctime), loopback POSTs {posts}',flush=True)
        print(f'PASS {lang}: verified older archive, real committed legacy WAL skipped read-only with explicit warning, no verified backup truthful, new explicit backup succeeds; all archive bytes and file sets unchanged',flush=True)
    finally:
        if ctx:ctx.close()
        if writer:writer.close()
        app.terminate();app.wait(timeout=10)

if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='guppy-backup-sidecars-ui-') as name,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        try:
            for lang in ('ru','en'):run(browser,Path(name)/lang,lang)
        finally:browser.close()
