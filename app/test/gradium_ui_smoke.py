"""Optional Chromium Gradium fixed-voice/EN and compact package UI check.
Synthetic model status; actual package/inference coverage is gradium-native.test.mjs.
Set GUPPY_TEST_CHROMIUM; no network downloads or external catalog requests.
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
with tempfile.TemporaryDirectory(prefix="guppy-gradium-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0));port = sock.getsockname()[1];sock.close()
    url = f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(150):
            try:
                status=json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy did not start")
        c=next(c for c in status["catalog"] if c["family"]=="gradium_phonon")
        pocket=next(c for c in status["catalog"] if c["family"]=="pocket_tts")
        items=[dict(id="gradium",family=c["family"],variant=c["variant"],quant=c["quant"],name=c["name"],
                    file="D:\\Models\\phonon-31m-en\\"+c["name"],catalogId=c["id"],size=c["size"],tuning=status["tuning"]),
               dict(id="pocket",family=pocket["family"],variant=pocket["variant"],quant=pocket["quant"],name=pocket["name"],
                    file="D:\\Models\\PocketTTS-GGUF\\english\\"+pocket["name"],catalogId=pocket["id"],size=pocket["size"],tuning=status["tuning"])]
        status.update(items=items,active="gradium",family=c["family"],phase="ready",ready=True)
        catalog_data={"catalog":status["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                page=browser.new_page(locale=locale,viewport={"width":1366,"height":768})
                errors=[];page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status))
                page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                page.goto(url);page.wait_for_function("typeof family==='function' && family()==='gradium_phonon'");page.wait_for_selector("#turns textarea")
                assert page.locator("#turns button.select").count()==0
                assert page.locator("#turns .qStyle").count()==0
                ph=page.locator("#turns textarea").first.get_attribute("placeholder")
                assert ("английском" in ph if locale.startswith("ru") else "English" in ph),ph
                assert page.locator("#sampling .paramGrid input").count()==0
                assert page.evaluate("stockVoices().filter(v=>v.source==='gradium_phonon').length")==0
                page.evaluate("quickModels('clone')")
                assert page.locator('#modelPicker .modelOption[value="gradium"]').count()==0
                assert page.locator('#modelPicker .modelOption[value="pocket"]').count()==1
                page.evaluate("dlg.close()")
                status.update(active="pocket",family="pocket_tts");page.evaluate("refreshModel()")
                assert "Alba" in page.locator("#turns button.select").first.inner_text()
                status.update(active="gradium",family="gradium_phonon");page.evaluate("refreshModel()")
                assert page.locator("#turns button.select").count()==0
                page.evaluate("openModels('installed');modelDetails('gradium')")
                assert page.locator("#useSpeech").count()==1
                assert page.locator("#useClone,#useDesign").count()==0
                assert page.locator("dialog .packageFiles").count()==1
                assert not page.locator("dialog .packageFiles").evaluate("e=>e.open")
                page.locator("dialog .packageFiles summary").click()
                assert "default-voice.safetensors" in page.locator("dialog .packageFiles").inner_text()
                assert "256 KB" in page.locator("dialog .packageFiles").inner_text()
                page.evaluate("dlg.close();openModels('catalog')")
                row=page.locator('[data-family="gradium_phonon"]');row.wait_for(state="visible")
                fixed="Один голос" if locale.startswith("ru") else "Fixed voice"
                assert fixed in row.inner_text() and "85 MB" in row.locator("select").inner_text()
                page.evaluate("inspectCatalog('gradium-phonon-31m-en-q8_0')")
                assert "85 MB · "+fixed in page.locator("dialog").inner_text()
                page.evaluate("modelPath('gradium-phonon-31m-en-q8_0')")
                assert "phonon-31m-en" in page.locator("dialog").inner_text()
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True)
                    page.screenshot(path=str(Path(shots)/f"gradium-desktop-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844})
                page.locator("dialog .packageFiles summary").click()
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                if shots:page.screenshot(path=str(Path(shots)/f"gradium-mobile-{locale}.png"))
                assert not errors,errors
                page.close()
            browser.close()
        print("PASS: Gradium English fixed text-only voice, no clone/design/preset selector, Pocket switch unaffected, correct 85 MB two-file package, RU/EN mobile layout")
    finally:
        app.terminate();app.wait(timeout=10)
