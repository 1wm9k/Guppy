"""Real Guppy queue + Chromium with controlled external native response.
No actual model or music. Verifies the now-Stop drain fallback, not engine cancellation."""
import re,io,json,math,os,queue,socket,sqlite3,struct,subprocess,tempfile,threading,time,uuid,wave
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
pcm=b"".join(struct.pack("<h",int(300*math.sin(2*math.pi*140*i/24000))) for i in range(24000))
buffer=io.BytesIO()
with wave.open(buffer,"wb") as w:w.setparams((1,2,24000,0,"NONE","not compressed"));w.writeframes(pcm)
wav=buffer.getvalue();waiting=queue.Queue();native_requests=[]
class LocalFixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send(self,status,content_type,body):
        self.send_response(status);self.send_header("Content-Type",content_type);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
    def do_GET(self):
        if self.path.startswith("/v1/models"):self.send(200,"application/json",b'{"data":[{"id":"drama3","loaded":true}]}')
        else:self.send(404,"application/json",b"{}")
    def do_POST(self):
        if self.path!="/v1/audio/speech":self.send(404,"application/json",b"{}");return
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        native_requests.append(body);event=threading.Event();waiting.put(event)
        if not event.wait(25):self.send(500,"application/json",b'{"error":"Fixture timeout"}');return
        self.send(200,"audio/wav",wav)

