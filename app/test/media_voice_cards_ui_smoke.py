"""Actual Guppy History voice-card UX and exact late intent with local synthetic WAVs.
No native engine, user audio, network model load or synthesis. A real HTTP response
is held only to deterministically exercise latest-action/route ownership.
"""
import json, os, socket, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page,click_route
repo=Path(__file__).resolve().parents[2]
shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
def freeport():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]

def shot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))

with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ['ru-RU','en-US']:
        ru=loc.startswith('ru');print(loc,flush=True)
        with tempfile.TemporaryDirectory(prefix='guppy-history-voice-ui-') as d:
            root=Path(d)/'state';fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/media-voice-cards-state.mjs'),str(root)]));files=fixture['files'];port=freeport();url=f'http://127.0.0.1:{port}';offline=Path(d)/'offline.mjs';offline.write_text("const old=globalThis.fetch;globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return old(u,o);throw Error('offline fixture');};")
            env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(Path(d)/'no-engine')};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(220):
                    try:
                        if json.load(urlopen(url+'/api/install',timeout=1))['ready']:break
                    except OSError:pass
                    time.sleep(.04)
                else:raise RuntimeError('No local Guppy')
                ctx=browser.new_context(locale=loc,viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark',accept_downloads=True);p=ctx.new_page();p.set_default_timeout(12000);errors=[];posts=[];voice_reads=[]
                p.on('pageerror',lambda e:errors.append(str(e)))
                def request(req):
                    if req.method=='POST':posts.append((req.url.split('/api/')[-1],req.post_data_json))
                    if '/api/media-library/voice?' in req.url:voice_reads.append(req.url)
                p.on('request',request);p.goto(url);p.locator('#turns textarea').first.wait_for();tts='Свой текст TTS' if ru else 'Preserved TTS text';p.locator('#turns textarea').first.fill(tts);p.evaluate('storage.flush()')
                def row(name):
                    f=files[name];return p.locator(f'[data-media-key="{f["kind"]}/{f["id"]}"]')
                def action(name,kind='voice'):return row(name).locator(f'[data-media-action="{kind}"]')
                def filter(kind):
                    p.locator('#mediaFilter').select_option(kind);p.wait_for_function('!mediaFetch');p.locator('#mediaFiles .mediaFile').first.wait_for()
                def files_page():
                    click_page(p,'history');p.locator('.historyModes button').nth(1).click() if not p.locator('#mediaLibraryScroll').count() else None;p.wait_for_function('!mediaFetch');p.locator('#mediaFiles .mediaFile').first.wait_for()
                def card(id):
                    p.locator('#editVoice').wait_for();assert p.locator('.voiceIdentity code').inner_text()==id
                    assert p.evaluate("page==='history'&&historyMode==='files'")
                def close_voice():p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                def no_run():assert not [x for x in posts if x[0] in ('model','enqueue','render','clone-preview') or x[0].endswith('/start')],posts
                files_page();filter('voices');assert action('voice').is_enabled() and action('missingVoice').is_enabled() and action('missingVoice','play').is_disabled()
                # Actual direct card, exact shared ID with a different take owner, keyboard and focus return.
                action('voice').focus();action('voice').press('Enter');card(files['voice']['id']);assert p.locator('#editVoice input').first.input_value()=='Saved voice';assert len(voice_reads)==1
                shot(p,f'{loc}-direct-card-desktop.png');close_voice();p.wait_for_function('document.activeElement?.dataset.mediaAction==="voice"');assert p.locator('#mediaFilter').input_value()=='voices'
                # Missing physical WAV is not a missing metadata owner; card available, WAV still disabled.
                action('missingVoice').click();card(files['missingVoice']['id']);close_voice();assert row('missingVoice').locator('.mediaFileNotice').is_visible()
                # Exact fresh voice properties and acknowledged local edit update the same visible row without reloading/filter reset.
                action('voice').click();card(files['voice']['id']);p.locator('#editVoice input').first.fill('Renamed exact voice');p.locator('#editVoice button.primary').click();p.wait_for_function('!dlg.open');assert 'Renamed exact voice' in row('voice').inner_text() and p.locator('#mediaFilter').input_value()=='voices'
                for width in [1366,1024,390,320]:
                    p.set_viewport_size({'width':width,'height':844 if width<850 else 768});p.wait_for_timeout(80);assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert p.locator('#mediaLibraryScroll').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert action('voice').is_visible();
                    if width<620:assert action('voice').bounding_box()['height']>=44
                    shot(p,f'{loc}-{width}-references.png')
                    action('voice').click();card(files['voice']['id']);assert p.locator('dialog[open]').evaluate('e=>e.scrollWidth<=e.clientWidth+1');close_voice()
                p.set_viewport_size({'width':1366,'height':768});filter('takes')
                for name in ['take','legacy','stockTake','deletedTake']:assert action(name).count()==0,name
                assert action('take','take').count()==1 and action('oneTake').count()==1
                # Multi-reference take: identical display names remain distinguishable by exact IDs, no deleted/builtin option.
                for width in [1366,390,320]:
                    p.set_viewport_size({'width':width,'height':844 if width<850 else 768});action('mixedTake').click();menu=p.locator('.mediaVoiceChoices');menu.wait_for();opts=menu.locator('[data-media-voice]');assert opts.count()==2 and opts.nth(0).get_attribute('data-media-voice')==files['voiceOne']['id'] and opts.nth(1).get_attribute('data-media-voice')==files['voiceTwo']['id'];assert files['voiceOne']['id'] in opts.nth(0).inner_text() and files['voiceTwo']['id'] in opts.nth(1).inner_text()
                    assert p.locator('dialog[open]').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');shot(p,f'{loc}-{width}-mixed-menu.png');opts.nth(1).focus();opts.nth(1).press('Enter');card(files['voiceTwo']['id']);p.locator('#editVoice details summary').click();assert 'Second reference words' in p.locator('#editVoice').inner_text();close_voice();p.wait_for_function('document.activeElement?.dataset.mediaAction==="voice"')
                p.set_viewport_size({'width':1366,'height':768});filter('asr');assert action('sourceOnly').count()==0 and action('asr').count()==0
                # Existing exact WAV download remains byte-identical.
                filter('voices');with_file=files['voice']['file']
                with p.expect_download() as downloaded:action('voice','download').click()
                assert Path(downloaded.value.path()).read_bytes()==Path(with_file).read_bytes()
                # Real response is returned by server, then held in page fetch wrapper.
                p.evaluate('''() => {const real=window.fetch;window.holdVoice=null;window.heldVoice=null;window.fetch=async (u,o)=>{const r=await real(u,o);const url=String(u);if(window.holdVoice&&url.includes('/api/media-library/voice?')&&new URL(url,location.href).searchParams.get('voice')===window.holdVoice){window.holdVoice=null;await new Promise(ok=>window.heldVoice=ok);}return r;};window.releaseVoice=()=>{const f=window.heldVoice;window.heldVoice=null;f?.();};}''')
                def hold(name):p.evaluate('(id)=>window.holdVoice=id',files[name]['id']);action(name).click();p.wait_for_function('typeof window.heldVoice==="function"')
                def release():p.evaluate('window.releaseVoice()');p.wait_for_timeout(100)
                hold('voiceOne');action('voiceTwo').click();card(files['voiceTwo']['id']);close_voice();assert not row('voiceOne').locator('.mediaFileNotice').is_visible() and action('voiceOne').is_enabled();release();assert not p.locator('dialog[open]').count() and not row('voiceOne').locator('.mediaFileNotice').is_visible()
                hold('voiceOne');p.locator('#query').fill('Missing WAV');p.wait_for_function('!mediaFetch');release();assert not p.locator('dialog[open]').count();p.locator('#query').fill('');p.wait_for_function('!mediaFetch');row('voiceOne').wait_for()
                hold('voiceOne');p.locator('#queueBadge').click();p.locator('#jobsOverview').wait_for();release();assert p.locator('#jobsOverview').is_visible() and not p.locator('#editVoice').count();p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open')
                # Leaving during lookup must not open a voice over a newer dirty clone.
                hold('voiceOne');click_page(p,'design');p.locator('[onclick="createTab(\'clone\')"]').click();p.locator('.cloneForm [name=title]').fill('New manual draft');p.locator('.cloneForm [name=wav]').set_input_files(files['voice']['file']);release();assert p.evaluate("page==='design' && creation==='clone'") and p.locator('.cloneForm [name=title]').input_value()=='New manual draft' and not p.locator('#editVoice').count()
                click_page(p,'history');p.locator('dialog.voiceDraftAsk[open]').wait_for();p.locator('dialog.voiceDraftAsk button[value=cancel]').click();assert p.locator('.cloneForm [name=title]').input_value()=='New manual draft' and p.locator('.cloneForm [name=wav]').evaluate('e=>e.files.length')==1
                click_page(p,'history');p.locator('dialog.voiceDraftAsk[open] button[value=yes]').click();p.locator('#mediaFiles .mediaFile').first.wait_for();filter('takes')
                # Another actual client deletes only the referenced voice; stale card refuses, fresh take has no link.
                response=ctx.request.post(url+'/api/manage',data={'id':files['voiceOne']['id'],'remove':True,'confirmUsed':True});assert response.status==200,response.text()
                action('oneTake').click();action('oneTake').wait_for(state='detached');row('oneTake').locator('.mediaFileNotice').wait_for(state='visible');assert action('oneTake').count()==0 and not p.locator('#editVoice').count();p.locator('#mediaRefresh').click();p.wait_for_function('!mediaFetch');assert action('oneTake').count()==0
                action('mixedTake').click();card(files['voiceTwo']['id']);close_voice()
                # Deleted exact reference metadata after listing: no stale editor and no broken link or WAV action.
                filter('voices');response=ctx.request.post(url+'/api/manage',data={'id':files['voiceTwo']['id'],'remove':True,'confirmUsed':True});assert response.status==200,response.text();action('voiceTwo').click();action('voiceTwo').wait_for(state='detached');row('voiceTwo').locator('.mediaFileNotice').wait_for(state='visible');assert action('voiceTwo').count()==0 and action('voiceTwo','download').is_disabled() and action('voiceTwo','play').is_disabled() and not p.locator('#editVoice').count()
                p.locator('#mediaRefresh').click();p.wait_for_function('!mediaFetch');assert row('voiceTwo').count()==0
                # The existing editable voice card's own actual delete ACK is scoped to the voice owner, even when a take has the same UUID.
                action('voice').click();card(files['voice']['id']);p.locator('#removeVoice').click();p.locator('dialog.ask[open] button[value=yes]').click();p.wait_for_function('!dlg.open');assert action('voice').count()==0 and action('voice','download').is_disabled() and Path(files['take']['file']).is_file()
                filter('takes');assert action('take','take').is_enabled() and action('take','download').is_enabled() and action('take').count()==0
                action('take','take').click();p.locator('dialog[open] #yes').wait_for();p.locator('dialog[open] header button').click();p.wait_for_function('!dlg.open');assert p.evaluate("page==='history'")
                click_route(p,'tts');p.locator('#turns textarea').first.wait_for();assert p.locator('#turns textarea').first.input_value()==tts
                no_run();assert not errors,errors;print('PASS',loc,'exact voice cards, duplicate names, missing/deleted owner, unchanged playback/download, newer intent/search/dialog/route, dirty clone Stay/Discard, TTS intact, 1366/1024/390/320; no model operation',flush=True);ctx.close()
            finally:app.terminate();app.wait(timeout=10)
    browser.close()
