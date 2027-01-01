"""Optional real Chromium PocketTTS UI regression (synthetic status/voice data).
The actual GGUF and inference tests live in pocket-native.test.mjs.
Set GUPPY_TEST_CHROMIUM; no model downloads or external catalog requests.
"""
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import wave
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

repo = Path(__file__).resolve().parents[2]
shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
family = os.environ.get("GUPPY_TEST_POCKET_UI_FAMILY", "pocket_tts")
assert family in ("pocket_tts", "pocket_tts_small")
small = family == "pocket_tts_small"
variant = "18M-ReFL-English" if small else "English"
size_label = "116 MB" if small else "134 MB"
package_dir = "PocketTTS-Small-GGUF/english-18m-refl" if small else "PocketTTS-GGUF/english"
with tempfile.TemporaryDirectory(prefix="guppy-pocket-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0));port = sock.getsockname()[1];sock.close()
    url = f"http://127.0.0.1:{port}"
    env = {**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""}
    app = subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(150):
            try:
                status = json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy did not start")
        c = next(c for c in status["catalog"] if c["family"] == family)
        items = [dict(id="pocket",family=family,variant=variant,quant=c["quant"],name=c["name"],
                      file="D:\\Models\\"+package_dir.replace("/","\\")+"\\"+c["name"],catalogId=c["id"],size=c["size"],tuning=status["tuning"]),
                 dict(id="neu",family="neutts_mini",quant="Q8_0",name="neu.gguf",size=1000,tuning=status["tuning"])]
        status.update(items=items,active="pocket",family=family,phase="ready",ready=True)
        catalog_data={"catalog":status["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        voice_id="785afe82-2a7c-4415-a2fe-89ee8b21dd69"
        custom={"id":voice_id,"name":"Canary","text":"","source":"import"}
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                page=browser.new_page(locale=locale,viewport={"width":1366,"height":768})
                errors=[];page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status))
                page.route("**/api/data",lambda r:r.fulfill(json={"voices":[custom],"takes":[]}))
                page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                page.goto(url);page.wait_for_function("expected => typeof family==='function' && family()===expected",arg=family)
                page.wait_for_selector("#turns textarea")
                assert "Alba" in page.locator("#turns button.select").first.inner_text()
                placeholder=page.locator("#turns textarea").first.get_attribute("placeholder")
                assert ("английском" in placeholder if locale.startswith("ru") else "English" in placeholder),placeholder
                assert page.locator("#sampling .paramGrid input").count()==0
                page.locator("#turns button.select").first.click()
                alba=page.locator("#choices button.select").filter(has_text="Alba")
                canary=page.locator("#choices button.select").filter(has_text="Canary")
                assert alba.count()==1 and canary.count()==1
                assert page.evaluate("id => hasStockPreview(id)",family+"_alba") == (not small)
                assert not any(word in alba.inner_text() for word in ["Мужской","Женский","Male","Female"])
                assert not any(word in canary.inner_text() for word in ["Нужна расшифровка","Needs transcript"])
                canary.click();assert "Canary" in page.locator("#turns button.select").first.inner_text()
                page.locator("#turns button.select").first.click();alba.click()
                assert page.evaluate("lines[0].voice")==voice_id
                assert "Alba" in page.locator("#turns button.select").first.inner_text()
                page.locator("#turns button.select").first.click()
                button="Создать голос" if locale.startswith("ru") else "Create voice"
                page.locator("dialog button").filter(has_text=button).click()
                form=page.locator(".cloneForm");form.wait_for(state="visible")
                assert not form.locator("[name=words]").evaluate("e=>e.required")
                assert "hear" in form.locator("[name=sample]").input_value()
                form.locator("[name=words]").fill("Keep words")
                form.locator("[name=sample]").fill("Keep sample")
                fixture=io.BytesIO()
                with wave.open(fixture,"wb") as silence:
                    silence.setparams((1,2,24000,0,"NONE","not compressed"));silence.writeframes(bytes(48000))
                form.locator("[name=wav]").set_input_files({"name":"silence.wav","mimeType":"audio/wav","buffer":fixture.getvalue()})
                status.update(active="neu",family="neutts_mini");page.evaluate("refreshModel()")
                assert form.locator("[name=words]").evaluate("e=>e.required")
                assert form.locator("[name=sample]").input_value()=="Keep sample"
                status.update(active="pocket",family=family);page.evaluate("refreshModel()")
                assert not form.locator("[name=words]").evaluate("e=>e.required")
                assert form.locator("[name=words]").input_value()=="Keep words"
                assert form.locator("[name=wav]").evaluate("e=>e.files[0].name")=="silence.wav"
                # Model manager navigation deliberately discards this dirty clone.
                page.evaluate("()=>{void openModels('installed')}")
                page.locator('dialog.voiceDraftAsk[open]').wait_for();assert page.evaluate("page==='design'")
                page.locator('dialog.voiceDraftAsk button[value=yes]').click()
                assert size_label in page.locator("#modelList .mmItem").first.inner_text()
                page.evaluate("modelDetails('pocket')")
                files=page.locator("dialog .packageFiles")
                assert files.count()==1 and not files.evaluate("e=>e.open")
                files.locator("summary").click();assert "embeddings/alba.safetensors" in files.inner_text()
                assert files.locator("a").count()==2
                page.evaluate("dlg.close();openModels('catalog')")
                page.wait_for_selector(f'[data-family="{family}"]')
                row=page.locator(f'[data-family="{family}"]')
                assert size_label in row.locator("select").inner_text()
                page.evaluate("id => modelPath(id)",c["id"])
                assert package_dir in page.locator("dialog").inner_text()
                assert page.locator("dialog .packageFiles").count()==1
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True)
                    page.screenshot(path=str(Path(shots)/f"{family}-dialog-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844})
                page.locator("dialog .packageFiles summary").click()
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                if shots:page.screenshot(path=str(Path(shots)/f"{family}-dialog-mobile-{locale}.png"))
                assert not errors,errors
                page.close()
            browser.close()
        if not small:
            with urlopen(url+"/previews/pocket_tts/pocket_tts_alba.mp3",timeout=2) as r:
                assert r.status==200 and len(r.read())>1000
        print(f"PASS: {family} EN stock+audio-only clone, preserved form/model switch, correct total package size, compact expandable assets, RU/EN/mobile and accurate preview availability")
    finally:
        app.terminate();app.wait(timeout=10)
