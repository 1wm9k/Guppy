"""Real browser Kitten UI regression with isolated model status, no downloads."""
import json, os, socket, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
os.chdir(repo)
shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
with tempfile.TemporaryDirectory(prefix="guppy-kitten-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1",0));port=sock.getsockname()[1];sock.close()
    url=f"http://127.0.0.1:{port}"
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""})
    try:
        for _ in range(150):
            try: initial=json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        catalog_data={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        items=[]
        for mid,family in [("kitten","kitten_tts"),("sano","sanotts"),("chotu","chotu_tts")]:
            c=next(c for c in initial["catalog"] if c["family"]==family)
            items.append(dict(id=mid,family=family,variant=c.get("variant"),quant=c.get("quant"),name=c["name"],file="D:\\Models\\"+c["name"],catalogId=c["id"],size=c["size"],tuning=initial["tuning"]))
        lib=r"D:\Программы\eSpeak NG\libespeak-ng.dll";dat=r"D:\Программы\eSpeak NG\espeak-ng-data"
        detected={"status":"detected","configured":True,"library":lib,"data":dat}
        missing={"status":"missing","configured":False,"library":"","data":"","error":"eSpeak-ng: Install eSpeak-ng or configure library and data paths"}
        voices=["Bella","Jasper","Luna","Bruno","Rosie","Hugo","Kiki","Leo"]
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                ru=locale.startswith("ru");status={**initial,"items":items,"active":"kitten","family":"kitten_tts","phase":"idle","ready":False,"espeak":dict(missing),"espeakLanguage":"en","espeakByLanguage":{"en":dict(missing),"ru":dict(detected)}}
                page=browser.new_page(locale=locale,viewport={"width":1366,"height":768});errors=[];actions=[];page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status));page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                def route_model(r):
                    body=r.request.post_data_json;actions.append(body);assert body.get("language")=="en",body
                    if body["action"]=="espeak-detect":return r.fulfill(json={"espeak":{**detected,"configured":False}})
                    assert body["action"]=="espeak-settings" and body["library"]==lib and body["data"]==dat,body
                    status["espeakByLanguage"]["en"]=dict(detected);r.fulfill(json={"espeak":detected})
                page.route("**/api/model",route_model)
                page.goto(url);page.wait_for_function("typeof family==='function' && family()==='kitten_tts'");page.wait_for_selector("#turns textarea")
                assert ("английском" if ru else "English") in page.locator("#turns textarea").first.get_attribute("placeholder")
                page.evaluate("sideView('params')")
                assert page.locator("#sampling .paramGrid input[type=range]").count()==1
                speed=page.locator("#sampling .paramGrid input[type=range]");assert speed.get_attribute("min")=="0.5" and speed.get_attribute("max")=="2"
                assert page.locator("#seed").count()==1 and page.locator("#turns .qStyle").count()==0
                page.evaluate("picker()")
                choices=page.locator("#choices .pickVoice");assert choices.count()==8 and page.locator("#choices .audition").count()==0
                for voice in voices: assert choices.filter(has_text=voice).count()==1
                choices.filter(has_text="Jasper").locator(".select").click();assert "Jasper" in page.locator("#turns button.select").first.inner_text()
                page.evaluate("quickModels('clone')");assert page.locator('#modelPicker .modelOption[value="kitten"]').count()==0;page.evaluate("dlg.close()")
                page.evaluate("openModels('catalog')");row=page.locator('[data-family="kitten_tts"]');row.wait_for(state="visible");assert "302 MB" in row.locator("select").inner_text();assert row.locator(".dependencyHint").count()==1
                # Configure English from a different active Russian model.
                status.update(active="sano",family="sanotts",espeakLanguage="ru",espeak=dict(detected))
                page.evaluate("async()=>{await refreshModel();openModels('catalog');inspectCatalog('kitten-tts-mini-0.8-orig')}")
                note=page.locator("dialog .dependencyNotice");assert note.count()==1 and "eSpeak-ng" in note.inner_text();note.locator("button").click()
                card=page.locator("#espeakCard");assert ("Английский" if ru else "English") in card.locator("h3").inner_text();assert ("Не найден" if ru else "Missing") in card.locator("#espeakState").inner_text()
                card.locator("#espeakDetect").click();page.wait_for_function("document.querySelector('#espeakLibrary').value!==''");card.locator("#espeakSave").click();page.wait_for_function("document.querySelector('#espeakState').textContent.includes('·')")
                assert actions[-1]=={"action":"espeak-settings","library":lib,"data":dat,"language":"en"}
                status.update(active="kitten",family="kitten_tts",espeakLanguage="en",espeak=dict(detected),ready=True,phase="ready")
                page.evaluate("async()=>{await refreshModel();show('speech');sideView('params')}")
                if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"kitten-editor-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844});page.evaluate("picker()")
                dialog=page.locator("dialog");assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1");assert page.locator("#choices .pickVoice").count()==8
                if shots:page.screenshot(path=str(Path(shots)/f"kitten-picker-mobile-{locale}.png"))
                assert not errors,errors;page.close()
            browser.close()
        print("PASS: Kitten Mini 0.8 eight English preset aliases, only speed/seed, missing eSpeak/English settings from RU, no clone/false preview, RU/EN/mobile")
    finally:app.terminate();app.wait(timeout=10)
