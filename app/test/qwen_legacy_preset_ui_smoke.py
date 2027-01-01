"""Actual browser regression for Qwen Base presets saved before clone modes.

Uses local Guppy server and deterministic model-status fixtures. No weights,
model downloads or synthesis. Run with GUPPY_TEST_CHROMIUM=/path/to/chrome.
"""
import json
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
# Shape of an existing Qwen Base preset before x_vector_only_mode was added.
legacy = dict(temperature=.75, top_p=.95, top_k=40, max_tokens=896, language="auto")
presets = [
    dict(name="Legacy Qwen preset", sampling=legacy, seed="41", count=2),
    dict(name="WAV only preset", sampling={**legacy, "x_vector_only_mode": True}, seed="19", count=1),
    dict(name="Explicit ICL preset", sampling={**legacy, "x_vector_only_mode": False}, seed="23", count=1),
]
for locale in ("ru-RU", "en-US"):
    with tempfile.TemporaryDirectory(prefix="guppy-qwen-legacy-preset-") as temp, sync_playwright() as pw:
        root = Path(temp)
        offline = root / "offline.mjs"
        offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline preset fixture');};")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        env = {**os.environ, "PORT": str(port), "STUDIO_DATA": str(root/"data"), "DRAMA_BIN": str(root/"no-runtime"), "DRAMA_URL": ""}
        app = subprocess.Popen(["node", "--import", str(offline), str(REPO/"app/server.mjs")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(160):
                try:
                    initial = json.load(urlopen(url+"/api/status", timeout=1))
                    break
                except OSError:
                    time.sleep(.05)
            else:
                raise RuntimeError("No Guppy server")
            rows = []
            for id, variant in (("base6", "0.6B-Base"), ("base17", "1.7B-Base"), ("custom", "1.7B-CustomVoice")):
                c = next(c for c in initial["catalog"] if c["family"] == "qwen3_tts" and c.get("variant") == variant)
                rows.append(dict(id=id, family="qwen3_tts", variant=variant, quant=c.get("quant"), name=c["name"], file="/QA/Models/"+c["name"], catalogId=c["id"], size=c["size"], tuning=initial["tuning"], integrity="unchecked"))
            status = {**initial, "items": rows, "active": "base6", "family": "qwen3_tts", "variant": "0.6B-Base", "task": "tts", "phase": "ready", "ready": True, "changing": False, "external": False}
            catalog = dict(catalog=initial["catalog"], stats={}, checked=0, updated=False, live=0)
            def load(route):
                body = route.request.post_data_json
                assert body["action"] == "load"
                row = next(r for r in rows if r["id"] == body["id"])
                status.update(active=row["id"], variant=row["variant"])
                route.fulfill(json={})
            browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            page = browser.new_page(locale=locale, viewport={"width": 1366, "height": 768})
            page.set_default_timeout(12000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.add_init_script("localStorage.setItem('studio', JSON.stringify("+json.dumps({"modelPresets": {"qwen3_tts": presets}})+"));")
            page.route("**/api/status", lambda route: route.fulfill(json=status))
            page.route("**/api/catalog", lambda route: route.fulfill(json=catalog))
            page.route("**/api/model", load)
            page.goto(url)
            page.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='base6'")
            field = page.locator("#x_vector_only_mode")
            preset = page.locator("#preset")
            def check(index, only, seed, count, base=True):
                preset.select_option(str(index))
                if base:
                    assert field.input_value() == ("wav" if only else "icl")
                    assert page.evaluate("sampling.x_vector_only_mode") is only
                else:
                    assert field.count() == 0
                    assert "x_vector_only_mode" not in page.evaluate("sampling")
                assert page.locator("#seed").input_value() == seed
                assert page.locator("#takeCount").input_value() == str(count)
                assert page.locator("#top_k").input_value() == "40"
                assert preset.input_value() == str(index), "Applied preset visually cleared despite its values being active"
                assert preset.locator("option:checked").inner_text() == presets[index]["name"]
                assert page.locator("#deletePreset").is_enabled(), "Applied preset must stay identifiable/removable"
            def pick(id):
                page.locator("aside .taskModel").click()
                page.locator(f'#modelPicker .modelOption[value="{id}"]').click()
                page.wait_for_function("modelInfo.active==="+json.dumps(id))
            for id in ("base6", "base17"):
                if id != "base6":
                    pick(id)
                field.select_option("wav")
                check(0, False, "41", 2)
                check(1, True, "19", 1)
                check(2, False, "23", 1)
                # Explicit user edits must invalidate the previous preset match.
                field.select_option("wav")
                assert preset.input_value() == ""
                check(0, False, "41", 2)
            # CustomVoice shares legacy preset storage but must not gain the clone option.
            pick("custom")
            check(0, False, "41", 2, base=False)
            pick("base6")
            check(1, True, "19", 1)
            assert not errors, errors
            browser.close()
            print("PASS", locale, "legacy preset retained, explicit ICL/WAV distinct, Base variants and CustomVoice unchanged", flush=True)
        finally:
            app.terminate()
            app.wait(timeout=10)
print("PASS real-browser Qwen legacy preset regression; model status fixture only")
