"""Actual Chromium touch events at 320px with registered technical PCM."""
import json,os,socket,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def state(page):return page.evaluate("""()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return {index:s.clip?.index,url:s.clip?.url,playing:!(s.clip?.audio||s.audio).paused,position:markedPosition(s)}}""")
with tempfile.TemporaryDirectory(prefix="guppy-marked-touch-") as directory,sync_playwright() as pw:
    root=Path(directory);subprocess.run(["node",str(repo/"app/test/fixtures/marked-wave-state.mjs"),str(root)],check=True,stdout=subprocess.DEVNULL)
    p=port();url=f"http://127.0.0.1:{p}"
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(p),"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
    try:
        for i in range(160):
            try:
                if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:break
            except OSError:time.sleep(.04)
        else:raise RuntimeError("Unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ctx=browser.new_context(locale="ru-RU" if lang=="ru" else "en-US",color_scheme="light" if lang=="ru" else "dark",viewport={"width":320,"height":844},is_mobile=True,has_touch=True)
            page=ctx.new_page();cdp=ctx.new_cdp_session(page);page.set_default_timeout(12000);errors=[];writes=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:writes.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or "/api/tools" in r.url) else None)
            page.goto(url);page.locator("#turns textarea").first.wait_for()
            for kind in ["vad","diar"]:
                click_route(page,kind);page.locator(".toolWaveGraph:not([hidden])").wait_for();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return s?.wave&&Number.isFinite(s.audio.duration)&&!document.querySelector('.markedPlay').disabled}")
                idx=0 if kind=="vad" else 1
                region=page.locator(".markedRegions [data-marked-region='0']" if kind=="vad" else ".markedLane[data-speaker='speaker_1'] [data-marked-region='1']")
                row=page.locator(f".markedIntervals button[data-marked-interval='{idx}']")
                region.tap();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s.clip&&!s.clip.audio.paused}")
                started=state(page);assert started["index"]==idx and row.locator(".markedRowPause").is_visible()
                region.tap();assert not state(page)["playing"] and state(page)["url"]==started["url"] and row.locator(".markedRowPlay").is_visible()
                row.tap();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s.clip&&!s.clip.audio.paused}");assert state(page)["url"]==started["url"]
                plot=page.locator(".markedPlot");plot.scroll_into_view_if_needed();box=plot.bounding_box()
                # Actual horizontal touch drag, captured only after threshold;
                # stop excerpt and scrub without playing on the release.
                touch_y=box["y"]+12;tx=lambda ratio:{"x":box["x"]+box["width"]*ratio,"y":touch_y}
                cdp.send("Input.dispatchTouchEvent",{"type":"touchStart","touchPoints":[tx(.15)]})
                for ratio in [.25,.4,.55,.7,.85]:
                    cdp.send("Input.dispatchTouchEvent",{"type":"touchMove","touchPoints":[tx(ratio)]})
                cdp.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
                page.wait_for_function("()=>Math.abs(markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))-3.4)<.08");assert not state(page)["playing"] and state(page).get("url") is None
                plot.tap(position={"x":box["width"]*.95,"y":12})
                page.wait_for_function("()=>Math.abs(markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))-3.8)<.06");assert not state(page)["playing"] and state(page).get("url") is None
                # A subsequent region or speaker-lane tap is also a fresh
                # user action even if Chromium suppresses compatibility click.
                region.tap();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s.clip&&!s.clip.audio.paused}");assert state(page)["index"]==idx
                region.tap();assert not state(page)["playing"] and state(page)["index"]==idx
                assert not page.locator(".markedToolPlayer input[type=range]").count() and page.locator(".markedPlay").bounding_box()["height"]>=44 and row.bounding_box()["height"]>=44
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&document.querySelector('.asrStudio').scrollWidth<=document.querySelector('.asrStudio').clientWidth+1")
                assert not errors and not writes,(errors,writes)
                print("PASS touch",lang,kind,"actual taps: play/pause same excerpt, row resume, touch drag and tap waveform seek without autoplay, 320px",flush=True)
            ctx.close()
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
