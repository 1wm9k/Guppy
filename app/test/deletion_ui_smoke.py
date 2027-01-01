"""Optional real Chromium deletion recovery/backup warning regression.
Synthetic status only; actual rollback/crash/HTTP tests in deletion*.test.mjs.
No external network or inference.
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
with tempfile.TemporaryDirectory(prefix="guppy-deletion-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0));port = sock.getsockname()[1];sock.close()
    url = f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":temp,"DRAMA_BIN":str(Path(temp)/"not-started"),"DRAMA_URL":""}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(150):
            try:
                initial=json.load(urlopen(url+"/api/status",timeout=1));break
            except OSError:time.sleep(.05)
        else:raise RuntimeError("Guppy did not start")
        catalog_data={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}
        source=r"D:\Мой студийный архив\Очень длинное имя модели для проверки\model.gguf"
        stage=r"D:\Мой студийный архив\Очень длинное имя модели для проверки\.guppy-delete-84c940a9-8c06-4bc8-bdcb-6176f62d0db4-0.stage"
        warning={"id":"fixture","state":"pending","source":source,"stage":stage,"message":"Deletion rollback conflict; both names retained"}
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for locale in ["ru-RU","en-US"]:
                ru=locale.startswith("ru");status={**initial,"recoveryPending":False,"recovery":[]}
                context=browser.new_context(locale=locale,viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
                page=context.new_page();errors=[];held=[]
                page.on("pageerror",lambda e: errors.append(str(e)))
                page.route("**/api/status",lambda r:r.fulfill(json=status))
                page.route("**/api/catalog",lambda r:r.fulfill(json=catalog_data))
                page.route("**/api/backup-info",lambda r:r.fulfill(json={"directory":r"D:\Guppy\backups","recoveryPending":status["recoveryPending"],"recovery":status["recovery"]}))
                page.route("**/api/backup",lambda r:held.append(r))
                page.goto(url);page.wait_for_selector("#turns textarea")
                page.evaluate("settingsSection='prefData';show('settings')")
                box=page.locator("#deletionRecovery");backup=page.locator("#backup")
                assert not box.is_visible() and backup.is_enabled(),"normal settings have no extra warning"
                # A pending conflict blocks backup and displays exact preserved paths.
                status.update(recoveryPending=True,recovery=[warning]);page.evaluate("refreshModel()")
                box.wait_for(state="visible");assert backup.is_disabled()
                expected="Восстановление удаления" if ru else "Deletion recovery"
                assert expected in box.inner_text()
                box.locator("details summary").click();assert source in box.inner_text() and stage in box.inner_text()
                page.evaluate("openModels('installed')")
                notice=page.locator(".recoveryNotice");assert notice.is_visible()
                notice.locator("button").click();assert box.is_visible() and backup.is_disabled()
                box.locator("details summary").click();assert source in box.inner_text() and stage in box.inner_text()
                assert box.locator("h3").inner_text()==expected
                assert ("Конфликт восстановления" if ru else "Deletion rollback conflict") in box.inner_text()
                if shots:
                    Path(shots).mkdir(parents=True,exist_ok=True);box.scroll_into_view_if_needed();page.screenshot(path=str(Path(shots)/f"deletion-recovery-{locale}.png"))
                page.set_viewport_size({"width":390,"height":844});box.scroll_into_view_if_needed()
                assert box.evaluate("e=>e.scrollWidth<=e.clientWidth+1") and page.evaluate("document.documentElement.scrollWidth<=innerWidth")
                assert source in box.inner_text() and stage in box.inner_text()
                if shots:page.screenshot(path=str(Path(shots)/f"deletion-recovery-mobile-{locale}.png"))
                status.update(recoveryPending=False,recovery=[]);page.evaluate("refreshModel()")
                box.wait_for(state="hidden");assert backup.is_enabled()
                # Status polls must not re-enable a backup button while the
                # authorized backup request itself is still pending.
                backup.click();page.wait_for_function("document.querySelector('#backup').dataset.backupRunning==='1'")
                for _ in range(20):
                    if held:break
                    page.wait_for_timeout(50)
                assert len(held)==1
                page.evaluate("refreshModel()");assert backup.is_disabled()
                held.pop().fulfill(status=400,json={"error":"Backup media changed; retry backup"})
                page.wait_for_function("document.querySelector('#toast').textContent.includes('backup') || document.querySelector('#toast').textContent.includes('копирования')")
                assert backup.is_enabled()
                assert ("Данные изменились" if ru else "Media changed") in page.locator("#toast").inner_text()
                backup.click()
                for _ in range(20):
                    if held:break
                    page.wait_for_timeout(50)
                assert len(held)==1
                held.pop().fulfill(json={"path":r"D:\Guppy\backups\Guppy-fixture"})
                page.wait_for_selector("dialog[open]");assert "Guppy-fixture" in page.locator("dialog").inner_text()
                assert not errors,errors;context.close()
            browser.close()
        print("PASS: RU/EN recovery appears only on conflict, exact retained paths, Models→Data, backup disabled until recovered, normal backup remains usable and locked during request, mobile no overflow")
    finally:app.terminate();app.wait(timeout=10)
