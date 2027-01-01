"""Actual local Graphical startup toggle, real SQLite and held HTTP responses.
No models, downloads, outside network or native engine loads."""
import os,json,subprocess,tempfile,time,socket,sqlite3
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix='guppy-startup-remount-') as tmp,sync_playwright() as pw:
 tmp=Path(tmp);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
 for loc in ('ru-RU','en-US'):
  ru=loc=="ru-RU";root=tmp/loc;root.mkdir();models=root/'models';models.mkdir()
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'STUDIO_DATA':str(root/'data'),'PORT':str(port),'DRAMA_BIN':str(root/'no-engine'),'DRAMA_URL':''},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   for _ in range(250):
    try:
     if json.load(urlopen(url+'/api/status',timeout=.3))['changing']==False:break
    except OSError:pass
    time.sleep(.03)
   api=lambda end,body=None:json.load(urlopen(Request(url+end,headers={'Content-Type':'application/json'},data=json.dumps(body).encode() if body is not None else None),timeout=6))
   api('/api/model',{'action':'settings','auto':False,'idle':0,'backend':'auto','dir':str(models)})
   ctx=browser.new_context(locale=loc,viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000);errors=[];held=[];http=[]
   p.on('pageerror',lambda e:errors.append(str(e)));p.on('response',lambda r:http.append(r.status) if r.url.endswith('/api/model') else None)
   p.route('**/api/model',lambda route:held.append(route))
   p.add_init_script("""(()=>{const real=fetch;window.qaStartup={hold:false,release:null};window.fetch=function(input,options){const href=new URL(typeof input==='string'?input:input.url||String(input),location.href);const result=real.call(window,input,options);if(href.pathname==='/api/status'&&qaStartup.hold){qaStartup.hold=false;return result.then(response=>new Promise(resolve=>{qaStartup.release=()=>resolve(response)}));}return result;};})()""")
   p.goto(url);p.wait_for_selector('#turns textarea')
   def toggle():
    p.locator('nav [data-page=settings]').click();p.locator('.prefNav [aria-controls=prefEngine]').click();t=p.locator('#loadOnStartup');t.wait_for();return t
   def read():
    with sqlite3.connect(root/'data/guppy.db') as d:return json.loads(d.execute("select value from config where key='model'").fetchone()[0])['auto']
   def pending(t,desired):assert t.is_checked()==desired and t.is_disabled() and t.get_attribute("aria-busy")=="true"
   def settled(t,value):
    p.wait_for_function("(x)=>modelInfo?.auto===x&&document.querySelector('#loadOnStartup')?.checked===x&&!document.querySelector('#loadOnStartup').disabled&&!document.querySelector('#loadOnStartup').hasAttribute('aria-busy')",arg=value)
    assert t.is_checked()==value and t.is_enabled() and read()==value and api('/api/status')['auto']==value
   t=toggle();settled(t,False)
   # A status response captured before the POST is delivered late. It must
   # not clear or overwrite the intent or the later accepted server status.
   p.evaluate("qaStartup.hold=true;void refreshModel()");p.wait_for_function("typeof qaStartup.release==='function'")
   t.check();p.evaluate('window.oldStartup=document.querySelector("#loadOnStartup")');pending(t,True);assert len(held)==1 and held[0].request.post_data_json=={'action':'startup','auto':True};assert not read()
   p.locator('nav [data-page=history]').click();t=toggle()
   assert not p.evaluate('window.oldStartup===document.querySelector("#loadOnStartup")');pending(t,True)
   # Remount must not allow a second simultaneous startup setting write.
   t.evaluate("e=>{e.checked=false;e.dispatchEvent(new Event('change'))}");pending(t,True);assert len(held)==1
   held[0].continue_();settled(t,True);assert http==[200]
   p.evaluate("qaStartup.release()");p.wait_for_timeout(300);settled(t,True)
   # Retry the reverse request with a real scoped SQLite refusal, navigating
   # during the hold. New control remains owned/disabled until status settles.
   with sqlite3.connect(root/'data/guppy.db') as d:d.execute("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END")
   t.uncheck();pending(t,False);assert len(held)==2 and read()
   p.locator('nav [data-page=history]').click();t=toggle();pending(t,False)
   held[1].continue_();settled(t,True);assert http==[200,400]
   assert ("Не удалось сохранить настройки модели" if ru else "Could not save model settings") in p.locator("#toast").inner_text()
   with sqlite3.connect(root/'data/guppy.db') as d:d.execute("DROP TRIGGER refusal")
   t.uncheck();pending(t,False);assert len(held)==3;held[2].continue_();settled(t,False)
   # A newer setting change from the model settings page/another Studio is
   # reflected by natural accepted polling even with no local intent.
   api('/api/model',{'action':'settings','auto':True,'idle':0,'backend':'auto','dir':str(models)})
   settled(t,True);assert http==[200,400,200]
   # A late refusal cannot overwrite an unrelated newer dialog's contents or
   # error notice. The next accepted status restores the proper checkbox.
   with sqlite3.connect(root/'data/guppy.db') as d:d.execute("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END")
   t.uncheck();pending(t,False);assert len(held)==4
   p.locator('nav [data-page=models]').click();p.locator("#mmSettings").click();p.locator("#modelError").evaluate("e=>e.textContent='Other dialog notice'");held[3].continue_()
   p.wait_for_function("startupPreferenceIntent===null");assert p.locator("#modelError").inner_text()=="Other dialog notice" and p.locator("dialog").is_visible()
   assert http==[200,400,200,400] and read() and not errors
   p.keyboard.press("Escape");t=toggle();settled(t,True)
   assert not api('/api/status').get('active') and not api('/api/status')['ready']
   print(f"PASS {loc} delayed true+false success/refusal, remount disables one intent, old status discarded, actual current checkbox and SQLite truthful, other modal notice preserved, no native load",flush=True);ctx.close()
  finally:app.terminate();app.wait(timeout=10)
 browser.close()
