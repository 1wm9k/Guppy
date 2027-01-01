"""Actual Library Favorite receipt and History older exact voice GET, reciprocal delivery orders."""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru-RU','en-US'):
        for case in ('favorite-ack-first','lookup-first','different-field-order','same-field-true-first','same-field-false-first','same-field-refusal'):
            with tempfile.TemporaryDirectory(prefix='guppy-favorite-race-') as d:
                root=Path(d);data=root/'data';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-voice-cards-state.mjs'),str(data)]));voice=fixture['files']['voice'];take=fixture['files']['take'];key=voice['id'];assert key==take['id'];voice_sha=sha(voice['file']);take_sha=sha(take['file']);url=f'http://127.0.0.1:{port()}';offline=root/'offline.mjs';offline.write_text("const old=globalThis.fetch;globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return old(u,o);throw Error('offline fixture');};")
                initial=case=='same-field-false-first';desired=not initial
                if initial:
                    with sqlite3.connect(data/'guppy.db') as db:
                        meta=json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()[0]);meta['favorite']=True;db.execute("UPDATE media SET value=? WHERE kind='voices' AND id=?",(json.dumps(meta),key))
                app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env={**os.environ,'PORT':url.split(':')[-1],'STUDIO_DATA':str(data),'GUPPY_ENGINE_PORT':str(port()),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine')},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);ctx=None
                try:
                    for i in range(250):
                        try:
                            if json.load(urlopen(url+'/api/install',timeout=.4))['ready']:break
                        except OSError:pass
                        time.sleep(.025)
                    else:raise RuntimeError('No local Guppy')
                    ctx=browser.new_context(locale=loc,viewport=({'width':320,'height':844} if loc=='ru-RU' and case.startswith('same-field') else {'width':1366,'height':768}));p=ctx.new_page();p.set_default_timeout(12000);errors=[];held=[];acks=[];posts=[]
                    p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append((r.url.split('/api/')[-1],r.post_data_json)) if r.method=='POST' and r.url.startswith(url+'/api/') else None);p.on('response',lambda r:acks.append(r.status) if r.url.endswith('/api/manage') else None);p.route('**/api/manage',lambda r:held.append(r));p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function("typeof modelInfo!=='undefined'&&modelInfo")
                    def record():
                        with sqlite3.connect(data/'guppy.db') as db:return json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(key,)).fetchone()[0])
                    click_route(p,'library');star=p.locator(f'button.voiceStar[onclick*="{key}"]');star.wait_for();assert star.get_attribute('aria-pressed')==str(initial).lower() and bool(record().get('favorite'))==initial;p.evaluate('(id)=>window.favoriteOriginal=get(id)',key);star.click()
                    for i in range(200):
                        if held:break
                        p.wait_for_timeout(20)
                    assert len(held)==1 and held[0].request.post_data_json=={'id':key,'favorite':desired}
                    if case.startswith('same-field'):
                        # Commit before ACK for both toggle directions, or hold an actual SQLite refusal. A fresh History read may legitimately see the new field; remount must still respect the exact pending token.
                        refusal=case=='same-field-refusal'
                        if refusal:
                            with sqlite3.connect(data/'guppy.db') as db:db.execute("CREATE TRIGGER reject_favorite BEFORE INSERT ON media WHEN NEW.kind='voices' AND NEW.id='"+key+"' AND json_extract(NEW.value,'$.favorite')=1 BEGIN SELECT RAISE(ABORT,'QA favorite refusal'); END")
                            receipt=None;visible=initial
                        else:
                            receipt=held[0].fetch();assert receipt.status==200 and bool(record().get('favorite'))==desired;visible=desired
                        click_route(p,'history');p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('voices');p.wait_for_function('!mediaFetch');row=p.locator(f'[data-media-key="voices/{key}"]');row.locator('[data-media-action=voice]').click();p.locator('#editVoice').wait_for();assert p.locator('.voiceIdentity code').inner_text()==key and p.evaluate('(id)=>!!get(id).favorite',key)==visible;p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                        click_route(p,'library');star.wait_for();assert star.get_attribute('aria-pressed')==str(visible).lower() and star.is_disabled() and star.get_attribute('aria-busy')=='true';assert p.evaluate('(id)=>voiceManagementFieldPending(id,"favorite")',key)
                        other=fixture['files']['voiceTwo']['id'];assert p.locator(f'button.voiceStar[onclick*="{other}"]').is_enabled()
                        shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS');
                        if shots:Path(shots).mkdir(parents=True,exist_ok=True);star.scroll_into_view_if_needed();p.screenshot(path=str(Path(shots)/f'{loc}-{case}-remount-pending.png'))
                        # Browser-disabled action and direct stale event handler both deny an overlapping same-field request. No second POST can race the first ACK.
                        star.click(force=True);p.evaluate('(id)=>toggleVoiceStar(id,[...document.querySelectorAll("button.voiceStar")].find(b=>b.dataset.voiceStar===id))',key);p.wait_for_timeout(80);assert len(held)==1 and star.is_disabled()
                        if refusal:held[0].continue_()
                        else:held[0].fulfill(response=receipt)
                        p.wait_for_function('(id)=>!voiceManagementFieldPending(id,"favorite")',arg=key);star.wait_for();assert star.is_enabled() and star.get_attribute('aria-busy')=='false' and star.get_attribute('aria-pressed')==str(visible).lower() and acks==[400 if refusal else 200]
                        assert bool(record().get('favorite'))==visible
                        if refusal:
                            with sqlite3.connect(data/'guppy.db') as db:db.execute('DROP TRIGGER reject_favorite')
                        star.click()
                        for i in range(200):
                            if len(held)==2:break
                            p.wait_for_timeout(20)
                        assert len(held)==2 and held[1].request.post_data_json=={'id':key,'favorite':not visible};held[1].continue_();p.wait_for_function('(id)=>!voiceManagementFieldPending(id,"favorite")',arg=key);star.wait_for();assert star.is_enabled() and star.get_attribute('aria-pressed')==str(not visible).lower() and bool(record().get('favorite'))==(not visible) and p.evaluate('(id)=>!!get(id).favorite',key)==(not visible)
                        assert acks==[400 if refusal else 200,200] and len([x for x in posts if x[0]=='manage'])==2 and not [x for x in posts if x[0] in ('model','render','enqueue','clone-preview')] and not errors and sha(voice['file'])==voice_sha and sha(take['file'])==take_sha
                        print('PASS',loc,case,'real prior pending receipt survives History→Library remount, disabled and direct repeat blocked with no duplicate POST; exact successful/refused ACK releases token; later deliberate opposite/retry real HTTP200 exact SQLite/cache/star; unrelated owner enabled, WAVs exact',flush=True);continue
                    if case=='different-field-order':
                        earlier=held[0].fetch();assert earlier.status==200 and record()['favorite'] is True and earlier.json()['name']=='Saved voice'
                        click_route(p,'history');p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('voices');p.wait_for_function('!mediaFetch');row=p.locator(f'[data-media-key="voices/{key}"]');row.locator('[data-media-action=voice]').click();p.locator('#editVoice').wait_for();newname='Renamed after earlier favorite committed';p.locator('#editVoice input').first.fill(newname);p.locator('#editVoice button.primary').click()
                        for i in range(200):
                            if len(held)==2:break
                            p.wait_for_timeout(20)
                        assert len(held)==2 and held[1].request.post_data_json['name']==newname;held[1].continue_();p.wait_for_function('!dlg.open');assert record()['name']==newname and p.evaluate('(id)=>get(id).name',key)==newname
                        held[0].fulfill(response=earlier);p.wait_for_function('(id)=>mediaVoiceMutationRevision.get(id)===2',arg=key);assert p.evaluate('(id)=>get(id).name',key)==newname and record()['name']==newname and p.evaluate('(id)=>get(id).favorite===true',key);assert newname in row.inner_text() and acks==[200,200]
                        click_route(p,'library');star.wait_for();assert star.get_attribute('aria-pressed')=='true' and record()['favorite'] is True and newname in star.locator('xpath=ancestor::article').inner_text();assert sha(voice['file'])==voice_sha and sha(take['file'])==take_sha
                        assert len([x for x in posts if x[0]=='manage'])==2 and not [x for x in posts if x[0] in ('model','render','enqueue','clone-preview')] and not errors
                        print('PASS',loc,case,'older Favorite HTTP200 committed first and delivered after newer rename ACK; both exact fields in SQLite, cache, History label and Library star survive; no inference',flush=True);continue
                    click_route(p,'history');p.locator('.historyModes button').nth(1).click();p.locator('#mediaFilter').select_option('voices');p.wait_for_function('!mediaFetch');row=p.locator(f'[data-media-key="voices/{key}"]');button=row.locator('[data-media-action=voice]')
                    p.evaluate('''() => {const real=window.fetch;window.favoriteHeld=null;window.fetch=async(u,o)=>{const r=await real(u,o);if(String(u).includes('/api/media-library/voice?')&&!window.favoriteRead){window.favoriteRead=await r.clone().json();window.favoriteStatus=r.status;await new Promise(ok=>window.favoriteHeld=ok);}return r;};}''');button.click();p.wait_for_function('typeof window.favoriteHeld==="function"');assert p.evaluate('favoriteStatus')==200 and p.evaluate('!favoriteRead.voice.favorite')
                    def acknowledge():held[0].continue_();p.wait_for_function('(id)=>get(id)?.favorite===true',arg=key);assert acks==[200] and record()['favorite'] is True and p.evaluate('(id)=>mediaVoiceMutationRevision.get(id)>0',key)
                    if case=='favorite-ack-first':
                        acknowledge();assert p.evaluate('(id)=>get(id)===favoriteOriginal',key);p.evaluate('favoriteHeld()');p.wait_for_timeout(150);assert not p.locator('#editVoice').count() and p.evaluate('(id)=>get(id)?.favorite===true',key) and button.is_enabled() and not row.locator('.mediaFileNotice').is_visible()
                    else:
                        p.evaluate('favoriteHeld()');p.locator('#editVoice').wait_for();assert p.locator('.voiceIdentity code').inner_text()==key and p.evaluate('(id)=>get(id)!==favoriteOriginal',key);field=p.locator('#editVoice input').first;draft='Keep this new unsaved name';field.fill(draft);handle=field.element_handle();acknowledge();assert handle.evaluate('e=>e.isConnected') and field.input_value()==draft and p.locator('#editVoice button.primary').is_enabled() and not p.locator('#editVoice').get_attribute('data-voice-owner-deleted');p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                    click_route(p,'library');star.wait_for();assert star.get_attribute('aria-pressed')=='true' and record()['favorite'] is True;assert sha(voice['file'])==voice_sha and sha(take['file'])==take_sha
                    assert len([x for x in posts if x[0]=='manage'])==1 and not [x for x in posts if x[0] in ('model','render','enqueue','clone-preview')] and not errors,(posts,errors)
                    print('PASS',loc,case,'actual Favorite HTTP200 retained in SQLite, exact cache and Library star, no older GET rollback/newer draft loss; both WAVs unchanged, zero inference',flush=True)
                finally:
                    if ctx:ctx.close()
                    app.terminate();app.wait(timeout=10)
    browser.close()