for lang in ("ru","en"):
    ru=lang=="ru";print(lang,flush=True)
    with tempfile.TemporaryDirectory(prefix="guppy-stop-ui-") as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/"state";root.mkdir();fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/jobs-overview-state.mjs"),str(root),"3"]))
        backend=ThreadingHTTPServer(("127.0.0.1",0),LocalFixture);thread=threading.Thread(target=backend.serve_forever,daemon=True);thread.start()
        port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""}
        app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        try:
            for i in range(250):
                try:
                    if req(url,"/api/install")["ready"]:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError("Guppy unavailable")
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));p=browser.new_page(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
            p.set_default_timeout(12000);errors=[];stops=[];enqueues=[];reject=[False]
            model_actions=[];p.on("request",lambda r:model_actions.append(r.post_data_json) if r.method=="POST" and r.url.endswith("/api/model") else None)
            p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:enqueues.append(r.post_data_json) if r.method=="POST" and r.url.endswith("/api/enqueue") else None)
            def stop_route(route):
                stops.append(route.request.post_data_json)
                if reject[0]:reject[0]=False;route.fulfill(status=503,json={"error":"Fixture stop request unavailable"})
                else:route.continue_()
            p.route("**/api/stop",stop_route)
            def job(id):
                with sqlite3.connect(root/"guppy.db") as db:
                    row=db.execute("SELECT value FROM jobs WHERE id=?",(id,)).fetchone()
                return json.loads(row[0]) if row else None
            def until(id,state,count=None):
                for _ in range(120):
                    j=job(id)
                    if j and j["state"]==state and (count is None or len(j["results"])==count):return j
                    p.wait_for_timeout(50)
                raise AssertionError((id,state,count,job(id)))
            def current():return p.evaluate("jobs.at(-1).id")
            def width(w):
                p.set_viewport_size({"width":w,"height":844 if w<851 else 768});p.wait_for_timeout(100)
            def snap(label):
                p.locator("#go").scroll_into_view_if_needed()
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                for sel in ("#go","#queueNext"):
                    b=p.locator(sel).bounding_box();assert b and b["height"]>=44 and b["x"]>=0 and b["x"]+b["width"]<=p.viewport_size["width"]+1 and b["y"]>=0 and b["y"]+b["height"]<=p.viewport_size["height"]+1,(sel,b,p.viewport_size)
                assert p.locator("#go").evaluate("e=>{const a=e.getBoundingClientRect(),b=document.querySelector('#queueNext').getBoundingClientRect();return a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1}")
                screenshot(p,f"{lang}-{p.viewport_size['width']}-{label}.png")
            hint_text="При быстрой остановке модель может выгрузиться из видеопамяти. Тогда следующая генерация начнётся с её загрузки." if ru else "A fast stop may unload the model from GPU memory. If so, the next generation starts by reloading it."
            def hint_visible():
                h=p.locator("#ttsStopHint");assert h.is_visible() and h.inner_text()==hint_text
                assert p.locator("#go").get_attribute("aria-describedby").split().count("ttsStopHint")==1
                assert p.get_by_role("button",description=re.compile(re.escape(hint_text))).count()==1
                b=h.bounding_box();assert b and b["x"]>=0 and b["x"]+b["width"]<=p.viewport_size["width"]+1
            def go_active():
                p.locator("#go[data-action=stop]").wait_for();assert p.locator("#go").is_enabled() and p.locator("#queueNext").is_visible()
                hint_visible()
            def wait_stop_ack(id):
                p.wait_for_function("jobs.find(j=>j.id==="+json.dumps(id)+")?.stopReply?.state==='stopping'")
                assert p.locator("#go").is_disabled() and ("ждём завершения запроса" if ru else "waiting for current request") in p.locator("#go").inner_text().lower()
                assert not p.locator("#ttsStopHint").count()
            def assert_stopped(id,n,total):
                j=until(id,"stopped",n);p.wait_for_function("jobs.find(j=>j.id==="+json.dumps(id)+")?.state==='stopped'")
                assert p.evaluate("jobs.find(j=>j.id==="+json.dumps(id)+").index")==n
                assert len(j["results"])==n and j["total"]==total
                return j
            p.goto(url);p.locator("#turns textarea").first.wait_for();p.wait_for_function("modelInfo?.external&&modelInfo.ready")
            p.locator("#controls").click();p.locator("#takeCount").select_option("1")
            p.locator("#turns textarea").first.fill("Original single take diagnostic.")
            old=p.evaluate("result?.id");n=len(native_requests);p.locator("#go").click();gate=waiting.get(timeout=10);id=current();go_active();assert enqueues[-1]["interruptible"] is True
            for w in (1366,390,320):width(w);snap("active-single");hint_visible()
            # Failed stop response leaves the same active request stoppable.
            reject[0]=True;p.locator("#go").click();p.wait_for_function("!pending()[0].stopPending");assert p.locator("#go").is_enabled() and p.locator("#toast").inner_text().startswith("Остановка не подтверждена" if ru else "Stop not confirmed")
            assert job(id)["state"]=="running" and len(stops)==1
            p.locator("#go").focus();p.keyboard.press("Control+Enter");wait_stop_ack(id);assert p.locator("#go").evaluate("e=>e===document.activeElement")
            # Pending control must not duplicate stop or submit a new job.
            p.keyboard.press("Control+Enter");p.locator("#go").evaluate("e=>e.click()");p.wait_for_timeout(100);assert len(stops)==2 and len(enqueues)==1 and stops[-1]=={"id":id,"mode":"now"}
            for w in (320,390,1366):width(w);snap("stop-single")
            assert job(id)["state"]=="running" and not job(id)["results"]
            gate.set();assert_stopped(id,0,1);p.wait_for_function("!busy");assert p.evaluate("result?.id")==old and len(native_requests)==n+1 and not p.locator("#queueNext").count() and p.locator("#go[data-action=generate]").is_enabled()
            assert ("сохранено 0/1" if ru else "saved 0/1") in p.locator("#toast").inner_text()
            # Hold the first result response in actual Chromium while the
            # authoritative server saves two takes and begins the third.
            p.evaluate("""() => {const real=fetch;window.holdFirst=true;window.fetch=async (u,o)=>{const r=await real(u,o);if(window.holdFirst&&String(u).endsWith('/api/job-take')&&JSON.parse(o.body).index===0){window.holdFirst=false;await new Promise(ok=>window.releaseFirst=ok);}return r;};}""")
            p.locator("#takeCount").select_option("4");p.locator("#turns textarea").first.fill("Original four-take diagnostic.")
            n=len(native_requests);p.locator("#go").click();g0=waiting.get(timeout=10);multi=current();g0.set();g1=waiting.get(timeout=10);p.wait_for_function("typeof releaseFirst==='function'");g1.set();g2=waiting.get(timeout=10)
            assert len(job(multi)["results"])==2 and p.evaluate("jobs.at(-1).index")==1
            go_active();p.locator("#go").click();wait_stop_ack(multi);assert ("сохранено 2/4" if ru else "saved 2/4") in p.locator("#go").inner_text()
            # Queue a separate deliberate next job while stop is pending.
            p.locator("#takeCount").select_option("1");p.locator("#turns textarea").first.fill("Original queued next diagnostic.")
            with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/enqueue")) as next_request:p.locator("#queueNext").click()
            next_id=current();assert next_id!=multi and next_request.value.post_data_json["id"]==next_id and next_request.value.post_data_json["interruptible"] is True
            p.wait_for_function("jobs.length===3&&jobs.at(-1).state==='waiting'");until(next_id,"waiting",0)
            before_stops=len(stops);p.keyboard.press("Control+Enter");p.wait_for_timeout(100);assert len(stops)==before_stops
            snap("stop-with-queue");p.evaluate("releaseFirst()");g2.set();next_gate=waiting.get(timeout=10);receipt=assert_stopped(multi,2,4)
            assert len(native_requests)==n+4 # three attempted, then next job; no fourth cancelled job request
            saved=[r["id"] for r in receipt["results"]];assert p.evaluate("ids=>ids.every(id=>takes.some(t=>t.id===id))",saved)
            assert p.evaluate("project.resultList")==saved and p.evaluate("result.id")==saved[-1] and [stops[-1]["id"],next_id]==[multi,next_id]
            go_active();next_gate.set();until(next_id,"done",1);p.wait_for_function("!busy")
            assert p.evaluate("ids=>ids.every(id=>takes.some(t=>t.id===id))",saved) and all((root/"takes"/(id+".wav")).is_file() for id in saved)
            # A controlled slow client-side model-status view may not keep
            # the already-cancelled job stuck in the preparing loop. The
            # underlying external native request is still a real queue run.
            def preparing(route):
                response=route.fetch();state=response.json();state["phase"]="loading";route.fulfill(json=state)
            p.route("**/api/status",preparing);p.evaluate("modelInfo.phase='loading'")
            p.locator("#turns textarea").first.fill("Original preparation cancellation.");p.locator("#go").click();prep_gate=waiting.get(timeout=10);prep=current()
            p.wait_for_function("document.querySelector('#go')?.dataset.action==='stop'&&!pending()[0].rendering")
            assert ("Подготовка модели" if ru else "Preparing model") in p.locator("#go").inner_text();p.locator("#go").click();wait_stop_ack(prep);prep_gate.set();assert_stopped(prep,0,1);p.wait_for_function("!busy")
            p.unroute("**/api/status",preparing);p.evaluate("refreshModel()")
            # Stop an explicitly queued job before native dispatch while an
            # independent prior job holds the server render lock.
            other=str(uuid.uuid4());req(url,"/api/enqueue",{"id":other,"workspace":fixture["workspace"],"body":{"lines":[{"text":"Controlled earlier job","voice":""}]},"copies":1,"first":None,"dest":"result"});other_gate=waiting.get(timeout=10);n=len(native_requests)
            p.locator("#turns textarea").first.fill("Original queued cancellation.");p.locator("#go").click();own=current();go_active();until(own,"waiting",0);p.locator("#go").click();assert_stopped(own,0,1);p.wait_for_function("!busy");assert len(native_requests)==n
            other_gate.set();until(other,"done",1);assert len(native_requests)==n
            # Voice design uses the same primary, without changing queue
            # semantics or the original speech result.
            click_page(p,"design");p.locator('[onclick="createTab(\'design\')"]').click();p.locator("#desc").wait_for();p.locator("#desc").fill("A calm test speaker.");p.locator("#script").fill("Original design preview.");p.locator("#go").click();design_gate=waiting.get(timeout=10);design=current();go_active()
            for w in (320,390,1366):width(w);snap("design-active");hint_visible()
            p.locator("#go").click();wait_stop_ack(design);design_gate.set();assert_stopped(design,0,enqueues[-1]["copies"]);p.wait_for_function("!busy")
            assert p.locator("#go").get_attribute("aria-describedby")=="voiceDesignRequirement" and not p.locator("#ttsStopHint").count()
            click_page(p,"speech");assert p.locator("#turns textarea").first.input_value()=="Original queued cancellation."
            # The restored history still contains exactly the saved receipts.
            p.evaluate("storage.flush()");p.reload();p.locator("#turns textarea").first.wait_for();assert p.evaluate("ids=>ids.every(id=>takes.some(t=>t.id===id))",saved);assert not errors,errors
            assert not model_actions,model_actions
            print("PASS",lang,"visible and accessible GPU-memory hint without model commands,","single stop, failed request retry, duplicate suppression, delayed completed receipts, explicit queue next, preparing and pre-dispatch stop, voice design, exact saved WAV and 1366/390/320",flush=True);browser.close()
        finally:
            app.terminate();app.wait(timeout=10);backend.shutdown();backend.server_close()
print("PASS actual Guppy Chromium with controlled external drain fallback, not native cancellation")
