"""Real Guppy HTTP + Chromium, own technical PCM and controlled ASR records.
No native model inference: validates exact persisted text and source clocks,
including cleaned owner, and actual downloads through the user entry point.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def physical(root):
    return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in root.glob("*/*.wav")}
def snapshot(root):
    with sqlite3.connect(root/"guppy.db") as db:return (db.execute("SELECT value FROM config WHERE key='asrDraft'").fetchone(),db.execute("SELECT kind,id,value FROM media ORDER BY kind,id").fetchall())
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
with tempfile.TemporaryDirectory(prefix="guppy-subtitles-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);root=tmp/"data";f=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/subtitles-state.mjs"),str(root)]))
    expected={"srt":f["srtExpected"].encode(),"vtt":f["vttExpected"].encode()};base_physical=physical(root)
    port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","GUPPY_ENGINE_PORT":str(freeport()),"DRAMA_BIN":str(tmp/"no-engine")}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("App unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/asr/select",{"id":f["result"]["id"]})
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];downloads=[];requests=[]
            page.on("pageerror",lambda e:errors.append(str(e)));page.on("download",lambda d:downloads.append(d.suggested_filename))
            def track(r):
                if r.method=="POST" and (r.url.endswith("/api/model") or r.url.endswith("/api/asr/start") or r.url.endswith("/api/asr/upload")):model_actions.append(r.url)
                if "/api/asr/subtitles?" in r.url:requests.append(r.url)
            page.on("request",track);page.goto(url);page.wait_for_selector("#turns textarea")
            draft="Сохранённый TTS черновик" if ru else "Existing TTS draft";page.locator("#turns textarea").first.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrText")
            page.wait_for_function("asrSnapshot.result.id==="+json.dumps(f["result"]["id"]))
            assert page.locator("#asrSubtitleActions button").count()==2
            assert ("исходное распознавание" if ru else "original recognition") in page.locator("#asrSubtitleActions button").first.get_attribute("aria-label")
            assert ("Правки только в TXT" if ru else "Edits affect TXT only") in page.locator("#asrSubtitleHint").inner_text()
            unsaved="Новая несохранённая правка" if ru else "Unsaved changed text";page.locator("#asrText").fill(unsaved)
            before=snapshot(root)
            def export(format,base):
                button=page.locator("#asrSubtitleActions button").nth(0 if format=="srt" else 1);assert button.is_enabled()
                with page.expect_download() as downloaded:button.click()
                assert downloaded.value.suggested_filename==base+"-raw."+format,downloaded.value.suggested_filename
                assert Path(downloaded.value.path()).read_bytes()==expected[format]
            def txt(value,base):
                with page.expect_download() as downloaded:page.locator(".asrResult button").filter(has_text="Скачать TXT" if ru else "Export TXT").click()
                assert downloaded.value.suggested_filename==base+".txt" and Path(downloaded.value.path()).read_text()==value
            for format in ["srt","vtt"]:export(format,"Русская запись")
            txt(unsaved,"Русская запись");assert page.locator("#asrText").input_value()==unsaved and snapshot(root)==before and physical(root)==base_physical
            page.locator("#asrSave").click();page.wait_for_function("asrSnapshot.result.editedText==="+json.dumps(unsaved));before=snapshot(root);export("srt","Русская запись");txt(unsaved,"Русская запись");assert snapshot(root)==before
            # A delayed response is still the exact real server response,
            # but a newer result selection must not download or report it.
            page.evaluate("""()=>{const real=window.fetch;window.fetch=async(...args)=>{const response=await real(...args);if(String(args[0]).startsWith('/api/asr/subtitles?')&&window.holdSubtitle){window.holdSubtitle=false;await new Promise(r=>window.releaseSubtitle=r);}return response;};window.holdSubtitle=true;}""")
            n=len(downloads);page.locator("#asrSubtitleActions button").first.click();page.wait_for_function("typeof window.releaseSubtitle==='function'")
            def select(key):
                # Same user recent-action path; fixture rows share the ordinary
                # filename, so bind the actual exact UUID, not visible name.
                if not page.locator("#asrRecent").evaluate("e=>e.open"):page.locator("#asrRecent summary").click()
                row=page.locator(f'#asrRecent button[onclick*="{f[key]["id"]}"]');row.click();page.wait_for_function("asrSnapshot.result.id==="+json.dumps(f[key]["id"]))
            select("cleaned");page.evaluate("releaseSubtitle()");page.wait_for_timeout(200);assert len(downloads)==n
            assert page.locator(".asrCleanedBadge").is_visible() and page.evaluate("asrSnapshot.result.sample_rate")==48000
            export("srt","Clean source-isolated");export("vtt","Clean source-isolated")
            for width in [1366,390,320]:
                page.set_viewport_size({"width":width,"height":844 if width<1000 else 768})
                actions=page.locator("#asrSubtitleActions");actions.scroll_into_view_if_needed();assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                boxes=[]
                for b in actions.locator("button").all():
                    box=b.bounding_box();boxes.append(box);assert box["x"]>=-1 and box["x"]+box["width"]<=width+1 and box["height"]>=(44 if width<1000 else 42),box
                assert abs(boxes[0]["y"]-boxes[1]["y"])<1,boxes
                screenshot(page,f"subtitles-{lang}-{width}.png")
            page.set_viewport_size({"width":1366,"height":768})
            select("legacy");export("vtt","Русская запись");select("silent");assert all(b.is_disabled() for b in page.locator("#asrSubtitleActions button").all())
            select("malformed");page.locator("#asrSubtitleActions button").first.click();page.locator("#asrNotice").wait_for(state="visible");assert ("таймкодов" if ru else "segment timestamps") in page.locator("#asrNotice").inner_text()
            select("result");page.wait_for_function("!document.querySelector('#asrSubtitleActions button').disabled")
            file=root/"asr-inputs"/(f["ordinary"]["id"]+".wav");kept=file.with_suffix(".kept");file.rename(kept)
            try:
                page.locator("#asrSubtitleActions button").first.click();page.locator("#asrNotice").wait_for(state="visible");assert ("Файл изменился" if ru else "Recording changed") in page.locator("#asrNotice").inner_text()
                assert all(b.is_disabled() for b in page.locator("#asrSubtitleActions button").all());assert page.locator("#asrSourceStatus").is_visible();txt(unsaved,"Русская запись")
            finally:kept.rename(file)
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert page.locator("#turns textarea").first.input_value()==draft
            assert not model_actions and not errors,(model_actions,errors);assert physical(root)==base_physical
            print(f"PASS {lang}: raw SRT/VTT exact downloads, editable/unsaved TXT, typed cleaned clock, stale result, silence/malformed/missing source, responsive 1366/390/320, no model action or media duplicate",flush=True);ctx.close()
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
