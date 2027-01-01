"""Real local Guppy/browser against synthetic PCM16 test-tone fixtures and
explicitly seeded typed metadata, not a model inference or speaker test."""
import json, os, socket, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route,click_page
repo=Path(__file__).resolve().parents[2]
shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def count(page,n):
    page.wait_for_function("document.querySelectorAll('#mediaFiles .mediaFile').length===%d"%n)
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
with tempfile.TemporaryDirectory(prefix="guppy-library-ui-") as temp,sync_playwright() as pw:
    temp=Path(temp);root=temp/"state"
    fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/media-library-state.mjs"),str(root),"50"]))
    files,results=fixture["files"],fixture["results"]
    port=freeport();url=f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for i in range(250):
            try:
                if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("App unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";context=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];requests=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            def request(r):
                requests.append((r.method,r.url))
                if r.url.endswith("/api/model") and r.method=="POST":model_actions.append(r.post_data_json)
            page.on("request",request)
            page.goto(url);page.wait_for_selector("#turns textarea");draft="Мой TTS черновик" if ru else "My TTS draft";page.locator("#turns textarea").first.fill(draft);page.evaluate("storage.flush()")
            def row(name):
                f=files[name];return page.locator('[data-media-key="'+f["kind"]+"/"+f["id"]+'"]')
            def action(name,kind):return row(name).locator('[data-media-action="'+kind+'"]')
            def select(kind,n=None):
                page.locator("#mediaFilter").select_option(kind)
                if n is not None:count(page,n)
                else:page.wait_for_function("!mediaFetch")
            click_page(page,"history");page.wait_for_selector("#historyCards .card")
            assert page.locator("nav [data-page]").count()==6
            assert page.locator(".historyModes button").first.get_attribute("aria-pressed")=="true"
            assert page.locator("#historyCards .card button").filter(has_text="В редактор" if ru else "Open in editor").count()>0
            screenshot(page,"takes-"+lang+".png")
            requests.clear();page.locator(".historyModes button").nth(1).click();count(page,24)
            assert page.locator("#mediaMore").is_visible()
            assert not page.locator("#mediaFiles audio").count()
            assert not any("/tool-inputs/" in u or "/tool-outputs/" in u or "/asr-inputs/" in u for _,u in requests)
            screenshot(page,"all-desktop-"+lang+".png")
            # Equal-time pages and all five physical owner kinds.
            page.locator("#mediaMore").click();count(page,48);page.locator("#mediaMore").click();count(page,len(files))
            assert len(set(page.locator("#mediaFiles .mediaFile").evaluate_all("els=>els.map(e=>e.dataset.mediaKey)")))==len(files)
            assert row("voice").count()==row("take").count()==1
            select("voices",1);assert row("voice").is_visible()
            select("asr",2);page.locator("#query").fill("РУССКАЯ");count(page,1);assert row("asr").is_visible() and row("asr").locator("img").count()==0
            assert "Русская запись <img>.wav" in page.locator("#mediaFiles").inner_text()
            page.locator("#query").fill("");count(page,2);assert action("sourceOnly","result").count()==0
            # Same-size corruption isn't optimistic verified; the actual
            # protected WAV request fails, should leave only scoped notice.
            original=Path(files["asr"]["file"]);old=original.read_bytes();changed=bytearray(old);changed[-1]^=1;original.write_bytes(changed)
            action("asr","download").click();row("asr").locator(".mediaFileNotice").wait_for(state="visible")
            assert action("asr","download").is_disabled() and action("asr","play").is_disabled() and not page.locator("#toast.show").count()
            original.write_bytes(old);page.locator("#mediaRefresh").click();count(page,2);assert action("asr","download").is_enabled()
            select("tools",6);assert row("output").is_visible()
            assert ("Обработанная запись" if ru else "Derived recording") in row("output").inner_text()
            page.locator("#query").fill("NOISE");count(page,2);assert row("iso").is_visible() and row("output").is_visible()
            action("iso","play").click();page.wait_for_function("document.querySelector('.mediaAudio')?.duration===3")
            first=page.locator(".mediaAudio").element_handle();action("output","play").click();page.wait_for_function("document.querySelector('.mediaAudio')?.duration===3 && document.querySelector('.mediaAudio').src.includes('tool-outputs')")
            assert page.locator(".mediaAudio").count()==1 and first.evaluate("a=>a.paused&&!a.isConnected");page.locator(".mediaAudio").evaluate("a=>a.pause()")
            with page.expect_download() as downloaded:action("output","download").click()
            assert Path(downloaded.value.path()).read_bytes()==Path(files["output"]["file"]).read_bytes()
            assert downloaded.value.suggested_filename.endswith("-isolated.wav")
            screenshot(page,"derived-desktop-"+lang+".png")
            page.locator("#query").fill("");count(page,6)
            # Missing physical output retains linked typed result; failed access
            # never replaces input or downloads an error body.
            output=Path(files["output"]["file"]);kept=output.with_suffix(".kept");output.rename(kept)
            page.locator("#mediaRefresh").click();count(page,6)
            assert row("output").locator(".mediaFileNotice").is_visible() and action("output","play").is_disabled() and action("output","result").is_enabled()
            kept.rename(output)
            page.locator("#mediaRefresh").click();count(page,6)
            assert action("output","download").is_enabled()
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert page.locator("#mediaLibraryScroll").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert action("output","download").bounding_box()["height"]>=44
                assert page.locator(".historyModes button").first.bounding_box()["height"]>=44
                screenshot(page,f"all-mobile{width}-{lang}.png")
            page.set_viewport_size({"width":1366,"height":768})
            # Explicit exact result links enter the corresponding Studio and
            # select the registered metadata without changing model.
            cases=[("vad","toolSnapshot","vad","toolResult"),("diar","diarSnapshot","diar","diarResult"),("iso","isolationSnapshot","s2s","isolationResult"),("simA","similaritySnapshot","spk","similarityResult"),("asr","asrSnapshot","asr","asrText")]
            for name,state,kind,element in cases:
                select("asr" if kind=="asr" else "tools",2 if kind=="asr" else 6)
                action(name,"result").click()
                page.wait_for_function(f"{state}?.result?.id==={json.dumps(results[kind])}")
                page.wait_for_selector("#"+element)
                assert not model_actions
                click_page(page,"history");page.wait_for_selector("#mediaFiles .mediaFile")
            # Stale search response controlled at real fetch boundary; it
            # cannot overwrite newer search or another route.
            select("takes",24);page.evaluate("""() => {const real=window.fetch;window.fetch=async (u,o)=>{const r=await real(u,o);if(typeof u==='string'&&u.includes('/api/media-library?')&&new URL(u,location.href).searchParams.get('q')==='Tie 00')await new Promise(ok=>setTimeout(ok,800));return r;};}""")
            page.locator("#query").fill("Tie 00");page.wait_for_timeout(280);page.locator("#query").fill("Tie 01");count(page,1);assert "Tie 01" in page.locator("#mediaFiles").inner_text();page.wait_for_timeout(900);assert "Tie 01" in page.locator("#mediaFiles").inner_text()
            page.locator(".historyModes button").first.click();page.wait_for_selector("#historyCards .card");assert not page.locator("#mediaLibraryScroll").count()
            click_page(page,"speech");page.wait_for_selector("nav [data-group=studio] .navGroupToggle")
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert page.locator("#turns textarea").first.input_value()==draft
            assert not model_actions and not errors,(model_actions,errors)
            print("PASS",lang,"1366/390/320 real local metadata/Range/playback/download, registered owners, scoped corruption/missing states, exact links, stale search, TTS draft intact, no model operations",flush=True)
            context.close()
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
