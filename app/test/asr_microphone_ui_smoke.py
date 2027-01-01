"""Actual Chromium fake microphone + real Guppy local WAV upload. Original
technical signal only; no physical user mic, native model or external service.
"""
import base64,hashlib,json,math,os,socket,sqlite3,struct,subprocess,tempfile,time,uuid,wave
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,endpoint,body=None):return json.load(urlopen(Request(url+endpoint,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def physical(root):return {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (root/"asr-inputs").glob("*.wav")}
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
with tempfile.TemporaryDirectory(prefix="guppy-mic-ui-") as temp,sync_playwright() as pw:
    tmp=Path(temp);root=tmp/"data";signal=tmp/"original-technical-mic.wav"
    with wave.open(str(signal),"wb") as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(48000)
        w.writeframes(b"".join(struct.pack("<h",int(1400*math.sin(2*math.pi*253*i/48000))) for i in range(48000*3)))
    port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(tmp/"no-engine"),"GUPPY_ENGINE_PORT":str(freeport())}
    app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env=env)
    try:
        for _ in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("App unavailable")
        previous=req(url,"/api/asr/upload",{"name":"Previous.wav","audio":base64.b64encode(signal.read_bytes()).decode()})["source"]
        result={"id":str(uuid.uuid4()),"task":"asr","family":"tinyasr","variant":"EN-RU-UK","modelKey":"1234567890abcdef1234","sourceKind":"asr-inputs","sourceId":previous["id"],"sourceName":previous["name"],"requestLanguage":"en","text":"Previous raw speech","time":int(time.time()*1000),"sample_rate":48000,"segments":[]}
        with sqlite3.connect(root/"guppy.db") as db:db.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",("transcripts",result["id"],result["time"],json.dumps(result)))
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"),args=["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream",f"--use-file-for-fake-audio-capture={signal}"])
        for lang in ["ru","en"]:
            ru=lang=="ru";req(url,"/api/asr/select",{"id":result["id"]});before=physical(root)
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark")
            ctx.add_init_script("""(()=>{window.micCalls=[];window.micTracks=[];window.micMode='normal';const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async constraints=>{micCalls.push(constraints);if(micMode==='denied')throw new DOMException('Permission denied','NotAllowedError');const stream=await original(constraints);micTracks.push(...stream.getTracks());if(micMode==='delayed'){await new Promise(r=>window.releaseMicPermission=r);}return stream;};})();""")
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];uploads=[];model_actions=[];page.on("pageerror",lambda e:errors.append(str(e)))
            def track(r):
                if r.method=="POST" and r.url.endswith("/api/asr/upload"):uploads.append(r.url)
                if r.method=="POST" and (r.url.endswith("/api/asr/start") or r.url.endswith("/api/model")):model_actions.append(r.url)
            page.on("request",track);page.goto(url);page.wait_for_selector("#turns textarea")
            tts="Мой черновик" if ru else "My TTS draft";page.locator("#turns textarea").first.fill(tts)
            def enter_asr():
                if not page.locator("#asrMicRecord").count():
                    click_route(page,"asr")
                page.wait_for_selector("#asrMicRecord");page.wait_for_function("!document.querySelector('#asrMicRecord').disabled")
            enter_asr();page.wait_for_selector("#asrText");assert page.evaluate("micCalls.length")==0
            old_edit="Несохранённая правка" if ru else "Unsaved previous edit";page.locator("#asrText").fill(old_edit)
            page.evaluate("micMode='denied'");page.locator("#asrMicRecord").click();page.locator("#asrNotice").wait_for(state="visible");assert ("разрешения" if ru else "permission denied") in page.locator("#asrNotice").inner_text();assert physical(root)==before and not uploads
            page.evaluate("micMode='normal'")
            def record():
                page.locator("#asrMicRecord").click();page.wait_for_function("asrMic?.phase==='recording'&&asrMic.frames>=8192");assert page.locator("#asrMicElapsed").is_visible() and page.locator("#asrFile").is_disabled() and page.locator("#asrRun").is_disabled()
                assert page.evaluate("micTracks.some(t=>t.readyState==='live')") and page.evaluate("micCalls.every(x=>x.video===false&&!!x.audio)")
            def stop():
                page.locator("#asrMicStop").click();page.wait_for_function("asrMic?.phase==='review'")
                assert page.evaluate("micTracks.every(t=>t.readyState==='ended')") and page.locator("#asrMicPreview").is_visible()
                page.wait_for_function("Number.isFinite(document.querySelector('#asrMicPreview').duration)")
                assert page.evaluate("Math.abs(document.querySelector('#asrMicPreview').duration-asrMic.frames/asrMic.rate)<0.002")
                return page.evaluate("""async()=>{const b=await asrMic.blob.arrayBuffer(),v=new DataView(b),hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(x=>x.toString(16).padStart(2,'0')).join('');return {sha:hash,size:b.byteLength,rate:v.getUint32(24,true),channels:v.getUint16(22,true),frames:v.getUint32(40,true)/2,expectedFrames:asrMic.frames,expectedRate:asrMic.rate,nonzero:new Uint8Array(b,44).some(x=>x!==0)}}""")
            record();screenshot(page,f"mic-recording-{lang}.png");proof=stop();assert proof["frames"]==proof["expectedFrames"] and proof["rate"]==proof["expectedRate"] and proof["channels"]==1 and proof["size"]==44+2*proof["frames"] and proof["nonzero"],proof
            assert not uploads and physical(root)==before;page.locator("#asrMicPreview").evaluate("a=>a.play()");page.locator("#asrMicDiscard").click();page.wait_for_selector("#asrMicRecord");assert page.evaluate("!asrMic&&micTracks.every(t=>t.readyState==='ended')") and physical(root)==before and not uploads
            # Late user permission after leaving ASR must release the actual
            # returned track, not record into the next page or publish audio.
            page.evaluate("micMode='delayed'");page.locator("#asrMicRecord").click();page.wait_for_function("typeof releaseMicPermission==='function'&&micTracks.some(t=>t.readyState==='live')")
            click_route(page,"tts");page.wait_for_selector("#turns textarea");assert page.locator("#turns textarea").first.input_value()==tts
            page.evaluate("releaseMicPermission();micMode='normal'");page.wait_for_function("micTracks.every(t=>t.readyState==='ended')&&!asrMic");assert physical(root)==before and not uploads
            enter_asr();assert page.locator("#asrText").input_value()==old_edit
            # Real active track is also released if the user leaves mid-recording.
            record();click_route(page,"tts");page.wait_for_selector("#turns textarea");assert page.evaluate("!asrMic&&micTracks.every(t=>t.readyState==='ended')") and not uploads and physical(root)==before
            enter_asr()
            # Controlled visibility event exercises background-capture policy
            # using a real fake-device track, without an OS microphone.
            record();page.evaluate("Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));delete document.hidden");page.locator("#asrNotice").wait_for(state="visible");assert page.evaluate("!asrMic&&micTracks.every(t=>t.readyState==='ended')") and not uploads and physical(root)==before
            # Explicit Use still has a volatile FileReader stage. Leaving
            # before its delayed bytes are ready must not post anything.
            record();stop();page.evaluate("""()=>{const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(b){const self=this;window.releaseMicReader=()=>real.call(self,b);FileReader.prototype.readAsDataURL=real;};}""");page.locator("#asrMicUse").click();page.wait_for_function("typeof releaseMicReader==='function'")
            click_route(page,"tts");page.wait_for_selector("#turns textarea");page.evaluate("releaseMicReader()");page.wait_for_timeout(150);assert not uploads and physical(root)==before and page.evaluate("!asrMic")
            enter_asr()
            # Actual selected fake-device track gets an interrupted lifecycle
            # event: discard the unconfirmed capture and retain prior draft.
            record();page.evaluate("micTracks.at(-1).stop();micTracks.at(-1).dispatchEvent(new Event('ended'))");page.locator("#asrNotice").wait_for(state="visible");assert page.evaluate("!asrMic&&micTracks.every(t=>t.readyState==='ended')")
            # Native user-driven stop → review → an independent HTTP writer
            # changes the ASR draft. Explicit Use must reject before any file.
            record();stop();target="ru";req(url,"/api/asr/language",{"language":target});page.locator("#asrMicUse").click();page.locator("#asrNotice").wait_for(state="visible")
            assert ("изменился" if ru else "draft changed") in page.locator("#asrNotice").inner_text();assert physical(root)==before and len(uploads)==1 and req(url,"/api/asr")["source"]["id"]==previous["id"]
            page.locator("#asrMicDiscard").click();page.evaluate("refreshAsr()");page.wait_for_function("asrSnapshot.draft.language==='ru'&&!document.querySelector('#asrMicRecord').disabled")
            # Real capture succeeds with exact source-bound WAV, no implicit
            # model load or recognition. Responsive controls stay usable.
            record();proof=stop();assert not page.locator("#asrNotice").is_visible()
            for width in [1366,390,320]:
                page.set_viewport_size({"width":width,"height":844 if width<1000 else 768});area=page.locator("#asrMicArea");area.scroll_into_view_if_needed();assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert area.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                for b in area.locator("button").all():
                    box=b.bounding_box();assert box["x"]>=-1 and box["x"]+box["width"]<=width+1 and box["height"]>=(44 if width<1000 else 42),box
                screenshot(page,f"mic-review-{lang}-{width}.png")
            page.set_viewport_size({"width":1366,"height":768});page.locator("#asrMicUse").click();page.wait_for_function("!asrMic&&asrSnapshot.source.id!=="+json.dumps(previous["id"]))
            saved=req(url,"/api/asr");assert saved["draft"]["job"] is None and saved["result"] is None and saved["source"]["sha"]==proof["sha"] and saved["source"]["rate"]==proof["rate"] and saved["source"]["size"]==proof["size"] and abs(saved["source"]["duration"]-proof["frames"]/proof["rate"])<1e-8
            after=physical(root);assert set(after)-set(before)=={saved["source"]["id"]+".wav"} and all(after[k]==v for k,v in before.items());assert len(uploads)==2 and not model_actions
            file=root/"asr-inputs"/(saved["source"]["id"]+".wav")
            with wave.open(str(file),"rb") as w:assert (w.getframerate(),w.getnchannels(),w.getsampwidth(),w.getnframes())==(proof["rate"],1,2,proof["frames"])
            page.locator("#asrRecent summary").click();page.locator(f'#asrRecent button[onclick*="{result["id"]}"]').click();page.wait_for_selector("#asrText");assert page.locator("#asrText").input_value()==old_edit
            assert not errors,errors;print(f"PASS {lang}: actual fake mic / PCM16 {proof['rate']} Hz {proof['frames']} frames, SHA exact, permission denied/late, stop/discard and interrupted capture, volatile review, CAS stale no file, one explicit saved WAV, no inference, old edit/TTS retained, 1366/390/320",flush=True);ctx.close()
        # Actual browser surface without a microphone API still keeps normal
        # file selection available and never attempts capture.
        ctx=browser.new_context(locale="en-US",viewport={"width":390,"height":844});ctx.add_init_script("Object.defineProperty(navigator,'mediaDevices',{value:undefined})");p=ctx.new_page();p.goto(url);p.wait_for_function("typeof studioTask!=='undefined'&&(document.querySelector('#asrMicRecord')||document.querySelector('#turns textarea'))");
        if not p.locator("#asrMicRecord").count():click_route(p,"asr")
        p.wait_for_selector("#asrMicRecord");p.wait_for_function("asrSnapshot&&document.querySelector('#asrFile')");assert p.locator("#asrMicRecord").is_disabled() and p.locator("#asrFile").is_enabled() and "Microphone unavailable" in p.locator("#asrMicArea").inner_text();ctx.close();print("PASS unsupported microphone API: ordinary WAV input available",flush=True)
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
