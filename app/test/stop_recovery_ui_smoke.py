"""Actual Guppy processes + Chromium + controlled external engine.
SIGKILL/restart only disposable local Guppy instances. Engine continues
holding the old request until the test releases it; no model/weights/music.
"""
import io,json,os,queue,socket,sqlite3,struct,subprocess,tempfile,threading,time,uuid,wave
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def http(url,endpoint,body=None):
    request=Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"})
    try:
        with urlopen(request,timeout=4) as r:return r.status,json.load(r)
    except HTTPError as e:return e.code,json.load(e)
def req(url,endpoint,body=None):
    status,data=http(url,endpoint,body);assert status==200,(endpoint,status,data);return data
pcm=b"".join(struct.pack("<h",400 if i%71<30 else -300) for i in range(24000))
with io.BytesIO() as raw:
    with wave.open(raw,"wb") as w:w.setparams((1,2,24000,0,"NONE","not compressed"));w.writeframes(pcm)
    wav=raw.getvalue()
class Engine(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send(self,status,content_type,body):
        self.send_response(status);self.send_header("Content-Type",content_type);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
    def do_GET(self):
        if self.path.startswith("/v1/models"):self.send(200,"application/json",b'{"data":[{"id":"drama3","loaded":true}]}')
        else:self.send(404,"application/json",b"{}")
    def do_POST(self):
        if self.path!="/v1/audio/speech":self.send(404,"application/json",b"{}");return
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        item={"gate":threading.Event(),"settled":threading.Event(),"body":body}
        with self.server.guard:
            self.server.calls.append(item);self.server.active+=1;self.server.peak=max(self.server.peak,self.server.active)
        self.server.pending.put(item)
        try:
            if not item["gate"].wait(90):self.send(500,"application/json",b'{"error":"Fixture timeout"}');return
            self.send(200,"audio/wav",wav)
        except (BrokenPipeError,ConnectionResetError):
            pass # The actual old Guppy process was killed, not the engine.
        finally:
            with self.server.guard:self.server.active-=1
            item["settled"].set()
def screenshot(p,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);p.screenshot(path=str(Path(shots)/name))
for lang in ("ru","en"):
    ru=lang=="ru";print(lang,flush=True)
    with tempfile.TemporaryDirectory(prefix="guppy-recovery-ui-") as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/"state";root.mkdir();fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/jobs-overview-state.mjs"),str(root),"3"]))
        backend=ThreadingHTTPServer(("127.0.0.1",0),Engine);backend.guard=threading.Lock();backend.calls=[];backend.pending=queue.Queue();backend.active=0;backend.peak=0;threading.Thread(target=backend.serve_forever,daemon=True).start()
        port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""};app=None
        def start():
            process=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for _ in range(250):
                try:
                    if req(url,"/api/install")["ready"]:return process
                except (OSError,AssertionError):pass
                if process.poll() is not None:raise RuntimeError(process.stderr.read().decode())
                time.sleep(.04)
            process.kill();process.wait();raise RuntimeError("Guppy unavailable")
        def kill(process):process.kill();process.wait(timeout=10)
        def job(id):
            with sqlite3.connect(root/"guppy.db") as db:
                row=db.execute("SELECT value FROM jobs WHERE id=?",(id,)).fetchone()
            return json.loads(row[0]) if row else None
        try:
            app=start();browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));p=browser.new_page(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
            p.set_default_timeout(16000);errors=[];enqueues=[];acks=[];stops=[];reads=[]
            p.on("pageerror",lambda e:errors.append(str(e)))
            def observe(r):
                if r.method!="POST":return
                for endpoint,items in [("/api/enqueue",enqueues),("/api/stop-recovery",acks),("/api/stop",stops),("/api/job-take",reads)]:
                    if r.url.endswith(endpoint):items.append(r.post_data_json)
            p.on("request",observe)
            def wait_job(id,state):
                for _ in range(240):
                    j=job(id)
                    if j and j["state"]==state:return j
                    p.wait_for_timeout(50)
                raise AssertionError((id,state,job(id)))
            def recovery():return req(url,"/api/status")["generationRecovery"]
            def wait_barrier(id=None):
                p.wait_for_function("generationRecoveryRecord!==null&&!generationRecoveryStale")
                r=recovery();assert r and (id is None or r["id"]==id);return r
            def width(w):p.set_viewport_size({"width":w,"height":844 if w<851 else 768});p.wait_for_timeout(100)
            def snap(name,sel="#generationRecoveryStudio"):
                box=p.locator(sel);box.wait_for(state="visible");box.scroll_into_view_if_needed()
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1") and box.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                button=box.locator("button").last;b=button.bounding_box();assert b and b["height"]>=44 and b["x"]>=0 and b["x"]+b["width"]<=p.viewport_size["width"]+1
                screenshot(p,f"{lang}-{p.viewport_size['width']}-{name}.png")
            def queue_next(text):
                p.locator("#turns textarea").first.fill(text)
                with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/enqueue")) as sent:p.locator("#queueNext").click()
                id=sent.value.post_data_json["id"];assert sent.value.post_data_json["interruptible"] is True;wait_job(id,"waiting");return id
            p.goto(url);p.locator("#turns textarea").first.wait_for();p.wait_for_function("modelInfo?.external&&modelInfo.ready")
            p.locator("#controls").click();p.locator("#takeCount").select_option("1")
            p.locator("#turns textarea").first.fill("Original recovery request.")
            with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/enqueue")) as sent:p.locator("#go").click()
            old=sent.value.post_data_json["id"];original=backend.pending.get(timeout=10);p.locator("#go[data-action=stop]").wait_for()
            next1=queue_next("Original queued request one.");next2=queue_next("Original queued request two.");assert len(backend.calls)==1
            p.locator("#go").click();p.wait_for_function("pending()[0]?.stopReply?.state==='stopping'");assert job(old)["nativeInFlight"]
            # Keep the SAME browser tab while killing only the original
            # Guppy process. The external request remains held and active.
            kill(app);app=None;p.wait_for_function("generationRecoveryBlocked()&&jobs.find(j=>j.id==="+json.dumps(old)+").reconnecting")
            assert p.evaluate("ids=>ids.every(id=>jobs.find(j=>j.id===id)?.state==='waiting')",[next1,next2]) and p.locator("#go").is_disabled()
            assert ("Статус запроса неизвестен" if ru else "Request status is unknown") in p.locator("#generationRecoveryStudio").inner_text()
            assert len(backend.calls)==1 and backend.active==1 and len(enqueues)==3
            app=start();barrier=wait_barrier();id=barrier["id"];assert barrier["kind"]=="external" and barrier["jobId"]==old and not barrier.get("active")
            assert req(url,"/api/status")["ready"] is False
            p.wait_for_function("jobs.find(j=>j.id==="+json.dumps(old)+")?.state==='error'&&pending()[0]?.id==="+json.dumps(next1)+"&&!pending()[0].reconnecting")
            assert wait_job(old,"error")["results"]==[] and wait_job(next1,"waiting")["results"]==[] and job(next2)["state"]=="waiting"
            assert len(backend.calls)==1 and backend.active==1 and not p.locator("#queueNext").count() and ("Ожидает восстановления" if ru else "Waiting for recovery") in p.locator("#go").inner_text()
            for w in (1366,390,320):width(w);snap("paused");assert p.locator("#go").is_enabled() and not p.locator("#queueNext").count()
            width(1366)
            # Even a direct attempt at a new job must not be admitted.
            bad=str(uuid.uuid4());code,_=http(url,"/api/enqueue",{"id":bad,"workspace":fixture["workspace"],"body":{"lines":[{"text":"Must not run","voice":""}]},"copies":1,"first":None,"dest":"result","interruptible":True});assert code==409 and job(bad) is None
            before=len(enqueues);p.evaluate("generate()");p.wait_for_timeout(100);assert len(enqueues)==before and len(backend.calls)==1
            p.locator("#queueBadge").click();p.locator("#jobsRecoverySlot button").wait_for();p.locator('[data-job-id="'+old+'"][data-job-state=error]').wait_for()
            assert ("Завершение не подтверждено" if ru else "Completion unconfirmed") in p.locator('[data-job-id="'+old+'"]').inner_text()
            assert ("На паузе" if ru else "Paused") in p.locator('[data-job-id="'+next1+'"]').inner_text()
            for w in (1366,390,320):width(w);snap("jobs-paused","#generationRecoveryJobs")
            # Deliberate user confirmation, and no accidental checkbox or
            # cancel submission; second dialog preserves Jobs underneath.
            p.locator("#generationRecoveryJobs button").click();confirm=p.locator("dialog.generationRecoveryConfirm");confirm.wait_for();submit=confirm.locator('button[type="submit"]');check=confirm.locator("input")
            assert submit.is_disabled() and not check.is_checked() and ("самом сервере" if ru else "engine itself") in confirm.inner_text()
            for w in (320,390,1366):
                width(w);assert confirm.evaluate("e=>e.scrollWidth<=e.clientWidth+1&&e.getBoundingClientRect().right<=innerWidth+1");assert submit.bounding_box()["height"]>=44;screenshot(p,f"{lang}-{w}-confirm.png")
            confirm.locator("[data-cancel]").click();assert len(acks)==0 and p.locator("#jobsOverview").is_visible()
            # A stale/simulated active owner status cannot be acknowledged.
            p.locator("#generationRecoveryJobs button").click();check.check();assert submit.is_enabled()
            def active_status(route):
                state=route.fetch().json();state["generationRecovery"]={**state["generationRecovery"],"active":True};route.fulfill(json=state)
            p.route("**/api/status",active_status);p.evaluate("refreshModel()");p.wait_for_function("generationRecoveryRecord?.active===true")
            assert submit.is_disabled() and check.is_disabled() and not check.is_checked();submit.evaluate("e=>e.click()");assert len(acks)==0
            confirm.locator("[data-cancel]").click();assert ("Другая копия Guppy" if ru else "Another Guppy instance") in p.locator("#generationRecoveryJobs").inner_text();snap("another-instance","#generationRecoveryJobs")
            p.unroute("**/api/status",active_status);p.evaluate("refreshModel()");p.wait_for_function("!generationRecoveryRecord?.active")
            p.locator("#generationRecoveryJobs button").click();check.check()
            def failed_status(route):route.fulfill(status=503,json={"error":"Fixture unavailable"})
            p.route("**/api/status",failed_status);p.evaluate("refreshGenerationRecovery()");p.wait_for_function("generationRecoveryStale");assert submit.is_disabled() and not check.is_checked();submit.evaluate("e=>e.click()");assert len(acks)==0
            p.unroute("**/api/status",failed_status);p.evaluate("refreshGenerationRecovery()");wait_barrier(id);assert not check.is_checked() and submit.is_disabled()
            confirm.locator("[data-cancel]").click();p.keyboard.press("Escape");p.locator("#jobsOverview").wait_for(state="detached")
            # Repeated actual restart in same browser while waiting. The old
            # native request is still in flight, no new native dispatch.
            kill(app);app=None;p.wait_for_function("jobs.find(j=>j.id==="+json.dumps(next1)+")?.reconnecting");app=start();wait_barrier(id)
            p.wait_for_function("pending()[0]?.id==="+json.dumps(next1)+"&&!pending()[0].reconnecting")
            assert job(next1)["state"]=="waiting" and job(next2)["state"]=="waiting" and len(backend.calls)==1 and backend.active==1
            # A stale backend ID is rejected and cannot clear the barrier.
            code,_=http(url,"/api/stop-recovery",{"id":str(uuid.uuid4()),"confirm":True});assert code==409 and recovery()["id"]==id
            # Cancel one exact waiting job, not the unresolved engine request
            # or its later intentional neighbor.
            p.locator("#go").click();wait_job(next1,"stopped");p.wait_for_function("jobs.find(j=>j.id==="+json.dumps(next1)+")?.state==='stopped'&&pending()[0]?.id==="+json.dumps(next2))
            assert job(next2)["state"]=="waiting" and len(backend.calls)==1 and stops[-1]=={"id":next1,"mode":"now"}
            # Late response belongs to the dead socket. It does NOT prove
            # settlement to the surviving Guppy or auto-resume its queue.
            original["gate"].set();assert original["settled"].wait(5);p.wait_for_timeout(400);assert backend.active==0 and len(backend.calls)==1 and recovery()["id"]==id and job(next2)["state"]=="waiting"
            # Stale/late status replacement while confirmation open invalidates
            # the old manual checkbox. This is a controlled status response,
            # while the eventual valid POST reaches the actual server.
            p.locator("#generationRecoveryStudio button").click();check.check();foreign=str(uuid.uuid4())
            def stale_status(route):
                state=route.fetch().json();state["generationRecovery"]={**state["generationRecovery"],"id":foreign};route.fulfill(json=state)
            p.route("**/api/status",stale_status);p.evaluate("refreshModel()");p.wait_for_function("generationRecoveryRecord?.id==="+json.dumps(foreign));assert submit.is_disabled() and not check.is_checked();assert len(acks)==0
            p.unroute("**/api/status",stale_status);p.evaluate("refreshModel()");wait_barrier(id);assert not check.is_checked();confirm.locator("[data-cancel]").click()
            # Only now has the operator actually observed the old engine
            # request end. Explicit confirmation permits the retained next.
            p.locator("#generationRecoveryStudio button").click();check.check()
            with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/stop-recovery")) as accepted:submit.click()
            assert accepted.value.post_data_json=={"id":id,"confirm":True};following=backend.pending.get(timeout=10)
            p.wait_for_function("generationRecoveryRecord===null&&!generationRecoveryStale");p.locator("#generationRecoveryStudio").wait_for(state="detached")
            assert len(acks)==1 and len(enqueues)==3 and len(backend.calls)==2 and backend.peak==1
            following["gate"].set();assert following["settled"].wait(5);saved=wait_job(next2,"done")["results"];assert len(saved)==1
            p.wait_for_function("!busy");assert p.evaluate("result?.id")==saved[0]["id"] and (root/"takes"/(saved[0]["id"]+".wav")).is_file()
            assert job(old)["state"]=="error" and job(old)["results"]==[] and job(next1)["results"]==[] and recovery() is None
            # A later restart cannot recreate the gate or rerun completed work.
            kill(app);app=None;app=start();assert recovery() is None;p.reload();p.locator("#go[data-action=generate]").wait_for();assert not p.locator("#generationRecoveryStudio").count() and p.evaluate("result?.id")==saved[0]["id"] and len(backend.calls)==2 and not errors,errors
            # A second crash with no waiting jobs must show a disabled
            # primary, not imply that Generate can safely launch anything.
            p.locator("#turns textarea").first.fill("Original recovery with no waiting jobs.")
            with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/enqueue")) as sent:p.locator("#go").click()
            lone=sent.value.post_data_json["id"];last_native=backend.pending.get(timeout=10);kill(app);app=None;p.wait_for_function("pending()[0]?.reconnecting===true");app=start();lone_barrier=wait_barrier();assert lone_barrier["jobId"]==lone
            p.wait_for_function("!busy");assert p.locator("#go[data-action=recovery]").is_disabled() and not p.locator("#queueNext").count()
            before=len(enqueues);p.locator("#go").evaluate("e=>e.click()");p.keyboard.press("Control+Enter");p.wait_for_timeout(100);assert len(enqueues)==before and len(backend.calls)==3
            # The same conditional banner travels with the Studio task;
            # direct clone preview is blocked, but forms/drafts stay intact.
            click_page(p,"design");p.locator('[onclick="createTab(\'design\')"]').click();p.locator("#go[data-action=recovery]").wait_for();assert p.locator("#go").is_disabled();p.locator('[onclick="createTab(\'clone\')"]').click();p.locator("#cloneTest").wait_for();assert p.locator("#cloneTest").is_disabled();width(320);snap("clone-paused");width(1366)
            click_page(p,"speech");p.locator("#go[data-action=recovery]").wait_for();assert p.locator("#turns textarea").first.input_value()=="Original recovery with no waiting jobs."
            last_native["gate"].set();assert last_native["settled"].wait(5);assert recovery()["id"]==lone_barrier["id"]
            # Actual acknowledgement can commit before the response is lost.
            # A fresh status, never an automatic POST retry, resolves that.
            def lost_ack(route):
                response=route.fetch();assert response.ok and response.json()=={"recovered":True};route.abort("connectionreset")
            p.route("**/api/stop-recovery",lost_ack);p.locator("#generationRecoveryStudio button").click();check.check();submit.click();p.wait_for_function("generationRecoveryRecord===null&&!generationRecoveryStale");confirm.wait_for(state="detached");p.unroute("**/api/stop-recovery",lost_ack)
            p.locator("#go[data-action=generate]").wait_for();assert len(acks)==2 and len(backend.calls)==3 and backend.peak==1 and p.evaluate("result?.id")==saved[0]["id"] and job(lone)["state"]=="error" and job(lone)["results"]==[]
            # The opposite crash boundary: the exact take committed and
            # its lease settled, but the client loses the final HTTP response.
            # A controlled TypeError at the browser fetch boundary plus an
            # actual process restart must recover that persisted receipt,
            # without a new recovery barrier or another native request.
            p.evaluate("""() => {const real=fetch;window.loseCompleted=true;window.fetch=async (u,o)=>{const response=await real(u,o);if(window.loseCompleted&&String(u).endsWith('/api/job-take')){window.loseCompleted=false;window.completedReceipt=await response.clone().json();await new Promise(ok=>window.releaseCompleted=ok);throw new TypeError('Controlled lost final response');}return response;};}""")
            p.locator("#turns textarea").first.fill("Original committed response recovery.")
            with p.expect_request(lambda r:r.method=="POST" and r.url.endswith("/api/enqueue")) as sent:p.locator("#go").click()
            committed=sent.value.post_data_json["id"];commit_gate=backend.pending.get(timeout=10);commit_gate["gate"].set();assert commit_gate["settled"].wait(5);p.wait_for_function("typeof releaseCompleted==='function'")
            exact=wait_job(committed,"done")["results"][0]["id"];assert p.evaluate("completedReceipt.id")==exact and recovery() is None
            kill(app);app=None;p.evaluate("releaseCompleted()");p.wait_for_function("pending()[0]?.reconnecting===true");app=start()
            p.wait_for_function("!busy");assert p.evaluate("result?.id")==exact and p.locator("#turns textarea").first.input_value()=="Original committed response recovery." and recovery() is None
            assert len(backend.calls)==4 and backend.peak==1 and len(enqueues)==5 and len(acks)==2 and Path(root/"takes"/(exact+".wav")).is_file()
            # Read-only same-job subscriptions, not a second enqueue/inference.
            assert all(x["id"] in (old,next1,next2,lone,committed) for x in reads) and any(x=={"id":old,"index":0,"live":False} for x in reads) and any(x=={"id":committed,"index":0,"live":False} for x in reads)
            print("PASS",lang,"same browser SIGKILL/restart twice, exact paused queue, stale/active/failed status guards, late old response, explicit operator ack once, cancel exact waiting job, no overlap or duplicate inference, retained WAV, lost committed receipt, no-wait/clone guard, 1366/390/320",flush=True);browser.close()
        finally:
            if app and app.poll() is None:kill(app)
            for item in backend.calls:item["gate"].set()
            backend.shutdown();backend.server_close()
print("PASS real Guppy recovery across actual process restart with controlled external engine; no model inference")
