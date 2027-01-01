"""Actual Guppy HTTP UI. Only native readiness and producer are controlled.
Mono technical fixture, no real model/emulated speed/quality claims."""
import base64, hashlib, json, os, socket, struct, subprocess, tempfile, threading, time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route,mobile_task

repo=Path(__file__).resolve().parents[2]
def free_port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def sha(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
for lang in ("ru","en"):
    with tempfile.TemporaryDirectory(prefix="guppy-long-isolation-ui-") as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/"state";root.mkdir();original=temp/"original.wav";n=301*48000*2
        with original.open('wb') as f:
            f.write(struct.pack("<4sI4s4sIHHIIHH4sI",b"RIFF",36+n,b"WAVE",b"fmt ",16,1,1,48000,96000,2,16,b"data",n));f.write(b"\x01\x02");f.seek(n+42);f.write(b"\x03\x04")
        received=[];original_sha=sha(original)
        class Native(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_POST(self):
                assert self.path=="/v1/tasks/run"
                body=json.loads(self.rfile.read(int(self.headers['Content-Length'])));request=body["request"];source=Path(request["audio"])
                assert set(request)=={"audio","options"} and request["options"]=={} and source.name=="input.wav" and source.parent.parent==root
                assert sha(source)==original_sha;received.append(str(source))
                self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers();self.wfile.write(b'{"sample_rate":48000,"channels":1,"audio":"')
                with source.open('rb') as f:
                    while True:
                        chunk=f.read(65535)
                        if not chunk:break
                        self.wfile.write(base64.b64encode(chunk))
                self.wfile.write(b'"}')
        native=ThreadingHTTPServer(("127.0.0.1",0),Native);threading.Thread(target=native.serve_forever,daemon=True).start()
        port=free_port();base=f"http://127.0.0.1:{port}";env={**os.environ,"GUPPY_TEST_ISOLATION_UI":"1","PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":"fixture-no-weights","GUPPY_ENGINE_PORT":str(native.server_address[1])}
        app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/long-audio-managed-model.mjs"),str(repo/"app/server.mjs")],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        try:
            for _ in range(250):
                try:
                    if json.load(urlopen(base+"/api/install",timeout=1))["ready"]:break
                except OSError:pass
                if app.poll() is not None:raise RuntimeError(app.stderr.read().decode())
                time.sleep(.04)
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            page=browser.new_page(locale="ru-RU" if lang=="ru" else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if lang=="ru" else "dark",accept_downloads=True)
            errors=[];writes=[];page.set_default_timeout(15000)
            page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:writes.append(r.url) if r.method=="POST" else None)
            page.goto(base);page.locator("#turns textarea").first.wait_for();click_route(page,"s2s");page.wait_for_function("isolationSnapshot?.draftToken")
            hint=page.locator("#isolationDraft").inner_text();assert ("длительные записи" if lang=="ru" else "long recordings") in hint and "25 MB" not in hint and "25 МБ" not in hint
            with page.expect_response(lambda r:r.request.method=="POST" and "/isolation/upload-wav?" in r.url) as upload:page.locator("#isolationFile").set_input_files(str(original))
            assert upload.value.status==200,upload.value.text()
            page.wait_for_function("isolationSnapshot.source?.duration===301 && !document.querySelector('#isolationRun').disabled")
            assert received==[];page.locator("#isolationRun").click();page.locator("#isolationResult").wait_for();page.wait_for_function("!isolationBusy && isolationSnapshot.draft.job.state==='ready'")
            snap=page.evaluate("isolationSnapshot");result=snap["result"];assert len(received)==1 and result["output"]["sha"]==original_sha and result["sourceId"]==snap["source"]["id"]
            for width in (1366,390,320):
                page.set_viewport_size({"width":width,"height":844 if width<851 else 768})
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1") and page.locator("#isolationDraft").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                if width<851:assert mobile_task(page).is_visible()
            page.wait_for_function("['#isolationSourceAudio','#isolationOutputAudio'].every(id=>Math.abs(document.querySelector(id).duration-301)<.002)")
            page.locator("#isolationOutputAudio").evaluate("e=>e.play()");page.wait_for_function("!document.querySelector('#isolationOutputAudio').paused")
            page.locator("#isolationSourceAudio").evaluate("e=>e.play()");page.wait_for_function("document.querySelector('#isolationOutputAudio').paused");page.locator("#isolationSourceAudio").evaluate("e=>e.pause()")
            with page.expect_download() as downloaded:page.locator("#isolationExport").click()
            assert downloaded.value.suggested_filename=="original-isolated.wav" and sha(Path(downloaded.value.path()))==original_sha
            page.locator("#isolationToAsr").click();page.wait_for_function("isAsrStudio() && asrSnapshot?.draft?.sourceKind==='tool-outputs'")
            assert page.evaluate("asrSnapshot.draft.sourceReceipt.sha")==original_sha and len(received)==1 and page.locator("#asrRun").is_disabled()
            assert not [r for r in writes if r.endswith("/api/model") or r.endswith("/api/asr/start")] and not errors,(errors,writes)
            browser.close();print(f"PASS {lang} actual file chooser >25 MiB/301s, stock Run, original + 48k mono playback, direct export SHA, explicit ASR handoff; 1366/390/320; local synthetic native fixture",flush=True)
        finally:
            app.terminate();app.wait(timeout=10);native.shutdown();native.server_close()
