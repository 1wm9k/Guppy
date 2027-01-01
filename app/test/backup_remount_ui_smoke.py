"""Actual backup receipts across full Settings remount, latest verified copy,
real refused backup and explicit retry. Disposable synthetic SQLite/WAV only.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import Request,urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def files(root):return {str(p.relative_to(root)):(hashlib.sha256(p.read_bytes()).hexdigest(),p.stat().st_mtime_ns,p.stat().st_ctime_ns) for p in root.rglob('*') if p.is_file()}
def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru-RU','en-US'):
        ru=loc.startswith('ru')
        with tempfile.TemporaryDirectory(prefix='guppy-backup-remount-') as d:
            root=Path(d);data=root/'Данные & QA';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-library-state.mjs'),str(data),'0']));voice=fixture['files']['voice'];key=voice['id'];wav=Path(voice['file']);wave_hash=sha(wav);url=f'http://127.0.0.1:{port()}';offline=root/'offline.mjs';offline.write_text("const old=globalThis.fetch;globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return old(u,o);throw Error('offline fixture');};")
            app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env={**os.environ,'PORT':url.split(':')[-1],'STUDIO_DATA':str(data),'GUPPY_ENGINE_PORT':str(port()),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine')},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);ctx=None
            def api(route,body=None):return json.load(urlopen(Request(url+'/api/'+route,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'}),timeout=10))
            def name(folder):
                with sqlite3.connect((folder/'guppy.db').as_uri()+'?immutable=1',uri=True) as db:return json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()[0])['name']
            try:
                for i in range(250):
                    try:
                        if api('install')['ready']:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError('No local Guppy')
                old=Path(api('backup',{})['path']);prior=files(old);assert api('backup-info',{})['location']==str(old) and name(old)=='Saved voice'
                ctx=browser.new_context(locale=loc,viewport={'width':320,'height':844} if ru else {'width':1366,'height':768});ctx.grant_permissions(['clipboard-read','clipboard-write'],origin=url);p=ctx.new_page();p.set_default_timeout(12000);errors=[];held=[];acks=[];posts=[]
                p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and r.url.startswith(url+'/api/') else None);p.on('response',lambda r:acks.append(r.status) if r.url.endswith('/api/backup') else None)
                p.route('**/api/backup',lambda r:held.append(r));p.goto(url);p.locator('#turns textarea').first.wait_for()
                create=p.locator('#backup');copy=p.locator('#copyBackupPath');location=p.locator('#backupPath');status=p.locator('#backupStatus')
                def shot(label):
                    dest=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
                    if dest:Path(dest).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(dest)/f'{loc}-{label}.png'))
                def rename(name0):
                    click_route(p,'library');p.locator(f'.vname[onclick*="{key}"]').click();p.locator('#editVoice input').first.fill(name0);p.locator('#editVoice button.primary').click();p.wait_for_function('!dlg.open');assert next(v for v in api('data')['voices'] if v['id']==key)['name']==name0
                def open_data():click_route(p,'settings');p.locator('.prefNav [aria-controls=prefData]').click()
                def verified(path):
                    p.wait_for_function('(path)=>document.querySelector("#backupPath")?.textContent===path&&!document.querySelector("#backup").disabled',arg=str(path));assert copy.is_visible() and copy.is_enabled() and not p.locator('#verifiedBackup').evaluate('e=>e.hidden')
                def pending():
                    assert status.inner_text()==('Создаём резервную копию…' if ru else 'Creating backup…');assert create.is_disabled() and not copy.is_visible() and location.text_content()=='' and p.evaluate('!!backupPending')
                def copy_exact(path):
                    copy.click();p.wait_for_function('(s)=>document.querySelector("#backupCopyStatus")?.textContent===s',arg='Путь скопирован' if ru else 'Path copied');assert p.evaluate('navigator.clipboard.readText()')==str(path)
                def wait_request(count):
                    for i in range(200):
                        if len(held)>=count:break
                        p.wait_for_timeout(20)
                    assert len(held)==count
                def hold_info():
                    result=[];p.route('**/api/backup-info',lambda r:result.append((r,r.fetch())),times=1);return result
                def wait_info(result):
                    for i in range(200):
                        if result:break
                        p.wait_for_timeout(20)
                    assert len(result)==1
                rename('New acknowledged voice before backup');open_data();verified(old);first_node=location.element_handle()
                # Preserve actual old backup-info read; a later explicit same-view check completes first.
                earlier=hold_info();p.locator('.prefNav [aria-controls=prefData]').click();wait_info(earlier);assert earlier[0][1].json()['location']==str(old)
                p.locator('.prefNav [aria-controls=prefData]').click();verified(old)
                create.click();wait_request(1);pending();assert not acks
                click_route(p,'library');open_data();pending();assert not first_node.evaluate('e=>e.isConnected');remount=location.element_handle();shot('remount-pending')
                # Disabled action and stale direct handler cannot send another backup/copy stale target.
                p.evaluate('navigator.clipboard.writeText("sentinel")');create.click(force=True);p.evaluate('document.querySelector("#backup").onclick()');p.evaluate('document.querySelector("#copyBackupPath").onclick()');p.wait_for_timeout(80);assert len(held)==1 and p.evaluate('navigator.clipboard.readText()')=='sentinel'
                receipt=held[0].fetch();assert receipt.status==200;new=Path(receipt.json()['path']);assert new!=old and api('backup-info',{})['location']==str(new) and name(new)=='New acknowledged voice before backup';fresh=files(new);assert files(old)==prior;pending()
                # Actual ACK triggers a fresh check for the current Data mount (never reuses the detached node).
                latest=hold_info();held[0].fulfill(response=receipt);wait_info(latest);assert latest[0][1].json()['location']==str(new);assert status.inner_text()==('Проверяем копии…' if ru else 'Checking backups…') and create.is_disabled() and not copy.is_visible() and location.text_content()==''
                latest[0][0].fulfill(response=latest[0][1]);verified(new);p.wait_for_function('(s)=>document.querySelector("#toast").textContent.includes(s)',arg='Резервная копия создана' if ru else 'Backup created');assert remount.evaluate('e=>e.isConnected') and not p.locator('dialog[open]').count()
                # Deliver older actual successful verification afterward, ensure latest path and real clipboard unchanged.
                earlier[0][0].fulfill(response=earlier[0][1]);p.wait_for_timeout(100);assert location.text_content()==str(new);copy_exact(new);shot('latest-verified');assert acks==[200]
                # Real refusal while a new mount is pending; temporarily retain only the synthetic original WAV under another name.
                rename('Second acknowledged voice before retry');open_data();verified(new);create.click();wait_request(2);pending();click_route(p,'library');open_data();pending();kept=wav.with_suffix('.retained');wav.rename(kept)
                try:refused=held[1].fetch();assert refused.status==400 and 'path' not in refused.json(),refused.json()
                finally:kept.rename(wav)
                held[1].fulfill(response=refused);verified(new);assert acks==[200,400] and api('backup-info',{})['location']==str(new) and not p.locator('dialog[open]').count();copy_exact(new)
                # Later deliberate retry remains possible, now current owner receives normal exact result dialog.
                create.click();wait_request(3);pending();third=held[2].fetch();assert third.status==200;last=Path(third.json()['path']);assert last not in (old,new) and name(last)=='Second acknowledged voice before retry';last_files=files(last);held[2].fulfill(response=third);p.locator('dialog[open]').wait_for();assert str(last) in p.locator('dialog[open]').inner_text();p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open');verified(last);copy_exact(last)
                # Older Backup200 verification may be held while the user explicitly refreshes the same Data section, verifies the current archive, and starts another deliberate Backup. Its delayed callback must not open an older completion modal or stale toast over the newer pending operation.
                p.evaluate('window.backupNotices=[];const previousNotify=window.notify;window.notify=(...args)=>{window.backupNotices.push(args[0]);return previousNotify(...args)}');create.click();wait_request(4);pending();fourth=held[3].fetch();assert fourth.status==200;fourth_path=Path(fourth.json()['path']);fourth_files=files(fourth_path);old_check=hold_info();held[3].fulfill(response=fourth);wait_info(old_check);assert old_check[0][1].json()['location']==str(fourth_path)
                p.locator('.prefNav [aria-controls=prefData]').click();verified(fourth_path);create.click();wait_request(5);pending();before_notices=p.evaluate('backupNotices.length');old_check[0][0].fulfill(response=old_check[0][1]);p.wait_for_timeout(120);pending();assert not p.locator('dialog[open]').count() and p.evaluate('backupNotices.length')==before_notices
                fifth=held[4].fetch();assert fifth.status==200;final=Path(fifth.json()['path']);final_files=files(final);held[4].fulfill(response=fifth);p.locator('dialog[open]').wait_for();assert str(final) in p.locator('dialog[open]').inner_text() and str(fourth_path) not in p.locator('dialog[open]').inner_text();p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open');verified(final);copy_exact(final)
                assert files(old)==prior and files(new)==fresh and files(last)==last_files and files(fourth_path)==fourth_files and files(final)==final_files and sha(wav)==wave_hash and name(old)=='Saved voice' and name(new)=='New acknowledged voice before backup';assert acks==[200,400,200,200,200] and len([t for t in posts if t[0]=='backup'])==5 and not [t for t in posts if t[0] in ('model','render','enqueue','clone-preview') or t[0].endswith('/start')] and not errors,(posts,errors)
                print('PASS',loc,'real held Backup200 remount, no stale copy or duplicate POST, latest current verified response + older real info delayed ignored, exact clipboard, real missing-WAV HTTP400 restores old path/unlocks, explicit retry actual200; superseded completion cannot open older modal or toast over newer backup, newest result exact, archive/WAV SHA/mtime/ctime intact; no hidden operations',flush=True)
            finally:
                if ctx:ctx.close()
                app.terminate();app.wait(timeout=10)
    browser.close()
