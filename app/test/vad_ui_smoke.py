"""Actual PulseVAD local browser workflow, no extra ASR/TTS weights.
Requires verified runtime/model, original fixture directory and Chromium.
Uses two active Studio tasks only through real UI switching; the TTS and ASR
source drafts are also verified while the VAD weight is resident.
"""
import json, os, shutil, socket, subprocess, tempfile, time, sqlite3, uuid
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
with tempfile.TemporaryDirectory(prefix="guppy-vad-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);native=tmp/"models"/"PulseVAD-GGUF"/"pulsevad-81k-f32.gguf";native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_VAD_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_VAD_LOG":str(tmp/"requests.log"),"GUPPY_TEST_VAD_DELAY":"1100","GUPPY_TEST_VAD_ERROR_ONCE":str(tmp/"fail-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/vad-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(180):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"})
        req(url,"/api/model",{"action":"use","path":str(native)});loaded=phase(url,"ready");assert loaded["task"]=="vad";vad_id=loaded["active"]
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));fixture=Path(os.environ["GUPPY_TEST_VAD_SPEECH"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/model",{"action":"unload"});phase(url,"idle")
            context=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            print("Open",lang,flush=True);page.goto(url);page.wait_for_function("modelInfo?.task==='vad' && modelInfo?.phase==='idle'");page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrRun");page.locator("#asrFile").set_input_files(str(fixture/"speech.wav"));page.wait_for_function("asrSnapshot?.source?.name==='speech.wav'");asr_id=page.evaluate("asrSnapshot.source.id");assert page.locator("#asrRun").is_disabled()
            click_route(page,"tools");page.wait_for_selector("#toolRun");assert page.locator("#toolRun").is_disabled() and not model_actions
            page.locator("#toolFile").set_input_files({"name":"invalid.wav","mimeType":"audio/wav","buffer":b"not a wave"});page.locator("#toolNotice").wait_for(state="visible");assert ("WAV PCM16" if ru else "PCM16 WAV") in page.locator("#toolNotice").inner_text();assert not page.locator("#toast.show").count()
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft and page.locator("#go").is_visible() and not page.locator("#toolNotice,#toast.show").count()
            click_route(page,"tools");page.wait_for_selector("#toolRun");page.locator("#toolFile").set_input_files({"name":"bad-again.wav","mimeType":"audio/wav","buffer":b"still invalid"});page.locator("#toolNotice").wait_for(state="visible")
            page.locator("#toolDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;assert page.locator("#modelPicker .modelOption").first.get_attribute("value")==vad_id;page.locator("#modelPicker .modelOption").first.click();page.wait_for_function("modelInfo?.task==='vad' && modelInfo.ready")
            assert model_actions==[{"action":"load","id":vad_id}],model_actions
            name="mixed-stereo24.wav" if ru else "mixed.wav";page.locator("#toolFile").set_input_files(str(fixture/name));page.wait_for_function("toolSnapshot?.source?.name===%s"%json.dumps(name));page.wait_for_function("!document.querySelector('#toolRun').disabled");assert not page.locator("#toolNotice").is_visible()
            page.locator("#toolRun").click();page.wait_for_selector(".vadInterval");page.wait_for_function("toolSnapshot.draft.job.state==='ready' && !document.querySelector('#toolRun').disabled")
            actual=page.evaluate("toolSnapshot.result");assert actual["analysis_sample_rate"]==16000 and actual["timestamp_rate_source"]=="normalized-input" and "sample_rate" not in actual;assert len(actual["segments"])==2 and page.locator(".vadInterval").count()==2
            span=actual["segments"][0];unit="с" if ru else "s";expected=f"{span['start_sample']/16000:.3f} {unit}–{span['end_sample']/16000:.3f} {unit}"
            assert expected in page.locator(".vadInterval").first.inner_text(),expected
            page.wait_for_function("Number.isFinite(document.querySelector('#toolAudio').duration)");page.locator(".vadInterval").first.click();page.wait_for_function("Math.abs(document.querySelector('#toolAudio').currentTime-%s)<.15"%(span['start_sample']/16000))
            assert page.locator(".markedRegions [data-marked-region]").count()==2 and page.locator(".vadInterval .markedRowPlay").count()==2 and page.locator(".vadInterval .markedRowPause").count()==2
            if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.locator(".asrStudio").evaluate("e=>e.scrollTop=0");page.screenshot(path=str(Path(shots)/f"vad-desktop-{lang}.png"))
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                switch=group_toggle(page);assert switch.is_visible() and switch.bounding_box()["height"]>=44
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft;assert page.locator("#go").inner_text()==("Выбрать модель озвучки" if ru else "Choose a speech model")
                click_route(page,"asr");page.wait_for_selector("#asrAudio");assert page.evaluate("asrSnapshot.source.id")==asr_id
                click_route(page,"tools");page.wait_for_selector(".vadInterval");assert page.evaluate("toolSnapshot.result.id")==actual["id"]
                if shots:page.screenshot(path=str(Path(shots)/f"vad-mobile{width}-{lang}.png"))
            assert len(model_actions)==1,model_actions
            with page.expect_download() as downloaded:page.locator('#toolResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            exported=json.loads(Path(downloaded.value.path()).read_text());assert exported["segments"]==actual["segments"] and exported["analysis_sample_rate"]==16000 and "sample_rate" not in exported
            page.reload();page.wait_for_selector(".vadInterval");assert page.evaluate("toolSnapshot.result.id")==actual["id"]
            source_id=page.evaluate("toolSnapshot.source.id");page.wait_for_function("!document.querySelector('#toolRun').disabled");page.locator("#toolRun").click();page.locator("#toolCancel").click();page.wait_for_function("toolSnapshot.draft.job.state==='cancelled'");assert page.evaluate("toolSnapshot.source.id")==source_id and page.evaluate("toolSnapshot.result.id")==actual["id"]
            (tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#toolRun').disabled");page.locator("#toolRun").click();page.wait_for_function("toolSnapshot.draft.job.state==='error'");assert page.locator("#toolJob.asrError").is_visible() and page.evaluate("toolSnapshot.result.id")==actual["id"]
            # Real registered WAV removed, not mocked UI. Existing typed
            # intervals remain exportable, but no false ready/seek affordance.
            original=tmp/"data"/"tool-inputs"/(source_id+".wav");retained=original.with_suffix(".retained");original.rename(retained)
            page.reload();page.wait_for_selector(".vadInterval");page.locator("#toolSourceStatus").wait_for(state="visible");assert page.locator("#toolRun").is_disabled() and page.locator(".vadInterval").first.is_disabled();assert ("Запись недоступна" if ru else "Recording unavailable") in page.locator("#toolSourceStatus").inner_text();assert not page.locator("#toast.show").count()
            with page.expect_download() as downloaded:page.locator('#toolResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            assert json.loads(Path(downloaded.value.path()).read_text())["segments"]==actual["segments"]
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft and not page.locator("#toast.show").count()
            click_route(page,"tools");page.locator("#toolSourceStatus").wait_for(state="visible");assert page.locator("#toolRun").is_disabled() and page.locator(".vadInterval").first.is_disabled()
            if shots:page.screenshot(path=str(Path(shots)/f"vad-missing-320-{lang}.png"))
            retained.rename(original)
            page.locator("#toolFile").set_input_files(str(fixture/"silence.wav"));page.wait_for_function("toolSnapshot.source.name==='silence.wav' && toolSnapshot.source.id!==%s"%json.dumps(source_id));assert not page.locator("#toolSourceStatus").is_visible();page.wait_for_function("!document.querySelector('#toolRun').disabled");page.locator("#toolRun").click();page.wait_for_selector("#toolResult .asrEmptyText");assert page.locator(".vadInterval,.markedRegion").count()==0
            # Previously known-unavailable IDs stay disabled until a new
            # upload. Selecting an older result retains its exact intervals.
            page.locator("#toolRecent summary").click();page.locator("#toolRecent button").filter(has_text=name).first.click();page.wait_for_selector(".vadInterval");assert page.evaluate("toolSnapshot.result.id")==actual["id"]
            assert page.locator("#toolRun").is_disabled()
            template=page.evaluate("toolSnapshot.result");conn=sqlite3.connect(tmp/"data"/"guppy.db",timeout=5)
            try:
                for i in range(42):
                    row={**template,"id":str(uuid.uuid4()),"sourceName":f"history-{i}.wav","time":int(time.time()*1000)+i};conn.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",("tool-results",row["id"],row["time"],json.dumps(row)))
                conn.commit()
            finally:conn.close()
            page.evaluate("refreshTools()");page.wait_for_function("toolSnapshot.recent.length===40");assert page.locator("#toolRecent button").count()==40
            page.evaluate("openModels('installed','vad')");assert page.locator("#modelList .mmItem").count()==1;page.locator("#modelList .mmItem button").last.click();assert page.locator("#useVad").is_visible();assert not page.locator("#useSpeech,#useAsr,#useClone,#useDesign").count();page.evaluate("dlg.close();openModels('catalog','vad')");page.wait_for_selector('[data-family="pulsevad"]');assert page.locator("#catalogResults [data-family]").count()==1
            page.evaluate("quickModels('speech')");assert page.locator("#modelPicker .modelOption").count()==0;page.evaluate("dlg.close();quickModels('asr')");assert page.locator("#modelPicker .modelOption").count()==0
            assert not errors,errors;context.close()
        browser.close();print("PASS real PulseVAD RU/EN desktop/mobile 390/320, two intervals and exact marked excerpt + export, silence/no intervals, cancellation/error preserve draft, scoped invalid WAV and missing-recording guards, exact forty recent rows, model/task picker, no auto switch, TTS/ASR drafts remain")
    finally:app.terminate();app.wait(timeout=10)
