"""Real settings navigation with Chromium, loopback Guppy and a disposable database."""
import os
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright
from shared_model_settings_intent_ui_smoke import RUNTIME, api, port


def focused(page, selector):
    assert page.locator(selector).evaluate("""e => {
        const r = e.getBoundingClientRect();
        return document.activeElement === e && r.width > 0 && r.left >= 0 &&
            r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2) === e;
    }"""), selector


def tab_to(page, selector):
    for _ in range(16):
        if page.locator(selector).evaluate("e => e === document.activeElement"):
            return
        page.keyboard.press("Tab")
    raise AssertionError(f"Tab could not reach {selector}")


def check(browser, url, data, lang, width, height):
    ru = lang == "ru"
    page = browser.new_page(locale="ru-RU" if ru else "en-US",
                            viewport={"width": width, "height": height},
                            color_scheme="light" if ru else "dark")
    page.set_default_timeout(6000)
    errors, writes = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.locator("#turns textarea").first.wait_for()
    page.wait_for_function("modelInfo && !modelInfo.changing")
    page.evaluate("storage.flush()")

    def snapshot():
        with sqlite3.connect(data / "guppy.db") as db:
            return db.execute("SELECT key,value FROM config ORDER BY key").fetchall()

    def shot(name):
        if directory := os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
            page.screenshot(path=str(Path(directory) / f"{lang}-{width}-{name}.png"))

    before = snapshot()
    page.on("request", lambda r: writes.append(r.url) if r.method != "GET" else None)
    engine = ".prefNav [aria-controls=prefEngine]"
    page.locator('nav [data-route=settings]').press("Enter")
    assert page.locator(engine).inner_text() == ("Модель и синтез" if ru else "Model & synthesis")
    page.locator(engine).press("Enter")
    page.locator("#loadOnStartup").wait_for()
    assert page.locator("#perf h2").first.inner_text() == (
        "Производительность синтеза" if ru else "Synthesis performance")
    assert page.locator("#prefEngine #speed, #mmIdle, #mmBackend").count() == 0
    assert page.get_by_role("button", name="Устройство" if ru else "Device / backend").count() == 1
    assert page.get_by_role("button", name="Выгрузка при простое" if ru else "Unload when idle").count() == 1
    assert page.get_by_role("button", name="Темп аудио при экспорте" if ru else "Export playback speed").count() == 1
    assert page.locator(".modelLinks").evaluate("""e =>
        e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth""")
    shot("model")
    for field, key in (("mmBackend", "Enter"), ("mmIdle", "Space")):
        selector = f'[data-model-field="{field}"]'
        tab_to(page, selector)
        focused(page, selector)
        page.keyboard.press(key)
        page.locator("dialog[open] #saveModels").wait_for()
        focused(page, "#" + field)
        assert page.locator("#mmBackend").input_value() == "auto"
        assert page.locator("#mmIdle").input_value() == "0"
        shot(field)
        page.keyboard.press("Escape")
        page.locator("dialog[open]").wait_for(state="hidden")
        focused(page, selector)
    tab_to(page, "#exportSpeedLink")
    page.keyboard.press("Enter")
    focused(page, "#prefAudio #speed")
    assert page.locator("#prefEngine").is_hidden()
    assert page.evaluate("JSON.parse(sessionStorage.guppyNavigation).settingsSection") == "prefAudio"
    label = "Скорость воспроизведения при экспорте" if ru else "Export playback speed"
    assert page.get_by_role("slider", name=label, exact=True).count() == 1
    assert ("скорость синтеза" if ru else "synthesis speed") in page.locator("#exportSpeedHint").inner_text()
    assert page.locator("#exportSpeedHint").evaluate("""e => {
        const r = e.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.bottom-2) === e;
    }""")
    shot("export")
    page.locator(engine).press("Enter")
    page.locator("#loadOnStartup").wait_for()
    page.evaluate("storage.flush()")
    assert not errors and not writes and before == snapshot(), (errors, writes)
    print(f"PASS {lang} {width}x{height} keyboard, focus/return, playback and synthesis, "
          "zero non-GET navigation requests, unchanged config", flush=True)
    page.close()


def check_pending(browser, url):
    # Hold a deliberate startup change before server arrival. Following the
    # links must leave the single write in charge of the existing dialog.
    page = browser.new_page(locale="en-US", viewport={"width": 320, "height": 640})
    page.set_default_timeout(6000)
    held = []
    page.route("**/api/model", lambda route: held.append(route))
    page.goto(url)
    page.locator("#turns textarea").first.wait_for()
    page.locator('nav [data-route=settings]').click()
    page.locator(".prefNav [aria-controls=prefEngine]").click()
    with page.expect_request("**/api/model"):
        page.locator("#loadOnStartup").check()
    page.locator('[data-model-field=mmIdle]').click()
    page.locator("#mmSettingsPending").wait_for()
    assert page.locator("#mmAuto").is_checked()
    assert all(page.locator("#" + field).is_disabled()
               for field in ("mmIdle", "mmAuto", "mmBackend", "mmDir", "saveModels"))
    assert page.locator("dialog[open] header button").evaluate("e => e === document.activeElement")
    assert len(held) == 1 and held[0].request.post_data_json == {"action": "startup", "auto": True}
    held[0].continue_()
    page.locator("#mmSettingsPending").wait_for(state="hidden")
    assert page.locator("#mmIdle").is_enabled() and page.locator("#mmAuto").is_checked()
    assert len(held) == 1 and api(url, "/api/status")["auto"]
    page.close()
    print("PASS pending startup owns dialog until acceptance, no second request")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="guppy-settings-links-") as tmp, sync_playwright() as pw:
        root = Path(tmp)
        data = root / "data"
        guard = root / "loopback.mjs"
        guard.write_text("""
            const localFetch = globalThis.fetch;
            globalThis.fetch = (i, o) => {
              const u = new URL(typeof i === 'string' ? i : i.url || i.href);
              if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') throw Error('offline');
              return localFetch(i,o);
            };
        """)
        number = port()
        url = f"http://127.0.0.1:{number}"
        env = {**os.environ, "PORT": str(number), "STUDIO_DATA": str(data),
               "DRAMA_BIN": str(root / "no-engine"), "DRAMA_URL": ""}
        app = subprocess.Popen(["node", "--import", str(guard), str(RUNTIME / "app/server.mjs")],
                               env=env, stdout=subprocess.DEVNULL)
        try:
            for _ in range(200):
                try:
                    if not api(url, "/api/status")["changing"]:
                        break
                except OSError:
                    pass
                time.sleep(.04)
            else:
                raise RuntimeError("Server unavailable")
            browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            for language in ("ru", "en"):
                for w, h in ((1366, 768), (390, 844), (320, 640)):
                    check(browser, url, data, language, w, h)
            check_pending(browser, url)
            browser.close()
        finally:
            app.terminate()
            app.wait(timeout=10)
