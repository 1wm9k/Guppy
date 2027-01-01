"""Actual local montage WAV mix and canvas geometry; technical PCM only.
The mock native server is metadata-only. No model loads or inference.
"""
import json,os,socket,subprocess,tempfile,threading,time
from pathlib import Path
from urllib.request import urlopen
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def shot(p,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(shots)/name))
posts=[]
class Native(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):posts.append(self.path);self.send_response(500);self.end_headers()
native=ThreadingHTTPServer(("127.0.0.1",0),Native)
threading.Thread(target=native.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="guppy-mix-visual-") as temp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in os.environ.get("GUPPY_TEST_LANGS","ru,en").split(","):
            ru=lang=="ru";state=Path(temp)/lang
            fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/row-wav-state.mjs"),str(state)]))
            with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
            url=f"http://127.0.0.1:{port}";app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":f"http://127.0.0.1:{native.server_port}","DRAMA_BIN":""},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(250):
                    try:
                        if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError("Guppy unavailable")
                ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":1366,"height":768},reduced_motion="reduce")
                p=ctx.new_page();p.set_default_timeout(12000);errors=[];p.on("pageerror",lambda e:errors.append(str(e)))
                p.goto(url);p.wait_for_function("modelInfo?.external && modelInfo.ready");p.wait_for_selector("#turns .turn")
                def row(i):return p.locator("#turns .turn").nth(i).locator(".clip .wave")
                p.locator("#turns .turn").nth(2).locator(".versions").click()
                p.locator('dialog .version button[onclick="pickVersion(2,1)"]').click()
                baseline=p.evaluate("JSON.parse(JSON.stringify(lines))")
                # A nonzero independent row position must not be overwritten
                # by the mixed waveform display projection.
                row(1).locator("audio").evaluate("a=>{a.preload='metadata';a.load()}")
                p.wait_for_function("document.querySelectorAll('#turns .clip audio')[1].duration===1")
                row(1).locator("audio").evaluate("a=>a.currentTime=.21")
                p.wait_for_function("Math.abs(document.querySelectorAll('#turns .clip audio')[1].currentTime-.21)<.01")
                p.locator("#turns .turn").first.locator("textarea").scroll_into_view_if_needed()
                with p.expect_response(lambda r:r.url.endswith("/api/dialogue-mix")) as mix:
                    p.locator("#mixPlay").click()
                response=mix.value;assert response.ok,response.status
                timeline=json.loads(response.headers["x-guppy-dialogue-timeline"])
                rate=timeline["rate"];frames=timeline["frames"];segments=timeline["segments"]
                assert segments==[[0,0,rate,rate+round(rate*.111)],[1,rate+round(rate*.111),2*rate+round(rate*.111),2*rate+round(rate*.111)+round(rate*.234)],[2,2*rate+round(rate*.111)+round(rate*.234),frames,frames]],timeline
                p.wait_for_selector("#mixWave canvas")
                p.wait_for_function("document.querySelector('#mixWave audio').currentTime>0.15")
                p.locator("#mixWave .listen").click()
                p.wait_for_function("document.querySelector('#mixWave audio').paused")
                assert abs(p.locator("#mixWave audio").evaluate("a=>a.duration")-frames/rate)<.0001
                def seek(frame):
                    # Click the actual shared waveform in its current geometry.
                    c=p.locator("#mixWave canvas");b=c.bounding_box()
                    x=max(0,min(b["width"]-.5,frame/frames*b["width"]))
                    c.click(position={"x":x,"y":b["height"]/2})
                    p.wait_for_function("target=>Math.abs(document.querySelector('#mixWave audio').currentTime-target)<.05",arg=frame/rate)
                def current_states():
                    return p.evaluate("""()=>[...document.querySelectorAll('#turns .clip .wave')].map(w=>({state:w.dataset.mixState||null,fill:Number(w.querySelector('canvas').getAttribute('aria-valuenow')),local:w.querySelector('audio').currentTime}))""")
                def verify(position,states,expected):
                    seek(position)
                    p.wait_for_function("""([states,expected])=>{const rows=[...document.querySelectorAll('#turns .clip .wave')];return rows.map(w=>w.dataset.mixState||null).join(',')===states.join(',')&&rows.every((w,i)=>Math.abs(Number(w.querySelector('canvas').getAttribute('aria-valuenow'))-expected[i])<=8)}""",arg=[states,expected])
                    data=current_states()
                    assert all(abs(d["fill"]-e)<=8 for d,e in zip(data,expected)),data
                    assert abs(data[1]["local"]-.21)<.01 and data[0]["local"]==0 and data[2]["local"]==0,data
                    label=p.locator("#mixWave canvas").get_attribute("aria-valuetext") or ""
                    assert label and (("Реплика" if ru else "Line") in label or ("Пауза" if ru else "Pause") in label),label
                    return data
                def actual_boundaries():
                    # Distinct divider stroke color must be painted at the
                    # authoritative frame locations, not just a data attribute.
                    return p.locator("#mixWave canvas").evaluate("""(c,t)=>{
                      const style=getComputedStyle(c),hex=style.getPropertyValue('--mix-boundary').trim();
                      if(!/^#[0-9a-f]{6}$/i.test(hex))return false;
                      const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)),ctx=c.getContext('2d'),img=ctx.getImageData(0,0,c.width,c.height);
                      const cuts=[...new Set(t.segments.flatMap(s=>s.slice(1)))].filter(f=>f>0&&f<t.frames);
                      return cuts.every(f=>{let center=Math.round(f/t.frames*c.width),found=0;for(let x=Math.max(0,center-3);x<=Math.min(c.width-1,center+3);x++)for(let y=6;y<c.height-6;y++){const i=(y*c.width+x)*4;if(img.data[i+3]>200&&rgb.every((v,k)=>Math.abs(v-img.data[i+k])<=3))found++;}return found>=4;});
                    }""",arg=timeline)
                def painted_fill(i,wanted):
                    # Read the actual projected waveform accent pixels, not
                    # just its ARIA value. Lazy peaks may still be loading.
                    c=row(i).locator("canvas")
                    for _ in range(80):
                        actual=c.evaluate(r"""c=>{const rgb=getComputedStyle(c).color.match(/\d+/g).slice(0,3).map(Number),img=c.getContext('2d').getImageData(0,0,c.width,c.height);let right=-1;for(let x=0;x<c.width;x++)for(let y=0;y<c.height;y++){const j=(y*c.width+x)*4;if(img.data[j+3]>200&&rgb.every((v,k)=>Math.abs(v-img.data[j+k])<=3)){right=x;break;}}return right<0?0:100*(right+1)/c.width;}""")
                        if abs(actual-wanted)<=10:return
                        p.wait_for_timeout(25)
                    raise AssertionError(f"Painted row {i+1} progress {actual} expected {wanted}")
                for width in (1366,390,320):
                    p.set_viewport_size({"width":width,"height":768 if width>500 else 844})
                    row(0).scroll_into_view_if_needed()
                    first=segments[0];second=segments[1]
                    verify(first[1]+round(rate*.45),["current","future","future"],[45,0,0])
                    assert actual_boundaries(),f"Missing painted divider at {width}"
                    painted_fill(0,45)
                    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                    assert p.locator("#mixWave").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    assert row(0).evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    assert row(0).locator("canvas").bounding_box()["width"]>=85
                    assert row(0).evaluate("e=>getComputedStyle(e).boxShadow!=='none'")
                    shot(p,f"first-{lang}-{width}.png")
                    # A true pause interval fills the prior row and leaves no
                    # waveform highlighted as speaking. The editor must not
                    # auto-scroll while a mixed playhead crosses rows.
                    scroll=p.locator("#turns").evaluate("e=>e.closest('.scroll').scrollTop")
                    verify(round((second[2]+second[3])/2),["played","played","future"],[100,100,0])
                    assert abs(p.locator("#turns").evaluate("e=>e.closest('.scroll').scrollTop")-scroll)<1
                    assert p.locator('#turns .wave[data-mix-state="current"]').count()==0
                    shot(p,f"pause-{lang}-{width}.png")
                    row(1).scroll_into_view_if_needed()
                    verify(second[1]+round(rate*.5),["played","current","future"],[100,50,0])
                    assert row(1).evaluate("e=>getComputedStyle(e).boxShadow!=='none'")
                    painted_fill(1,50)
                    shot(p,f"second-{lang}-{width}.png")
                # Exact row waveform remains independently playable. Closing
                # the global mix removes every projection and restores native
                # row clock/selection.
                p.locator('#mixWave button[onclick="stopMix()"]').click()
                assert p.locator("#mixWave").count()==0
                assert not p.locator("#turns .wave[data-mix-state]").count()
                assert abs(row(1).locator("audio").evaluate("a=>a.currentTime")-.21)<.01
                assert p.evaluate("JSON.parse(JSON.stringify(lines))")==baseline
                # With no pause at all, boundaries must still be physically
                # visible at the adjacent line frames; no synthetic gap.
                p.set_viewport_size({"width":1366,"height":768})
                for i in (0,1):
                    gap=p.locator("#turns .turn").nth(i).locator(".pause input");gap.fill("0");gap.press("Tab")
                p.wait_for_function("lines[0].gap===0&&lines[1].gap===0")
                with p.expect_response(lambda r:r.url.endswith("/api/dialogue-mix")) as mix:
                    p.locator("#mixPlay").click()
                timeline=json.loads(mix.value.headers["x-guppy-dialogue-timeline"]);rate=timeline["rate"];frames=timeline["frames"]
                assert timeline["segments"]==[[0,0,rate,rate],[1,rate,2*rate,2*rate],[2,2*rate,3*rate,3*rate]],timeline
                p.wait_for_function("document.querySelector('#mixWave audio')?.currentTime>0.15")
                p.locator("#mixWave .listen").click()
                p.wait_for_function("document.querySelector('#mixWave audio').paused")
                verify(round(rate*.45),["current","future","future"],[45,0,0])
                assert actual_boundaries(),"Adjacent no-gap line divider not painted"
                row(0).scroll_into_view_if_needed();shot(p,f"zero-gap-{lang}-1366.png")
                p.locator('#mixWave button[onclick="stopMix()"]').click()
                baseline[0]["gap"]=baseline[1]["gap"]=0
                assert p.evaluate("JSON.parse(JSON.stringify(lines))")==baseline
                assert not errors,errors;ctx.close()
                print(f"PASS {lang} 1366/390/320: actual rendered WAV frame boundaries painted, seek/current row/gap projection, independent row clock, active visual ring, no width overflow or draft change",flush=True)
            finally:app.terminate();app.wait(timeout=10)
        browser.close()
    assert not posts,posts
finally:native.shutdown();native.server_close()
