"""Optional Chromium Sano RU / external eSpeak settings regression.
Uses synthetic status for paths and readiness. Actual CPU inference and loader
checks live in sano-native.test.mjs. No runtime/model downloads here.
"""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

repo = Path(__file__).resolve().parents[2]
shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
with tempfile.TemporaryDirectory(prefix="guppy-sano-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0));port = sock.getsockname()[1];sock.close()
    url = f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(150):
            try:
                initial=json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy did not start")
        catalog_data={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        families=[("sano","sanotts"),("tiny","tiny_voca"),("pocket","pocket_tts")]
        items=[]
        for id,family in families:
            c=next(c for c in initial["catalog"] if c["family"]==family)
            items.append(dict(id=id,family=family,variant=c.get("variant"),quant=c.get("quant"),name=c["name"],
                file="D:\\Models\\"+c["name"],catalogId=c["id"],size=c["size"],tuning=initial["tuning"]))
        library=r"D:\Программы\eSpeak NG\libespeak-ng.dll"
        data=r"D:\Программы\eSpeak NG\espeak-ng-data"
        missing={"status":"missing","configured":False,"library":"","data":"","error":"eSpeak-ng: Install eSpeak-ng or configure library and data paths"}
        detected={"status":"detected","configured":True,"library":library,"data":data}
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                ru=locale.startswith("ru")
                status={**initial,"items":items,"active":"sano","family":"sanotts","phase":"idle","ready":False,"espeak":dict(missing)}
                context=browser.new_context(locale=locale,viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
                page=context.new_page();errors=[];actions=[]
                page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status))
                page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                def route_model(r):
                    body=r.request.post_data_json;actions.append(body)
                    if body["action"]=="espeak-detect":
                        return r.fulfill(json={"espeak":{**detected,"configured":False}})
                    assert body["action"]=="espeak-settings",body
                    if body["library"]=="" and body["data"]=="":status["espeak"]=dict(missing)
                    elif body["library"]=="bad fixture":
                        return r.fulfill(status=400,json={"error":"eSpeak-ng: Specify both library and data paths"})
                    else:
                        assert body["library"]==library and body["data"]==data,body
                        status["espeak"]=dict(detected)
                    r.fulfill(json={"espeak":status["espeak"]})
                page.route("**/api/model",route_model)
                page.goto(url);page.wait_for_function("typeof family==='function' && family()==='sanotts'");page.wait_for_selector("#turns textarea")
                assert page.locator("#turns button.select,#turns .qStyle").count()==0
                page.locator("#controls").click()
                assert page.locator("#seed").count()==0
                speed=page.locator("#synthesisSpeed")
                assert speed.is_visible() and speed.get_attribute("min")=="0.5" and speed.get_attribute("max")=="2"
                assert ("детерминированный" if ru else "Deterministic") in page.locator("#sampling").inner_text()
                ph=page.locator("#turns textarea").first.get_attribute("placeholder")
                assert ("русском" if ru else "Russian") in ph,ph
                page.evaluate("quickModels('clone')")
                assert page.locator('#modelPicker .modelOption[value="sano"]').count()==0
                assert page.locator('#modelPicker .modelOption[value="pocket"]').count()==1
                page.evaluate("dlg.close()")
                status.update(active="tiny",family="tiny_voca",phase="ready",ready=True);page.evaluate("refreshModel()")
                if not page.locator("#sampling").is_visible():page.locator("#controls").click()
                seed=page.locator("#seed");assert seed.is_visible();seed.fill("392")
                status.update(active="sano",family="sanotts",phase="idle",ready=False);page.evaluate("refreshModel()")
                assert page.locator("#seed").count()==0
                status.update(active="tiny",family="tiny_voca",phase="ready",ready=True);page.evaluate("refreshModel()")
                if not page.locator("#sampling").is_visible():page.locator("#controls").click()
                assert page.locator("#seed").input_value()=="392"
                # Restoring a deterministic take has no seed; when used with
                # a stochastic model the blank input must not submit seed 0.
                status.update(active="sano",family="sanotts",phase="idle",ready=False);page.evaluate("refreshModel()")
                page.evaluate("takes.push({id:'sano-fixture',family:'sanotts',variant:'RU',seed:null,lines:[{text:'Тест.',voice:''}],sampling:{synthesisSpeed:1},time:Date.now()});restore('sano-fixture')")
                if page.locator("dialog #yes").is_visible():page.locator("dialog #yes").click()
                assert page.evaluate("seed==='' && family()==='sanotts'") and page.locator("#seed").count()==0
                status.update(active="tiny",family="tiny_voca",phase="ready",ready=True);page.evaluate("refreshModel()")
                if not page.locator("#sampling").is_visible():page.locator("#controls").click()
                assert page.locator("#seed").input_value()=="" and page.evaluate("seed===''")
                page.route("**/api/enqueue",lambda r:r.fulfill(status=400,json={"error":"test only: no synthesis"}))
                with page.expect_request("**/api/enqueue") as queued:
                    page.locator("#go").click()
                assert queued.value.post_data_json["first"] is None
                page.wait_for_function("!busy")
                page.locator("#seed").fill("0")
                with page.expect_request("**/api/enqueue") as queued:
                    page.locator("#go").click()
                assert queued.value.post_data_json["first"]==0
                page.wait_for_function("!busy")
                page.evaluate("openModels('installed');modelDetails('sano')")
                assert page.locator("#useSpeech").count()==1 and page.locator("#useClone,#useDesign").count()==0
                assert page.locator("dialog .dependencyNotice").count()==1
                page.locator("dialog .dependencyNotice button").click()
                card=page.locator("#espeakCard");assert card.is_visible()
                assert ("Не найден" if ru else "Missing")==card.locator("#espeakState").inner_text()
                assert card.locator("#espeakPaths").evaluate("e=>e.open")
                assert ("Установите eSpeak-ng отдельно" if ru else "Install eSpeak-ng") in card.locator("#espeakReason").inner_text()
                card.locator("#espeakDetect").click()
                page.wait_for_function("document.querySelector('#espeakLibrary').value!==''")
                assert card.locator("#espeakLibrary").input_value()==library and card.locator("#espeakData").input_value()==data
                assert [a["action"] for a in actions]==["espeak-detect"]
                # Detection previews paths but cannot save them or claim working synthesis.
                assert ("Не найден" if ru else "Missing")==card.locator("#espeakState").inner_text()
                output=card.locator("#espeakResult");assert output.get_attribute("data-kind")=="notice"
                notice_color=output.evaluate("e=>getComputedStyle(e).color")
                card.locator("#espeakLibrary").fill(' '+library+' ')
                page.evaluate("refreshModel()")
                assert card.locator("#espeakLibrary").input_value()==' '+library+' '
                card.locator("#espeakSave").click();card.locator("#espeakSave").wait_for(state="visible")
                page.wait_for_function("document.querySelector('#espeakState').textContent.includes('·')")
                assert ("не проверен" if ru else "not verified") in card.locator("#espeakState").inner_text()
                assert actions[-1]=={"action":"espeak-settings","library":library,"data":data}
                assert output.get_attribute("data-kind")=="notice" and output.evaluate("e=>getComputedStyle(e).color")==notice_color
                card.locator("#espeakLibrary").fill("bad fixture");card.locator("#espeakSave").click()
                page.wait_for_function("document.querySelector('#espeakResult').dataset.kind==='error'")
                assert output.evaluate("e=>getComputedStyle(e).color")!=notice_color
                assert ("Укажите оба пути" if ru else "Specify both") in output.inner_text()
                status["espeak"]={**detected,"status":"ready"};page.evaluate("refreshModel()")
                assert ("Проверен синтезом" if ru else "Verified by synthesis")==card.locator("#espeakState").inner_text()
                status["espeak"]={**detected,"status":"error","error":"eSpeak-ng: Dependency changed; configure and reload"};page.evaluate("refreshModel()")
                assert ("Ошибка зависимости" if ru else "Dependency error")==card.locator("#espeakState").inner_text()
                assert ("Файлы зависимости изменились" if ru else "Dependency changed") in card.locator("#espeakReason").inner_text()
                card.locator("#espeakAuto").click();page.wait_for_function("document.querySelector('#espeakLibrary').value==='' && document.querySelector('#espeakData').value===''")
                assert actions[-1]=={"action":"espeak-settings","library":"","data":""}
                page.evaluate("show('settings')")
                assert not card.locator("#espeakPaths").evaluate("e=>e.open"),"ordinary Settings keeps manual paths collapsed"
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True)
                    card.scroll_into_view_if_needed();page.screenshot(path=str(Path(shots)/f"sano-settings-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844})
                card.locator("#espeakPaths summary").click();card.scroll_into_view_if_needed()
                assert card.evaluate("e=>e.scrollWidth<=e.clientWidth+1"),card.bounding_box()
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
                if shots:page.screenshot(path=str(Path(shots)/f"sano-mobile-{locale}.png"))
                page.set_viewport_size({"width":1366,"height":768})
                page.evaluate("openModels('catalog')")
                sano=page.locator('[data-family="sanotts"]');sano.wait_for(state="visible")
                assert sano.locator(".dependencyHint").count()==1 and "6 MB" in sano.locator("select").inner_text()
                assert page.locator('[data-family="tiny_voca"] .dependencyHint').count()==0
                page.evaluate("inspectCatalog('sanotts-ru-f32')")
                assert page.locator("dialog .dependencyNotice").count()==1
                page.locator("dialog .packageFiles summary").click()
                assert "config.json" in page.locator("dialog .packageFiles").inner_text()
                page.evaluate("dlg.close()")
                status.update(external=True,espeak={"status":"external"});page.evaluate("refreshModel()")
                page.wait_for_function("modelInfo.external===true && modelInfo.espeak.status==='external'");page.evaluate("show('settings')")
                assert card.is_visible()
                assert card.locator("#espeakLibrary,#espeakSave,#espeakDetect").count()==0
                assert ("внешнем сервере" if ru else "external server") in card.inner_text()
                assert not errors,errors
                context.close()
            browser.close()
        print("PASS: Sano fixed RU voice/speed, Tiny Seed preserved on switch, history null/explicit-zero enqueue, no clone, compact RU/EN light/dark eSpeak settings with neutral results and localized errors, detect/save/auto, external server and mobile layout")
    finally:
        app.terminate();app.wait(timeout=10)
