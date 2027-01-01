"""Optional Chromium regression for duplicate native/legacy model labels.
Runs real Guppy frontend with synthetic status; no engine or downloads.
Set GUPPY_TEST_CHROMIUM to a local Chromium executable.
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
with tempfile.TemporaryDirectory(prefix="guppy-package-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    url = f"http://127.0.0.1:{port}"
    env = {**os.environ, "PORT": str(port), "STUDIO_DATA": temp,
           "DRAMA_BIN": str(Path(temp) / "not-started"), "DRAMA_URL": ""}
    app = subprocess.Popen(["node", str(repo / "app/server.mjs")], env=env)
    try:
        for _ in range(150):
            try:
                status = json.load(urlopen(url + "/api/status", timeout=1)); break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy did not start")
        tiny = next(c for c in status["catalog"] if c["id"] == "tiny_voca-orig")
        assert tiny["nativePackage"]["directory"] == "tiny-voca-GGUF"
        base = dict(family="tiny_voca", name=tiny["name"], quant=tiny["quant"], size=tiny["size"],
                    catalogId=tiny["id"], tuning=status["tuning"])
        items = [dict(base, id="legacy", file="C:\\Models\\tiny-voca-orig.gguf"),
                 dict(base, id="native", file="C:\\Models\\tiny-voca-GGUF\\tiny-voca-orig.gguf"),
                 dict(id="unique", family="soprano_tts", name="soprano.gguf", quant="Q8_0",
                      file="D:\\Other\\soprano.gguf", size=1000, tuning=status["tuning"])]
        status.update(items=items, active="native", family="tiny_voca", phase="ready", ready=True, dir="C:\\Models")
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            page = browser.new_page(locale="ru-RU", viewport={"width": 1366, "height": 768})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.route("**/api/status", lambda r: r.fulfill(json=status))
            page.goto(url); page.wait_for_selector("#turns textarea")
            page.evaluate("quickModels()")
            labels = page.locator("#modelPicker .modelOption em").all_text_contents()
            assert len(labels) == 2, labels
            assert any("tiny-voca-orig.gguf · Models" == text for text in labels), labels
            assert any("tiny-voca-orig.gguf · tiny-voca-GGUF" == text for text in labels), labels
            assert page.locator('#modelPicker .modelOption[value="native"]').get_attribute("title") == items[1]["file"]
            assert page.locator('#modelPicker .modelOption[value="unique"] em').count() == 0
            page.evaluate("dlg.close();openModels('installed')")
            page.wait_for_selector("#modelList .mmItem")
            rows = page.locator("#modelList .mmItem").all_text_contents()
            assert any("tiny-voca-orig.gguf · Models" in text for text in rows), rows
            assert any("tiny-voca-orig.gguf · tiny-voca-GGUF" in text for text in rows), rows
            assert any("soprano.gguf" in text and "Other" not in text for text in rows), rows
            shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
            if shots:
                Path(shots).mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(Path(shots)/"packages-installed.png"))
            page.evaluate("modelPath('tiny_voca-orig')")
            assert "Новый пакет: tiny-voca-GGUF" in page.locator("dialog").inner_text()
            assert "начатые загрузки остаются" in page.locator("dialog").inner_text()
            page.evaluate("dlg.close()")
            status.update(active="legacy", failedModel="native", error="Unsafe or missing native package directory: C:\\Models\\tiny-voca-GGUF", phase="error", ready=False)
            page.evaluate("refreshModel()")
            page.wait_for_selector(".mmError")
            assert "Небезопасная или отсутствующая папка пакета" in page.locator(".mmError").inner_text()
            assert page.locator("#modelList .mmItem").nth(0).locator(".mmStatus").count() == 0
            assert page.locator("#modelList .mmItem").nth(1).locator(".mmStatus").inner_text() == "Ошибка"
            assert items[1]["file"] in page.locator("#modelState").get_attribute("title")
            page.evaluate("quickModels()")
            assert page.locator('#modelPicker .modelOption[value="legacy"]').get_attribute("aria-current") == "true"
            assert page.locator('#modelPicker .modelOption[value="legacy"] [data-phase="error"]').count() == 0
            assert page.locator('#modelPicker .modelOption[value="native"] [data-phase="error"]').inner_text() == "Ошибка"
            page.locator("#modelSearch").fill("Other")
            assert page.locator("#modelPicker .modelOption").count() == 1
            assert page.locator("#modelPicker .modelOption").get_attribute("value") == "unique"
            assert not errors, errors
            browser.close()
            print("PASS: native/legacy duplicate folder labels, full path tooltip, unchanged unique row, native download note, localized error")
    finally:
        app.terminate(); app.wait(timeout=10)
