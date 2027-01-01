"""Registered >25 MiB PCM fallback, plus a real retry of small PCM.
Real browser audio, local controlled fixtures; no weights or native inference.
"""
import hashlib,json,os,socket,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def hashfile(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for chunk in iter(lambda:f.read(256*1024),b''):h.update(chunk)
    return h.hexdigest()
def api(base,name):return json.load(urlopen(base+'/api/'+name,timeout=5))
def shot(page,name):
    shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
def choose(page,kind,result):
    recent=page.locator('#toolRecent' if kind=='vad' else '#diarRecent')
    if not recent.evaluate('e=>e.open'):recent.locator('summary').click()
    recent.locator(f'button[onclick*="{result}"]').click()
    page.wait_for_function('id=>toolWaveStates.get(document.querySelector(".markedToolAudio"))?.timeline?.id===id',arg=result)
with tempfile.TemporaryDirectory(prefix='guppy-wave-large-fallback-') as tmp,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for loc in ('ru','en'):
        root=Path(tmp)/loc
        small=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/marked-wave-state.mjs'),str(root)],text=True).splitlines()[-1])
        large=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/marked-wave-large-state.mjs'),str(root),json.dumps(small)],text=True).splitlines()[-1])
        p=port();base=f'http://127.0.0.1:{p}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(p),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine'),'GUPPY_ENGINE_PORT':str(port())},stdout=subprocess.DEVNULL)
        context=browser.new_context(locale='ru-RU' if loc=='ru' else 'en-US',viewport={'width':1366,'height':768},color_scheme='light' if loc=='ru' else 'dark',accept_downloads=True);page=context.new_page();page.set_default_timeout(12000)
        try:
            for _ in range(250):
                try:
                    if api(base,'install')['ready']:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError('server unavailable')
            requests=[];errors=[];writes=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:requests.append((r.resource_type,r.url)) if '/tool-inputs/' in r.url else None);page.on('request',lambda r:writes.append(r.url) if r.method=='POST' and (r.url.endswith('/api/model') or r.url.endswith('/start')) else None)
            page.goto(base);page.locator('#turns textarea').first.wait_for()
            for kind in ('vad','diar'):
                prefix='tool' if kind=='vad' else 'diar';route='tools' if kind=='vad' else 'tools/diarization';owner=large[kind];file=root/'tool-inputs'/(owner['owner']+'.wav');url=base+'/tool-inputs/'+owner['owner']+'.wav';small_url=base+'/tool-inputs/'+small[kind]['owner']+'.wav'
                click_route(page,kind);page.locator('.markedToolPlayer').scroll_into_view_if_needed();page.wait_for_function('()=>{const s=toolWaveStates.get(document.querySelector(".markedToolAudio"));return s?.tooLarge&&s.audio.duration===36&&!document.querySelector(".markedPlay").disabled}')
                status=page.locator('.toolWaveStatus');assert '25 '+('МиБ' if loc=='ru' else 'MiB') in status.inner_text() and ('всю запись' if loc=='ru' else 'full recording') in status.inner_text();assert not page.locator('.markedRetry').is_visible() and not page.locator('.toolWaveGraph').is_visible()
                assert page.locator('.markedIntervals button').count()==1 and page.locator('.markedIntervals button').is_disabled() and ('Отрывок недоступен' if loc=='ru' else 'Excerpt unavailable') in page.locator('.markedIntervals button').get_attribute('aria-label')
                if kind=='diar':assert not ('отрывки звучат' if loc=='ru' else 'excerpts play') in page.locator('#diarResult').inner_text()
                assert not [r for r in requests if r==('fetch',url)],requests
                assert page.evaluate('document.querySelector(".markedToolAudio").paused');initial=api(base,route)['result']
                slider=page.locator('.markedSeek');slider.focus();slider.press('Home');slider.press('ArrowRight');page.wait_for_function('document.querySelector(".markedToolAudio").currentTime>0');box=slider.bounding_box();slider.click(position={'x':box['width']/2,'y':box['height']/2});page.wait_for_function('Math.abs(document.querySelector(".markedToolAudio").currentTime-18)<.2');assert page.evaluate('document.querySelector(".markedToolAudio").paused')
                page.locator('.markedPlay').click();page.wait_for_function('!document.querySelector(".markedToolAudio").paused');page.locator('.markedPlay').click();page.wait_for_function('document.querySelector(".markedToolAudio").paused')
                with page.expect_download() as downloading:page.locator(f'#{prefix}Result .markedExport').click()
                field='segments' if kind=='vad' else 'speaker_turns';assert json.loads(Path(downloading.value.path()).read_text())[field]==initial[field] and api(base,route)['result']==initial and hashfile(file)==owner['sha']
                for width in (1366,390,320):
                    page.set_viewport_size({'width':width,'height':844 if width<851 else 768});page.locator('.asrStudio').evaluate('e=>e.scrollTop=0');assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1&&document.querySelector(".asrStudio").scrollWidth<=document.querySelector(".asrStudio").clientWidth+1');assert not page.locator('.markedRetry').is_visible() and page.locator('.markedPlay').is_enabled();shot(page,f'{loc}-{kind}-large-{width}.png')
                page.set_viewport_size({'width':1366,'height':768})
                # Refuse only the first small waveform fetch, not Chromium's
                # independent native audio GET. Real retry serves stored PCM.
                failures=[]
                def transient(r):
                    if r.request.resource_type=='fetch' and not failures:
                        failures.append(r.request.url);r.fulfill(status=503,content_type='application/json',body='{}')
                    else:r.continue_()
                page.route(small_url,transient);choose(page,kind,small[kind]['completed']);page.locator('.markedToolPlayer').scroll_into_view_if_needed();page.locator('.markedRetry').wait_for();assert len(failures)==1 and '25 '+('МиБ' if loc=='ru' else 'MiB') not in status.inner_text()
                page.locator('.markedRetry').click();page.locator('.toolWaveGraph:not([hidden])').wait_for();page.wait_for_function('!document.querySelector(".markedIntervals button").disabled');assert not page.locator('.markedRetry').is_visible() and page.evaluate('document.querySelector(".markedToolAudio").paused');page.locator('.markedIntervals button').first.click();page.wait_for_function('!!toolWaveStates.get(document.querySelector(".markedToolAudio")).clip');page.wait_for_function('!toolWaveStates.get(document.querySelector(".markedToolAudio")).clip');page.unroute(small_url)
                # The actual selected long file is missing on a fresh reselect.
                # Native playback must fail closed even without waveform fetch.
                detached=file.with_suffix('.detached');file.rename(detached)
                try:
                    choose(page,kind,owner['result']);page.locator(f'#{prefix}SourceStatus').wait_for();assert not page.locator('.markedToolPlayer').is_visible() and not page.locator('.markedRetry').is_visible()
                finally:detached.rename(file)
                assert hashfile(file)==owner['sha'] and not writes and not errors,(writes,errors)
                print(f'PASS {loc} {kind}: registered >25MiB reason/no futile fetch or retry, exact full play/seek/JSON, 1366/390/320, transient small retry/clip, missing large source fail-closed, exact WAV',flush=True)
        finally:
            context.close();app.terminate();app.wait(timeout=10)
    browser.close()
