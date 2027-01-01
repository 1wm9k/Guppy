"""Actual offline isolation UI RU/EN (original synthetic speech/noise only)."""
import json, os, shutil, socket, subprocess, tempfile, time, hashlib, wave
from pathlib import Path
from urllib.request import urlopen, Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route,group_toggle,tool_count
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=30))
def phase(url,expected):
    for _ in range(1200):
        s=req(url,"/api/status")
        if s.get("phase")==expected and not s.get("changing"):return s
        if s.get("phase")=="error":raise RuntimeError(s.get("error"))
        time.sleep(.05)
    raise RuntimeError("Not ready")
with tempfile.TemporaryDirectory(prefix="guppy-isolation-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);native=tmp/"models"/"voice-isolator-GGUF"/"voice-isolator-realtime-f32.gguf";native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_ISOLATOR_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_ISOLATOR_LOG":str(tmp/"requests.log"),"GUPPY_TEST_ISOLATOR_DELAY":"2500","GUPPY_TEST_ISOLATOR_ERROR_ONCE":str(tmp/"fail-once"),"GUPPY_TEST_ISOLATOR_REPLAY_ONCE":str(tmp/"replay-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/isolation-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"});req(url,"/api/model",{"action":"use","path":str(native)});loaded=phase(url,"ready");assert loaded["task"]=="s2s";key=loaded["active"]
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));fixture=Path(os.environ["GUPPY_TEST_ISOLATOR_SPEECH"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/model",{"action":"unload"});phase(url,"idle")
            context=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(45000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            print("Open",lang,flush=True);page.goto(url);page.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.task==='s2s' && modelInfo?.phase==='idle'");page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrRun");page.locator("#asrFile").set_input_files(str(fixture/"clean24.wav"));page.wait_for_function("asrSnapshot?.source?.name==='clean24.wav'");asr_id=page.evaluate("asrSnapshot.source.id");assert page.locator("#asrRun").is_disabled()
            click_route(page,"tools");page.wait_for_selector("#toolRun");page.locator("#toolFile").set_input_files(str(fixture/"noisy24.wav"));page.wait_for_function("toolSnapshot?.source?.name==='noisy24.wav'");vad_id=page.evaluate("toolSnapshot.source.id");assert page.locator("#toolRun").is_disabled()
            click_route(page,"s2s");page.wait_for_selector("#isolationRun");assert tool_count(page)==8 and page.locator("#isolationRun").is_disabled() and not model_actions
            page.locator("#isolationFile").set_input_files({"name":"invalid.wav","mimeType":"audio/wav","buffer":b"not a wave"});page.locator("#isolationNotice").wait_for(state="visible");assert not page.locator("#toast.show").count()
            click_route(page,"vad");page.wait_for_selector("#toolRun");assert page.evaluate("toolSnapshot.source.id")==vad_id and not page.locator("#isolationNotice,#toast.show").count()
            click_route(page,"s2s");page.wait_for_selector("#isolationRun");assert not page.locator("#isolationNotice").is_visible()
            page.locator("#isolationDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;page.locator("#modelPicker .modelOption").first.click();page.wait_for_function("modelInfo?.task==='s2s' && modelInfo.ready");assert model_actions==[{"action":"load","id":key}]
            name="noisy-stereo24.wav" if ru else "noisy24.wav";before=page.evaluate("isolationSnapshot?.source?.id||null");page.locator("#isolationFile").set_input_files(str(fixture/name));page.wait_for_function("isolationSnapshot?.source?.name===%s && isolationSnapshot.source.id!==%s"%(json.dumps(name),json.dumps(before)));page.wait_for_function("!document.querySelector('#isolationRun').disabled")
            page.locator("#isolationRun").click();page.wait_for_selector("#isolationOutputAudio");page.wait_for_function("isolationSnapshot.draft.job.state==='ready' && !document.querySelector('#isolationRun').disabled")
            result=page.evaluate("isolationSnapshot.result");source_id=page.evaluate("isolationSnapshot.source.id");assert result["sourceId"]==source_id and result["output"]["rate"]==48000 and result["output"]["channels"]==1 and result["sourceName"]==name
            page.wait_for_function("Number.isFinite(document.querySelector('#isolationSourceAudio').duration) && Number.isFinite(document.querySelector('#isolationOutputAudio').duration)");assert abs(page.locator("#isolationOutputAudio").evaluate("e=>e.duration")-result["output"]["duration"])<.05
            page.evaluate("document.querySelector('#isolationSourceAudio').play()");page.wait_for_function("!document.querySelector('#isolationSourceAudio').paused");page.evaluate("document.querySelector('#isolationOutputAudio').play()");page.wait_for_function("document.querySelector('#isolationSourceAudio').paused && !document.querySelector('#isolationOutputAudio').paused");page.evaluate("document.querySelector('#isolationOutputAudio').pause()")
            with page.expect_download() as downloaded:page.locator("#isolationExport").click()
            exported=Path(downloaded.value.path());assert hashlib.sha256(exported.read_bytes()).hexdigest()==result["output"]["sha"] and downloaded.value.suggested_filename.endswith("-isolated.wav")
            with wave.open(str(exported),"rb") as f:assert f.getframerate()==48000 and f.getnchannels()==1 and f.getsampwidth()==2
            original=tmp/"data"/"tool-inputs"/(source_id+".wav");output=tmp/"data"/"tool-outputs"/(result["id"]+".wav");assert original.read_bytes()==(fixture/name).read_bytes() and output.read_bytes()==exported.read_bytes()
            if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"isolate-desktop-{lang}.png"))
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1");assert group_toggle(page).bounding_box()["height"]>=44
                click_route(page,"vad");page.wait_for_selector("#toolRun");assert page.evaluate("toolSnapshot.source.id")==vad_id
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft
                click_route(page,"asr");page.wait_for_selector("#asrAudio");assert page.evaluate("asrSnapshot.source.id")==asr_id
                click_route(page,"tools");page.wait_for_selector("#toolRun");click_route(page,"s2s");page.wait_for_selector("#isolationOutputAudio");assert page.evaluate("isolationSnapshot.result.id")==result["id"]
                if shots:page.screenshot(path=str(Path(shots)/f"isolate-mobile{width}-{lang}.png"))
            assert len(model_actions)==1
            retained_output=output.with_suffix(".retained");output.rename(retained_output);page.reload();page.wait_for_selector("#isolationResult");page.locator("#isolationOutputStatus").wait_for(state="visible");assert page.locator("#isolationExport").is_disabled() and not page.locator("#isolationSourceStatus").is_visible();retained_output.rename(output)
            retained_original=original.with_suffix(".retained");original.rename(retained_original);page.reload();page.wait_for_selector("#isolationResult");page.locator("#isolationSourceStatus").wait_for(state="visible");assert page.locator("#isolationRun").is_disabled() and page.locator("#isolationExport").is_enabled()
            with page.expect_download() as saved:page.locator("#isolationExport").click()
            assert hashlib.sha256(Path(saved.value.path()).read_bytes()).hexdigest()==result["output"]["sha"];retained_original.rename(original)
            page.locator("#isolationFile").set_input_files(str(fixture/"silence48.wav"));page.wait_for_function("isolationSnapshot.source.name==='silence48.wav' && isolationSnapshot.source.id!==%s && !document.querySelector('#isolationRun').disabled"%json.dumps(source_id));assert not page.locator("#isolationSourceStatus").is_visible()
            page.locator("#isolationRun").click();page.wait_for_selector("#isolationOutputAudio");page.wait_for_function("isolationSnapshot.draft.job.state==='ready' && !document.querySelector('#isolationRun').disabled");prior=page.evaluate("isolationSnapshot.result.id");assert prior!=result["id"]
            # Deterministic delayed response replay of the actual same-input
            # silence result: tests the UI cancellation independently of CPU load.
            (tmp/"replay-once").touch();page.locator("#isolationRun").click();page.locator("#isolationCancel").click();page.wait_for_function("isolationSnapshot.draft.job.state==='cancelled'");assert page.evaluate("isolationSnapshot.result.id")==prior
            (tmp/"replay-once").touch();(tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#isolationRun').disabled");page.locator("#isolationRun").click();page.wait_for_function("isolationSnapshot.draft.job.state==='error'");assert page.evaluate("isolationSnapshot.result.id")==prior and page.locator("#isolationJob.asrError").is_visible()
            page.evaluate("openModels('installed','s2s')");assert page.locator("#modelList .mmItem").count()==1;page.locator("#modelList .mmItem button").last.click();assert page.locator("#useIsolation").is_visible() and not page.locator("#useSpeech,#useAsr,#useVad,#useClone,#useDesign").count();page.evaluate("dlg.close();openModels('catalog','s2s')");page.wait_for_selector('[data-family="voice_isolator"]');assert page.locator("#catalogResults [data-family]").count()==1
            for kind in ("speech","vad","asr"):
                page.evaluate("quickModels(%s)"%json.dumps(kind));assert page.locator("#modelPicker .modelOption").count()==0;page.evaluate("dlg.close()")
            assert not errors,errors;context.close()
        browser.close();print("PASS real Voice Isolator RU/EN desktop/mobile 390/320, actual before/after playback and PCM WAV export, original unchanged, local errors and missing media recovery, controlled native-response replay cancellation/error and separate VAD/ASR/TTS drafts, exact model filters/no autoswitch")
    finally:app.terminate();app.wait(timeout=10)
