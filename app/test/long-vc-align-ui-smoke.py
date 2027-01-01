"""Actual Guppy HTTP/Chromium long file gates, controlled local native response."""
import base64,hashlib,json,os,socket,struct,subprocess,tempfile,threading,time
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.request import Request,urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2];shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS');key='0123456789abcdef0fed'
def sha(p):
 h=hashlib.sha256()
 with Path(p).open('rb') as f:
  for c in iter(lambda:f.read(262144),b''):h.update(c)
 return h.hexdigest()
def wav(p,r,c,s,x):
 n=r*c*s*2
 with p.open('wb') as f:
  f.write(struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',n+36,b'WAVE',b'fmt ',16,1,c,r,r*c*2,c*2,16,b'data',n));f.write(bytes([x,2]));f.truncate(n+44);f.seek(n+42);f.write(bytes([2,x]))
 return p
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def req(url,path,b=None):
 with urlopen(Request(url+path,data=None if b is None else json.dumps(b).encode(),headers={'Content-Type':'application/json'}),timeout=15) as r:return json.load(r)
def poll(fn):
 for _ in range(600):
  try:
   if fn():return
  except OSError:pass
  time.sleep(.025)
 raise AssertionError('timeout')
with tempfile.TemporaryDirectory(prefix='guppy-long-vc-align-ui-') as name,sync_playwright() as pw:
 temp=Path(name);A=wav(temp/'source900.wav',8000,2,900,1);B=wav(temp/'target31.wav',16000,1,31,2);OUT=wav(temp/'result900.wav',16000,1,900,3);AL=wav(temp/'align140.wav',48000,2,140,4)
 assert min(A.stat().st_size,OUT.stat().st_size,AL.stat().st_size)>25*1024*1024
 hashes={p.name:sha(p) for p in (A,B,OUT,AL)};calls=[];mode='normal';release=threading.Event()
 class Native(BaseHTTPRequestHandler):
  def log_message(self,*a):pass
  def do_POST(self):
   assert self.path=='/v1/tasks/run'
   body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))['request'];assert 'audio_base64' not in body
   calls.append(body)
   if mode=='held':assert release.wait(25)
   self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
   if 'voice_ref' in body:
    assert set(body)=={'audio','voice_ref','options'} and sha(body['audio'])==hashes[A.name] and sha(body['voice_ref'])==hashes[B.name]
    self.wfile.write(b'{"audio":"')
    with OUT.open('rb') as f:
     for c in iter(lambda:f.read(65535),b''):self.wfile.write(base64.b64encode(c))
    self.wfile.write(b'","sample_rate":16000,"channels":1}')
   else:
    assert set(body)=={'audio','text','language','options'} and sha(body['audio'])==hashes[AL.name]
    words=[x.strip(',!') for x in body['text'].split()];assert len(words)==620 and len(body['text'])>4000
    data={'text':body['text'],'language':body['language'],'words':[{'word':w,'start_sample':i*10000,'end_sample':i*10000+9600} for i,w in enumerate(words)]}
    if mode=='partial':data['words'].pop()
    self.wfile.write(json.dumps(data).encode())
 native=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=native.serve_forever,daemon=True).start();browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
 try:
  for loc in ('ru','en'):
   for task,tool in [('vc','conversion'),('align','alignment')]:
    base=temp/(loc+task);base.mkdir();addr=port();url='http://127.0.0.1:'+str(addr)
    env={**os.environ,'PORT':str(addr),'STUDIO_DATA':str(base/'data'),'DRAMA_URL':'','DRAMA_BIN':'fixture-no-weights','GUPPY_ENGINE_PORT':str(native.server_port),'GUPPY_TEST_VC_ALIGN_TASK':task}
    lp=base/'server.log';log=lp.open('w');app=subprocess.Popen(['node','--import',str(repo/'app/test/fixtures/long-vc-align-managed-model.mjs'),str(repo/'app/server.mjs')],env=env,stdout=log,stderr=log)
    ctx=browser.new_context(locale='ru-RU' if loc=='ru' else 'en-US',viewport={'width':1366,'height':768},accept_downloads=True);p=ctx.new_page();p.set_default_timeout(20000);errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
    def snap():return req(url,'/api/tools/'+tool)
    def state(s):p.wait_for_function(tool+'Snapshot?.draft?.job?.state==='+json.dumps(s))
    def widths(label):
     for w in (1366,390,320):
      p.set_viewport_size({'width':w,'height':844 if w<851 else 768});p.wait_for_timeout(100)
      assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');assert p.locator('#'+tool+'Draft').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
      if shots:Path(shots).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(shots)/(loc+'-'+task+'-'+str(w)+'-'+label+'.png')))
    try:
     poll(lambda:req(url,'/api/install')['ready']);p.goto(url);p.locator('#turns textarea').first.wait_for();p.wait_for_function('modelInfo?.ready');click_route(p,task);p.locator('#'+tool+'Run').wait_for()
     before=len(calls)
     if task=='vc':
      p.locator('#conversionFileA').set_input_files(str(A));p.wait_for_function('conversionSnapshot?.sourceA?.duration===900')
      p.locator('#conversionFileB').set_input_files(str(B));p.wait_for_function('conversionSnapshot?.sourceB?.duration===31')
      assert snap()['sourceA']['sha']==hashes[A.name] and snap()['sourceB']['sha']==hashes[B.name] and len(calls)==before
      widths('inputs');p.locator('#conversionRun').click();state('ready');r=snap()['result'];assert r['output']['duration']==900 and r['output']['sha']==hashes[OUT.name]
      with urlopen(Request(url+'/tool-outputs/'+r['id']+'.wav',headers={'Range':'bytes=-2'}),timeout=20) as res:assert res.status==206 and res.read()==bytes([2,3])
      p.wait_for_function('document.querySelector("#conversionOutputAudio").duration>899');p.evaluate('document.querySelector("#conversionOutputAudio").currentTime=890');assert p.locator('#conversionOutputAudio').evaluate('e=>e.currentTime')>889
      widths('result')
      with p.expect_download(timeout=20000) as receipt:p.locator('#conversionExport').click()
      assert sha(receipt.value.path())==hashes[OUT.name]
      mode='held';release.clear();p.locator('#conversionRun').click();state('running');poll(lambda:len(calls)==before+2);p.locator('#conversionCancel').click();state('cancelling');assert snap()['result']['id']==r['id'];release.set();state('cancelled');mode='normal';assert snap()['result']['id']==r['id']
      print('PASS',loc,'900s >25MiB binary input +31s target, one whole native path request, >25MiB streamed output, 890s seek, exact downloaded WAV, real held Cancel, widths1366/390/320',flush=True)
     else:
      p.locator('#alignmentFile').set_input_files(str(AL));p.wait_for_function('alignmentSnapshot?.source?.duration===140')
      text='  '+', '.join(('проверка' if loc=='ru' else 'checking')+str(i) for i in range(620))+'!\n';p.locator('#alignmentLanguage').select_option(loc);p.locator('#alignmentText').fill(text);assert p.locator('#alignmentText').input_value()==text and p.locator('#alignmentRun').is_enabled()
      widths('pair');p.locator('#alignmentRun').click();state('ready');r=snap()['result'];assert r['text']==text and r['analysisFrames']==140*48000 and r['analysis_sample_rate']==48000 and len(r['words'])==620 and r['wordCoverage']=='full-transcript'
      p.wait_for_function('document.querySelector("#alignmentSourceAudio").duration>139');p.evaluate('seekAlignment(610)');assert p.locator('#alignmentSourceAudio').evaluate('e=>e.currentTime')>100; widths('result')
      with p.expect_download() as receipt:p.locator('#alignmentExport').click()
      actual=json.loads(receipt.value.path().read_text());assert actual['text']==text and len(actual['words'])==620
      mode='partial';p.locator('#alignmentRun').click();state('error');mode='normal';assert snap()['draft']['job']['error']=='Alignment returned only part of the transcript' and snap()['result']['id']==r['id']
      print('PASS',loc,'140s >25MiB binary whole pair, >4000 chars/620 exact words, original sample clock, >100s seek, complete JSON export, partial refusal, widths1366/390/320',flush=True)
     assert (Path(req(url,'/api/backup',{})['path'])/'complete.txt').exists();assert not errors,errors
    except Exception:
     print('fixture failure',loc,task,'errors',errors,'body',p.locator('body').inner_text()[:1000],'log',lp.read_text()[-2000:],flush=True);raise
    finally:
     release.set();ctx.close()
     if app.poll() is None:app.terminate();app.wait(timeout=10)
     log.close()
 finally:native.shutdown();native.server_close();browser.close()
