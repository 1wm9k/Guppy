"""Actual TinyASR / Tiny-voca with original synthetic speech: RU/EN and compact screens.

Requires the same verified fixtures as asr-native.test.mjs and an existing
Chromium. Only loopback requests; the verified file/engine preload prevents
remote catalog calls in this test. No model or dependency download.
"""
import json, os, shutil, socket, subprocess, tempfile, time, wave
from pathlib import Path
from urllib.request import urlopen, Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route,group_toggle

repo = Path(__file__).resolve().parents[2]
shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")

def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0)); return sock.getsockname()[1]

def req(url, endpoint, body=None):
    return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))

def ready(url,task):
    for _ in range(250):
        s=req(url,"/api/status")
        if s.get("phase")=="ready" and s.get("task")==task and not s.get("changing"):return s
        if s.get("phase")=="error":raise RuntimeError(s.get("error"))
        time.sleep(.04)
    raise RuntimeError("Not ready")

with tempfile.TemporaryDirectory(prefix="guppy-asr-ui-") as temp, sync_playwright() as pw:
    tmp=Path(temp); small=tmp/"tiny-voca-orig.gguf"; native=tmp/"models"/"TinyASR-GGUF"/"tinyasr-en-ru-uk-q4_0.gguf"
    native.parent.mkdir(parents=True);shutil.copyfile(os.environ["GUPPY_TEST_PACKAGE_TINY"],small);shutil.copyfile(os.environ["GUPPY_TEST_ASR_MODEL"],native)
    p=port();backend=port();url=f"http://127.0.0.1:{p}"
    env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(backend),"STUDIO_DATA":str(tmp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(Path(os.environ["GUPPY_TEST_PACKAGE_ENGINE"]).resolve()),"GUPPY_TEST_ASR_LOG":str(tmp/"requests.log"),"GUPPY_TEST_ASR_DELAY":"1300","GUPPY_TEST_ASR_ERROR_ONCE":str(tmp/"fail-once")}
    app=subprocess.Popen(["node","--import",str(repo/"app/test/fixtures/asr-fetch.mjs"),str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(180):
            try:
                if req(url,"/api/install")["ready"]:break
            except (OSError,ValueError):pass
            time.sleep(.05)
        else: raise RuntimeError("Guppy did not start")
        print("Guppy setup ready",flush=True)
        req(url,"/api/model",{"action":"settings","dir":str(tmp/"models"),"auto":False,"idle":0,"backend":"cpu"})
        print("Importing ASR",flush=True)
        req(url,"/api/model",{"action":"use","path":str(native)});asr=ready(url,"asr");asr_id=asr["active"]
        print("Importing TTS",flush=True)
        req(url,"/api/model",{"action":"use","path":str(small)});tts=ready(url,"tts");tts_id=tts["active"]
        print("Launching browser",flush=True)
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru"
            context=browser.new_context(locale=lang+"-"+("RU" if ru else "US"),viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("request",lambda r:model_actions.append(r.post_data_json) if r.url.endswith("/api/model") and r.method=="POST" else None)
            req(url,"/api/model",{"action":"load","id":tts_id});ready(url,"tts")
            print("Open",lang,flush=True)
            page.goto(url);page.wait_for_function("modelInfo?.task==='tts' && modelInfo?.ready");page.wait_for_selector("#turns textarea")
            assert page.locator("nav [data-page]").count()==6
            text=page.locator("#turns textarea").first;draft="Мой черновик" if ru else "My TTS draft";text.fill(draft)
            print("Switch mode",lang,flush=True)
            click_route(page,"asr")
            page.wait_for_selector("#asrRun");assert page.locator("#asrRun").is_disabled();assert not model_actions
            assert req(url,"/api/status")["active"]==tts_id
            page.locator("#asrDraft .taskModel").click();assert page.locator("#modelPicker .modelOption").count()==1;assert page.locator("#modelPicker .modelOption").first.get_attribute("value")==asr_id
            print("Load via picker",lang,flush=True)
            page.locator("#modelPicker .modelOption").first.click()
            page.wait_for_function("modelInfo?.task==='asr' && modelInfo?.ready")
            assert len(model_actions)==1 and model_actions[0]=={"action":"load","id":asr_id},model_actions
            file=Path(os.environ["GUPPY_TEST_ASR_SPEECH"])/(lang+".wav")
            page.locator("#asrFile").set_input_files(str(file));page.wait_for_selector("#asrAudio");page.wait_for_function("asrSnapshot.source.name===%s"%json.dumps(file.name))
            page.locator("#asrLanguage").select_option(lang);page.wait_for_function("asrSnapshot.draft.language===%s"%json.dumps(lang))
            page.wait_for_function("!document.querySelector('#asrRun').disabled")
            print("Transcribe",lang,flush=True)
            page.locator("#asrRun").click();page.wait_for_selector("#asrText");page.wait_for_function("asrSnapshot.draft.job?.state==='ready' && !document.querySelector('#asrRun').disabled")
            raw=page.locator("#asrText").input_value();assert raw and ("запись" if ru else "recording") in raw.lower(),raw
            assert page.locator(".asrTimestamps").count()==2
            page.locator(".asrTimestamps summary").last.click();page.wait_for_selector(".asrTimestamps[open] .asrTimestamp button");
            word=page.evaluate("asrSnapshot.result.words[0]");rate=page.evaluate("asrSnapshot.result.sample_rate"); stamp=page.locator(".asrTimestamps[open] .asrTimestamp button").first.inner_text();assert stamp==f"{word['start_sample']/rate:.2f} {'с' if ru else 's'}–{word['end_sample']/rate:.2f} {'с' if ru else 's'}",stamp
            # Responsive views keep task, file, model and language accessible.
            if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.locator(".asrStudio").evaluate("e=>e.scrollTop=0");page.screenshot(path=str(Path(shots)/f"asr-desktop-{lang}.png"))
            for width in [390,320]:
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(100)
                assert group_toggle(page).is_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
                assert page.locator(".asrStudio").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert group_toggle(page).bounding_box()["height"]>=44
                click_route(page,"tts");page.wait_for_selector("#turns textarea");assert text.input_value()==draft
                assert page.locator("#go").inner_text()==("Выбрать модель озвучки" if ru else "Choose a speech model")
                click_route(page,"asr");page.wait_for_selector("#asrText");assert page.locator("#asrText").input_value()==raw
                if shots:page.screenshot(path=str(Path(shots)/f"asr-mobile{width}-{lang}.png"))
            assert len(model_actions)==1, model_actions
            edit=raw+" Проверено." if ru else raw+" Checked."
            page.locator("#asrText").fill(edit);page.locator("#asrSave").click();page.wait_for_function("asrSnapshot.result.editedText===%s"%json.dumps(edit))
            with page.expect_download() as downloaded:page.locator('.asrResult button').filter(has_text="Скачать TXT" if ru else "Export TXT").click()
            assert Path(downloaded.value.path()).read_text()==edit
            page.reload();page.wait_for_selector("#asrText");assert page.locator("#asrText").input_value()==edit
            source_id=page.evaluate("asrSnapshot.source.id");result_id=page.evaluate("asrSnapshot.result.id")
            page.wait_for_function("!document.querySelector('#asrRun').disabled");page.locator("#asrRun").click();page.locator("#asrCancel").click()
            page.wait_for_function("asrSnapshot.draft.job?.state==='cancelled'");assert page.evaluate("asrSnapshot.source.id") == source_id and page.evaluate("asrSnapshot.result.id")==result_id
            assert page.locator("#asrText").input_value()==edit
            # Distinct, explicit injection after a real native response exercises
            # failure presentation, not an alleged engine failure.
            (tmp/"fail-once").touch();page.wait_for_function("!document.querySelector('#asrRun').disabled");page.locator("#asrRun").click()
            page.wait_for_function("asrSnapshot.draft.job?.state==='error'");assert page.locator("#asrJob.asrError").is_visible();assert page.evaluate("asrSnapshot.source.id")==source_id and page.evaluate("asrSnapshot.result.id")==result_id
            silence=tmp/"silence.wav"
            with wave.open(str(silence),"wb") as f:f.setparams((1,2,16000,0,"NONE","not compressed"));f.writeframes(bytes(64000))
            page.locator("#asrFile").set_input_files(str(silence));page.wait_for_function("asrSnapshot.source.name==='silence.wav'");page.wait_for_function("!document.querySelector('#asrRun').disabled");page.locator("#asrRun").click();page.wait_for_selector(".asrEmptyText");assert page.locator("#asrText").input_value()=="" and page.locator(".asrTimestamps").count()==0
            page.locator("#asrRecent summary").click();page.locator("#asrRecent button").filter(has_text=edit[:60]).first.click();page.wait_for_function("asrSnapshot.result.id===%s"%json.dumps(result_id));assert page.locator("#asrText").input_value()==edit
            page.evaluate("openModels('installed','asr')");assert page.locator("#modelList .mmItem").count()==1
            page.locator("#modelList .mmItem button").last.click();assert page.locator("#useAsr").is_visible();assert not page.locator("#useSpeech,#useClone,#useDesign").count()
            page.evaluate("dlg.close();openModels('catalog','asr')");page.wait_for_selector('[data-family="tinyasr"]');assert page.locator("#catalogResults [data-family]").count()==1
            assert not errors,errors
            context.close()
        browser.close();print("PASS real ASR RU/EN desktop/mobile 390/320, exact task model filter, no automatic model requests, TTS draft retained, native words/segments, editable persistent TXT export; real silence and injected error/cancellation preserve input/result")
    finally:app.terminate();app.wait(timeout=10)
