"""Actual WeSpeaker comparing only own synthesized clips. No identity test;
assert cosine metric/provenance and privacy of scalar-only exported result."""
import json, os, shutil, socket, subprocess, tempfile, time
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
with tempfile.TemporaryDirectory(prefix="guppy-sim-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);native=tmp/"models"/"WeSpeaker-ResNet34-LM-GGUF"/"wespeaker-resnet34-lm-f32.gguf";native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_SIM_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_SIM_LOG":str(tmp/"requests.log"),"GUPPY_TEST_SIM_DELAY":"1500","GUPPY_TEST_SIM_ERROR_ONCE":str(tmp/"fail-once"),"GUPPY_TEST_SIM_REPLAY_ONCE":str(tmp/"replay-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/similarity-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"});req(url,"/api/model",{"action":"use","path":str(native)});loaded=phase(url,"ready");assert loaded["task"]=="spk";key=loaded["active"]
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));fixture=Path(os.environ["GUPPY_TEST_SIM_SPEECH"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/model",{"action":"unload"});phase(url,"idle")
            context=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(30000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            print("Open",lang,flush=True);page.goto(url);page.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.task==='spk' && modelInfo?.phase==='idle'");page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrRun");before=page.evaluate("asrSnapshot?.source?.id||null");page.locator("#asrFile").set_input_files(str(fixture/"a-slt.wav"));page.wait_for_function("asrSnapshot?.source?.name==='a-slt.wav' && asrSnapshot.source.id!==%s"%json.dumps(before));asr_id=page.evaluate("asrSnapshot.source.id");assert page.locator("#asrRun").is_disabled()
            click_route(page,"tools");page.wait_for_selector("#toolRun");before=page.evaluate("toolSnapshot?.source?.id||null");page.locator("#toolFile").set_input_files(str(fixture/"a-slt.wav"));page.wait_for_function("toolSnapshot?.source?.name==='a-slt.wav' && toolSnapshot.source.id!==%s"%json.dumps(before));vad_id=page.evaluate("toolSnapshot.source.id");assert page.locator("#toolRun").is_disabled()
            click_route(page,"s2s");page.wait_for_selector("#isolationRun");before=page.evaluate("isolationSnapshot?.source?.id||null");page.locator("#isolationFile").set_input_files(str(fixture/"a-slt.wav"));page.wait_for_function("isolationSnapshot?.source?.name==='a-slt.wav' && isolationSnapshot.source.id!==%s"%json.dumps(before));iso_id=page.evaluate("isolationSnapshot.source.id");assert page.locator("#isolationRun").is_disabled()
            click_route(page,"diar");page.wait_for_selector("#diarRun");before=page.evaluate("diarSnapshot?.source?.id||null");page.locator("#diarFile").set_input_files(str(fixture/"a-slt.wav"));page.wait_for_function("diarSnapshot?.source?.name==='a-slt.wav' && diarSnapshot.source.id!==%s"%json.dumps(before));diar_id=page.evaluate("diarSnapshot.source.id");assert page.locator("#diarRun").is_disabled()
            click_route(page,"spk");page.wait_for_selector("#similarityRun");assert tool_count(page)==8 and page.locator("#similarityRun").is_disabled() and not model_actions
            page.locator("#similarityFileA").set_input_files({"name":"invalid.wav","mimeType":"audio/wav","buffer":b"not a wave"});page.locator("#similarityNotice").wait_for(state="visible");assert not page.locator("#toast.show").count();click_route(page,"vad");page.wait_for_selector("#toolRun");assert not page.locator("#similarityNotice,#toast.show").count();click_route(page,"spk");page.wait_for_selector("#similarityRun")
            page.locator("#similarityDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;page.locator("#modelPicker .modelOption").first.click();page.wait_for_function("modelInfo?.task==='spk' && modelInfo.ready");assert model_actions==[{"action":"load","id":key}]
            for slot,name in [('A','a-slt.wav'),('B','b-slt.wav')]:
                before=page.evaluate(f"similaritySnapshot?.source{slot}?.id||null");page.locator("#similarityFile"+slot).set_input_files(str(fixture/name));page.wait_for_function(f"similaritySnapshot?.source{slot}?.name===%s && similaritySnapshot.source{slot}.id!==%s && !similarityBusy && !similarityReading"%(json.dumps(name),json.dumps(before)))
            page.wait_for_function("!document.querySelector('#similarityRun').disabled");assert not page.locator("#similarityNotice").is_visible();page.locator("#similarityRun").click();page.wait_for_selector("#similarityScore");page.wait_for_function("similaritySnapshot.draft.job.state==='ready' && !document.querySelector('#similarityRun').disabled")
            result=page.evaluate("similaritySnapshot.result");assert result["metric"]=="cosine_similarity" and result["embedding_dim"]==256 and result["normalization"]=="l2" and result["analysis_sample_rate"]==16000 and -1<=result["similarity"]<=1;assert page.locator("#similarityScore").inner_text()==f"{result['similarity']:.3f}";assert ("не подтверждение личности" if ru else "not a probability or confirmation of identity") in page.locator("#similarityResult").inner_text()
            page.wait_for_function("Number.isFinite(document.querySelector('#similarityAudioA').duration) && Number.isFinite(document.querySelector('#similarityAudioB').duration)");page.evaluate("document.querySelector('#similarityAudioA').play()");page.wait_for_function("!document.querySelector('#similarityAudioA').paused");page.evaluate("document.querySelector('#similarityAudioB').play()");page.wait_for_function("document.querySelector('#similarityAudioA').paused && !document.querySelector('#similarityAudioB').paused");page.evaluate("document.querySelector('#similarityAudioB').pause()")
            with page.expect_download() as downloaded:page.locator('#similarityResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            exported=json.loads(Path(downloaded.value.path()).read_text());assert exported["similarity"]==result["similarity"] and exported["metric"]=="cosine_similarity" and exported["embedding_dim"]==256;assert not set(exported).intersection({"artifacts","payload","vector","embeddings"})
            originalA=tmp/"data"/"tool-inputs"/(result["sourceAId"]+".wav");originalB=tmp/"data"/"tool-inputs"/(result["sourceBId"]+".wav");assert originalA.read_bytes()==(fixture/"a-slt.wav").read_bytes() and originalB.read_bytes()==(fixture/"b-slt.wav").read_bytes()
            if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"similarity-desktop-{lang}.png"))
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1");assert group_toggle(page).bounding_box()["height"]>=44
                click_route(page,"vad");page.wait_for_selector("#toolRun");assert page.evaluate("toolSnapshot.source.id")==vad_id;click_route(page,"s2s");page.wait_for_selector("#isolationRun");assert page.evaluate("isolationSnapshot.source.id")==iso_id;click_route(page,"diar");page.wait_for_selector("#diarRun");assert page.evaluate("diarSnapshot.source.id")==diar_id
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft
                click_route(page,"asr");page.wait_for_selector("#asrAudio");assert page.evaluate("asrSnapshot.source.id")==asr_id
                click_route(page,"tools");page.wait_for_selector("#diarRun");click_route(page,"spk");page.wait_for_selector("#similarityScore");assert page.evaluate("similaritySnapshot.result.id")==result["id"]
                if shots:page.locator("#similarityScore").scroll_into_view_if_needed();page.screenshot(path=str(Path(shots)/f"similarity-mobile{width}-{lang}.png"))
            assert len(model_actions)==1
            retained=originalB.with_suffix(".retained");originalB.rename(retained);page.reload();page.wait_for_selector("#similarityScore");page.locator("#similaritySourceStatusB").wait_for(state="visible");assert page.locator("#similarityRun").is_disabled() and not page.locator("#similaritySourceStatusA").is_visible() and not page.locator("#toast.show").count()
            with page.expect_download() as downloaded:page.locator('#similarityResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            assert json.loads(Path(downloaded.value.path()).read_text())["similarity"]==result["similarity"];retained.rename(originalB)
            page.locator("#similarityFileB").set_input_files(str(fixture/"c-rms.wav"));page.wait_for_function("similaritySnapshot.sourceB.name==='c-rms.wav' && similaritySnapshot.sourceB.id!==%s && !document.querySelector('#similarityRun').disabled"%json.dumps(result["sourceBId"]));assert not page.locator("#similaritySourceStatusB").is_visible()
            page.locator("#similarityRun").click();page.wait_for_selector("#similarityScore");page.wait_for_function("similaritySnapshot.draft.job.state==='ready' && !document.querySelector('#similarityRun').disabled");other=page.evaluate("similaritySnapshot.result");assert other["id"]!=result["id"] and other["similarity"]<result["similarity"]
            # Controlled identical preceding native response replay, not new inference.
            (tmp/"replay-once").touch();page.locator("#similarityRun").click();page.locator("#similarityCancel").click();page.wait_for_function("similaritySnapshot.draft.job.state==='cancelled'");assert page.evaluate("similaritySnapshot.result.id")==other["id"]
            (tmp/"replay-once").touch();(tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#similarityRun').disabled");page.locator("#similarityRun").click();page.wait_for_function("similaritySnapshot.draft.job.state==='error'");assert page.evaluate("similaritySnapshot.result.id")==other["id"] and page.locator("#similarityJob.asrError").is_visible()
            page.evaluate("openModels('installed','spk')");assert page.locator("#modelList .mmItem").count()==1;page.locator("#modelList .mmItem button").last.click();assert page.locator("#useSimilarity").is_visible() and not page.locator("#useSpeech,#useAsr,#useVad,#useIsolation,#useDiar,#useClone,#useDesign").count();page.evaluate("dlg.close();openModels('catalog','spk')");page.wait_for_selector('[data-family="wespeaker"]');assert page.locator("#catalogResults [data-family]").count()==1
            for kind in ("speech","vad","asr","s2s","diar"):
                page.evaluate("quickModels(%s)"%json.dumps(kind));assert page.locator("#modelPicker .modelOption").count()==0;page.evaluate("dlg.close()")
            assert not errors,errors;context.close()
        browser.close();print("PASS real WeSpeaker RU/EN1366/390/320 two explicit synthetic clips, numeric cosine only, A/B playback and scalar JSON, local missing B recovery, controlled cancel/error, separate ASR/VAD/Isolation/Diar/TTS drafts, model filters/no autoswitch")
    finally:app.terminate();app.wait(timeout=10)
