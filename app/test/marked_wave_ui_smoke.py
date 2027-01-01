"""Actual registered PCM through the Guppy browser/player; synthetic timings.
No weights, microphone, task execution or writes from the playback interface.
"""
import base64, hashlib, io, json, os, socket, struct, subprocess, tempfile, time, wave
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def launch(root):
    url="http://127.0.0.1:"+str(port())
    process=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
    for _ in range(160):
        try:
            if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:return url,process
        except OSError:pass
        time.sleep(.04)
    process.terminate();raise RuntimeError("Server unavailable")
def shot(page,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        d=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);d.mkdir(parents=True,exist_ok=True);page.screenshot(path=str(d/name))
def hashes(root):return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in root.glob("*/*.wav")}
def api(url,route):return json.load(urlopen(url+"/api/"+route,timeout=5))
def state(page):return page.evaluate("""()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return {id:s.timeline?.id,playing:!(s.clip?.audio||s.audio).paused,clip:s.clip?{url:s.clip.url,index:s.clip.index,start:s.clip.start,end:s.clip.end,time:s.clip.audio.currentTime,duration:s.clip.audio.duration}:null,position:markedPosition(s),selected:s.selected,duration:s.audio.duration,failed:s.failed}}""")
def exact_clip(page,original,row,rate=16000):
    page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s?.clip && Number.isFinite(s.clip.audio.duration)}")
    s=state(page);assert s["clip"]["index"]==row["index"]
    encoded=page.evaluate("""async()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));const a=new Uint8Array(await (await fetch(s.clip.url)).arrayBuffer());return btoa(Array.from(a,b=>String.fromCharCode(b)).join(''))}""")
    with wave.open(io.BytesIO(base64.b64decode(encoded))) as clip,wave.open(str(original)) as src:
        assert clip.getframerate()==src.getframerate()==24000 and clip.getnchannels()==src.getnchannels()==2 and clip.getsampwidth()==2
        start=(row["start"]*24000+rate-1)//rate;end=(row["end"]*24000+rate-1)//rate
        src.setpos(start)
        assert clip.getnframes()==end-start and clip.readframes(clip.getnframes())==src.readframes(end-start)
        assert abs(s["clip"]["start"]-start/24000)<1e-8 and abs(s["clip"]["end"]-end/24000)<1e-8
        assert abs(s["clip"]["duration"]-(end-start)/24000)<.002
    return s
def ready(page):
    page.locator(".markedToolPlayer").scroll_into_view_if_needed()
    page.locator(".toolWaveGraph:not([hidden])").wait_for()
    page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return s?.wave&&Number.isFinite(s.audio.duration)&&!document.querySelector('.markedPlay').disabled}")
def assert_stopped(page,end):
    page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !s.clip&&s.audio.paused}")
    s=state(page);assert abs(s["position"]-end)<.002,s
    page.wait_for_timeout(175);assert abs(state(page)["position"]-end)<.002
def row(page,index):return page.locator(f".markedIntervals button[data-marked-interval='{index}']")
def lookup(page,index):return page.evaluate("i=>toolWaveStates.get(document.querySelector('.markedToolAudio')).timeline.rows[i]",index)
def select(page,kind,result):
    # Existing real recent-selection buttons (exact UUID, no fabricated UI).
    recent=page.locator("#toolRecent" if kind=="vad" else "#diarRecent")
    if not recent.evaluate("e=>e.open"):recent.locator("summary").click()
    recent.locator("button").filter(has_text="stereo technical").count()
    recent.locator(f"button[onclick*='{result}']").click()
    page.wait_for_function("id=>toolWaveStates.get(document.querySelector('.markedToolAudio'))?.timeline?.id===id",arg=result)
