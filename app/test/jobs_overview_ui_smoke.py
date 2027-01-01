"""Real localhost and Chromium. Synthetic retained metadata, controlled local
external HTTP test backend emits only a technical PCM16 signal; no models."""
import io,json,math,os,queue,socket,sqlite3,struct,subprocess,tempfile,threading,time,uuid,wave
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
with tempfile.TemporaryDirectory(prefix="guppy-jobs-ui-") as raw,sync_playwright() as pw:
    temp=Path(raw);root=temp/"state";fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/jobs-overview-state.mjs"),str(root),"104"]))
    # Inject a deliberately inconsistent persisted ready receipt in this
    # disposable state; the UI must not call it completed.
    with sqlite3.connect(root/"guppy.db") as db:
        draft=json.loads(db.execute("SELECT value FROM config WHERE key='toolDraft:vad'").fetchone()[0]);draft["resultId"]=str(uuid.uuid4())
        db.execute("UPDATE config SET value=? WHERE key='toolDraft:vad'",(json.dumps(draft),))
    backend=ThreadingHTTPServer(("127.0.0.1",0),LocalFixture);thread=threading.Thread(target=backend.serve_forever,daemon=True);thread.start()
    port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for i in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("Guppy unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";context=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];overview_requests=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            def on_request(r):
                if "/api/jobs-overview" in r.url:overview_requests.append(r.url)
                if r.url.endswith("/api/model") and r.method=="POST":model_actions.append(r.post_data_json)
            page.on("request",on_request)
            page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready")
            assert page.locator("nav [data-page]").count()==6 and page.locator("#queueBadge").is_visible()
            assert not page.locator("#queueBadge .jobsCount").count()
            page.locator("#queueBadge").click();page.wait_for_function("document.querySelectorAll('#jobsRecentList .jobsRow').length===24")
            assert page.locator("#jobsRecentCount").inner_text().endswith("24/100")
            assert page.locator("#jobsFileList .jobsRow").count()==5
            def entry(job):return page.locator('[data-job-id="'+job+'"]')
            def expect(job,state):page.wait_for_selector('[data-job-id="'+job+'"][data-job-state="'+state+'"]')
            expect(fixture["done"],"done");expect(fixture["failed"],"error")
            assert "1/3" in entry(fixture["failed"]).inner_text()
            assert ("Запуск: " if ru else "Started: ") not in entry(fixture["done"]).inner_text()
            assert not page.locator("#jobsRetry").is_visible() and not page.locator("#jobsActiveSection").is_visible() and not page.locator("#jobsActiveMore").is_visible()
            page.locator("#jobsFileTab").click();expect(fixture["jobs"]["diar"],"error");expect(fixture["jobs"]["vad"],"unknown")
            assert ("Сохранённые результаты не подтверждены" if ru else "Saved results not confirmed") in entry(fixture["jobs"]["vad"]).inner_text()
            assert ("прервана" if ru else "Interrupted") in entry(fixture["jobs"]["diar"]).inner_text()
            assert ("Запуск: " if ru else "Started: ") in entry(fixture["jobs"]["asr"]).inner_text()
            assert not any(x in page.locator("#jobsOverview").inner_text() for x in ["PRIVATE_PROMPT_DO_NOT_EXPOSE","RAW_ERROR_DO_NOT_EXPOSE","/private/","%"])
            screenshot(page,"jobs-file-desktop-"+lang+".png")
            page.locator("#jobsSpeechTab").click();screenshot(page,"jobs-recent-desktop-"+lang+".png")
            page.locator("#jobsRecentMore").click();page.wait_for_function("document.querySelectorAll('#jobsRecentList .jobsRow').length===48")
            assert page.locator("#jobsRecentCount").inner_text().endswith("48/100")
            page.keyboard.press("Escape");page.wait_for_selector("#jobsOverview",state="detached");assert page.locator("#queueBadge").evaluate("e=>document.activeElement===e")
            n=len(overview_requests);page.wait_for_timeout(3400);assert len(overview_requests)==n,"jobs overview must stop polling when closed"
            # Every width uses the same existing header/nav, no added side
            # navigation and no overflow in the real dialog.
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844})
                page.locator("#queueBadge").click();page.wait_for_selector("#jobsRecentList .jobsRow")
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert page.locator("#jobs").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert page.locator("#jobsRecentMore").bounding_box()["height"]>=44
                screenshot(page,f"jobs-mobile{width}-{lang}.png")
                page.locator("#jobsFileTab").click();assert page.locator("#jobsFileSection").is_visible();screenshot(page,f"jobs-file-mobile{width}-{lang}.png")
                page.keyboard.press("Escape");page.wait_for_selector("#jobsOverview",state="detached")
            page.set_viewport_size({"width":1366,"height":768})
            # Open and close during a real but delayed GET; unrelated dialog
            # must not be overwritten when the old response arrives.
            page.evaluate("""() => {const real=window.fetch;let once=true;window.fetch=async (u,o)=>{const r=await real(u,o);if(once&&typeof u==='string'&&u.includes('/api/jobs-overview')){once=false;await new Promise(ok=>setTimeout(ok,800));}return r;};}""")
            page.locator("#queueBadge").click();page.wait_for_selector("#jobsOverview")
            page.wait_for_timeout(100);page.keyboard.press("Escape");page.evaluate("help()");page.wait_for_selector("dialog h2")
            page.wait_for_timeout(1000);assert not page.locator("#jobsOverview").count() and ("Как использовать теги" if ru else "Using audio tags") in page.locator("dialog h2").inner_text()
            page.keyboard.press("Escape")
            if ru:
                # The existing TTS editor submit and Stop current generation
                # really drive the queue, while the independent read-only
                # dialog observes real server state under a controlled
                # local technical-WAV backend.
                text=page.locator("#turns textarea").first;text.fill("PRIVATE_PROMPT_DO_NOT_EXPOSE")
                page.locator("#controls").click();page.locator("#takeCount").select_option("3")
                page.locator("#go").click();gate=waiting.get(timeout=10);first=page.evaluate("jobs.at(-1).id")
                page.wait_for_selector("#go[data-action=stop]");page.locator("#queueBadge").click();expect(first,"running");assert page.locator("#jobsActiveSection").is_visible()
                assert "0/3" in entry(first).inner_text()
                second=str(uuid.uuid4());req(url,"/api/enqueue",{"id":second,"workspace":fixture["workspace"],"body":{"lines":[{"text":"Second fixture","voice":""}]},"copies":1,"first":None,"dest":"result"})
                expect(second,"waiting")
                assert "0/1" in entry(second).inner_text()
                page.wait_for_function("document.querySelector('#queueBadge .jobsCount')?.textContent==='2'")
                screenshot(page,"jobs-active-desktop-ru.png")
                gate.set();gate=waiting.get(timeout=10)
                page.wait_for_function("document.querySelector('[data-job-id="+json.dumps(first)+"]')?.textContent.includes('1/3')")
                page.keyboard.press("Escape");page.wait_for_selector("#jobsOverview",state="detached");page.locator("#go").click()
                page.locator("#queueBadge").click();expect(first,"stopping");assert "1/3" in entry(first).inner_text()
                gate.set();gate=waiting.get(timeout=10);expect(first,"stopped");assert "1/3" in entry(first).inner_text();expect(second,"running")
                gate.set();expect(second,"done");assert "1/1" in entry(second).inner_text()
                assert len(native_requests)==3
                # Actual ignored take registration now atomically fails the
                # current receipt. No new registered or unpublished owned WAV
                # remains, and Jobs shows truthful saved error 0/1.
                before_files=sorted(f.name for f in (root/"takes").glob("*.wav"))
                third=str(uuid.uuid4());req(url,"/api/enqueue",{"id":third,"workspace":fixture["workspace"],"body":{"lines":[{"text":"Receipt fault fixture","voice":""}]},"copies":1,"first":None,"dest":"result"})
                gate=waiting.get(timeout=10);expect(third,"running")
                with sqlite3.connect(root/"guppy.db") as db:
                    before_count=db.execute("SELECT count(*) FROM media WHERE kind='takes'").fetchone()[0]
                    db.execute("CREATE TRIGGER ignore_fixture_take BEFORE INSERT ON media WHEN NEW.kind='takes' BEGIN SELECT RAISE(IGNORE); END")
                gate.set()
                expect(third,"error");assert "0/1" in entry(third).inner_text() and "1/1" not in entry(third).inner_text()
                with sqlite3.connect(root/"guppy.db") as db:
                    job=json.loads(db.execute("SELECT value FROM jobs WHERE id=?",(third,)).fetchone()[0]);assert job["state"]=="error" and job["results"]==[]
                    assert db.execute("SELECT count(*) FROM media WHERE kind='takes'").fetchone()[0]==before_count
                    db.execute("DROP TRIGGER ignore_fixture_take")
                assert sorted(f.name for f in (root/"takes").glob("*.wav"))==before_files
                screenshot(page,"jobs-receipt-error-ru.png")
                assert not any(x in page.locator("#jobsOverview").inner_text() for x in ["PRIVATE_PROMPT_DO_NOT_EXPOSE","RAW_ERROR_DO_NOT_EXPOSE","/private/"])
                page.keyboard.press("Escape");page.wait_for_selector("#jobsOverview",state="detached")
                page.reload();page.wait_for_selector("#queueBadge");page.locator("#queueBadge").click();expect(first,"stopped");expect(second,"done");expect(third,"error");page.keyboard.press("Escape")
            # Library still has six nav and its previous default mode, no
            # output copy, no model actions from opening Jobs.
            click_page(page,"history");page.wait_for_selector("#historyCards")
            assert page.locator(".historyModes button").first.get_attribute("aria-pressed")=="true"
            assert not model_actions and not errors,(model_actions,errors)
            print("PASS",lang,"1366/390/320 retained history and task states, bounded recent, honest counts, no raw error/prompt, closed polling/focus, stale response, existing History",flush=True)
            context.close()
        browser.close();print("PASS actual local queue via existing editor: running 0/3 → 1/3, second queued, Stop requested → 1/3 stopped, next done 1/1, retained after reload, ignored registration rolls back to saved error 0/1; technical WAV fixture, no real model",flush=True)
    finally:
        app.terminate();app.wait(timeout=10);backend.shutdown();backend.server_close()
