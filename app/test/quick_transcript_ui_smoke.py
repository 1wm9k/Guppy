"""Real Guppy Chromium/import/save; explicitly mocked quick ASR response and
clone preview only. Own technical PCM fixtures, no generation/model downloads.
Actual CLI and resident-model proof are separately gated by native.test.mjs.
"""
import base64,hashlib,io,json,os,socket,sqlite3,subprocess,tempfile,threading,time,uuid,wave
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS");native=[]
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):native.append(self.path);self.send_response(500);self.end_headers()
backend=ThreadingHTTPServer(("127.0.0.1",0),Fixture);threading.Thread(target=backend.serve_forever,daemon=True).start()
def wav(frames):
    f=io.BytesIO()
    with wave.open(f,"wb") as w:w.setparams((1,2,16000,0,"NONE","not compressed"));w.writeframes(bytes(frames*2))
    return f.getvalue()
recording,other=wav(8000),wav(11000);sha=lambda b:hashlib.sha256(b).hexdigest()
try:
    with tempfile.TemporaryDirectory(prefix="guppy-quick-ui-") as temp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ("ru","en"):
            ru=lang=="ru"
            for width in (1366,390,320):
                state=Path(temp)/f"{lang}-{width}"
                with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
                url=f"http://127.0.0.1:{port}"
                app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                try:
                    for i in range(250):
                        try:
                            if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                        except OSError:pass
                        time.sleep(.025)
                    else:raise RuntimeError("Guppy unavailable")
                    ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":width,"height":844 if width<600 else 768})
                    page=ctx.new_page();page.set_default_timeout(12000);errors=[];actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:actions.append((r.url,r.post_data_json)) if r.method=="POST" and r.url.endswith(("/api/model","/api/enqueue","/api/render","/api/voice","/api/clone-preview")) else None)
                    page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready")
                    def modal():
                        click_page(page,"library");page.locator('#actions button[onclick="importVoice()"]').click();page.wait_for_selector("dialog[open] .quickTranscript");return page.locator("dialog[open] form")
                    def close():page.locator("dialog:not(.ask) header button").click();page.wait_for_function("!document.querySelector('dialog').open")
                    def file(form,b=recording,name="fixture.wav"):form.locator('input[name="wav"]').set_input_files({"name":name,"mimeType":"audio/wav","buffer":b})
                    def q(form):return form.locator(".quickTranscript")
                    def run(form):return q(form).locator(".quickTranscriptRun")
                    def ready(form):run(form).wait_for(state="visible");page.wait_for_function("Array.from(document.querySelectorAll('.quickTranscriptRun')).some(x=>x.offsetWidth&&!x.disabled)")
                    def language_labels_fit(form):
                        select=q(form).locator("select")
                        prior=select.input_value()
                        for language_value in ("ru","en","uk"):
                            select.select_option(language_value)
                            metrics=select.evaluate("""e=>{const c=getComputedStyle(e),ctx=document.createElement('canvas').getContext('2d');ctx.font=[c.fontWeight,c.fontSize,c.fontFamily].join(' ');return {client:e.clientWidth,need:ctx.measureText(e.selectedOptions[0].textContent).width+parseFloat(c.paddingLeft)+parseFloat(c.paddingRight)+16}}""")
                            assert metrics["client"]+1>=metrics["need"],(lang,width,language_value,metrics)
                        select.select_option(prior)
                    def status(form):return q(form).locator(".quickTranscriptStatus").inner_text()
                    def words(form):return form.locator('textarea[name="words"]')
                    def save(form):return form.locator("button.primary")
                    def ask_yes():page.locator('dialog.ask button[value="yes"]').click();page.locator("dialog.ask").wait_for(state="detached")
                    def wait_held(held):
                        for _ in range(100):
                            if held:return held.pop(0)
                            page.wait_for_timeout(20)
                        raise AssertionError("No transcription request")
                    def shot(name):
                        if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"{name}-{lang}-{width}.png"))
                    # Genuine external-mode status; never probe a new engine.
                    form=modal();file(form);page.wait_for_function("document.querySelector('.quickTranscriptStatus').textContent.length>0");assert run(form).is_disabled() and ("локальный" if ru else "verified local") in status(form);assert not words(form).is_disabled();close()
                    availability={"available":True};held=[];requests=[]
                    def quick(route):
                        if route.request.method=="GET":route.fulfill(json=availability)
                        else:requests.append(route.request.post_data_json);held.append(route)
                    page.route("**/api/voice-transcript",quick)
                    def answer(route,text,b=recording,language="uk",receipt=None):
                        route.fulfill(json={"text":text,"language":language,"sourceSha":receipt or sha(b)})
                    form=modal();file(form);form.locator('input[name="title"]').fill("Fixture voice");q(form).locator("select").select_option("uk");ready(form)
                    assert q(form).locator("select").get_attribute("aria-label") and len(q(form).locator("select option").all())==3;language_labels_fit(form)
                    # Even a stale optimistic helper GET cannot enable it against the real retained Stop barrier. Manual text remains editable and explicit ACK never transcribes.
                    barrier={"version":1,"id":str(uuid.uuid4()),"jobId":str(uuid.uuid4()),"kind":"external","state":"unconfirmed","time":int(time.time()*1000),"ownerPid":1,"ownerToken":str(uuid.uuid4())}
                    with sqlite3.connect(state/"guppy.db") as db:db.execute("INSERT OR REPLACE INTO config(key,value) VALUES(?,?)",("generationStopRecovery",json.dumps(barrier,separators=(",",":"))))
                    page.evaluate("refreshModel()");page.wait_for_function("document.querySelector('.quickTranscriptRun').disabled");assert ("Подтвердите завершение предыдущей генерации в Студии или Операциях." if ru else "Confirm the previous generation ended in Studio or Jobs first.") in status(form);assert not words(form).is_disabled();words(form).fill("Manual text survives");assert save(form).is_enabled();before=len(requests);run(form).evaluate("e=>e.click()");assert len(requests)==before and not actions and words(form).input_value()=="Manual text survives"
                    ack=page.request.post(url+"/api/stop-recovery",data={"id":barrier["id"],"confirm":True});assert ack.ok and ack.json()=={"recovered":True};page.evaluate("refreshModel()");ready(form);assert len(requests)==before and words(form).input_value()=="Manual text survives";words(form).fill("")
                    run(form).click();r=wait_held(held);assert requests[-1]=={"audio":base64.b64encode(recording).decode(),"language":"uk"};assert save(form).is_disabled() and q(form).locator(".quickTranscriptCancel").is_visible() and not actions
                    answer(r,"Machine words");words(form).wait_for();page.wait_for_function("document.querySelector('dialog textarea[name=words]').value==='Machine words'");assert not words(form).is_disabled() and save(form).is_enabled() and not actions
                    assert q(form).evaluate("e=>e.scrollWidth<=e.clientWidth+1") and page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert "Machine words"==words(form).input_value();shot("import")
                    if width<600:assert run(form).bounding_box()["height"]>=44 and q(form).locator("select").bounding_box()["height"]>=44
                    # Explicit edited transcript save uses actual Guppy voice
                    # import/FFmpeg; exact optional receipt goes with same WAV.
                    words(form).fill("Reviewed words");save(form).click()
                    try:page.wait_for_function("!document.querySelector('dialog').open")
                    except Exception:print("SAVE FAILURE",form.inner_text(),"actions",[(r,{k:v for k,v in b.items() if k!="audio"}) for r,b in actions],"errors",errors,flush=True);raise
                    assert len(actions)==1 and actions[0][0].endswith("/api/voice") and actions[0][1]["referenceSha"]==sha(recording) and actions[0][1]["text"]=="Reviewed words" and actions[0][1]["audio"]==base64.b64encode(recording).decode();assert json.load(urlopen(url+"/api/data"))["voices"][0]["text"]=="Reviewed words"
                    # File change after automatic fill clears ONLY untouched
                    # machine text, keeps an actual user edit and asks before save.
                    form=modal();file(form);q(form).locator("select").select_option("uk");ready(form);run(form).click();answer(wait_held(held),"Old machine text");page.wait_for_function("document.querySelector('dialog textarea[name=words]').value==='Old machine text'");file(form,other,"new.wav");assert words(form).input_value()=="";ready(form);run(form).click();answer(wait_held(held),"New machine text",other);page.wait_for_function("document.querySelector('dialog textarea[name=words]').value==='New machine text'");words(form).fill("My edits must stay");file(form,recording);assert words(form).input_value()=="My edits must stay";form.locator('input[name="title"]').fill("Do not save");save(form).click();page.locator("dialog.ask[open]").wait_for();assert ("соответствует новой" if ru else "match the new recording") in page.locator("dialog.ask h2").inner_text();page.locator('dialog.ask button[value="cancel"]').click();page.locator("dialog.ask").wait_for(state="detached");assert len(actions)==1 and words(form).input_value()=="My edits must stay"
                    # User edits while an explicit replacement request is
                    # pending. Browser abort closes request; even a delayed
                    # response must not overwrite those edits.
                    ready(form);run(form).click();ask_yes();r=wait_held(held);words(form).fill("Newer manual edit");
                    try:answer(r,"Stale response")
                    except Exception:pass
                    page.wait_for_timeout(150);assert words(form).input_value()=="Newer manual edit" and len(actions)==1
                    # Silence keeps prior manually chosen words; wrong source
                    # hash is never accepted. No hidden save/preview requests.
                    ready(form);run(form).click();ask_yes();answer(wait_held(held),"");page.wait_for_function("!document.querySelector('dialog .quickTranscriptCancel').offsetWidth");assert words(form).input_value()=="Newer manual edit" and ("Речь не обнаружена" if ru else "No speech detected") in status(form)
                    words(form).fill("");ready(form);run(form).click();answer(wait_held(held),"Wrong receipt",receipt="0"*64);page.wait_for_function("!document.querySelector('dialog .quickTranscriptCancel').offsetWidth");assert words(form).input_value()=="" and len(actions)==1
                    # A different language, explicit Cancel, and changed File
                    # while the fetch is held each invalidate the late result.
                    ready(form);run(form).click();r=wait_held(held);q(form).locator("select").select_option("en")
                    try:answer(r,"Old-language response")
                    except Exception:pass
                    page.wait_for_function("!document.querySelector('dialog .quickTranscriptCancel').offsetWidth");assert words(form).input_value()=="";q(form).locator("select").select_option("uk")
                    ready(form);run(form).click();r=wait_held(held);q(form).locator(".quickTranscriptCancel").click()
                    try:answer(r,"Cancelled response")
                    except Exception:pass
                    page.wait_for_function("!document.querySelector('dialog .quickTranscriptCancel').offsetWidth");assert words(form).input_value()==""
                    ready(form);run(form).click();r=wait_held(held);file(form,other,"changed.wav")
                    try:answer(r,"Wrong recording response")
                    except Exception:pass
                    page.wait_for_function("!document.querySelector('dialog .quickTranscriptCancel').offsetWidth");assert words(form).input_value()=="";file(form,recording)
                    # Actual form close cancels pending response; reopening a
                    # different form cannot inherit old automatic text.
                    ready(form);run(form).click();r=wait_held(held);close()
                    try:answer(r,"Never apply")
                    except Exception:pass
                    form=modal();assert words(form).input_value()=="";close()
                    # Inline existing clone form: explicit quick recognition,
                    # sample remains edited, only a deliberate preview submits.
                    page.evaluate("creation='clone';show('design')");form=page.locator(".cloneForm");form.wait_for();file(form);form.locator('input[name="title"]').fill("Clone fixture");sample=form.locator('input[name="sample"]');sample.fill("My preview sentence");q(form).locator("select").select_option("uk");ready(form);language_labels_fit(form);run(form).click();answer(wait_held(held),"Inline recognized");page.wait_for_function("document.querySelector('.cloneForm textarea[name=words]').value==='Inline recognized'");assert sample.input_value()=="My preview sentence" and len(actions)==1;shot("inline")
                    page.route("**/api/clone-preview",lambda r:r.fulfill(status=200,content_type="audio/wav",body=recording));form.locator("#cloneTest").click();page.wait_for_function("!document.querySelector('#cloneAudio').hidden");assert len(actions)==2 and actions[-1][0].endswith("/api/clone-preview") and actions[-1][1]["referenceSha"]==sha(recording) and actions[-1][1]["sample"]=="My preview sentence" and actions[-1][1]["text"]=="Inline recognized"
                    assert q(form).evaluate("e=>e.scrollWidth<=e.clientWidth+1") and page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                    # Missing exact model is a disabled helper, not a blocking
                    # import requirement nor an unsolicited download.
                    # Leaving this deliberately edited inline clone requires an explicit discard.
                    click_page(page,"library");page.locator('dialog.voiceDraftAsk[open]').wait_for();assert page.evaluate("page==='design'");page.locator('dialog.voiceDraftAsk button[value=yes]').click()
                    availability.update(available=False,reason="tinyasr-missing");form=modal();file(form);page.wait_for_function("document.querySelector('dialog .quickTranscriptStatus').textContent.includes('TinyASR')");assert run(form).is_disabled() and not words(form).is_disabled() and ("Модели" if ru else "Models") in status(form);close()
                    # Controlled genuine existing WAV-only profile metadata.
                    # The quick helper is not a requirement for this mode.
                    def optional_profile(route):
                        value=route.fetch().json();key="1234567890abcdef1234";value.update(external=False,active=key,family="sopro_tts",task="tts",phase="ready",ready=True,changing=False,items=[{"id":key,"family":"sopro_tts","name":"Sopro fixture","file":"/fixture.gguf","quant":"Q8_0","size":1000,"integrity":"unknown","tuning":value.get("tuning")}]);route.fulfill(json=value)
                    page.route("**/api/status",optional_profile);page.evaluate("refreshModel()");page.wait_for_function("currentProfile().family==='sopro_tts'");form=modal();file(form);assert not words(form).evaluate("e=>e.required") and not words(form).is_disabled() and save(form).is_enabled();close();page.unroute("**/api/status",optional_profile)
                    assert len(actions)==2 and not errors and not native,(actions,errors,native)
                    ctx.close();print(f"PASS {lang} {width}: external/missing disabled, explicit language, modal+inline, edited same WAV real save, exact preview receipt, stale/cancel/silence/receipt rejection, no automatic actions",flush=True)
                finally:app.terminate();app.wait(timeout=10)
        browser.close()
finally:backend.shutdown();backend.server_close()
