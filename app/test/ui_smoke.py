"""Optional Chromium checks against the real studio, with synthetic model status and a transcriptless reference fixture.
Requires Python Playwright, Chromium (GUPPY_TEST_CHROMIUM), Node >=24.9, and npm ci.
Real engine/audio coverage is in native.test.mjs. Does not download dependencies or weights.
"""
import io
import json
import wave
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page

root = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory() as state, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    url = f"http://127.0.0.1:{port}"
    env = {**os.environ, "PORT": str(port), "STUDIO_DATA": state,
           "DRAMA_BIN": str(Path(state) / "not-started"), "DRAMA_URL": ""}
    app = subprocess.Popen(["node", str(root / "app/server.mjs")], env=env)
    try:
        for i in range(100):
            try:
                status = json.load(urlopen(url + "/api/status", timeout=1))
                break
            except OSError:
                time.sleep(.05)
        else:
            raise RuntimeError("Guppy did not start")
        entries = [
            ("soprano_tts", None), ("fish_audio", None), ("sopro_tts", None),
            ("qwen3_tts", "0.6B-CustomVoice"), ("qwen3_tts", "1.7B-CustomVoice"),
            ("moss_tts_nano", None), ("neutts_mini",None), ("libra_tts",None),
        ]
        items = [dict(id=str(i), family=fam, variant=var, quant="Q8_0", name=fam+".gguf",
                      size=1000, tuning=status["tuning"]) for i,(fam,var) in enumerate(entries)]
        status.update(items=items, active="0", family="soprano_tts", phase="ready", ready=True)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
            page = browser.new_page(locale="ru-RU")
            errors = []
            page.on("pageerror", lambda err: errors.append(str(err)))
            page.route("**/api/status", lambda r: r.fulfill(json=status))
            page.goto(url)
            page.wait_for_selector("#turns textarea")
            def switch(i):
                status.update(active=str(i), family=items[i]["family"])
                page.evaluate("refreshModel()")
            assert "английском" in page.locator("#turns textarea").first.get_attribute("placeholder")
            assert page.locator("#turns button.select").count() == 0
            switch(1)
            page.evaluate("creation='clone';show('design')")
            form = page.locator(".cloneForm")
            words = form.locator("[name=words]")
            sample = form.locator("[name=sample]")
            assert words.evaluate("e => e.required") and "Проверим" in sample.input_value()
            words.fill("My transcript")
            form.locator("[name=title]").fill("Fixture")
            fixture = io.BytesIO()
            with wave.open(fixture, "wb") as silence:
                silence.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
                silence.writeframes(bytes(48000))
            form.locator("[name=wav]").set_input_files(
                {"name":"fixture.wav", "mimeType":"audio/wav", "buffer": fixture.getvalue()})
            switch(2)
            assert not words.evaluate("e => e.required") and "необязательно" in form.inner_text()
            assert "hear" in sample.input_value() and words.input_value() == "My transcript"
            assert form.locator("[name=title]").input_value() == "Fixture"
            assert form.locator("[name=wav]").evaluate("e => e.files[0].name") == "fixture.wav"
            sample.fill("My own sample")
            switch(1)
            assert words.evaluate("e => e.required") and sample.input_value() == "My own sample"
            switch(3)
            # This clone still has unsaved recording, title and custom sample.
            click_page(page,"speech")
            page.locator('dialog.voiceDraftAsk[open]').wait_for();assert page.evaluate("page==='design'")
            page.locator('dialog.voiceDraftAsk button[value=yes]').click()
            assert page.locator("#turns button.select").first.inner_text() == "Ryan"
            assert not page.locator("#turns .qStyle").count()
            page.locator("#turns button.select").first.click()
            assert page.locator("#choices .pickVoice").count() == 9
            page.locator("#choices button.select").filter(has_text="Aiden").click()
            assert page.locator("#turns button.select").first.inner_text() == "Aiden"
            switch(4)
            assert page.locator("#turns .qStyle").count() == 1
            page.evaluate("show('library')")
            assert page.locator(".voiceGroup").filter(has_text="Qwen3-TTS CustomVoice").locator("article").count() == 9
            # No recording is loaded here. Native coverage separately checks adding
            # a real saved recording and updating its transcript through /api/manage.
            page.evaluate("voices.push({id:'785afe82-2a7c-4415-a2fe-89ee8b21dd69', name:'Canary', text:'', source:'import'})")
            switch(1)
            page.evaluate("show('speech')")
            page.locator("#turns button.select").first.click()
            choice = page.locator("#choices button.select").filter(has_text="Canary")
            assert "Нужна расшифровка" in choice.inner_text()
            choice.click()
            assert page.locator("#missingTranscript").is_visible()
            page.evaluate("dlg.close()")
            switch(2)
            page.locator("#turns button.select").first.click()
            choice = page.locator("#choices button.select").filter(has_text="Canary")
            assert "Нужна расшифровка" not in choice.inner_text()
            choice.click()
            assert "Canary" in page.locator("#turns button.select").first.inner_text()
            # A stored Sopro assignment survives switching to Fish, but cannot
            # be queued without a transcript.
            page.locator("#turns textarea").first.fill("Test")
            switch(1)
            page.locator("#go").click()
            assert page.locator("#missingTranscript").is_visible()
            assert page.evaluate("pending().length") == 0
            page.evaluate("dlg.close()")
            page.evaluate("example(0)")
            assert not page.evaluate("lines.some(l => l.voice === '785afe82-2a7c-4415-a2fe-89ee8b21dd69')")
            switch(5)
            page.locator("#turns button.select").first.click()
            assert "Голос модели" in page.locator("#choices").inner_text()
            assert "Нужна расшифровка" not in page.locator("#choices").inner_text()
            page.evaluate("dlg.close()")
            page.evaluate("creation='clone';show('design')")
            assert not page.locator(".cloneForm [name=words]").evaluate("e => e.required")
            assert "Проверим" in page.locator(".cloneForm [name=sample]").input_value()
            # Hybrid preset + reference model: both classes in one picker,
            # built-in selection must not consume/overwrite a stored reference.
            page.evaluate("voices.push({id:'785afe82-2a7c-4415-a2fe-89ee8b21dd70',name:'Named recording',text:'Good morning.',source:'import'});show('speech')")
            switch(6)
            page.locator("#turns button.select").first.click()
            assert page.locator("#choices .pickVoice").count() == 24
            page.locator("#choices button.select").filter(has_text="Named recording").click()
            assert "Named recording" in page.locator("#turns button.select").first.inner_text()
            page.locator("#turns button.select").first.click()
            page.locator("#choices button.select").filter(has_text="Amelia").click()
            assert "Amelia" in page.locator("#turns button.select").first.inner_text()
            assert page.evaluate("lines[0].voice") == "785afe82-2a7c-4415-a2fe-89ee8b21dd70"
            switch(1)
            assert "Named recording" in page.locator("#turns button.select").first.inner_text()
            switch(6)
            assert "Amelia" in page.locator("#turns button.select").first.inner_text()
            # Exercise each direction with a stale shared recording ID on
            # the built-in turn. Save to the actual SQLite workspace and reload.
            page.evaluate("""() => {
              const ref='785afe82-2a7c-4415-a2fe-89ee8b21dd70';
              const stock={text:'One.',voice:ref,assignments:{neutts_mini:{speaker:'neutts_mini_amelia'}}};
              const custom={text:'Two.',voice:ref,assignments:{neutts_mini:{speaker:''}}};
              lines=[structuredClone(stock),structuredClone(custom)];
              addLine();
            }""")
            assert page.evaluate("assigned(lines[2])") == "neutts_mini_amelia"
            page.evaluate("""() => {
              lines=[lines[1],lines[0]];
              addLine();
            }""")
            assert page.evaluate("assigned(lines[2])") == "785afe82-2a7c-4415-a2fe-89ee8b21dd70"
            page.evaluate("storage.flush()")
            page.route("**/api/data", lambda route: route.fulfill(json={"voices":[
                {"id":"785afe82-2a7c-4415-a2fe-89ee8b21dd70","name":"Named recording","text":"Good morning.","source":"import"}
            ],"takes":[]}))
            page.reload()
            page.wait_for_selector("#turns textarea")
            # Voice IDs must still alternate across the storage round trip.
            assert page.evaluate("assigned(lines[0])") == "785afe82-2a7c-4415-a2fe-89ee8b21dd70"
            assert page.evaluate("assigned(lines[1])") == "neutts_mini_amelia"
            assert page.evaluate("assigned(lines[2])") == "785afe82-2a7c-4415-a2fe-89ee8b21dd70"
            assert page.evaluate("""assigned(
              restoreLine({text:'Hi',voice:'neutts_mini_amelia'},{family:'neutts_mini'}))""") == "neutts_mini_amelia"
            assert page.evaluate("""assigned(
              restoreLine({text:'Hi',voice:'785afe82-2a7c-4415-a2fe-89ee8b21dd70'},
               {family:'neutts_mini'}))""") == "785afe82-2a7c-4415-a2fe-89ee8b21dd70"
            page.locator("#turns button.select").first.click()
            page.locator("dialog button").filter(has_text="Создать голос").click()
            assert page.locator(".cloneForm").is_visible()
            assert "NeuTTS Mini 1" in page.locator(".taskModel").inner_text()
            page.evaluate("show('speech')")
            switch(7)
            assert "Nina" in page.locator("#turns button.select").first.inner_text()
            assert page.locator("#sampling #style").count() == 1
            assert not errors, errors
            browser.close()
            print("Passed: real Chromium DOM, RU locale, both model-switch directions, Qwen shared speakers")
    finally:
        app.terminate()
        app.wait(timeout=10)
