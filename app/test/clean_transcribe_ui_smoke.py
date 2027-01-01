"""Real localhost/browser; seeded technical WAV owners and a synthetic typed
transcript fixture, no native inference. Actual CPU proof is a separate test."""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,time,uuid
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route,click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def physical(root):
    return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for kind in ["voices","takes","asr-inputs","tool-inputs","tool-outputs"] for p in (root/kind).glob("*.wav")}
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
with tempfile.TemporaryDirectory(prefix="guppy-recipe-ui-") as raw,sync_playwright() as pw:
    temp=Path(raw);root=temp/"state";fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/media-library-state.mjs"),str(root),"0"]))
    files,results=fixture["files"],fixture["results"];out_id=files["output"]["id"];clean_id=str(uuid.uuid4())
    # This is explicitly seeded synthetic result metadata, never presented
    # as a native inference. Verify navigation, playback, and prior edits.
    with sqlite3.connect(root/"guppy.db") as db:
        output=json.loads(db.execute("SELECT value FROM media WHERE kind='tool-outputs' AND id=?",(out_id,)).fetchone()[0])
        iso=json.loads(db.execute("SELECT value FROM media WHERE kind='tool-results' AND id=?",(out_id,)).fetchone()[0])
        lineage={"originalId":iso["sourceId"],**{k:output[k] for k in ["sha","size","rate","channels","duration"]}}
        clean={"id":clean_id,"task":"asr","family":"tinyasr","variant":"test","modelKey":"0123456789abcdef0123","sourceKind":"tool-outputs","sourceId":out_id,"sourceReceipt":lineage,"sourceName":iso["sourceName"],"requestLanguage":"en","time":1715000000050,"text":"Cleaned transcript fixture","sample_rate":16000,"words":[{"word":"Cleaned","start_sample":160,"end_sample":2000}],"segments":[{"text":"Cleaned transcript fixture","start_sample":160,"end_sample":5000}]}
        db.execute("INSERT INTO media VALUES ('transcripts',?,?,?)",(clean_id,clean["time"],json.dumps(clean)))
    before=physical(root);port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for i in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("App unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/asr/select",{"id":results["asr"]});req(url,"/api/tools/isolation/select",{"id":out_id})
            context=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];asr_uploads=[];starts=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            def track(r):
                if r.method=="POST" and r.url.endswith("/api/model"):model_actions.append(r.post_data_json)
                if r.method=="POST" and r.url.endswith("/api/asr/upload"):asr_uploads.append(r.url)
                if r.method=="POST" and r.url.endswith("/api/asr/start"):starts.append(r.url)
            page.on("request",track)
            page.goto(url);page.wait_for_selector("#turns textarea");draft="Мой TTS черновик" if ru else "My TTS draft";page.locator("#turns textarea").first.fill(draft);page.evaluate("storage.flush()")
            def task(index):
                click_route(page,["tts","asr","tools"][index])
            def iso_view():
                task(2);click_route(page,"s2s");page.wait_for_selector("#isolationToAsr");page.wait_for_function("isolationSnapshot?.result?.id==="+json.dumps(out_id))
            def handoff(confirm=True):
                page.locator("#isolationToAsr").click()
                if confirm:page.locator("dialog.ask button[value=yes]").click()
            def cleaned():
                page.wait_for_selector("#asrAudio");page.wait_for_function("asrSnapshot?.draft?.sourceKind==='tool-outputs' && asrSnapshot.source.id==="+json.dumps(out_id))
                assert page.locator("#asrAudio").get_attribute("src").startswith("/tool-outputs/"+out_id+".wav?")
                assert "expected_sha="+lineage["sha"] in page.locator("#asrAudio").get_attribute("src")
                assert page.locator(".asrCleanedBadge").is_visible() and "48" in page.locator(".asrCleanedBadge").inner_text()
                assert page.locator("#asrRun").is_disabled()
            task(1);page.wait_for_selector("#asrText");assert page.evaluate("asrSnapshot.draft.sourceKind")== "asr-inputs"
            unsaved="Несохранённая правка" if ru else "Unsaved original edit";page.locator("#asrText").fill(unsaved)
            # Delay an original FileReader before leaving ASR. It must not
            # upload after the explicitly selected cleaned owner returns.
            page.evaluate("""() => {const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(f){if(f.name==='stale.wav'){const self=this;window.releaseStale=()=>real.call(self,f);return;}return real.call(this,f);};}""")
            page.locator("#asrFile").set_input_files({"name":"stale.wav","mimeType":"audio/wav","buffer":Path(files["asr"]["file"]).read_bytes()})
            page.wait_for_function("typeof window.releaseStale==='function'")
            iso_view();assert page.locator("#isolationToAsr").is_enabled()
            screenshot(page,"isolation-desktop-"+lang+".png")
            # Deliberately decline first replacement; the original draft and
            # its unsaved edit are unchanged.
            page.locator("#isolationToAsr").click();page.locator("dialog.ask button[value=cancel]").click();assert page.locator("#isolationToAsr").is_visible()
            assert req(url,"/api/asr")["result"]["id"]==results["asr"]
            # Another tab changes the ASR draft between read/confirmation.
            # The exact token must fail, with no silent navigation/replacement.
            page.locator("#isolationToAsr").click();page.locator("dialog.ask").wait_for(state="visible")
            req(url,"/api/asr/language",{"language":"en"});page.locator("dialog.ask button[value=yes]").click()
            page.locator("#isolationHandoffNotice").wait_for(state="visible");assert page.locator("#isolationToAsr").is_visible()
            assert req(url,"/api/asr")["draft"]["sourceId"]==files["asr"]["id"]
            handoff();cleaned();page.evaluate("releaseStale()");page.wait_for_timeout(300)
            assert not asr_uploads and req(url,"/api/asr")["draft"]["sourceKind"]=="tool-outputs"
            assert req(url,"/api/asr")["draft"]["resultId"] is None and physical(root)==before
            screenshot(page,"asr-desktop-"+lang+".png")
            # Prior original per-tab edit survives the explicit handoff.
            page.locator("#asrRecent summary").click();page.locator("#asrRecent button").filter(has_text="Русская запись").first.click();page.wait_for_function("asrSnapshot?.result?.id==="+json.dumps(results["asr"]))
            assert page.locator("#asrText").input_value()==unsaved
            iso_view();handoff();cleaned()
            # Library one physical output row, two exact distinct actions.
            click_page(page,"history");page.locator(".historyModes button").nth(1).click()
            row=page.locator('[data-media-key="tool-outputs/'+out_id+'"]');row.wait_for()
            assert row.count()==1 and row.locator('[data-media-action="result"]').count()==1 and row.locator('[data-media-action="transcript"]').count()==1
            row.locator('[data-media-action="transcript"]').click();cleaned();page.wait_for_selector("#asrText");assert page.evaluate("asrSnapshot.result.id")==clean_id
            # Each viewport clean and explicit source provenance visible.
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                screenshot(page,f"asr-mobile{width}-{lang}.png")
                click_route(page,"tools");click_route(page,"s2s");page.wait_for_selector("#isolationToAsr")
                assert page.locator("#isolationToAsr").bounding_box()["height"]>=44 and page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                page.locator("#isolationToAsr").scroll_into_view_if_needed();screenshot(page,f"isolation-mobile{width}-{lang}.png")
                # Exact same owner: no confirmation and existing transcript stays.
                handoff(False);cleaned();page.wait_for_selector("#asrText");assert page.evaluate("asrSnapshot.result.id")==clean_id
            page.set_viewport_size({"width":1366,"height":768})
            # Physical output loss preserves previous text/exports and blocks run/seek.
            path=Path(files["output"]["file"]);kept=path.with_suffix(".kept");path.rename(kept)
            page.reload();page.wait_for_selector("#asrText");page.locator("#asrSourceStatus").wait_for(state="visible")
            assert page.locator("#asrRun").is_disabled() and page.locator(".asrTimestamp button").first.is_disabled()
            with page.expect_download() as downloaded:page.locator(".asrResult button").filter(has_text="Скачать TXT" if ru else "Export TXT").click()
            assert Path(downloaded.value.path()).read_text()=="Cleaned transcript fixture"
            assert downloaded.value.suggested_filename.endswith("-isolated.txt")
            kept.rename(path);page.reload();cleaned()
            # Original missing does not prevent explicit handoff of the
            # independently valid cleaned WAV.
            orig=Path(files["iso"]["file"]);kept_orig=orig.with_suffix(".kept");orig.rename(kept_orig)
            iso_view();page.locator("#isolationSourceStatus").wait_for(state="visible");assert page.locator("#isolationToAsr").is_enabled()
            handoff(False);cleaned();kept_orig.rename(orig)
            # After an intentional reload, the old saved transcript (not
            # ephemeral per-tab unsaved edits) remains available.
            page.locator("#asrRecent summary").click();page.locator("#asrRecent button").filter(has_text="Русская запись").first.click();page.wait_for_function("asrSnapshot?.result?.id==="+json.dumps(results["asr"]))
            assert page.locator("#asrText").input_value()=="Edited synthetic transcript"
            # A delayed response may commit the explicitly requested input,
            # but must not navigate away from a newer user page.
            iso_view()
            page.evaluate("""() => {const real=window.fetch;window.fetch=async (u,o)=>{const r=await real(u,o);if(typeof u==='string'&&u.endsWith('/api/asr/use-isolated'))await new Promise(ok=>setTimeout(ok,800));return r;};}""")
            handoff();page.wait_for_function("isolationHandoffBusy");click_page(page,"speech") # still Studio, use selector to TTS
            task(0);page.wait_for_selector("#turns textarea");page.wait_for_timeout(1000)
            assert page.locator("#turns textarea").first.input_value()==draft and page.evaluate("studioTask")== "tts"
            assert physical(root)==before and not model_actions and not starts and not asr_uploads and not errors,(model_actions,starts,asr_uploads,errors)
            print("PASS",lang,"1366/390/320: explicit confirmation/decline/CAS, typed cleaned player, old FileReader rejected and edit retained, no auto model/action/copy, both Library links, missing output/original and delayed navigation",flush=True)
            context.close()
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
