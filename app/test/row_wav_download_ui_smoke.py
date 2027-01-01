"""Actual Guppy Chromium and protected registered WAV downloads, no inference.
A controlled localhost speech response exercises the unchanged retry and queue
stop paths separately from the direct download. Every fixture is technical PCM.
"""
import hashlib,io,json,math,os,queue,socket,sqlite3,struct,subprocess,tempfile,threading,time,uuid,wave
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
waiting=queue.Queue();native_requests=[]
buf=io.BytesIO()
with wave.open(buf,'wb') as w:w.setparams((1,2,24000,0,'NONE','not compressed'));w.writeframes(b''.join(struct.pack('<h',400 if i%2 else -400) for i in range(24000)))
controlled_wav=buf.getvalue()
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send(self,status,mime,data):
        self.send_response(status);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):self.send(200,'application/json',b'{"data":[{"id":"drama3","loaded":true}]}')
    def do_POST(self):
        if self.path!='/v1/audio/speech':return self.send(404,'application/json',b'{}')
        native_requests.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))));gate=threading.Event();waiting.put(gate)
        if not gate.wait(30):return self.send(500,'application/json',b'{"error":"fixture timeout"}')
        self.send(200,'audio/wav',controlled_wav)
backend=ThreadingHTTPServer(('127.0.0.1',0),Fixture);threading.Thread(target=backend.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix='guppy-row-wav-') as raw,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        for lang in ('ru','en'):
            ru=lang=='ru';root=Path(raw)/lang;fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/row-wav-state.mjs'),str(root)]));ids=fixture['ids']
            with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            url=f'http://127.0.0.1:{port}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':f'http://127.0.0.1:{backend.server_port}','DRAMA_BIN':''},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            try:
                for _ in range(250):
                    try:
                        if json.load(urlopen(url+'/api/install',timeout=.3))['ready']:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError('Guppy unavailable')
                ctx=browser.new_context(locale='ru-RU' if ru else 'en-US',color_scheme='light' if ru else 'dark',viewport={'width':1366,'height':768},accept_downloads=True);p=ctx.new_page();p.set_default_timeout(12000);errors=[];posts=[];gets=[];downloads=[]
                p.on('pageerror',lambda e:errors.append(str(e)));p.on('download',lambda d:downloads.append(d));p.on('request',lambda r:posts.append((r.url,r.post_data_json)) if r.method=='POST' and r.url.endswith(('/api/model','/api/enqueue','/api/render','/api/clone-preview','/api/manage','/api/voice','/api/export','/api/stop')) else gets.append(r.url) if r.method=='GET' and r.resource_type=='fetch' and '/takes/' in r.url else None)
                # Passive CDP initiator evidence distinguishes real owner GETs
                # from lazy waveform peaks fetching the same URL on scroll.
                owned_gets=[];cdp=ctx.new_cdp_session(p);cdp.send('Network.enable')
                def owned_request(event):
                    request=event.get('request',{});stack=event.get('initiator',{}).get('stack')
                    while stack:
                        if request.get('method')=='GET' and any(f.get('functionName')=='downloadLineWav' for f in stack.get('callFrames',[])):
                            owned_gets.append(request['url']);return
                        stack=stack.get('parent')
                cdp.on('Network.requestWillBeSent',owned_request)
                # Scoped test journal captures actual handler fetch *initiation*
                # before a deliberate delay. All requests still use native
                # fetch and the protected Guppy server; nothing is fabricated.
                init="""(() => {const real=window.fetch,qa=window.rowWavQA={direct:[],holdMissingPeak:PATH};window.fetch=function(input,options){
                    const href=new URL(typeof input==='string'?input:input.url||String(input),location.href),stack=new Error().stack||'';
                    const direct=stack.includes('downloadLineWav')||(href.pathname.startsWith('/takes/')&&options?.cache==='no-store');
                    if(direct){qa.direct.push({url:href.href,cache:options?.cache});if(qa.holdDirect===href.pathname){qa.holdDirect=null;return new Promise((resolve,reject)=>{qa.releaseDirect=()=>real.call(window,input,options).then(resolve,reject);});}}
                    if(!direct&&href.pathname===qa.holdMissingPeak&&stack.includes('peaks')){qa.holdMissingPeak=null;return new Promise((resolve,reject)=>{qa.releasePeak=()=>real.call(window,input,options).then(resolve,reject);});}
                    return real.call(window,input,options);
                };})()""".replace('PATH',json.dumps('/takes/'+fixture['missing']+'.wav'))
                p.add_init_script(init)
                def direct_requests():return p.evaluate('window.rowWavQA.direct.slice()')
                def expected_get(id):return {'url':url+'/takes/'+id+'.wav','cache':'no-store'}
                p.goto(url);p.wait_for_selector('#turns textarea');p.wait_for_function('modelInfo?.external && modelInfo.ready && takes.length===6');assert p.locator('#editSwitch').get_attribute('aria-pressed')=='true'
                def lines():return p.evaluate('JSON.parse(JSON.stringify(lines))')
                def row(i):return p.locator('#turns .turn').nth(i)
                def button(i):return row(i).locator('.clip .lineDownload')
                def choose(i,n):
                    row(i).locator('.versions').click();p.locator(f'dialog .version button[onclick="pickVersion({i},{n})"]').click();p.locator('dialog[open]').wait_for(state='detached');assert row(i).locator('.clip .wave').get_attribute('data-take')==lines()[i]['recordings'][n]
                def loaded(i):
                    row(i).locator('.clip').scroll_into_view_if_needed();row(i).locator('.clip audio').evaluate('e=>{e.preload="metadata";if(e.readyState<1)e.load();}');p.wait_for_function(f'document.querySelectorAll("#turns .turn")[{i}].querySelector(".clip audio")?.readyState>=1');p.wait_for_timeout(100)
                def digest(id):return fixture['files'][id]['sha']
                def direct(i,id,n,keyboard=False):
                    loaded(i);before=lines();prior_active=p.evaluate('active');prior_selected=p.evaluate('selectedLines.size');prior_posts=len(posts);prior_native=len(native_requests);prior_gets=len(owned_gets);prior_direct=len(direct_requests())
                    assert button(i).is_enabled() and button(i).get_attribute('aria-label') and button(i).get_attribute('aria-label')==button(i).get_attribute('title')
                    with p.expect_download() as downloaded:
                        if keyboard:button(i).focus();p.keyboard.press('Enter')
                        else:button(i).click()
                    item=downloaded.value;assert item.suggested_filename==f'Guppy-line-{i+1}-take-{n}-{id[:8]}.wav';assert hashlib.sha256(Path(item.path()).read_bytes()).hexdigest()==digest(id)
                    p.wait_for_function('!document.querySelector(".lineDownload[aria-busy=true]")');assert lines()==before and p.evaluate('active')==prior_active and p.evaluate('selectedLines.size')==prior_selected
                    assert not p.locator('dialog[open]').count() and len(posts)==prior_posts and len(native_requests)==prior_native;assert owned_gets[prior_gets:]==[url+'/takes/'+id+'.wav'],owned_gets[prior_gets:];assert direct_requests()[prior_direct:]==[expected_get(id)]
                    if keyboard:assert button(i).evaluate('e=>document.activeElement===e')
                # Direct download ignores configurable export preferences and
                # leaves the chosen take, pin, active line and selection alone.
                p.evaluate("prefs.format='mp3';prefs.speed=1.25;prefs.normalize=true")
                p.locator('#turns textarea').nth(1).focus();row(1).locator('.pickLine').check();direct(0,fixture['latest'],2);assert p.locator('#turns .turn').nth(1).locator('.pickLine').is_checked()
                choose(0,0);assert ('устаревший' if ru else 'outdated') in button(0).get_attribute('aria-label');assert row(0).locator('.stale').is_visible();direct(0,fixture['old'],1,keyboard=True);assert p.evaluate('prefs.format==="mp3"&&prefs.speed===1.25&&prefs.normalize')
                assert row(1).locator('.pinTake').get_attribute('aria-pressed')=='true';direct(1,fixture['pinned'],1);assert row(1).locator('.pinTake').get_attribute('aria-pressed')=='true'
                row(1).locator('.pinTake').click();row(1).locator('.pinTake').click();assert button(1).count()==1 and row(1).locator('.pinTake').get_attribute('aria-pressed')=='true'
                # A pending click is bound to the exact old saved WAV even if
                # another take is selected while the real GET is in flight.
                loaded(0);prior_direct=len(direct_requests());prior_gets=len(gets)
                p.evaluate('(id)=>window.rowWavQA.holdDirect="/takes/"+id+".wav"',fixture['old']);button(0).click();p.wait_for_function('typeof window.rowWavQA.releaseDirect==="function"');assert direct_requests()[prior_direct:]==[expected_get(fixture['old'])];choose(0,1)
                with p.expect_download() as earlier:
                    with p.expect_request(lambda r:r.resource_type=='fetch' and r.url==url+'/takes/'+fixture['old']+'.wav'):
                        p.evaluate('window.rowWavQA.releaseDirect()')
                assert hashlib.sha256(Path(earlier.value.path()).read_bytes()).hexdigest()==digest(fixture['old']);assert earlier.value.suggested_filename.endswith(fixture['old'][:8]+'.wav');assert lines()[0]['chosen']==fixture['latest'];assert direct_requests()[prior_direct:]==[expected_get(fixture['old'])] and url+'/takes/'+fixture['old']+'.wav' in gets[prior_gets:]
                # A real file vanishes after valid playback metadata is loaded.
                # Exactly that captured ID fails; it must never download latest.
                choose(0,0);loaded(0);file=Path(fixture['files'][fixture['old']]['file']);kept=file.with_suffix('.keep');file.rename(kept);n=len(downloads);before=len(owned_gets);before_direct=len(direct_requests());button(0).click();row(0).locator('.lineDownloadNotice').wait_for(state='visible');assert button(0).is_disabled();p.wait_for_timeout(150);assert len(downloads)==n and owned_gets[before:]==[url+'/takes/'+fixture['old']+'.wav'] and direct_requests()[before_direct:]==[expected_get(fixture['old'])] and lines()[0]['chosen']==fixture['old'];kept.rename(file)
                choose(0,1);choose(0,0);direct(0,fixture['old'],1)
                # A registered-but-missing selected recording is disabled on
                # real media failure; an unrendered row has no download action.
                row(2).locator('.clip').scroll_into_view_if_needed();row(2).locator('.clip audio').evaluate('e=>{e.preload="metadata";e.load()}');row(2).locator('.lineDownloadNotice').wait_for(state='visible');assert button(2).is_disabled() and not button(3).count();p.wait_for_function('typeof window.rowWavQA.releasePeak==="function"');n=len(downloads);before=len(owned_gets);before_direct=len(direct_requests());before_all=len(gets);before_posts=len(posts)
                # Reproduce the formerly flaky timing on every run: the real
                # lazy peaks GET is released during a forced *disabled* click.
                # That request must occur; the click itself must initiate no
                # owner download, no other write, and no browser download.
                with p.expect_request(lambda r:r.resource_type=='fetch' and r.url==url+'/takes/'+fixture['missing']+'.wav'):
                    button(2).evaluate('e=>{window.rowWavQA.releasePeak();e.click()}')
                p.wait_for_timeout(100);assert url+'/takes/'+fixture['missing']+'.wav' in gets[before_all:];assert len(downloads)==n and len(owned_gets)==before and len(direct_requests())==before_direct and len(posts)==before_posts and lines()[2]['chosen']==fixture['missing']
                choose(2,1);direct(2,fixture['fallback'],2)
                # Whole-dialogue export still opens its original options, then
                # explicitly sends the selected parts, never via row download.
                before=len(posts);p.locator('#mixExport').click();p.locator('#downloadExport').wait_for();assert p.locator('#format').input_value()=='mp3' and p.locator('#normalize').is_checked() and p.locator('#splitFiles').is_visible();assert len(posts)==before;p.keyboard.press('Escape');assert not p.locator('dialog[open]').count()
                p.locator('#mixExport').click();p.locator('#format').select_option('wav');p.locator('#normalize').uncheck();p.locator('#speed').evaluate('e=>{e.value="1";e.dispatchEvent(new Event("input",{bubbles:true}))}')
                with p.expect_download(timeout=20000) as whole:p.locator('#downloadExport').click()
                assert whole.value.suggested_filename=='Guppy-dialogue.wav' and Path(whole.value.path()).read_bytes()[:4]==b'RIFF';assert posts[-1][0].endswith('/api/export') and [x['id'] for x in posts[-1][1]['parts']]==[fixture['old'],fixture['pinned'],fixture['fallback']];p.keyboard.press('Escape')
                # Original explicit retry and now-Stop queue: pinned choice
                # remains exact and the cancelled current take is not saved.
                p.locator('#clearPick').click();p.locator('#controls').click() if not p.locator('#takeCount').is_visible() else None;p.locator('#takeCount').select_option('2');before=lines()[1].copy();row(1).locator('button[onclick^="generate("]').click();gate=waiting.get(timeout=10);p.locator('#go[data-action=stop]').wait_for();direct(1,fixture['pinned'],1);p.locator('#go').click();gate.set();p.wait_for_function('!busy');after=lines()[1];assert after['chosen']==fixture['pinned'] and after['pinned'] and len(after['recordings'])==len(before['recordings'])
                click_page(p,"history")
                with p.expect_request(lambda r:r.method=='POST' and r.url.endswith('/api/enqueue')) as requested:
                    p.locator(f'#historyCards button[onclick="again(\'{fixture["pinned"]}\')"]').click()
                gate=waiting.get(timeout=10);assert requested.value.post_data_json['retry']==fixture['pinned'],requested.value.post_data_json;gate.set();p.wait_for_function('!busy');click_page(p,"speech");assert lines()[1]['chosen']==fixture['pinned'] and lines()[1]['pinned'];assert button(1).count()==1
                # On all widths the button stays associated with the selected
                # waveform, visible and touch-sized, no overflow or hidden play.
                for width in (1366,390,320):
                    p.set_viewport_size({'width':width,'height':844 if width<600 else 768});p.wait_for_timeout(100);loaded(0)
                    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert row(0).locator('.clip').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert row(0).locator('.clip .wave').evaluate('e=>e.scrollWidth<=e.clientWidth+1');assert button(0).evaluate('e=>{const b=e.getBoundingClientRect(),w=e.closest(".wave").getBoundingClientRect(),c=e.parentElement.querySelector("canvas").getBoundingClientRect();return b.left>=c.right-1&&b.right<=w.right+1&&c.width>=36}');
                    if width<851:assert button(0).bounding_box()['height']>=44 and button(0).bounding_box()['width']>=44 and row(0).locator('.clip canvas').bounding_box()['width']>=85
                    if shots:p.screenshot(path=str(Path(shots)/f'row-wav-{lang}-{width}.png'))
                    direct(0,fixture['old'],1)
                # Physical original owners unchanged. No direct download wrote
                # workspace/take metadata; only explicit retry added new takes.
                p.evaluate('storage.flush()');p.reload();p.wait_for_selector('#turns textarea');p.wait_for_function('modelInfo?.external && modelInfo.ready');assert lines()[0]['chosen']==fixture['old'] and lines()[1]['chosen']==fixture['pinned'];assert row(1).locator('.pinTake').get_attribute('aria-pressed')=='true'
                for id,info in fixture['files'].items():
                    if not info['missing']:assert hashlib.sha256(Path(info['file']).read_bytes()).hexdigest()==info['sha']
                # Corrupt historical selection with an orphan file: a file
                # alone has no registered owner and cannot become a row action.
                orphan=str(uuid.uuid4());(root/'takes'/f'{orphan}.wav').write_bytes(Path(fixture['files'][fixture['old']]['file']).read_bytes())
                with sqlite3.connect(root/'guppy.db') as db:
                    assert db.execute("SELECT count(*) FROM media WHERE kind='takes'").fetchone()[0]>=6
                    value=json.loads(db.execute("SELECT value FROM lines WHERE workspace=? AND pos=3",(fixture['workspace'],)).fetchone()[0]);value.update(chosen=orphan,recordings=[orphan]);db.execute("UPDATE lines SET value=? WHERE workspace=? AND pos=3",(json.dumps(value),fixture['workspace']))
                p.reload();p.wait_for_selector('#turns textarea');row(3).locator('.lineDownloadNotice').wait_for(state='visible');assert not button(3).count();response=p.request.get(url+'/takes/'+orphan+'.wav');assert response.status==404
                assert not errors,errors;ctx.close();print(f'PASS {lang} RU/EN widths: chosen/older/pinned WAV exact digest, stale/missing, one owned GET/no dialog, controlled overlapping peaks GET, disabled zero direct, pending selection, unchanged export/queue stop/retry/history',flush=True)
            finally:app.terminate();app.wait(timeout=10)
        browser.close()
finally:backend.shutdown();backend.server_close()
print('PASS direct selected line WAV download; controlled PCM retry fixture only, no real model')
