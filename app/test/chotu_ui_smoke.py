"""Real browser UI with isolated status fixtures; no audio/model uploads."""
import json, os, socket, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
os.chdir(repo)
shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
with tempfile.TemporaryDirectory(prefix="guppy-chotu-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1",0));port=sock.getsockname()[1];sock.close()
    url=f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(150):
            try:
                initial=json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        catalog_data={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        families=[("chotu","chotu_tts"),("sano","sanotts"),("pocket","pocket_tts")]
        items=[]
        for mid,family in families:
            c=next(c for c in initial["catalog"] if c["family"]==family)
            items.append(dict(id=mid,family=family,variant=c.get("variant"),quant=c.get("quant"),name=c["name"],file="D:\\Models\\"+c["name"],catalogId=c["id"],size=c["size"],tuning=initial["tuning"]))
        lib=r"D:\Программы\eSpeak NG\libespeak-ng.dll";dat=r"D:\Программы\eSpeak NG\espeak-ng-data"
        detected={"status":"detected","configured":True,"library":lib,"data":dat}
        missing={"status":"missing","configured":False,"library":"","data":"","error":"eSpeak-ng: Install eSpeak-ng or configure library and data paths"}
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                ru=locale.startswith("ru")
                status={**initial,"items":items,"active":"chotu","family":"chotu_tts","phase":"idle","ready":False,"espeak":dict(missing),"espeakLanguage":"en","espeakByLanguage":{"en":dict(missing),"ru":dict(detected)}}
                ctx=browser.new_context(locale=locale,viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
                page=ctx.new_page();errors=[];actions=[]
                page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status));page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                def route_model(r):
                    body=r.request.post_data_json;actions.append(body)
                    assert body.get("language")=="en",body
                    if body["action"]=="espeak-detect":return r.fulfill(json={"espeak":{**detected,"configured":False}})
                    assert body["action"]=="espeak-settings" and body["library"]==lib and body["data"]==dat,body
                    status["espeakByLanguage"]["en"]=dict(detected)
                    r.fulfill(json={"espeak":detected})
                page.route("**/api/model",route_model)
                page.goto(url);page.wait_for_function("typeof family==='function' && family()==='chotu_tts'");page.wait_for_selector("#turns textarea")
                assert page.locator("#controls,#sampling,#seed,#turns .qStyle").count()==0
                ph=page.locator("#turns textarea").first.get_attribute("placeholder");assert ("английском" if ru else "English") in ph,ph
                initial_voice=page.locator("#turns button.select").first.inner_text();assert any(name in initial_voice for name in ["Heart","Bella","Nicole","Adam","Fenrir","Michael","Emma","Lewis"]),initial_voice
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"chotu-editor-{locale}.png"))
                page.evaluate("picker()")
                choices=page.locator("#choices .pickVoice");assert choices.count()==8,choices.count()
                assert page.locator("#choices .audition").count()==0
                assert "Emma" in choices.nth(6).inner_text() or "Emma" in page.locator("#choices").inner_text()
                page.locator("#choices .select").filter(has_text="Lewis").click()
                assert "Lewis" in page.locator("#turns button.select").first.inner_text()
                # Voice selection / dependency contexts do not duplicate model cards.
                page.evaluate("quickModels('clone')");assert page.locator('#modelPicker .modelOption[value="chotu"]').count()==0;page.evaluate("dlg.close()")
                page.evaluate("openModels('catalog')")
                chotu=page.locator('[data-family="chotu_tts"]');chotu.wait_for(state="visible")
                assert chotu.locator(".dependencyHint").count()==1
                assert page.locator('[data-family="sanotts"] .dependencyHint').count()==0
                assert "4 MB" in chotu.locator("select").inner_text()
                # Current model is RU; opening English dependency settings from
                # catalog must still detect/save English, not inherit RU readiness.
                status.update(active="sano",family="sanotts",espeakLanguage="ru",espeak=dict(detected))
                page.evaluate("async()=>{await refreshModel();openModels('catalog');inspectCatalog('chotu-tts-v0.3-f32')}")
                note=page.locator("dialog .dependencyNotice");assert note.count()==1 and ("Только CPU" if ru else "CPU only") in note.inner_text()
                note.locator("button").click();card=page.locator("#espeakCard");assert card.is_visible()
                assert ("Не найден" if ru else "Missing") in card.locator("#espeakState").inner_text()
                assert ("Английский" if ru else "English") in card.locator("h3").inner_text()
                assert card.locator("#espeakPaths").evaluate("e=>e.open")
                card.locator("#espeakDetect").click();page.wait_for_function("document.querySelector('#espeakLibrary').value!==''")
                card.locator("#espeakSave").click();page.wait_for_function("document.querySelector('#espeakState').textContent.includes('·')")
                assert actions[-1]=={"action":"espeak-settings","library":lib,"data":dat,"language":"en"}
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True);card.scroll_into_view_if_needed();page.screenshot(path=str(Path(shots)/f"chotu-settings-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844});card.scroll_into_view_if_needed()
                assert card.evaluate("e=>e.scrollWidth<=e.clientWidth+1") and page.evaluate("document.documentElement.scrollWidth<=innerWidth")
                status.update(active="chotu",family="chotu_tts",espeakLanguage="en",espeak=dict(detected))
                page.evaluate("async()=>{await refreshModel();show('speech');picker()}")
                assert page.locator("#choices .pickVoice").count()==8 and page.locator("#choices .audition").count()==0
                dialog=page.locator("dialog");assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                if shots:page.screenshot(path=str(Path(shots)/f"chotu-picker-mobile-{locale}.png"))
                page.evaluate("dlg.close();show('library')");assert page.locator(".voiceTiles article").filter(has_text="Heart").count()>=1
                # A saved three-take count from a profile with visible settings must
                # not silently generate three identical takes on Chotu.
                status.update(active="sano",family="sanotts",espeakLanguage="ru",espeak=dict(detected),ready=True,phase="ready")
                page.evaluate("async()=>{await refreshModel();show('speech');sideView('params')}")
                page.locator("#takeCount").select_option("3")
                assert page.evaluate("prefs.count") == 3
                status.update(active="chotu",family="chotu_tts",espeakLanguage="en",espeak=dict(detected),ready=True,phase="ready")
                page.evaluate("async()=>{await refreshModel();show('speech')}")
                assert page.locator("#takeCount").count()==0
                assert "×3" not in page.locator("#go").inner_text()
                page.locator("#turns textarea").first.fill("A small boat sails.")
                calls=[]
                def capture_enqueue(r):
                    calls.append(r.request.post_data_json)
                    r.fulfill(status=400,json={"error":"Fixture intercepted enqueue; no inference"})
                page.route("**/api/enqueue",capture_enqueue)
                page.locator("#go").click()
                for _ in range(50):
                    if calls:break
                    page.wait_for_timeout(50)
                assert calls and calls[0]["copies"]==1,calls
                assert calls[0]["first"] is None,calls
                assert page.evaluate("prefs.count") == 3
                status.update(active="sano",family="sanotts",espeakLanguage="ru",espeak=dict(detected))
                page.evaluate("async()=>{await refreshModel();show('speech');sideView('params')}")
                assert page.locator("#takeCount").input_value()=="3"
                assert not errors,errors
                ctx.close()
            browser.close()
        print("PASS: Chotu 8 preset voices, no seed/speed/style/clone/absent preview controls, language-specific dependency badges/settings, RU/EN desktop/mobile")
    finally:
        app.terminate();app.wait(timeout=10)
