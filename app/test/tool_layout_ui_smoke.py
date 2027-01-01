"""Actual local Guppy and its registered WAV HTTP owners, controlled technical media."""
import hashlib,io,json,os,socket,struct,subprocess,tempfile,time,wave
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
keys={"vad":"tool","vc":"conversion","align":"alignment","s2s":"isolation","diar":"diar","spk":"similarity","sep":"separation","restore":"restoration"}
amounts={"vad":1,"vc":3,"align":1,"s2s":2,"diar":1,"spk":2,"sep":3,"restore":2}
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def launch(root):
    url="http://127.0.0.1:"+str(port())
    process=subprocess.Popen(["node",str(server)],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
    for _ in range(160):
        try:
            if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:return url,process
        except OSError:pass
        time.sleep(.04)
    process.terminate();raise RuntimeError("Server unavailable")
def source_hashes(root):return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in root.glob("*/*.wav")}
def shot(p,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        d=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);d.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(d/name))
def route(p,key):
    click_route(p,key);p.locator(f'#{keys[key]}Draft .toolSettingsCard').wait_for()
def geom(p,key,width,height,result):
    p.set_viewport_size({"width":width,"height":height});p.wait_for_timeout(40)
    p.locator(".asrStudio").evaluate("e=>e.scrollTop=0")
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector('.asrStudio').scrollWidth<=document.querySelector('.asrStudio').clientWidth+1")
    center=p.locator(".toolSourceCard").bounding_box();right=p.locator(".toolSettingsCard").bounding_box()
    if width>=1024:
        assert right["x"]>=center["x"]+center["width"]+10 and abs(right["y"]-center["y"])<=1,(key,width,center,right)
        assert center["width"]>right["width"] and right["width"]<=301
        if result:
            output=p.locator(".toolResultCard").bounding_box()
            if key in ("vad","diar"):assert p.locator(".toolSourceCard .toolResultCard").count()==1 and output["x"]>=center["x"] and output["x"]+output["width"]<=center["x"]+center["width"]+1 and output["y"]+output["height"]<=center["y"]+center["height"]+1,(key,width,center,output)
            else:assert abs(output["x"]-center["x"])<=1 and abs(output["width"]-center["width"])<=1 and output["y"]>=center["y"]+center["height"],(key,width,center,output)
    else:
        assert abs(right["x"]-center["x"])<=1 and right["y"]>=center["y"]+center["height"],(key,width,center,right)
        if result:
            output=p.locator(".toolResultCard").bounding_box()
            if key in ("vad","diar"):assert p.locator(".toolSourceCard .toolResultCard").count()==1 and output["y"]+output["height"]<=right["y"],(key,width,output,right)
            else:assert output["y"]>=right["y"]+right["height"]
        assert p.locator(".toolSettingsCard .primary").bounding_box()["height"]>=44
    assert p.locator(".toolSettingsCard .modelField").count()==1
    assert not p.locator(".toolSourceCard .modelField,.toolResultCard .modelField").count()
    assert p.locator(".toolSettingsCard input").count()==int(key=="vc")
    assert p.locator(".toolSettingsCard select").count()==int(key=="align")
def loaded(p,expected):
    waves=p.locator(".toolWaveOverview");assert waves.count()==expected
    for view in waves.all():
        view.scroll_into_view_if_needed();view.locator(".toolWaveGraph:not([hidden])").wait_for()
        assert view.locator(".toolWaveSignal").get_attribute("d")
        assert view.evaluate("e=>e.nextElementSibling.tagName==='AUDIO'&&(e.classList.contains('markedToolPlayer')?!e.nextElementSibling.controls:e.nextElementSibling.controls)")
def audio_file():
    stream=io.BytesIO()
    with wave.open(stream,"wb") as w:
        w.setparams((1,2,16000,0,"NONE","not compressed"))
        w.writeframes(b"".join(struct.pack("<h",peak if i%2==0 else -peak) for peak in (0,8192,16384,4096) for i in range(4000)))
    return stream.getvalue()
