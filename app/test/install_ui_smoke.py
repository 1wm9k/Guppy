"""Optional real setup page Chromium regression; no runtime downloads.
Requires Node >=24.9, Python Playwright, and a Chromium executable via
GUPPY_TEST_CHROMIUM (or Playwright's installed Chromium). Windows display
coverage uses manifest-backed mocked API state, not Windows execution.
Optional GUPPY_TEST_UI_SCREENSHOTS directory receives comparison screenshots.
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
manifest = json.loads((repo / "app/dependencies.json").read_text())
shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")


def screenshot(page, name):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(shots) / name))


def verify_layout(page, width, height):
    box = page.locator("#start").bounding_box()
    dims = page.evaluate("({width:innerWidth,scale:visualViewport.scale,scroll:document.documentElement.scrollWidth})")
    assert box["y"] + box["height"] < height, (box, dims)
    assert dims["width"] == width and abs(dims["scale"] - 1) < .01 and dims["scroll"] <= width, dims
    return round(box["y"] + box["height"])


with tempfile.TemporaryDirectory(prefix="guppy-installer-ui-") as temp, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    root = Path(temp)
    data, runtime = root / "data", root / "runtime"
    data.mkdir(); runtime.mkdir()
    local = manifest["win32" if os.name == "nt" else "linux"]
    groups = [["ffmpeg"], [key for key in local["components"] if key != "ffmpeg"]]
    for keys in groups:
        stamp = "-".join(local["components"][key]["sha256"][:12] for key in keys)
        (runtime / (keys[0] + "-" + stamp)).mkdir()
    (data / "runtime.json").write_text(json.dumps({"dir": str(runtime)}))
    env = {**os.environ, "STUDIO_DATA": str(data), "PORT": str(port)}
    for key in ["DRAMA_BIN", "DRAMA_URL"]:
        env.pop(key, None)
    app = subprocess.Popen(["node", str(repo / "app/server.mjs")], env=env)
    url = f"http://127.0.0.1:{port}"
    try:
        for _ in range(150):
            try:
                initial = json.load(urlopen(url + "/api/install", timeout=1))
                break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy setup did not start")
        assert initial["repair"] and not initial["ready"]
        assert initial["error"].count("Runtime is not verified") == 2
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            cases = [(1366, 768, False, "ru-RU", "dark"),
                     (390, 844, True, "ru-RU", "light"),
                     (1366, 768, False, "en-US", "light")]
            for width, height, mobile, locale, scheme in cases:
                context = browser.new_context(viewport={"width": width, "height": height},
                    is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1,
                    locale=locale, color_scheme=scheme)
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.goto(url)
                page.locator("#repair").wait_for(state="visible")
                assert page.locator("#error").inner_text() == ("Старые компоненты не прошли проверку." if locale.startswith("ru") else "Existing components are not verified.")
                assert "neutral" in page.locator("#error").get_attribute("class")
                bottom = verify_layout(page, width, height)
                screenshot(page, f"setup-{width}-{locale}-{scheme}.png")
                print(f"Real setup {width}×{height} {locale}: repair button bottom {bottom}, no overflow")
                assert not errors, errors
                context.close()
            context = browser.new_context(viewport={"width": 390, "height": 844},
                is_mobile=True, has_touch=True, device_scale_factor=2, locale="ru-RU", color_scheme="dark")
            page = context.new_page()
            win = manifest["win32"]
            model = {"dir": "D:\\Guppy\\runtime", "backend": "cuda", "ready": False,
                "repair": True, "busy": False, "checking": False,
                "required": sum(x["size"] * 5 for x in win["components"].values()) + 64_000_000,
                "items": [{"key": key, "size": x["size"], "done": 0} for key, x in win["components"].items()],
                "error": "Legacy runtime is not verified; installation required; Runtime is not verified; installation required"}
            actions = []

            def route(r):
                if r.request.method == "POST":
                    body = r.request.post_data_json
                    actions.append(body["action"])
                    if body["action"] == "install":
                        model.update(busy=True, checking=True, error="")
                    elif body["action"] == "cancel":
                        model.update(busy=False, checking=False, error="Cancelled / Отменено")
                r.fulfill(json=model)

            page.route("**/api/install", route)
            page.goto(url)
            page.locator("#repair").wait_for(state="visible")
            bottom = verify_layout(page, 390, 844)
            assert page.locator("#error").inner_text() == "Старые компоненты не прошли проверку."
            screenshot(page, "setup-win-cuda-mobile.png")
            print(f"Mock Windows CUDA mobile: three packages, repair button bottom {bottom}")
            page.locator("#start").click()
            page.locator("#start").filter(has_text="Отменить").wait_for()
            assert actions == ["install"]
            assert "Проверка компонентов" in page.locator("#info").inner_text()
            page.locator("#start").click()
            page.locator("#start").filter(has_text="Восстановить компоненты").wait_for()
            assert actions == ["install", "cancel"]
            assert page.locator("#error").inner_text() == "Отменено"
            model["error"] = "Runtime binary is not executable: audiocpp_server.exe; Runtime binary is not executable: audiocpp_server.exe"
            page.reload()
            page.locator("#repair").wait_for(state="visible")
            assert page.locator("#error").inner_text() == "Нет прав на запуск: audiocpp_server.exe"
            context.close()
            browser.close()
            print("PASS: localized deduplicated diagnostics, responsive setup, actual install/cancel UI payloads")
    finally:
        app.terminate()
        app.wait(timeout=10)
