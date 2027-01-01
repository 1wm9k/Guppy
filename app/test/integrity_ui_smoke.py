"""Optional real Chromium integrity status/progress/cancel regression.
Uses synthetic status and held API responses; actual cache/hash/inference
coverage is in integrity*.test.mjs. No model downloads or external access.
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
with tempfile.TemporaryDirectory(prefix="guppy-integrity-ui-") as temp, socket.socket() as sock:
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
        else:raise RuntimeError("Guppy did not start")
        catalog_data={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        families=[("tiny","tiny_voca","verified"),("bad","soprano_tts","invalid"),("custom","soprano_tts","unknown"),("unchecked","pocket_tts","unchecked")]
        def make_items():
            items=[]
            for id,family,integrity in families:
                c=next(c for c in initial["catalog"] if c["family"]==family)
                name="my-custom.gguf" if id=="custom" else c["name"]
                item=dict(id=id,family=family,variant=c.get("variant"),quant=c.get("quant"),name=name,file="D:\\Models\\"+name,size=c["size"],tuning=initial["tuning"],integrity=integrity)
                if id!="custom":item["catalogId"]=c["id"]
                items.append(item)
            return items
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                ru=locale.startswith("ru");items=make_items()
                status={**initial,"items":items,"active":"tiny","family":"tiny_voca","phase":"ready","ready":True}
                context=browser.new_context(locale=locale,viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
                page=context.new_page();actions=[];errors=[];held=[]
                page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status))
                page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                def route_model(r):
                    body=r.request.post_data_json;actions.append(body)
                    if body["action"]=="verify":
                        assert body["id"]=="bad";status["changing"]=True
                        status["verification"]={"token":1,"id":"bad","name":items[1]["name"],"kind":"check","bytes":31,"total":100};held.append(r)
                        return
                    if body["action"]=="cancel-verify":
                        status["changing"]=False;status.pop("verification",None)
                        r.fulfill(json={});held.pop().fulfill(status=400,json={"error":"Verification cancelled"});return
                    raise AssertionError(body)
                page.route("**/api/model",route_model)
                page.goto(url);page.wait_for_function("typeof family==='function' && family()==='tiny_voca'");page.wait_for_selector("#turns textarea")
                bad_label="Проверка весов не пройдена" if ru else "Weight verification failed"
                page.evaluate("openModels('installed')")
                labels=page.locator("#modelList .dependencyHint")
                assert labels.count()==1 and labels.first.inner_text()==bad_label
                page.evaluate("quickModels('speech')")
                for id in ["tiny","custom","unchecked"]:assert bad_label not in page.locator(f'#modelPicker button[value="{id}"]').inner_text()
                assert bad_label in page.locator('#modelPicker button[value="bad"]').inner_text()
                page.evaluate("dlg.close()")
                for id,label,known in [
                    ("tiny","SHA-256 совпадает" if ru else "SHA-256 verified",True),
                    ("custom","контрольная сумма неизвестна" if ru else "checksum unknown",False),
                    ("unchecked","SHA-256 ещё не проверена" if ru else "SHA-256 not checked yet",True),
                    ("bad",bad_label,True)]:
                    page.evaluate("modelDetails("+json.dumps(id)+")")
                    assert label in page.locator("#integrityDetail").inner_text()
                    assert page.locator("#checkWeight").count()==(1 if known else 0)
                    if id!="bad":page.evaluate("dlg.close()")
                page.locator("#checkWeight").click()
                progress=page.locator("dialog .verifyProgress");progress.wait_for(state="visible")
                assert "31%" in progress.inner_text() and progress.locator("progress").evaluate("e=>e.value")==31
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"integrity-progress-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844})
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert progress.locator("button").is_visible()
                if shots:page.screenshot(path=str(Path(shots)/f"integrity-mobile-{locale}.png"))
                # Real keyboard focus must survive several 350 ms status
                # updates and the Cancel button must remain the exact node.
                cancel=progress.locator("button");cancel.focus()
                page.evaluate("window.__cancelFixture=document.querySelector('dialog .verifyProgress button')")
                status["verification"]["bytes"]=66
                page.wait_for_function("document.querySelector('dialog .verifyProgress progress').value===66")
                page.wait_for_timeout(800)
                assert page.evaluate("document.activeElement===window.__cancelFixture && document.querySelector('dialog .verifyProgress button')===window.__cancelFixture")
                page.keyboard.press("Enter")
                page.wait_for_function("document.querySelector('#modelError').textContent.length>0")
                assert page.locator("#modelError").inner_text()==("Проверка отменена" if ru else "Verification cancelled")
                progress.wait_for(state="hidden");assert page.locator("#checkWeight").is_enabled()
                assert actions==[{"action":"verify","id":"bad"},{"action":"cancel-verify"}]
                # A changed/repaired artifact can move Bad→Unchecked→Verified
                # while the same detail dialog and record remain open.
                items[1]["integrity"]="unchecked";page.evaluate("refreshModel()")
                assert ("ещё не проверена" if ru else "not checked yet") in page.locator("#integrityDetail").inner_text()
                items[1]["integrity"]="verified";page.evaluate("refreshModel()")
                assert page.locator("#integrityDetail").inner_text()==("SHA-256 совпадает" if ru else "SHA-256 verified")
                assert page.locator("#modelList .dependencyHint").count()==0
                page.evaluate("dlg.close()")
                assert not errors,errors;context.close()
            browser.close()
        print("PASS: RU/EN known/unknown/unchecked/invalid details, only failing row marked, real Chromium 31% progress, keyboard focus retained, actual Cancel API request, mobile no overflow and status updates in same dialog")
    finally:app.terminate();app.wait(timeout=10)