with tempfile.TemporaryDirectory(prefix="guppy-tool-layout-") as directory,sync_playwright() as pw:
    temp=Path(directory);root=temp/"populated"
    subprocess.run(["node",str(repo/"app/test/fixtures/tool-layout-state.mjs"),str(root)],check=True,stdout=subprocess.DEVNULL)
    original=source_hashes(root);url,process=launch(root);empty_url,empty_process=launch(temp/"empty")
    try:
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1024,"height":680})
            p=ctx.new_page();p.set_default_timeout(12000);errors=[];writes=[];wave_fetch=[]
            p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:writes.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or "/api/tools" in r.url) else None)
            p.goto(empty_url);p.locator("#turns textarea").first.wait_for()
            for key in ["vad","vc","align","s2s","diar","spk","sep","restore"]:
                route(p,key);assert not p.locator(".toolResultCard,.toolWaveOverview").count()
                geom(p,key,1024,680,False)
                area=p.locator(".toolUploadEmpty .asrChooseFile").first
                assert area.bounding_box()["height"]>=70
                if key=="vad":shot(p,f"empty-vad-{lang}-1024.png")
            route(p,"vad")
            # This empty root is shared across locales. Upload on first only,
            # after exercising all empties, and then use fresh empty root
            # for the second locale below.
            file=p.locator("#toolFile");file.focus();assert file.evaluate("e=>e===document.activeElement")
            with p.expect_file_chooser() as picker:file.press("Enter")
            picker.value.set_files({"name":"Actual technical PCM "+"Long name "*12+".wav","mimeType":"audio/wav","buffer":audio_file()})
            p.locator("#toolAudio").wait_for(state="attached");loaded(p,1)
            assert p.evaluate("[...toolWaveStates.get(document.querySelector('#toolAudio')).wave.peaks.slice(0,64)].every(x=>x===0)")
            assert p.evaluate("toolWaveStates.get(document.querySelector('#toolAudio')).wave.peaks[64]===.25 && toolWaveStates.get(document.querySelector('#toolAudio')).wave.peaks[128]===.5")
            geom(p,"vad",320,844,False);loaded(p,1)
            assert writes==[empty_url+"/api/tools/upload"],writes
            p.close();ctx.close()
            # Restart empty fixture into a distinct blank root before EN.
            empty_process.terminate();empty_process.wait(timeout=10)
            empty_url,empty_process=launch(temp/("empty-next-"+lang))
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1024,"height":680})
            p=ctx.new_page();p.set_default_timeout(12000);errors=[];writes=[]
            p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:writes.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or "/api/tools" in r.url) else None)
            p.goto(url);p.locator("#turns textarea").first.wait_for()
            for key in keys:
                route(p,key);p.locator(".toolResultCard").wait_for();loaded(p,amounts[key])
                for width,height in [(1024,680),(1366,768),(1920,1080),(390,844),(320,844)]:
                    geom(p,key,width,height,True)
                    if width==1366 and key in ("vc","sep"):
                        assert p.locator(".toolResultCard").evaluate("e=>{const r=e.getBoundingClientRect(),v=e.closest('.asrStudio').getBoundingClientRect();return r.top>=v.top-1&&r.bottom<=v.bottom+1}"),key
                        assert p.locator(".toolPair").evaluate("e=>getComputedStyle(e).gridTemplateColumns.split(' ').length===2")
                    if key in ("vad","vc","align","sep") and width in (1024,1366,1920,390,320):
                        shot(p,f"result-{key}-{lang}-{width}.png")
                assert not writes,writes
                if key=="vad":
                    p.set_viewport_size({"width":1366,"height":768})
                    p.locator(".vadInterval").first.click();audio=p.locator("#toolAudio")
                    p.wait_for_function("document.querySelector('#toolAudio').currentTime>0 && !toolWaveStates.get(document.querySelector('#toolAudio')).clip")
                    p.wait_for_function("""()=>{const a=document.querySelector('#toolAudio'),s=toolWaveStates.get(a);return Math.abs(+s.view.querySelector('.toolWavePosition').getAttribute('x1')-markedPosition(s)*s.wave.peaks.length/s.wave.duration)<.1}""")
                    p.evaluate("window.oldToolAudio=document.querySelector('#toolAudio');window.oldToolWave=toolWaveStates.get(oldToolAudio).wave;paintTools()")
                    loaded(p,1);assert p.evaluate("document.querySelector('#toolAudio')===oldToolAudio&&toolWaveStates.get(oldToolAudio).wave===oldToolWave")
                if key=="vc":
                    assert p.evaluate("toolWaveStates.get(document.querySelector('#conversionAudioA')).wave.peaks[128]===.5")
                if key=="sep":
                    assert p.evaluate("[...toolWaveStates.get(document.querySelector('#separationTrackAudio2')).wave.peaks].every(x=>x===0)")
            # Stale/late waveform response must not be reused across tasks.
            click_route(p,"tts")
            p.evaluate("""()=>{const actual=fetch;window.fetch=async(u,o)=>{const response=await actual(u,o);
            if(String(u).includes('/tool-inputs/')&&o?.signal&&!window.heldWave){window.heldWave=o.signal;await new Promise(r=>window.releaseWave=r);}return response;}}""")
            route(p,"vad");p.wait_for_function("!!window.releaseWave");route(p,"align")
            assert p.evaluate("heldWave.aborted");p.evaluate("releaseWave()");loaded(p,1)
            assert p.locator("#alignmentDraft .toolWaveOverview").count()==1
            click_route(p,"tts")
            assert p.evaluate("toolWaveStates.size===0")
            # Missing real owner: server refuses the media, and no fabricated
            # waveform is shown. Restore only this controlled fixture.
            route(p,"vad");audio=p.locator("#toolAudio");src=audio.get_attribute("src")
            click_route(p,"tts");owner=root/src.lstrip("/");kept=owner.with_suffix(".kept");owner.rename(kept)
            try:
                route(p,"vad");p.locator("#toolSourceStatus").wait_for(state="visible")
                # Chromium may retain decoded native media within one page.
                # The independent no-store waveform request must still be
                # refused by the actual registered owner endpoint.
                p.wait_for_function("""()=>{const a=document.querySelector('#toolAudio'),s=toolWaveStates.get(a);return !!(a?.error||s?.failed)}""")
                assert not p.locator(".toolWaveOverview .toolWaveGraph:visible").count()
                assert p.locator("#toolRun").is_disabled()
            finally:kept.rename(owner)
            click_route(p,"tts");assert not errors and not writes and source_hashes(root)==original,(errors,writes)
            ctx.close();print("PASS",lang,"eight real tool layouts, three sizes + 1920, true bounded PCM waves, native seek, silent track, empty picker Enter, missing/stale media, zero automatic model/task POST",flush=True)
        browser.close()
    finally:
        process.terminate();process.wait(timeout=10);empty_process.terminate();empty_process.wait(timeout=10)
