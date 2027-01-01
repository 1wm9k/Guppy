"""Actual Guppy Chromium with registered synthetic PCM and actual FFmpeg mix.
No model inference. Global audio is the sole clock; row audio is never moved.
"""
import hashlib,json,os,socket,subprocess,tempfile,threading,time
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
native=[]
class Fixture(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  b=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
 def do_POST(self):native.append(self.path);self.send_error(404)
backend=ThreadingHTTPServer(('127.0.0.1',0),Fixture);threading.Thread(target=backend.serve_forever,daemon=True).start()
try:
 with tempfile.TemporaryDirectory(prefix='guppy-mix-ui-') as tmp,sync_playwright() as pw:
  browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
  for lang in ('ru','en'):
   ru=lang=='ru';root=Path(tmp)/lang;fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/dialogue-mix-state.mjs'),str(root)]))
   with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
   url=f'http://127.0.0.1:{port}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':f'http://127.0.0.1:{backend.server_port}','DRAMA_BIN':''},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
   try:
    for _ in range(250):
     try:
      if json.load(urlopen(url+'/api/install',timeout=.3))['ready']:break
     except OSError:pass
     time.sleep(.025)
    else:raise RuntimeError('Guppy unavailable')
    p=browser.new_page(locale='ru-RU' if ru else 'en-US',color_scheme='light' if ru else 'dark',viewport={'width':1366,'height':768});p.set_default_timeout(12000);errors=[];mixes=[];writes=[]
    p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:mixes.append(r.post_data_json) if r.method=='POST' and r.url.endswith('/api/dialogue-mix') else writes.append(r.url) if r.method=='POST' and r.url.endswith(('/api/state','/api/enqueue','/api/render','/api/model','/api/voice','/api/export')) else None)
    # Hold a real already-returned response in JS to prove stale callbacks
    # cannot mount after an intervening user interaction/abort.
    p.add_init_script("""(()=>{const real=window.fetch;window.mixQA={hold:false};window.fetch=function(input,options){const href=new URL(typeof input==='string'?input:input.url||String(input),location.href);const result=real.call(window,input,options);if(href.pathname==='/api/dialogue-mix'&&mixQA.hold){mixQA.hold=false;return result.then(response=>new Promise(resolve=>{mixQA.release=()=>resolve(response)}));}return result;};})()""")
    p.goto(url);p.wait_for_function("modelInfo?.external && modelInfo.ready && lines.length===5 && project.editing");assert p.locator('#editSwitch').get_attribute('aria-pressed')=='true';p.evaluate('storage.flush()');writes.clear()
    row=lambda i:p.locator('#turns .turn').nth(i);mix=lambda:p.locator('#mixWave audio');wave=lambda i:row(i).locator('.clip .wave');canvas=lambda:p.locator('#mixWave canvas')
    def start():
     p.locator('#mixPlay').click();p.wait_for_selector('#mixWave audio',state='attached');p.wait_for_function('document.querySelector("#mixWave audio")?.readyState>=1 && !document.querySelector("#mixWave audio").paused');return p.evaluate('JSON.parse(JSON.stringify(mixPlayback.timeline))')
    def seek(frame):
     # Actual global canvas seek: pixel position, then compare projection to
     # the browser's real resulting playback time, not the desired number.
     tl=p.evaluate('mixPlayback.timeline');box=canvas().bounding_box();canvas().click(position={'x':max(1,min(box['width']-1,box['width']*frame/tl['frames'])),'y':box['height']/2});p.wait_for_timeout(60)
     return p.evaluate('mixFrame(mixPlayback.timeline,mixPlayback.audio.currentTime)')
    def exact(frame):
     p.evaluate('(x)=>{mixPlayback.audio.currentTime=x/mixPlayback.timeline.rate}',frame);p.wait_for_function('(x)=>!mixPlayback.audio.seeking&&Math.abs(mixFrame(mixPlayback.timeline,mixPlayback.audio.currentTime)-x)<=1',arg=frame)
    def state(i):return wave(i).get_attribute('data-mix-state') if wave(i).count() else None
    def progress(i):return wave(i).evaluate('w=>w.mixProjection?{frame:w.mixProjection.frame,duration:w.mixProjection.duration,time:w.mixProjection.time}:null')
    def row_clock(i):return row(i).locator('.clip audio').evaluate('a=>a.currentTime')
    def closed():p.wait_for_selector('#mixWave',state='detached');assert not p.locator('.clip .wave[data-mix-state]').count();assert p.locator('#mixPlay').is_enabled()
    def check_projection(tl):
     frame=p.evaluate('mixFrame(mixPlayback.timeline,mixPlayback.audio.currentTime)')
     for seg in tl['segments']:
      i=seg['rowNumber']-1;local=max(0,min(seg['end']-seg['start'],frame-seg['start']));proj=progress(i);assert proj and abs(proj['frame']-local)<=1,(i,proj,local);assert state(i)==('current' if seg['start']<=frame<seg['end'] else 'played' if frame>=seg['end'] else 'future'),(i,state(i),frame)
    # Preserve an existing independent row clock and every draft field.
    row(0).locator('.clip audio').evaluate('a=>{a.preload="metadata";a.load()}');p.wait_for_function('document.querySelector("#turns .clip audio").readyState>=1');row(0).locator('.clip audio').evaluate('a=>a.currentTime=.21');p.wait_for_timeout(100)
    before=p.evaluate('JSON.stringify(lines)');tl=start();p.wait_for_function('mixPlayback.audio.currentTime>.05');assert state(0)=='current' and state(1) is None and state(2)=='future';assert abs(row_clock(0)-.21)<.01
    assert [s['rowNumber'] for s in tl['segments']]==[1,3,4];assert mixes[-1]['parts'][1]['id']==fixture['missing'] and fixture['unused'] not in [x['id'] for x in mixes[-1]['parts']];assert tl['segments'][0]['gapEnd']-tl['segments'][0]['end']==10800 and tl['segments'][1]['end']==tl['segments'][1]['gapEnd'] and tl['segments'][-1]['end']==tl['frames']
    assert ('Пропущены недоступные реплики: 2' if ru else 'Skipped unavailable lines: 2') in p.locator('#toast').inner_text();p.locator('#mixWave .listen').click();p.wait_for_function('mixPlayback.audio.paused');check_projection(tl)
    s1,s3,s4=tl['segments'];frame=seek((s1['end']+s1['gapEnd'])//2);assert s1['end']<frame<s1['gapEnd'];assert state(0)=='played' and state(2)=='future' and not p.locator('.mixCurrent').count();check_projection(tl);assert ('Пауза после реплики 1' if ru else 'Pause after line 1') in canvas().get_attribute('aria-valuetext')
    exact(s1['gapEnd']);assert state(2)=='current' and progress(2)['frame'] in (0,1);check_projection(tl)
    exact(s3['end']);assert state(3)=='current' and state(2)=='played';check_projection(tl)
    seek(s3['start']+(s3['end']-s3['start'])//2);assert state(2)=='current';check_projection(tl)
    # Pause retains exact projected position, resume uses the same audio.
    frozen=progress(2)['frame'];p.wait_for_timeout(130);assert progress(2)['frame']==frozen;p.locator('#mixWave .listen').click();p.wait_for_function('(f)=>mixPlayback.audio.currentTime*mixPlayback.timeline.rate>mixPlayback.timeline.segments[1].start+f+100',arg=frozen);p.locator('#mixWave .listen').click();check_projection(tl)
    # Single row Play pauses the montage, clears projections, and uses the
    # real row's own preserved clock; global resume projects again.
    row(0).locator('.clip .listen').click();p.wait_for_function('mixPlayback.audio.paused&&!document.querySelector("#turns .clip audio").paused');assert not p.locator('.clip .wave[data-mix-state]').count();p.locator('#turns .clip .listen').first.click();local=row_clock(0);assert local>=.21;p.locator('#mixWave .listen').click();p.wait_for_function('!mixPlayback.audio.paused&&document.querySelectorAll(".clip .wave[data-mix-state]").length===3');assert abs(row_clock(0)-local)<.02
    # Independent row scrub also pauses/detaches without playing row audio.
    rc=row(2).locator('.clip canvas');rc.click(position={'x':rc.bounding_box()['width']*.4,'y':10});p.wait_for_function('mixPlayback.audio.paused');assert not p.locator('.clip .wave[data-mix-state]').count();assert row(2).locator('.clip audio').evaluate('a=>a.paused');seek(s4['start']+(s4['end']-s4['start'])//2);assert state(3)=='current';check_projection(tl)
    for width in (390,320,1366):
     p.set_viewport_size({'width':width,'height':844 if width<1000 else 768});p.wait_for_timeout(80);assert p.locator('#mixWave').is_visible();assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+2');check_projection(tl)
     if shots:p.screenshot(path=str(Path(shots)/f'{lang}-{width}-mix-projected.png'))
    exact(tl['frames']-1200);p.locator('#mixWave .listen').click();p.wait_for_function('mixPlayback.audio.ended');assert all(state(i)=='played' for i in (0,2,3)) and not p.locator('.mixCurrent').count();assert canvas().get_attribute('aria-valuenow')=='100';p.locator('#mixWave > button').click();closed()
    p.evaluate('storage.flush()');assert p.evaluate('JSON.stringify(lines)')==before and not writes and not native,(writes,native);assert abs(row_clock(0)-local)<.03
    # User selects another saved take while the real combined response is
    # held: stale response must not recreate the old player on release.
    p.evaluate('mixQA.hold=true');p.locator('#mixPlay').click();p.wait_for_function('typeof mixQA.release==="function"');row(0).locator('.versions').click();p.locator('dialog .version button[onclick="pickVersion(0,0)"]').click();closed();p.evaluate('mixQA.release()');p.wait_for_timeout(120);closed();assert row(0).locator('.clip .wave').get_attribute('data-take')==fixture['alt']
    new=start();assert mixes[-1]['parts'][0]['id']==fixture['alt'];assert new['segments'][0]['end']==16807;p.locator('#mixWave .listen').click()
    # Real keyboard reorder (Alt+Down) closes snapshot, next play maps IDs
    # to the new original row indices without a stale highlight.
    row(0).locator('.grip').focus();p.keyboard.press('Alt+ArrowDown');closed();assert p.evaluate('lines[1].chosen')==fixture['alt'];new=start();assert [x['rowNumber'] for x in new['segments']]==[2,3,4];p.locator('#mixWave .listen').click()
    # Removing a row while the mix exists closes it, no lingering colors.
    row(2).locator('button[onclick^="removeLine"]').click(modifiers=['Shift']);closed();assert p.evaluate('lines.length')==4
    # An inconsistent timeline from a real response must be rejected, not
    # painted from old metadata or allowed to start playback.
    def corrupt(route):
     actual=route.fetch();headers=dict(actual.headers);bad=json.loads(headers['x-guppy-dialogue-timeline']);bad['segments'][0][2]+=3;headers['x-guppy-dialogue-timeline']=json.dumps(bad);route.fulfill(response=actual,headers=headers)
    p.route('**/api/dialogue-mix',corrupt);p.locator('#mixPlay').click();p.wait_for_function('mixRequest===null&&document.querySelector("#mixPlay")&&!document.querySelector("#mixPlay").disabled');closed();p.unroute('**/api/dialogue-mix',corrupt)
    for id,item in fixture['files'].items():
     if not item['missing']:assert hashlib.sha256(Path(item['file']).read_bytes()).hexdigest()==item['sha']
    assert not native and not errors,(native,errors);p.close();print(f'PASS {lang} 1366/390/320 exact actual mixed timeline, omitted missing chosen (no fallback), manual global seek, exact gap/zero-gap boundaries, pause/resume/end, single-row independent position, stale request/selection/reorder/delete, malformed header, unchanged prior draft/WAVs',flush=True)
   finally:app.terminate();app.wait(timeout=10)
  browser.close()
finally:backend.shutdown();backend.server_close()
print('PASS actual Guppy montage playback; actual FFmpeg and technical PCM, no model inference',flush=True)
