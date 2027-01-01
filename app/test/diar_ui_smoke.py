"""Actual Nemotron Q8 GUI integration; all test voices are original Flite.
Eight-speaker/overlap rendering is a separate explicitly synthetic layout
fixture, not a claim that the actual two-voice recording has eight speakers.
"""
import json, os, shutil, socket, subprocess, tempfile, time, sqlite3, uuid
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
with tempfile.TemporaryDirectory(prefix="guppy-diar-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);native=tmp/"models"/"Nemotron-3-Diarization-GGUF"/"nemotron-3-diarization-q8_0.gguf";native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_DIAR_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_DIAR_LOG":str(tmp/"requests.log"),"GUPPY_TEST_DIAR_DELAY":"2000","GUPPY_TEST_DIAR_ERROR_ONCE":str(tmp/"fail-once"),"GUPPY_TEST_DIAR_REPLAY_ONCE":str(tmp/"replay-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/diar-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"});req(url,"/api/model",{"action":"use","path":str(native)});loaded=phase(url,"ready");assert loaded["task"]=="diar";key=loaded["active"]
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));fixture=Path(os.environ["GUPPY_TEST_DIAR_SPEECH"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/model",{"action":"unload"});phase(url,"idle")
            context=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(30000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            print("Open",lang,flush=True);page.goto(url);page.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.task==='diar' && modelInfo?.phase==='idle'");page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            click_route(page,"asr");page.wait_for_selector("#asrRun");before=page.evaluate("asrSnapshot?.source?.id||null");page.locator("#asrFile").set_input_files(str(fixture/"dialogue16.wav"));page.wait_for_function("asrSnapshot?.source?.name==='dialogue16.wav' && asrSnapshot.source.id!==%s"%json.dumps(before));asr_id=page.evaluate("asrSnapshot.source.id");assert page.locator("#asrRun").is_disabled()
            click_route(page,"tools");page.wait_for_selector("#toolRun");before=page.evaluate("toolSnapshot?.source?.id||null");page.locator("#toolFile").set_input_files(str(fixture/"dialogue16.wav"));page.wait_for_function("toolSnapshot?.source?.name==='dialogue16.wav' && toolSnapshot.source.id!==%s"%json.dumps(before));vad_id=page.evaluate("toolSnapshot.source.id");assert page.locator("#toolRun").is_disabled()
            click_route(page,"s2s");page.wait_for_selector("#isolationRun");before=page.evaluate("isolationSnapshot?.source?.id||null");page.locator("#isolationFile").set_input_files(str(fixture/"dialogue16.wav"));page.wait_for_function("isolationSnapshot?.source?.name==='dialogue16.wav' && isolationSnapshot.source.id!==%s"%json.dumps(before));iso_id=page.evaluate("isolationSnapshot.source.id");assert page.locator("#isolationRun").is_disabled()
            click_route(page,"diar");page.wait_for_selector("#diarRun");assert tool_count(page)==8 and page.locator("#diarRun").is_disabled() and not model_actions
            page.locator("#diarFile").set_input_files({"name":"invalid.wav","mimeType":"audio/wav","buffer":b"not a wave"});page.locator("#diarNotice").wait_for(state="visible");assert not page.locator("#toast.show").count();click_route(page,"vad");page.wait_for_selector("#toolRun");assert not page.locator("#diarNotice,#toast.show").count();click_route(page,"diar");page.wait_for_selector("#diarRun")
            page.locator("#diarDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;page.locator("#modelPicker .modelOption").first.click();page.wait_for_function("modelInfo?.task==='diar' && modelInfo.ready");assert model_actions==[{"action":"load","id":key}]
            name="dialogue-stereo24.wav" if ru else "dialogue16.wav";before=page.evaluate("diarSnapshot?.source?.id||null");page.locator("#diarFile").set_input_files(str(fixture/name));page.wait_for_function("diarSnapshot?.source?.name===%s && diarSnapshot.source.id!==%s && !document.querySelector('#diarRun').disabled"%(json.dumps(name),json.dumps(before)));assert not page.locator("#diarNotice").is_visible()
            page.locator("#diarRun").click();page.wait_for_selector(".diarInterval");page.wait_for_function("diarSnapshot.draft.job.state==='ready' && !document.querySelector('#diarRun').disabled")
            result=page.evaluate("diarSnapshot.result");source_id=page.evaluate("diarSnapshot.source.id");turns=result["speaker_turns"];rate=result["analysis_sample_rate"];assert rate==16000 and result["timestamp_rate_source"]=="normalized-input" and "sample_rate" not in result and result["sourceId"]==source_id
            assert [x["speaker_id"] for x in turns]==["speaker_0","speaker_1","speaker_0","speaker_1"] and page.locator(".diarLane").count()==2 and page.locator(".diarInterval").count()==4
            assert page.locator(".diarLane .diarSpeaker").all_text_contents()==["A","B"];assert page.locator(".markedAxis>div span").count()==3;unit="с" if ru else "s";assert f"{result['analysisFrames']/rate:.2f} {unit}" in page.locator(".markedAxis").inner_text()
            first=turns[0];assert f"{first['start_sample']/rate:.3f} {unit}–{first['end_sample']/rate:.3f} {unit}" in page.locator(".diarInterval").first.inner_text()
            page.wait_for_function("Number.isFinite(document.querySelector('#diarAudio').duration)");page.locator(".diarInterval").first.click();page.wait_for_function("Math.abs(document.querySelector('#diarAudio').currentTime-%s)<.15"%(first['start_sample']/rate))
            with page.expect_download() as downloaded:page.locator('#diarResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            exported=json.loads(Path(downloaded.value.path()).read_text());assert exported["speaker_turns"]==turns and exported["analysis_sample_rate"]==16000 and "sample_rate" not in exported
            original=tmp/"data"/"tool-inputs"/(source_id+".wav");assert original.read_bytes()==(fixture/name).read_bytes()
            if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"diar-desktop-{lang}.png"))
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1");assert group_toggle(page).bounding_box()["height"]>=44
                click_route(page,"vad");page.wait_for_selector("#toolRun");assert page.evaluate("toolSnapshot.source.id")==vad_id
                click_route(page,"s2s");page.wait_for_selector("#isolationRun");assert page.evaluate("isolationSnapshot.source.id")==iso_id
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft
                click_route(page,"asr");page.wait_for_selector("#asrAudio");assert page.evaluate("asrSnapshot.source.id")==asr_id
                click_route(page,"tools");page.wait_for_selector("#isolationRun");click_route(page,"diar");page.wait_for_selector(".diarInterval");assert page.evaluate("diarSnapshot.result.id")==result["id"]
                if shots:page.screenshot(path=str(Path(shots)/f"diar-mobile{width}-{lang}.png"))
            assert len(model_actions)==1
            # Synthetic eight-lane overlap geometry, explicitly not native inference.
            synthetic={**result,"id":str(uuid.uuid4()),"speaker_turns":[{"speaker_id":f"speaker_{i}","start_sample":1000+i*200,"end_sample":12000+i*200,"confidence":0.6} for i in range(8)]};conn=sqlite3.connect(tmp/"data"/"guppy.db",timeout=5)
            try:conn.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",("tool-results",synthetic["id"],int(time.time()*1000),json.dumps(synthetic)));conn.commit()
            finally:conn.close()
            page.evaluate("diarAction('select',{id:%s})"%json.dumps(synthetic["id"]));page.wait_for_function("diarSnapshot.result.id===%s"%json.dumps(synthetic["id"]));assert page.locator(".diarLane").count()==8 and page.locator(".diarLane .diarSpeaker").all_text_contents()==list("ABCDEFGH");assert page.locator(".diarInterval").count()==8
            assert ("Пересечения" if ru else "Overlaps indicate") in page.locator("#diarResult").inner_text();assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
            if shots:page.screenshot(path=str(Path(shots)/f"diar-eight-lanes-fixture-{lang}.png"))
            page.evaluate("diarAction('select',{id:%s})"%json.dumps(result["id"]));page.wait_for_function("diarSnapshot.result.id===%s"%json.dumps(result["id"]));retained=original.with_suffix(".retained");original.rename(retained)
            page.reload();page.wait_for_selector(".diarInterval");page.locator("#diarSourceStatus").wait_for(state="visible");assert page.locator("#diarRun").is_disabled() and page.locator(".diarInterval").first.is_disabled() and not page.locator("#toast.show").count()
            with page.expect_download() as downloaded:page.locator('#diarResult button').filter(has_text="Скачать JSON" if ru else "Export JSON").click()
            assert json.loads(Path(downloaded.value.path()).read_text())["speaker_turns"]==turns;retained.rename(original)
            page.locator("#diarFile").set_input_files(str(fixture/"silence.wav"));page.wait_for_function("diarSnapshot.source.name==='silence.wav' && diarSnapshot.source.id!==%s && !document.querySelector('#diarRun').disabled"%json.dumps(source_id));assert not page.locator("#diarSourceStatus").is_visible()
            page.locator("#diarRun").click();page.wait_for_selector("#diarResult .asrEmptyText");page.wait_for_function("diarSnapshot.draft.job.state==='ready' && !document.querySelector('#diarRun').disabled");prior=page.evaluate("diarSnapshot.result.id");assert page.locator(".diarInterval,.diarLane").count()==0
            # Controlled replay of the exact preceding native silence response.
            (tmp/"replay-once").touch();page.locator("#diarRun").click();page.locator("#diarCancel").click();page.wait_for_function("diarSnapshot.draft.job.state==='cancelled'");assert page.evaluate("diarSnapshot.result.id")==prior
            (tmp/"replay-once").touch();(tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#diarRun').disabled");page.locator("#diarRun").click();page.wait_for_function("diarSnapshot.draft.job.state==='error'");assert page.evaluate("diarSnapshot.result.id")==prior and page.locator("#diarJob.asrError").is_visible()
            page.evaluate("openModels('installed','diar')");assert page.locator("#modelList .mmItem").count()==1;page.locator("#modelList .mmItem button").last.click();assert page.locator("#useDiar").is_visible() and not page.locator("#useSpeech,#useAsr,#useVad,#useIsolation,#useClone,#useDesign").count();page.evaluate("dlg.close();openModels('catalog','diar')");page.wait_for_selector('[data-family="nemotron_3_diar"]');assert page.locator("#catalogResults [data-family]").count()==1
            for kind in ("speech","vad","asr","s2s"):
                page.evaluate("quickModels(%s)"%json.dumps(kind));assert page.locator("#modelPicker .modelOption").count()==0;page.evaluate("dlg.close()")
            assert not errors,errors;context.close()
        browser.close();print("PASS real Nemotron diarization RU/EN1366/390/320, actual A/B/A/B synthetic speakers and 16k clock, seek and exact JSON, simulated 8-lane overlap layout, missing original, silence, controlled cancel/error, separate ASR/VAD/Isolation/TTS drafts, model filters/no autoswitch")
    finally:app.terminate();app.wait(timeout=10)
