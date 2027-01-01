"""One-model actual TinyASR browser gate for the final I05 integration.
Uses original English Flite speech; UI locales RU/EN are not speech-language
accuracy claims. No downloads or extra TTS weight. All paths are temporary QA.
"""
import json, os, shutil, socket, sqlite3, subprocess, tempfile, time, uuid
from pathlib import Path
from urllib.request import urlopen, Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route,group_toggle
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def phase(url,expected):
    for _ in range(250):
        s=req(url,"/api/status")
        if s.get("phase")==expected and not s.get("changing"):return s
        if s.get("phase")=="error":raise RuntimeError(s.get("error"))
        time.sleep(.04)
    raise RuntimeError("Not ready")
with tempfile.TemporaryDirectory(prefix="guppy-asr-i05-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);native=tmp/"models"/"TinyASR-GGUF"/"tinyasr-en-ru-uk-q4_0.gguf";native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_ASR_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_ASR_LOG":str(tmp/"requests.log"),"GUPPY_TEST_ASR_DELAY":"1100","GUPPY_TEST_ASR_ERROR_ONCE":str(tmp/"fail-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/asr-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(180):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"});req(url,"/api/model",{"action":"use","path":str(native)});loaded=phase(url,"ready");assert loaded["task"]=="asr";asr_id=loaded["active"]
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));fixture=Path(os.environ["GUPPY_TEST_ASR_FLITE"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/model",{"action":"unload"});phase(url,"idle")
            ctx=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            print("Open",lang,flush=True);page.goto(url);page.wait_for_function("modelInfo?.task==='asr' && modelInfo?.phase==='idle'");page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrRun")
            # Actual server rejects malformed media, error belongs only to ASR.
            page.locator("#asrFile").set_input_files({"name":"invalid.wav","mimeType":"audio/wav","buffer":b"not a wave"});page.locator("#asrNotice").wait_for(state="visible");assert ("WAV PCM16" if ru else "PCM16 WAV") in page.locator("#asrNotice").inner_text();assert not page.locator("#toast.show").count()
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft and page.locator("#go").is_visible() and not page.locator("#asrNotice,#toast.show").count()
            click_route(page,"asr");page.wait_for_selector("#asrRun");page.locator("#asrFile").set_input_files({"name":"bad-again.wav","mimeType":"audio/wav","buffer":b"still invalid"});page.locator("#asrNotice").wait_for(state="visible")
            name="speech-stereo24.wav" if ru else "speech.wav";before_source=page.evaluate("asrSnapshot?.source?.id||null");page.locator("#asrFile").set_input_files(str(fixture/name));page.wait_for_function("asrSnapshot?.source?.name===%s && asrSnapshot.source.id!==%s"%(json.dumps(name),json.dumps(before_source)));assert not page.locator("#asrNotice").is_visible()
            assert not model_actions and page.locator("#asrRun").is_disabled()
            page.locator("#asrDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;page.locator("#modelPicker .modelOption").first.click();page.wait_for_function("modelInfo?.task==='asr' && modelInfo.ready");assert model_actions==[{"action":"load","id":asr_id}]
            page.locator("#asrLanguage").select_option("en");page.wait_for_function("asrSnapshot.draft.language==='en' && !document.querySelector('#asrRun').disabled");page.locator("#asrRun").click();page.wait_for_selector("#asrText");page.wait_for_function("asrSnapshot.draft.job?.state==='ready' && !document.querySelector('#asrRun').disabled")
            result=page.evaluate("asrSnapshot.result");raw=result["text"];assert "boat" in raw.lower() and result["sample_rate"]==(24000 if ru else 16000);assert result["words"] and result["segments"]
            page.locator(".asrTimestamps summary").last.click();word=result["words"][0];unit="с" if ru else "s";stamp=page.locator(".asrTimestamps[open] .asrTimestamp button").first.inner_text();assert stamp==f"{word['start_sample']/result['sample_rate']:.2f} {unit}–{word['end_sample']/result['sample_rate']:.2f} {unit}"
            source_id=page.evaluate("asrSnapshot.source.id");original=tmp/"data"/"asr-inputs"/(source_id+".wav");retained=original.with_suffix(".retained");original.rename(retained)
            # Genuine registered source is missing; browser player receives 404.
            page.reload();page.wait_for_selector("#asrText");page.locator("#asrSourceStatus").wait_for(state="visible");assert page.locator("#asrRun").is_disabled();assert ("Запись недоступна" if ru else "Recording unavailable") in page.locator("#asrSourceStatus").inner_text()
            page.locator(".asrTimestamps summary").last.click();assert page.locator(".asrTimestamps[open] .asrTimestamp button").first.is_disabled();assert page.locator("#asrText").input_value()==raw
            edited=raw+" Проверено." if ru else raw+" Checked.";page.locator("#asrText").fill(edited);page.locator("#asrSave").click();page.wait_for_function("asrSnapshot.result.editedText===%s"%json.dumps(edited));assert page.locator("#asrRun").is_disabled()
            # Actual delayed save: first request persists, newer locally typed
            # text must survive repaint and remain available for the next save.
            held=[];hold=lambda route:held.append(route);page.route("**/api/asr/edit",hold)
            submitted=edited+" Первая правка." if ru else edited+" First save.";newer=edited+" Более свежая правка." if ru else edited+" Newer edit."
            page.locator("#asrText").fill(submitted);page.locator("#asrSave").click();page.wait_for_function("asrBusy===true")
            for _ in range(100):
                if held:break
                page.wait_for_timeout(20)
            assert len(held)==1 and page.locator("#asrText").is_enabled() and page.locator("#asrSave").is_disabled()
            page.locator("#asrText").fill(newer);assert page.locator("#asrText").input_value()==newer and page.locator("#asrSave").is_disabled();held[0].continue_();page.unroute("**/api/asr/edit",hold)
            page.wait_for_function("!asrBusy && asrSnapshot.result.editedText===%s"%json.dumps(submitted));assert req(url,"/api/asr")["result"]["editedText"]==submitted
            assert page.locator("#asrText").input_value()==newer and page.locator("#asrSave").is_enabled();page.locator("#asrSave").click();page.wait_for_function("!asrBusy && asrSnapshot.result.editedText===%s"%json.dumps(newer));assert page.locator("#asrText").input_value()==newer and page.locator("#asrSave").is_disabled();assert req(url,"/api/asr")["result"]["editedText"]==newer;edited=newer
            with page.expect_download() as downloaded:page.locator('.asrResult button').filter(has_text="Скачать TXT" if ru else "Export TXT").click()
            assert Path(downloaded.value.path()).read_text()==edited
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1");assert group_toggle(page).bounding_box()["height"]>=44
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft and page.locator("#go").is_visible() and not page.locator("#toast.show").count()
                click_route(page,"asr");page.wait_for_selector("#asrSourceStatus",state="visible");assert page.locator("#asrRun").is_disabled() and page.locator("#asrText").input_value()==edited
                if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"asr-i05-missing-{width}-{lang}.png"))
            retained.rename(original) # only test fixture; known-unavailable state remains until new upload
            page.locator("#asrFile").set_input_files(str(fixture/name));page.wait_for_function("asrSnapshot.source.id!==%s && !document.querySelector('#asrRun').disabled"%json.dumps(source_id));assert not page.locator("#asrSourceStatus").is_visible();assert len(model_actions)==1
            page.locator("#asrRun").click();page.wait_for_selector("#asrText");page.wait_for_function("asrSnapshot.draft.job.state==='ready' && !document.querySelector('#asrRun').disabled");prior=page.evaluate("asrSnapshot.result.id");page.locator("#asrRun").click();page.locator("#asrCancel").click();page.wait_for_function("asrSnapshot.draft.job.state==='cancelled'");assert page.evaluate("asrSnapshot.result.id")==prior
            (tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#asrRun').disabled");page.locator("#asrRun").click();page.wait_for_function("asrSnapshot.draft.job.state==='error'");assert page.locator("#asrJob.asrError").is_visible();assert page.evaluate("asrSnapshot.result.id")==prior
            # Seed many typed records in the disposable DB to validate the
            # actual recent count/list from the server, not synthetic DOM.
            template=page.evaluate("asrSnapshot.result");conn=sqlite3.connect(tmp/"data"/"guppy.db",timeout=5)
            try:
                for i in range(42):
                    row={**template,"id":str(uuid.uuid4()),"sourceName":f"history-{i}.wav","time":int(time.time()*1000)+i};conn.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",("transcripts",row["id"],row["time"],json.dumps(row)))
                conn.commit()
            finally:conn.close()
            page.evaluate("refreshAsr()");page.wait_for_function("asrSnapshot.recent.length===40");page.locator("#asrRecent summary").click();assert page.locator("#asrRecent button").count()==40
            assert not errors,errors;ctx.close()
        browser.close();print("PASS real ASR on I05, RU/EN desktop/mobile 390/320: local invalid WAV alert, actual transcription/timestamps, missing registered source disables Run+seek but preserves edit/TXT, recovery on new upload, delayed save preserves newer edits, no automatic model switches, cancellation/error and exact 40 recent rows; TTS draft preserved")
    finally:app.terminate();app.wait(timeout=10)
