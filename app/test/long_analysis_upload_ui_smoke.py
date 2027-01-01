"""Actual stock Guppy browser file selection (large sparse technical PCM).
No model load, native inference or user media. Actual binary upload and
registered source bytes; VAD/diar native player full-recording fallback.
"""
import hashlib,json,os,socket,struct,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route,mobile_task
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
def api(base,route):return json.load(urlopen(base+"/api/"+route,timeout=5))
def hashfile(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for chunk in iter(lambda:f.read(256*1024),b''):h.update(chunk)
    return h.hexdigest()
def sparse(file,rate,channels,seconds):
    size=rate*channels*seconds*2
    with file.open('wb') as f:
        f.write(struct.pack("<4sI4s4sIHHIIHH4sI",b"RIFF",size+36,b"WAVE",b"fmt ",16,1,channels,rate,rate*channels*2,channels*2,16,b"data",size))
        f.write(b"\x01\x02");f.seek(size+42);f.write(b"\x02\x01")
    return file.stat().st_size,hashfile(file)
for lang in ("ru","en"):
    with tempfile.TemporaryDirectory(prefix="guppy-long-analysis-ui-") as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/"state";root.mkdir();large=temp/"long-stereo.wav";size,sha=sparse(large,192000,2,36);assert size>25*1024*1024
        p=port();base=f"http://127.0.0.1:{p}";app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(p),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine"),"GUPPY_ENGINE_PORT":str(port())},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        try:
            for _ in range(250):
                try:
                    if api(base,"install")["ready"]:break
                except OSError:pass
                if app.poll() is not None:raise RuntimeError(app.stderr.read().decode())
                time.sleep(.04)
            else:raise RuntimeError("Server unavailable")
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));page=browser.new_page(locale="ru-RU" if lang=="ru" else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if lang=="ru" else "dark")
            page.set_default_timeout(12000);errors=[];writes=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:writes.append(r.url) if r.method=="POST" else None)
            page.goto(base);page.locator("#turns textarea").first.wait_for()
            for task,prefix,snapshot,endpoint,kind in [("asr","asr","asrSnapshot","asr","asr-inputs"),("vad","tool","toolSnapshot","tools","tool-inputs"),("diar","diar","diarSnapshot","tools/diarization","tool-inputs")]:
                click_route(page,task);page.locator(f"#{prefix}File").wait_for();page.wait_for_function(f"{snapshot}?.{'selectionToken' if task=='asr' else 'draftToken'}")
                label=page.locator(f"#{prefix}Draft").inner_text();assert "25 MB" not in label and "25 МБ" not in label and ('длительные записи' if lang=="ru" else 'long recordings') in label
                with page.expect_response(lambda r:r.request.method=="POST" and "/upload-wav?" in r.url) as received:page.locator(f"#{prefix}File").set_input_files(str(large))
                assert received.value.status==200,received.value.text()
                page.wait_for_function(f'{snapshot}.source?.name==="long-stereo.wav" && !{prefix}Busy')
                source=api(base,endpoint)["source"];assert source["sha"]==sha and source["size"]==size and source["duration"]==36
                assert hashfile(root/kind/(source["id"]+".wav"))==sha and page.locator(f"#{prefix}Run").is_disabled()
                page.wait_for_function(f'Number.isFinite(document.querySelector("#{prefix}Audio")?.duration) && Math.abs(document.querySelector("#{prefix}Audio").duration-36)<.002')
                if task!="asr":
                    page.locator(".markedPlay").wait_for();page.wait_for_function('!document.querySelector(".markedPlay").disabled')
                    page.locator(".markedPlay").click();page.wait_for_function(f'!document.querySelector("#{prefix}Audio").paused');page.locator(".markedPlay").click();page.wait_for_function(f'document.querySelector("#{prefix}Audio").paused')
                for width in (1366,390,320):
                    page.set_viewport_size({"width":width,"height":844 if width<851 else 768})
                    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                    assert page.locator(f"#{prefix}Draft").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    if width<851:assert mobile_task(page).is_visible()
                page.set_viewport_size({"width":1366,"height":768});page.wait_for_timeout(200)
            assert not [r for r in writes if r.endswith("/api/model") or r.endswith("/start")],writes
            assert not errors,errors;browser.close();print(f"PASS {lang} actual ASR/VAD/diar >25MiB browser file chooser, exact WAV/full playback, 1366/390/320, no hidden model/inference",flush=True)
        finally:
            app.terminate();app.wait(timeout=10)