with tempfile.TemporaryDirectory(prefix="guppy-marked-waves-") as directory,sync_playwright() as pw:
    temp=Path(directory);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in ["ru","en"]:
        root=temp/lang;owners=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/marked-wave-state.mjs"),str(root)],text=True).splitlines()[-1]);before=hashes(root);url,process=launch(root)
        try:
            ru=lang=="ru";ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1366,"height":768},accept_downloads=True)
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];writes=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("request",lambda r:writes.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or "/api/tools" in r.url) else None)
            page.goto(url);page.locator("#turns textarea").first.wait_for()
            for kind in ["vad","diar"]:
                route="tools" if kind=="vad" else "tools/diarization";name=owners[kind];original=root/"tool-inputs"/(name["owner"]+".wav")
                initial=api(url,route)
                click_route(page,kind);ready(page);assert state(page)["id"]==name["completed"] and not state(page)["playing"]
                assert not page.locator(".asrSource audio[controls]:visible").count()
                assert page.locator(".markedAxis div span").all_text_contents()==(["0.00 с","2.00 с","4.00 с"] if ru else ["0.00 s","2.00 s","4.00 s"])
                assert page.locator(".markedToolPlayer").count()==1 and page.locator(".markedToolPlayer input[type=range]").count()==0
                assert page.locator(".markedSeek").get_attribute("role")=="slider" and page.locator(".markedSeek").get_attribute("aria-valuemax")=="4"
                assert page.locator(".markedSourceCard .markedResult").count()==1 and page.locator(".markedSourceIdentity h2").inner_text()==initial["source"]["name"]
                assert page.locator(".markedIntervals button:enabled").count()==(2 if kind=="vad" else 4)
                assert page.evaluate("toolWaveStates.get(document.querySelector('.markedToolAudio')).wave.peaks[0]===0 && toolWaveStates.get(document.querySelector('.markedToolAudio')).wave.peaks[64]===.5")
                if kind=="diar":assert page.locator(".markedLane .diarSpeaker").all_text_contents()==["A","B","H"] and not page.locator(".markedRegions [data-marked-region]").count()
                assert all(not x for x in writes),writes
                # Actual pointer click on region (overlap intentionally
                # resolved by explicit speaker lane in diarization).
                idx=0 if kind=="vad" else 1
                target=page.locator(f".markedRegions [data-marked-region='{idx}']" if kind=="vad" else f".markedLane[data-speaker='speaker_1'] [data-marked-region='{idx}']")
                target.click();span=lookup(page,idx);clip=exact_clip(page,original,span)
                assert state(page)["playing"] and row(page,idx).evaluate("e=>e.classList.contains('selected')") and row(page,idx).locator(".markedRowPause").is_visible() and row(page,idx).get_attribute("aria-current")=="true"
                page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s.clip&&s.clip.audio.currentTime>.08}")
                assert page.evaluate("""()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return Math.abs(parseFloat(s.view.querySelector('.markedCursor').style.left)-100*markedPosition(s)/s.audio.duration)<4}""")
                shot(page,f"{lang}-{kind}-playing.png")
                # Clicking the same region/lane now pauses/resumes the very
                # same clip. The active row and cursor remain in sync.
                target.click();assert not state(page)["playing"] and state(page)["clip"]["url"]==clip["clip"]["url"] and row(page,idx).locator(".markedRowPlay").is_visible()
                target.click();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !!s.clip&&!s.clip.audio.paused}");assert state(page)["clip"]["url"]==clip["clip"]["url"] and row(page,idx).locator(".markedRowPause").is_visible()
                assert_stopped(page,clip["clip"]["end"]);assert row(page,idx).locator(".markedRowPlay").is_visible()
                assert not page.evaluate("async url=>{try{return (await fetch(url)).ok}catch{return false}}",clip["clip"]["url"])
                # Keyboard row selection and ordinary pause/resume.
                row(page,0).focus();row(page,0).press("Enter");clip=exact_clip(page,original,lookup(page,0))
                row(page,0).press("Enter");assert not state(page)["playing"] and state(page)["clip"] is not None and row(page,0).locator(".markedRowPlay").is_visible() and state(page)["clip"]["url"]==clip["clip"]["url"]
                paused_position=state(page)["position"];page.wait_for_timeout(100);assert abs(state(page)["position"]-paused_position)<.03
                page.locator(".markedPlay").focus();page.locator(".markedPlay").press("Space");page.wait_for_function("()=>!toolWaveStates.get(document.querySelector('.markedToolAudio')).clip?.audio.paused")
                page.wait_for_function("pos=>markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))>pos+.04",arg=paused_position)
                page.locator(".markedWhole").click();page.wait_for_function("()=>{const s=toolWaveStates.get(document.querySelector('.markedToolAudio'));return !s.clip&&!s.audio.paused}")
                page.locator(".markedPlay").click();assert not state(page)["playing"]
                # Explicit mode dismissal while paused returns to the
                # recording without inventing a Play action.
                row(page,0).click();clip=exact_clip(page,original,lookup(page,0));row(page,0).click()
                paused_position=state(page)["position"];assert not state(page)["playing"]
                page.locator(".markedWhole").focus();page.locator(".markedWhole").press("Enter");assert state(page)["clip"] is None and not state(page)["playing"] and abs(state(page)["position"]-paused_position)<.03 and page.locator(".markedPlay").evaluate("e=>e===document.activeElement")
                # Drag from within a marked VAD area/neutral diar waveform.
                # A scrub gesture must not turn into a region Play click.
                plot=page.locator(".markedPlot");box=plot.bounding_box()
                # Abandoned pre-threshold press: release vertically outside
                # the plot, then re-enter with NO buttons. It must not seek.
                before_hover=state(page)["position"];start_x=box["x"]+box["width"]*.15;start_y=box["y"]+12
                page.mouse.move(start_x,start_y);page.mouse.down();page.mouse.move(start_x,box["y"]-20);page.mouse.up()
                page.mouse.move(box["x"]+box["width"]*.85,start_y);page.wait_for_timeout(120)
                assert abs(state(page)["position"]-before_hover)<.015 and not state(page)["playing"] and state(page)["clip"] is None
                # A genuine held drag still seeks and consumes the click.
                page.mouse.move(start_x,start_y);page.mouse.down();page.mouse.move(box["x"]+box["width"]*.85,start_y,steps=8);page.mouse.up()
                page.wait_for_function("()=>Math.abs(markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))-3.4)<.07")
                assert not state(page)["playing"] and state(page)["clip"] is None
                # Clicking an unmarked gap seeks the full recording; keyboard
                # waveform slider is the same control and never starts audio.
                plot=page.locator(".markedPlot");box=plot.bounding_box();plot.click(position={"x":box["width"]*.95,"y":12})
                page.wait_for_function("()=>Math.abs(markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))-3.8)<.06")
                slider=page.locator(".markedSeek");slider.focus();slider.press("Home");page.wait_for_function("()=>markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))<.015")
                assert not state(page)["playing"] and slider.get_attribute("aria-valuenow")=="0"
                slider.press("ArrowRight");page.wait_for_function("()=>markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))>0");assert not state(page)["playing"] and float(slider.get_attribute("aria-valuenow"))>0
                slider.press("End");page.wait_for_function("()=>markedPosition(toolWaveStates.get(document.querySelector('.markedToolAudio')))>3.98")
                assert not state(page)["playing"] and float(slider.get_attribute("aria-valuenow"))>3.98
                # Marked output is immutable; existing exact JSON export.
                result=initial["result"]
                with page.expect_download() as downloading:page.locator("#toolResult button" if kind=="vad" else "#diarResult button").filter(has_text="Скачать JSON" if ru else "Export JSON").click()
                exported=json.loads(Path(downloading.value.path()).read_text())
                field="segments" if kind=="vad" else "speaker_turns";assert exported[field]==result[field]
                # Actual narrow widths and responsive, controls stay usable.
                for width in [1366,390,320]:
                    page.set_viewport_size({"width":width,"height":844});page.locator(".asrStudio").evaluate("e=>e.scrollTop=0")
                    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1&&document.querySelector('.asrStudio').scrollWidth<=document.querySelector('.asrStudio').clientWidth+1")
                    assert page.locator(".markedPlay").bounding_box()["height"]>=(44 if width<=850 else 36)
                    shot(page,f"{lang}-{kind}-{width}.png")
                assert api(url,route)["result"]==initial["result"] and hashes(root)==before and not writes
                # Repaint on the same owner keeps actual native/clip state;
                # explicit selection of another result for that exact original
                # pauses/releases the old excerpt, never plays on receipt.
                page.set_viewport_size({"width":1366,"height":768});row(page,0).click();clip=exact_clip(page,original,lookup(page,0))
                page.evaluate("paintTools()" if kind=="vad" else "paintDiar()");ready(page);assert state(page)["clip"]["url"]==clip["clip"]["url"]
                select(page,kind,name["alternate"]);ready(page);assert state(page)["clip"] is None and not state(page)["playing"] and page.locator(".markedIntervals button").count()==1
                assert not page.evaluate("async url=>{try{return (await fetch(url)).ok}catch{return false}}",clip["clip"]["url"])
                select(page,kind,name["many"]);ready(page);assert page.locator(".markedIntervals button").count()==200
                page.locator(".markedMore").focus();page.locator(".markedMore").press("Enter");assert page.locator(".markedIntervals button").count()==205 and page.locator(".markedIntervals button").nth(200).evaluate("e=>e===document.activeElement") and not state(page)["playing"]
                select(page,kind,name["empty"]);ready(page);assert not page.locator(".markedRegion,.markedIntervals").count() and not state(page)["playing"]
                select(page,kind,name["completed"]);ready(page);row(page,0).click();clip=exact_clip(page,original,lookup(page,0))
                click_route(page,"tts");page.locator("#turns textarea").first.wait_for();assert page.evaluate("toolWaveStates.size===0")
                assert not page.evaluate("async url=>{try{return (await fetch(url)).ok}catch{return false}}",clip["clip"]["url"])
                click_route(page,kind);ready(page);assert not state(page)["playing"]
                row(page,0).click();clip=exact_clip(page,original,lookup(page,0))
                # Real explicit WAV replacement while an excerpt is playing.
                # Old clip is disposed and original owner is preserved.
                buffer=io.BytesIO()
                with wave.open(buffer,"wb") as w:w.setparams((1,2,16000,0,"NONE","not compressed"));w.writeframes(struct.pack("<h",24576)*16000)
                page.locator("#toolFile" if kind=="vad" else "#diarFile").set_input_files({"name":"replacement-technical.wav","mimeType":"audio/wav","buffer":buffer.getvalue()})
                page.wait_for_function("id=>document.querySelector('.markedToolAudio')?.dataset.source!==id&&document.querySelector('.markedToolAudio')?.dataset.source",arg=name["owner"])
                ready(page);assert not state(page)["playing"] and state(page)["clip"] is None and not page.locator(".markedIntervals,.markedRegion").count()
                assert not page.evaluate("async url=>{try{return (await fetch(url)).ok}catch{return false}}",clip["clip"]["url"])
                after=hashes(root);assert all(after[k]==v for k,v in before.items()) and len(after)==len(before)+1 and hashlib.sha256(buffer.getvalue()).hexdigest() in after.values();before=after
                assert page.evaluate("toolWaveStates.get(document.querySelector('.markedToolAudio')).wave.peaks[0]===.75")
                select(page,kind,name["completed"]);ready(page)
                # Missing original: actual file endpoint refuses; no playback
                # affordance or stale waveform and export metadata remains.
                click_route(page,"tts");kept=original.with_suffix(".kept");original.rename(kept)
                try:
                    click_route(page,kind);page.locator("#toolSourceStatus" if kind=="vad" else "#diarSourceStatus").wait_for()
                    assert not page.locator(".markedToolPlayer:visible").count() and row(page,0).is_disabled()
                    with page.expect_download() as downloading:page.locator("#toolResult button" if kind=="vad" else "#diarResult button").filter(has_text="Скачать JSON" if ru else "Export JSON").click()
                    assert json.loads(Path(downloading.value.path()).read_text())[field]==result[field]
                finally:kept.rename(original)
                click_route(page,"tts");assert hashes(root)==before and not errors,errors
                expected=[url+"/api/"+route+"/select"]*4+[url+"/api/"+route+"/upload",url+"/api/"+route+"/select"]
                assert writes==expected,writes;writes.clear()
                print("PASS",lang,kind,"actual original/clip PCM exact, pointer/keyboard, overlap lane, natural end, pause/resume/full/seek, route/result ownership, missing WAV and JSON, 1366/390/320",flush=True)
            ctx.close()
        finally:process.terminate();process.wait(timeout=10)
    browser.close()
