"""Actual same-tab confirmed voice delete/lookup receipt races, both ACK orders.
Only local synthetic PCM/SQLite and real Guppy HTTP; deterministic delivery
holds do not mock the server response. No native model/inference/user data.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]

def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru-RU','en-US'):
        for case in ('delete-first','lookup-first','save-after-delete-ack','other-menu-pending','other-editor-draft'):
            with tempfile.TemporaryDirectory(prefix='guppy-voice-mutation-race-') as d:
                root=Path(d);data=root/'data';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-voice-cards-state.mjs'),str(data)]));files=fixture['files'];target=files['voiceOne'] if case=='other-menu-pending' else files['voice'];other=files['voiceTwo'];key=target['id'];take=files['take'];take_sha=sha(take['file']);other_sha=sha(other['file'])
                if case!='other-menu-pending':assert key==take['id']
                if case=='save-after-delete-ack':
                    # Same physical typed owner, but legacy reference has no transcript yet.
                    with sqlite3.connect(data/'guppy.db') as db:
                        metadata=json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()[0]);metadata['text']='';db.execute("UPDATE media SET value=? WHERE kind='voices' AND id=?",(json.dumps(metadata),key))
                url=f'http://127.0.0.1:{port()}';offline=root/'offline.mjs';offline.write_text("const old=globalThis.fetch;globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return old(u,o);throw Error('offline fixture');};")
                app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env={**os.environ,'PORT':url.split(':')[-1],'STUDIO_DATA':str(data),'GUPPY_ENGINE_PORT':str(port()),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine')},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);ctx=None
                try:
                    for i in range(250):
                        try:
                            if json.load(urlopen(url+'/api/install',timeout=.4))['ready']:break
                        except OSError:pass
                        time.sleep(.025)
                    else:raise RuntimeError('No local Guppy')
                    ctx=browser.new_context(locale=loc,viewport=({'width':320,'height':844} if loc=='ru-RU' and case=='save-after-delete-ack' else {'width':1366,'height':768}));p=ctx.new_page();p.set_default_timeout(12000);errors=[];held=[];acks=[];posts=[]
                    p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and r.url.startswith(url+'/api/') else None);p.on('response',lambda r:acks.append(r.status) if r.url.endswith('/api/manage') else None)
                    p.route('**/api/manage',lambda r:held.append(r));p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function("typeof modelInfo!=='undefined'&&modelInfo")
                    def row(entry):return p.locator(f'[data-media-key="{entry["kind"]}/{entry["id"]}"]')
                    def button(entry):return row(entry).locator('[data-media-action=voice]')
                    def card(id):p.locator('#editVoice').wait_for();assert p.locator('.voiceIdentity code').inner_text()==id
                    def confirmed_deleted():
                        p.wait_for_function('(id)=>!voices.some(v=>v.id===id)',arg=key);assert acks==[200]
                        with sqlite3.connect(data/'guppy.db') as db:
                            assert not db.execute("SELECT 1 FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()
                            assert db.execute("SELECT 1 FROM media WHERE kind='takes' AND id=?",(take['id'],)).fetchone()
                            assert db.execute("SELECT 1 FROM media WHERE kind='voices' AND id=?",(other['id'],)).fetchone()
                        assert not Path(target['file']).exists() and sha(take['file'])==take_sha and sha(other['file'])==other_sha
                        try:urlopen(url+f'/api/media-library/voice?kind=voices&id={key}&voice={key}');raise AssertionError('deleted exact owner still accessible')
                        except HTTPError as e:assert e.code==404
                    click_route(p,'history');p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('voices');p.wait_for_function('!mediaFetch');button(target).click();card(key)
                    p.locator('#removeVoice').click();p.locator('dialog.ask[open] button[value=yes]').click()
                    for i in range(200):
                        if held:break
                        p.wait_for_timeout(20)
                    assert len(held)==1 and held[0].request.post_data_json['id']==key and held[0].request.post_data_json['remove'] is True
                    p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                    # Snapshot real status200 before actual confirmed deletion, hold only delivery to this UI.
                    p.evaluate('''() => {const real=window.fetch;window.raceVoice=null;window.raceRelease=null;window.fetch=async(u,o)=>{const r=await real(u,o);const s=String(u);if(window.raceVoice&&s.includes('/api/media-library/voice?')&&new URL(s,location.href).searchParams.get('voice')===window.raceVoice){window.raceVoice=null;window.raceStatus=r.status;await new Promise(ok=>window.raceRelease=ok);}return r;};window.releaseRace=()=>{const f=window.raceRelease;window.raceRelease=null;f?.();};}''')
                    def hold_read(id,trigger):p.evaluate('(id)=>window.raceVoice=id',id);trigger.click();p.wait_for_function('typeof window.raceRelease==="function"');assert p.evaluate('raceStatus')==200
                    def release_read():p.evaluate('releaseRace()');p.wait_for_timeout(100)
                    if case=='delete-first':
                        hold_read(key,button(target));held[0].continue_();confirmed_deleted();button(target).wait_for(state='detached');assert row(target).locator('[data-media-action=play]').is_disabled();release_read();assert not p.locator('#editVoice').count() and not p.evaluate('(id)=>voices.some(v=>v.id===id)',key)
                    elif case=='save-after-delete-ack':
                        hold_read(key,button(target));release_read();card(key);draft='New name while confirmed delete pending';words='Точная новая расшифровка' if loc=='ru-RU' else 'Exact new transcript';field=p.locator('#editVoice input').first;field.fill(draft);transcript=p.locator('#missingTranscript');transcript.fill(words);old_handle=field.element_handle();text_handle=transcript.element_handle();p.locator('#editVoice button.primary').click()
                        for i in range(200):
                            if len(held)==2:break
                            p.wait_for_timeout(20)
                        assert len(held)==2 and held[1].request.post_data_json['id']==key and held[1].request.post_data_json['name']==draft and held[1].request.post_data_json['text']==words
                        saved=held[1].fetch();assert saved.status==200
                        with sqlite3.connect(data/'guppy.db') as db:
                            metadata=json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()[0]);assert metadata['name']==draft and metadata['text']==words
                        held[0].continue_();confirmed_deleted();assert p.locator('#editVoice').get_attribute('data-voice-owner-deleted')=='1' and field.input_value()==draft and transcript.input_value()==words
                        held[1].fulfill(response=saved);p.wait_for_function('document.querySelector("#editVoice")?.voiceDraftSaving!==true');assert p.locator('#editVoice').is_visible() and old_handle.evaluate('e=>e.isConnected') and text_handle.evaluate('e=>e.isConnected') and field.input_value()==draft and transcript.input_value()==words and field.is_enabled() and transcript.is_enabled() and acks==[200,200]
                        assert not p.evaluate('(id)=>voices.some(v=>v.id===id)',key) and p.locator('#editVoice button.primary').is_disabled() and p.locator('#removeVoice').is_disabled() and p.locator('#editVoice [data-voice-owner-deleted]').is_visible() and p.locator('dialog[open]').evaluate('e=>e.scrollWidth<=e.clientWidth+1') and p.evaluate('voiceDraftChanged(document.querySelector("#editVoice"))')
                        shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS');
                        if shots:Path(shots).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(shots)/f'{loc}-deleted-save-ack-draft.png'))
                        p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                    elif case=='lookup-first':
                        hold_read(key,button(target));receipt=held[0].fetch();assert receipt.status==200;assert not Path(target['file']).exists();release_read();card(key)
                        draft='Новый ещё не сохранённый текст' if loc=='ru-RU' else 'New unsaved voice name';field=p.locator('#editVoice input').first;field.fill(draft);old_handle=field.element_handle();held[0].fulfill(response=receipt);confirmed_deleted();assert p.locator('#editVoice').is_visible() and old_handle.evaluate('e=>e.isConnected') and field.input_value()==draft
                        assert p.locator('#editVoice').get_attribute('data-voice-owner-deleted')=='1';assert p.locator('#editVoice [data-voice-owner-deleted]').is_visible() and p.locator('#editVoice button.primary').is_disabled() and p.locator('#removeVoice').is_disabled() and not p.locator('dialog[open] .wave').count();field.press('Enter');p.wait_for_timeout(80);assert len(held)==1 and field.input_value()==draft
                        p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                    elif case=='other-menu-pending':
                        p.locator('#mediaFilter').select_option('takes');p.wait_for_function('!mediaFetch');button(files['mixedTake']).click();menu=p.locator('.mediaVoiceChoices');menu.wait_for();assert menu.locator('[data-media-voice]').count()==2
                        hold_read(other['id'],menu.locator(f'[data-media-voice="{other["id"]}"]'));held[0].continue_();confirmed_deleted();assert menu.is_visible() and menu.locator(f'[data-media-voice="{key}"]').count()==0 and menu.locator(f'[data-media-voice="{other["id"]}"]').count()==1;release_read();card(other['id']);assert not p.locator('#editVoice').get_attribute('data-voice-owner-deleted') and p.locator('#editVoice button.primary').is_enabled()
                    else:
                        hold_read(other['id'],button(other));release_read();card(other['id']);draft='Unrelated unsaved draft';field=p.locator('#editVoice input').first;field.fill(draft);handle=field.element_handle();held[0].continue_();confirmed_deleted();assert handle.evaluate('e=>e.isConnected') and field.input_value()==draft and p.locator('#editVoice button.primary').is_enabled() and not p.locator('#editVoice').get_attribute('data-voice-owner-deleted');assert p.locator('.voiceIdentity code').inner_text()==other['id']
                    assert p.evaluate('(id)=>voices.filter(v=>v.id===id).length===1',other['id']);assert not [x for x in posts if x[0] in ('model','render','enqueue','clone-preview')];assert len([x for x in posts if x[0]=='manage'])==(2 if case=='save-after-delete-ack' else 1) and not errors,(posts,errors)
                    print('PASS',loc,case,'actual Delete HTTP200, exact voice absent DB/WAV/cache/GET404, same-ID take + unrelated owner intact, no stale editor resurrection or lost draft, no inference',flush=True)
                finally:
                    if ctx:ctx.close()
                    app.terminate();app.wait(timeout=10)
    browser.close()
