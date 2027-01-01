"""Actual local Chromium voice draft lifecycle, exact SQLite and own technical WAV.
Preview response only is a controlled technical PCM fixture; no model inference.
"""
import json,os,socket,subprocess,tempfile,time,threading,sqlite3,uuid
from pathlib import Path
from urllib.request import urlopen
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright,Error as PWError
from nav_ui import click_route,click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
native=[]
class Native(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):native.append(self.path);self.send_response(500);self.end_headers()
server=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix='guppy-voice-draft-') as tmp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        for lang in os.environ.get('GUPPY_TEST_LANGS','ru,en').split(','):
            ru=lang=='ru';state=Path(tmp)/lang
            fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/jobs-overview-state.mjs'),str(state),'0']))
            original_voice=fixture['files']['voice']['id'];missing_id=str(uuid.uuid4())
            with sqlite3.connect(state/'guppy.db') as db:
                v=json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(original_voice,)).fetchone()[0]);v.update(id=missing_id,name='Untranscribed fixture',text='',source='import');v.pop('take',None)
                db.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",('voices',missing_id,int(time.time()*1000),json.dumps(v)))
            recording=Path(fixture['files']['voice']['file']).read_bytes()
            (state/'voices'/f'{missing_id}.wav').write_bytes(recording)
            with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            url=f'http://127.0.0.1:{port}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(state),'DRAMA_URL':f"http://127.0.0.1:{server.server_port}",'DRAMA_BIN':''},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(250):
                    try:
                        if json.load(urlopen(url+'/api/install',timeout=.3))['ready']:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError('Guppy unavailable')
                ctx=browser.new_context(locale='ru-RU' if ru else 'en-US',color_scheme='dark' if ru else 'light',viewport={'width':1366,'height':768},accept_downloads=True)
                p=ctx.new_page();p.set_default_timeout(12000);errors=[];actions=[]
                p.on('pageerror',lambda e:errors.append(str(e)))
                p.on('request',lambda r:actions.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and '/api/' in r.url else None)
                def ready():p.wait_for_function('typeof modelInfo!=="undefined"&&modelInfo?.external&&modelInfo.ready')
                def flush():p.evaluate('storage.flush()')
                def nav(name):click_page(p,name)
                def api(endpoint):return json.load(urlopen(url+'/api/'+endpoint))
                def media(kind,id):
                    with sqlite3.connect(state/'guppy.db') as db:return json.loads(db.execute("SELECT value FROM media WHERE kind=? AND id=?",(kind,id)).fetchone()[0])
                def shot(name):
                    if shots:Path(shots).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(shots)/f'{name}-{lang}-{p.viewport_size["width"]}.png'))
                def reload(label,expect=False,accept=False):
                    prompts=[]
                    def on_dialog(d):
                        prompts.append(d.type)
                        if accept:d.accept()
                        else:d.dismiss()
                    p.on('dialog',on_dialog)
                    try:
                        try:p.reload(wait_until='commit',timeout=4000)
                        except PWError as e:
                            if not expect or accept:raise
                            assert 'ERR_ABORTED' in str(e) or 'Navigation' in str(e) or 'Timeout' in str(e),str(e)
                        p.wait_for_timeout(150)
                    finally:p.remove_listener('dialog',on_dialog)
                    assert ('beforeunload' in prompts)==expect,(label,prompts)
                    if not expect or accept:ready()
                def clone():
                    nav('design');p.locator('.createHeader').wait_for()
                    if not p.locator('.cloneForm').count():p.locator('.createHeader button[onclick="createTab(\'clone\')"]').click()
                    p.locator('.cloneForm').wait_for();return p.locator('.cloneForm')
                def fill(form,label,with_sample=True):
                    form.locator('input[name=wav]').set_input_files({'name':'technical-reference.wav','mimeType':'audio/wav','buffer':recording})
                    form.locator('input[name=title]').fill('Fixture '+label+' '+lang)
                    form.locator('textarea[name=words]').fill('Manual reference transcript '+label+' '+lang)
                    if with_sample:form.locator('input[name=sample]').fill('Custom sample '+label+' '+lang)
                def fields(form):
                    return form.evaluate("f=>({name:f.elements.title.value,words:f.elements.words.value,sample:f.elements.sample?.value||'',files:[...f.elements.wav.files].map(x=>[x.name,x.size])})")
                def remember(form):
                    return form.evaluate("""f=>{window.qaVoiceForm=f;window.qaVoiceFile=f.elements.wav.files[0];window.qaVoiceAudio=f.querySelector('audio')?.src;window.qaVoicePreview=f.querySelector('#cloneAudio')?.src;return {name:f.elements.title.value,words:f.elements.words.value,sample:f.elements.sample?.value||'',files:[...f.elements.wav.files].map(x=>[x.name,x.size])}}""")
                def same(form,expected):
                    assert fields(form)==expected,(fields(form),expected)
                    assert form.evaluate("f=>f===window.qaVoiceForm&&f.elements.wav.files[0]===window.qaVoiceFile&&f.querySelector('audio')?.src===window.qaVoiceAudio&&f.querySelector('#cloneAudio')?.src===window.qaVoicePreview")
                def ask_dialog():p.locator('dialog.voiceDraftAsk[open]').wait_for();return p.locator('dialog.voiceDraftAsk[open]')
                def stay(escape=False):
                    ask_dialog()
                    if escape:p.keyboard.press('Escape')
                    else:p.locator('dialog.voiceDraftAsk button[value=cancel]').click()
                    p.locator('dialog.voiceDraftAsk').wait_for(state='detached')
                def discard():
                    ask_dialog().locator('button[value=yes]').click();p.locator('dialog.voiceDraftAsk').wait_for(state='detached')
                def wait_held(items):
                    for _ in range(120):
                        if items:return items[0]
                        p.wait_for_timeout(25)
                    raise AssertionError('No held request')
                def voice_count():return len(api('data')['voices'])
                def voice_posts():return [b for k,b in actions if k=='voice']
                def modal_import():
                    nav('library');p.locator('#actions button[onclick="importVoice()"]').click();p.wait_for_selector('dialog[open] form[data-voice-draft]');return p.locator('dialog[open] form[data-voice-draft]')
                p.goto(url);ready();p.wait_for_selector('#turns textarea');flush()
                # Pristine navigation, default sample/profile, no native
                # prompt and no hidden autosave/file persistence.
                f=clone();assert not f.evaluate('e=>voiceDraftChanged(e)')
                f.locator('input[name=title]').click();flush();reload('pristine clone reload');p.wait_for_selector('.cloneForm')
                nav('speech');p.wait_for_selector('#turns textarea');assert not p.locator('dialog.voiceDraftAsk').count()
                # Prepare a second real workspace while there is no draft.
                original=p.evaluate('project.id');p.locator('#projectName').click();p.locator('dialog button[onclick="nameProject()"]').click();p.locator('#nameForm input').fill('Second fixture');p.locator('#nameForm button[type=submit]').click()
                p.wait_for_function('id=>project.id!==id',arg=original);second=p.evaluate('project.id');flush()
                p.locator('#projectName').click();p.locator('dialog .project button.grow').first.click();p.wait_for_function('id=>project.id===id',arg=original);flush()
                f=clone();fill(f,'keep')
                # A fixture preview is an explicit user button; real browser
                # audio/blob identity must remain intact when choosing Stay.
                p.route('**/api/clone-preview',lambda r:r.fulfill(status=200,content_type='audio/wav',body=recording))
                f.locator('#cloneTest').click();p.wait_for_function("!document.querySelector('#cloneAudio')?.hidden")
                p.wait_for_function("!document.querySelector('.cloneForm').dataset.submitting")
                expected=remember(f);words=f.locator('textarea[name=words]');words.focus();words.evaluate('e=>e.setSelectionRange(4,12)')
                assert f.evaluate('e=>voiceDraftChanged(e)')
                # Current Create Voice navigation is a genuine no-op.
                nav('design');same(f,expected);assert not p.locator('dialog.voiceDraftAsk').count()
                nav('speech');ask=ask_dialog()
                assert p.evaluate("document.activeElement.value==='cancel'")
                for width in (1366,390,320):
                    p.set_viewport_size({'width':width,'height':768 if width>500 else 844})
                    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
                    assert ask.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
                    assert ask.locator('button[value=cancel]').bounding_box()['height']>=43.5 and ask.locator('button[value=yes]').bounding_box()['height']>=43.5
                    shot('discard-dialog')
                stay(escape=True);same(f,expected)
                assert p.evaluate("document.activeElement===document.querySelector('.cloneForm textarea[name=words]')")
                assert words.evaluate('e=>[e.selectionStart,e.selectionEnd]')==[4,12]
                nav('speech');stay();same(f,expected);assert p.evaluate("page==='design'&&creation==='clone'")
                # Mode changes and model manager navigation preserve the
                # exact form and state on Stay, not just values copied back.
                p.locator('.createHeader button[onclick="createTab(\'design\')"]').click();stay();same(f,expected);assert p.evaluate("creation==='clone'")
                p.locator('#modelState').click();stay();same(f,expected);assert p.evaluate("page==='design'")
                p.locator('#projectName').click();p.locator('dialog .project button.grow').last.click();stay();same(f,expected);assert p.evaluate('project.id')==original
                # Creating/deleting the current workspace must ask BEFORE
                # mutating the workspace owner or the voice form.
                count=p.evaluate('projects.items.length')
                p.locator('#projectName').click();p.locator('dialog button[onclick="nameProject()"]').click()
                p.locator('#nameForm input').fill('Never created fixture');p.locator('#nameForm button[type=submit]').click();stay()
                assert p.locator('#nameForm input').input_value()=='Never created fixture' and p.evaluate('projects.items.length')==count
                same(f,expected);p.locator('#nameForm button[type=button]').click();p.locator('dialog[open] header button').click()
                p.locator('#projectName').click();p.locator('dialog .project:has(button.selected) button[onclick^="dropProject("]').click()
                p.locator('dialog.ask:not(.voiceDraftAsk) button[value=yes]').click();stay()
                assert p.evaluate('projects.items.length')==count and p.evaluate('project.id')==original
                same(f,expected);p.locator('dialog[open] header button').click()
                # Browser's true native protection cannot be custom styled.
                words.click();flush();reload('dirty inline clone Stay',True);same(f,expected)
                # The actual tab-close path (not just reload) is protected.
                prompts=[]
                def close_stay(d):prompts.append(d.type);d.dismiss()
                p.on('dialog',close_stay)
                try:
                    words.click();p.close(run_before_unload=True)
                    for _ in range(30):
                        if prompts:break
                        p.wait_for_timeout(30)
                    assert prompts==['beforeunload'] and not p.is_closed()
                finally:p.remove_listener('dialog',close_stay)
                same(f,expected)
                # Explicit discard is local only, no hidden save/preview/native
                # action, and existing object URLs are revoked on real exit.
                n=len(voice_posts());preview_url=p.evaluate('window.qaVoicePreview')
                nav('speech');discard();p.wait_for_selector('#turns textarea');assert not p.locator('.cloneForm').count()
                assert p.evaluate("async url=>{try{await fetch(url);return false}catch{return true}}",preview_url)
                assert len(voice_posts())==n
                f=clone();assert not fields(f)['name'] and not fields(f)['words'] and not fields(f)['files']
                # Revert to actual defaults -> no prompt (no meaningless
                # dirty flag or hidden state writes).
                f.locator('input[name=title]').fill('Temporary');f.locator('input[name=title]').fill('')
                assert not f.evaluate('e=>voiceDraftChanged(e)')
                flush();reload('reverted inline draft');p.wait_for_selector('.cloneForm')
                f=p.locator('.cloneForm');fill(f,'discard-mode')
                p.locator('.createHeader button[onclick="createTab(\'design\')"]').click();discard();assert p.evaluate("creation==='design'")
                f=clone();assert not fields(f)['words'] and not fields(f)['files']
                # Pending actual Save, refused by real SQLite. Do not silently
                # leave/discard before ACK, and do not permit changing a File
                # or manual input while its exact save is outstanding.
                fill(f,'save');expected=remember(f);before=voice_count();held=[]
                def hold(route):held.append(route)
                p.route('**/api/voice',hold)
                with sqlite3.connect(state/'guppy.db') as db:
                    db.execute("CREATE TRIGGER controlled_voice_refusal BEFORE INSERT ON media WHEN NEW.kind='voices' BEGIN SELECT RAISE(ABORT,'controlled voice refusal'); END")
                f.locator('button.primary').click();r=wait_held(held)
                assert f.evaluate('e=>e.voiceDraftSaving&&e.elements.wav.disabled&&e.elements.words.readOnly')
                nav('speech');assert p.evaluate("page==='design'") and not p.locator('dialog.voiceDraftAsk').count()
                p.locator('.createHeader button[onclick="createTab(\'design\')"]').click();assert p.evaluate("creation==='clone'")
                reload('pending actual voice save Stay',True);same(f,expected)
                r.continue_();p.unroute('**/api/voice',hold);p.wait_for_function("!document.querySelector('.cloneForm').voiceDraftSaving")
                assert f.locator('output').inner_text() and voice_count()==before
                same(f,expected);assert not f.locator('input[name=wav]').is_disabled()
                nav('speech');stay();same(f,expected)
                with sqlite3.connect(state/'guppy.db') as db:db.execute('DROP TRIGGER controlled_voice_refusal')
                # Real explicit retry, then hold the ACK. A second navigation
                # still blocks; ACK alone permits the normal Library route.
                held=[];p.route('**/api/voice',hold);f.locator('button.primary').click();r=wait_held(held)
                nav('history');assert p.evaluate("page==='design'") and not p.locator('dialog.voiceDraftAsk').count()
                response=r.fetch();assert response.ok;r.fulfill(response=response);p.unroute('**/api/voice',hold)
                p.wait_for_function("page==='library'");assert not p.locator('dialog.voiceDraftAsk').count()
                created=next(v for v in api('data')['voices'] if v['name']==expected['name'])
                assert created['text']==expected['words'] and voice_count()==before+1
                assert len(voice_posts())==n+2
                flush();reload('acknowledged voice save');p.wait_for_selector('.voiceTiles')
                # Modal close is explicit existing cancel, not an inline
                # route change. Browser reload still protects dirty modal.
                f=modal_import();fill(f,'modal',False);f.locator('textarea[name=words]').click();reload('dirty import modal Stay',True)
                assert fields(f)['words']=='Manual reference transcript modal '+lang
                p.keyboard.press('Escape');p.wait_for_function('!dlg.open');assert not p.locator('dialog.voiceDraftAsk').count()
                f=modal_import();assert not fields(f)['words'] and not fields(f)['files'];p.locator('dialog[open] header button').click()
                # Existing voice missing transcript modal, explicit cancel
                # unchanged, real unacknowledged edit protected on reload.
                def open_existing():
                    nav('library');p.locator(f'.vname[onclick*="{missing_id}"]').click();p.wait_for_selector('#missingTranscript')
                open_existing();field=p.locator('#missingTranscript');field.fill('Existing unsaved words '+lang);field.click()
                reload('existing voice dirty Stay',True);assert field.input_value()=='Existing unsaved words '+lang
                p.keyboard.press('Escape');p.wait_for_function('!dlg.open');assert not p.locator('dialog.voiceDraftAsk').count()
                open_existing();assert field.input_value()=='' and not media('voices',missing_id).get('text')
                text='Acknowledged existing reference '+lang;field.fill(text)
                held=[];p.route('**/api/manage',hold);p.locator('#editVoice button.primary').click();r=wait_held(held)
                assert field.is_disabled()
                p.keyboard.press('Escape');assert p.locator('dialog[open] #editVoice').count()==1
                p.locator('dialog[open] header button').click();assert p.locator('dialog[open] #editVoice').count()==1
                p.mouse.click(1,1);assert p.locator('dialog[open] #editVoice').count()==1
                reload('pending existing voice Save Stay',True);assert field.input_value()==text
                r.continue_();p.unroute('**/api/manage',hold);p.wait_for_function('!dlg.open')
                assert media('voices',missing_id)['text']==text;flush();reload('acknowledged existing voice edit')
                # Non-voice editor/ASR navigation unaffected. ASR manual
                # browser draft protection is a different scoped task.
                nav('speech');p.wait_for_selector('#turns textarea')
                p.locator('#turns textarea').first.fill('Independent TTS draft');flush()
                click_route(p,"asr");p.wait_for_selector('#asrText')
                raw=p.locator('#asrText').input_value();p.locator('#asrText').fill('Independent ASR manual draft')
                click_route(p,"tts");p.wait_for_selector('#turns textarea')
                assert p.locator('#turns textarea').first.input_value()=='Independent TTS draft' and not p.locator('dialog.voiceDraftAsk').count()
                click_route(p,"asr");p.wait_for_selector('#asrText');assert p.locator('#asrText').input_value()=='Independent ASR manual draft'
                assert not [k for k,_ in actions if k in ('model','enqueue','render')],actions
                assert not errors,errors
                print(f'PASS {lang} 1366/390/320: actual inline voice Stay/Discard routes/mode/model/workspace creation/deletion, exact file/blobs/preview/focus/selection, no-op/revert/pristine, browser native reload/close dirty/pending, real refused Save and ACK, modal explicit cancel, existing pending edit, independent TTS/ASR',flush=True)
                ctx.close()
            finally:app.terminate();app.wait(timeout=10)
        browser.close();assert not native,native
finally:server.shutdown();server.server_close()
