"""Real backup completion may not replace a newer voice draft.
Actual Guppy HTTP, real backup, SQLite refusal and explicit retry.
No external targets, model weights, user content or actual restoration.
"""
import os,json,subprocess,tempfile,time,socket,sqlite3,shutil,uuid
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
R=Path(__file__).resolve().parents[2]
CH=os.environ.get('GUPPY_TEST_CHROMIUM')
with tempfile.TemporaryDirectory(prefix='pix-qa-backup-stale-') as tmp,sync_playwright() as pw:
    tmp=Path(tmp);b=pw.chromium.launch(executable_path=CH)
    for loc in ('ru-RU','en-US'):
        root=tmp/loc;fixture=json.loads(subprocess.check_output(['node',str(R/'app/test/fixtures/media-library-state.mjs'),str(root),'0']));orig=fixture['files']['voice'];key=str(uuid.uuid4());db=root/'guppy.db'
        with sqlite3.connect(db) as d:
            v=json.loads(d.execute('select value from media where kind=\'voices\' and id=?',(orig['id'],)).fetchone()[0]);v.update(id=key,name='Untranscribed fixture',text='',source='import');v.pop('take',None);d.execute("insert into media(kind,id,created,value) values (?,?,?,?)",('voices',key,int(time.time()*1000),json.dumps(v)))
        shutil.copyfile(orig['file'],root/'voices'/(key+'.wav'))
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}';proc=subprocess.Popen(['node',str(R/'app/server.mjs')],env={**os.environ,'STUDIO_DATA':str(root),'PORT':str(port),'DRAMA_BIN':str(root/'no-engine'),'DRAMA_URL':''},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for _ in range(250):
                try:json.load(urlopen(url+'/api/status',timeout=.3));break
                except OSError:time.sleep(.03)
            ctx=b.new_context(locale=loc,viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000);errors=[];backups=[];manage=[];acks=[];posts=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append(r.url.split('/')[-1]) if r.method=='POST' else None);p.on('response',lambda r:acks.append(r.status) if r.url.endswith('/api/manage') else None)
            # Actual backup happens normally, only delivery to original DOM is delayed.
            p.route('**/api/backup',lambda r:backups.append((r,r.fetch())));p.route('**/api/manage',lambda r:manage.append(r));p.goto(url);p.wait_for_selector('#turns textarea');p.locator('nav [data-page=settings]').click();p.locator('.prefNav button[aria-controls=prefData]').click()
            empty='Нет подтверждённых резервных копий' if loc=='ru-RU' else 'No verified backups'
            p.wait_for_function('(s)=>document.querySelector("#backupStatus")?.textContent===s',arg=empty)
            assert not p.locator('#copyBackupPath').is_visible() and not p.locator('#backupPath').text_content()
            p.locator('#backup').click()
            for _ in range(180):
                if backups:break
                p.wait_for_timeout(25)
            assert len(backups)==1 and backups[0][1].status==200;folder=Path(backups[0][1].json()['path']);assert (folder/'complete.txt').exists()
            p.locator('nav [data-page=library]').click();p.locator(f'.vname[onclick*="{key}"]').click();p.wait_for_selector('#missingTranscript');field=p.locator('#missingTranscript');typed='Actual pending draft '+loc;field.fill(typed);p.evaluate('window.pixForm=document.querySelector("#editVoice");window.pixField=document.querySelector("#missingTranscript")')
            with sqlite3.connect(db) as d:
                for verb in ('INSERT','UPDATE'):d.execute(f"CREATE TRIGGER refusal_{verb} BEFORE {verb} ON media WHEN NEW.kind='voices' BEGIN SELECT RAISE(ABORT,'controlled voice refusal'); END")
            p.locator('#editVoice button.primary').click()
            for _ in range(160):
                if manage:break
                p.wait_for_timeout(25)
            assert len(manage)==1 and manage[0].request.post_data_json['text']==typed and field.is_disabled();p.keyboard.press('Escape');assert p.locator('dialog[open] #editVoice').count()==1
            # Deliver the former valid backup result after navigation+newer save.
            back_req,back_res=backups[0];back_req.fulfill(response=back_res);p.wait_for_timeout(450);same=p.evaluate('dlg.open && document.querySelector("#editVoice")===window.pixForm');title=p.locator('dialog h2').inner_text();manage[0].continue_()
            for _ in range(160):
                if acks:break
                p.wait_for_timeout(25)
            assert acks==[400],acks
            with sqlite3.connect(db) as d:stored=json.loads(d.execute("select value from media where kind='voices' and id=?",(key,)).fetchone()[0])['text']
            assert same and stored=='' and field.input_value()==typed and not errors
            p.wait_for_function('document.querySelector("#editVoice")===window.pixForm && !window.pixForm.voiceDraftSaving')
            assert field.is_enabled() and p.locator('dialog[open] .inlineNotice').inner_text()
            with sqlite3.connect(db) as d:
                for verb in ('INSERT','UPDATE'):d.execute('DROP TRIGGER refusal_'+verb)
            p.locator('#editVoice button.primary').click()
            for _ in range(160):
                if len(manage)>1:break
                p.wait_for_timeout(25)
            assert len(manage)==2 and manage[1].request.post_data_json==manage[0].request.post_data_json
            manage[1].continue_()
            p.wait_for_function('!dlg.open')
            assert acks==[400,200]
            with sqlite3.connect(db) as d:
                assert json.loads(d.execute("select value from media where kind='voices' and id=?",(key,)).fetchone()[0])['text']==typed
            p.wait_for_function('document.querySelector("#toast").textContent.includes("Data") || document.querySelector("#toast").textContent.includes("Данные")')
            assert (folder/'complete.txt').exists()
            # Positive owner: same Data section, no newer dialog. The exact
            # backup location is still available in the normal modal.
            p.locator('nav [data-page=settings]').click()
            p.locator('.prefNav button[aria-controls=prefData]').click()
            p.wait_for_function('document.querySelector("#backupPath")?.textContent.length>0')
            p.locator('#backup').click()
            for _ in range(160):
                if len(backups)>1:break
                p.wait_for_timeout(25)
            assert len(backups)==2 and backups[1][1].status==200
            req,res=backups[1];current_path=res.json()['path']
            req.fulfill(response=res)
            p.locator('dialog[open]').wait_for()
            assert current_path in p.locator('dialog[open]').inner_text()
            assert (Path(current_path)/'complete.txt').exists()
            p.keyboard.press('Escape')
            p.wait_for_function('!dlg.open')
            # Settings ABA: a completed old backup can update its actual
            # receipt but must not interrupt a returned-to Data section.
            p.locator('#backup').click()
            for _ in range(160):
                if len(backups)>2:break
                p.wait_for_timeout(25)
            assert len(backups)==3 and backups[2][1].status==200
            p.locator('.prefNav button[aria-controls=prefUI]').click()
            p.locator('.prefNav button[aria-controls=prefData]').click()
            req,res=backups[2];req.fulfill(response=res)
            p.wait_for_function('(path)=>!backupPending&&!document.querySelector("#backup")?.disabled&&document.querySelector("#backupPath")?.textContent===path',arg=res.json()['path'])
            assert not p.locator('dialog[open]').count()
            assert not errors and not [k for k in posts if k in ('model','render','generate','enqueue','clone-preview')],errors
            print(f'PASS {loc}: actual backup HTTP200, later exact draft pending & HTTP400→single HTTP200 retry; deferred notice; normal path modal; section ABA; no hidden inference',flush=True)
            ctx.close()
        finally:proc.terminate();proc.wait(timeout=10)
    b.close()
