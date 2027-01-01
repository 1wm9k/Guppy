"""Actual no-model local server + SQLite voice import, then controlled
selected/ready/incompatible engine status and preview PCM fixture. No weights."""
import base64,hashlib,json,os,socket,sqlite3,subprocess,tempfile,time,uuid
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
def free():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def shot(p,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        out=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);out.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(out/name))
with tempfile.TemporaryDirectory(prefix="guppy-voice-preview-requirements-") as temp,sync_playwright() as pw:
    temp=Path(temp);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for loc in ["ru-RU","en-US"]:
        root=temp/loc;fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/jobs-overview-state.mjs"),str(root),"0"]));record=Path(fixture["files"]["voice"]["file"]).read_bytes();old=fixture["files"]["voice"]["id"]
        # Simulate the reported old technical display name, not infer any
        # user's actual historical naming. It must remain unchanged.
        with sqlite3.connect(root/"guppy.db") as db:
            value=json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(old,)).fetchone()[0]);value["name"]=old;db.execute("UPDATE media SET value=? WHERE kind='voices' AND id=?",(json.dumps(value),old))
        source_sha=hashlib.sha256(record).hexdigest();url="http://127.0.0.1:"+str(free());guard=temp/(loc+"-offline.mjs")
        guard.write_text("const actual=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href);if(u.hostname!=='127.0.0.1')throw Error('offline synthetic QA');return actual(i,o)}")
        process=subprocess.Popen(["node","--import",str(guard),str(server)],env={**os.environ,"PORT":url.split(":")[-1],"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
        try:
            for i in range(160):
                try:
                    if json.load(urlopen(url+"/api/install",timeout=.5))["ready"]:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError("Server unavailable")
            initial=json.load(urlopen(url+"/api/status"));assert not initial.get("active") and not initial["ready"] and not initial["external"]
            c=browser.new_context(locale=loc,color_scheme="dark" if loc=="en-US" else "light",viewport={"width":1366,"height":768});p=c.new_page();p.set_default_timeout(12000)
            errors=[];models=[];previews=[];queue=[];saves=[];held=[];held_status=[];controlled=False;hold_preview=False;hold_status=False
            def item(id,family):
                value=next(x for x in initial["catalog"] if x["family"]==family)
                return {"id":id,"family":family,"variant":value.get("variant"),"quant":value.get("quant"),"name":value["name"],"file":"/QA/"+value["name"],"catalogId":value["id"],"size":value["size"],"tuning":initial["tuning"],"integrity":"unchecked"}
            capable=item("1234567890abcdef1234","fish_drama3");incompatible=item("234567890abcdef12345","tiny_voca");other=item("34567890abcdef123456","tinyasr")
            status={**initial,"items":[capable,incompatible,other]}
            def set_status(row,phase="ready"):
                status.update(active=row["id"] if row else None,family=row["family"] if row else "fish_drama3",variant=row.get("variant") if row else None,task="asr" if row==other else "tts",phase=phase,ready=phase=="ready",changing=False,external=False,designPreviewReceipt=str(uuid.uuid4()) if row==capable and phase=="ready" else None)
            def status_route(r):
                if controlled and hold_status:held_status.append(r)
                elif controlled:r.fulfill(json=status)
                else:r.continue_()
            def model_route(r):
                body=r.request.post_data_json;models.append(body);assert controlled and body=={"action":"load","id":capable["id"]},body;set_status(capable);r.fulfill(json={})
            def preview_route(r):
                body=r.request.post_data_json;previews.append(body);assert controlled and base64.b64decode(body["audio"])==record and body["modelKey"]==capable["id"],body.keys()
                if hold_preview:held.append(r)
                else:r.fulfill(status=200,content_type="audio/wav",body=record)
            def queue_route(r):queue.append(r.request.post_data_json);r.fulfill(status=409,json={"error":"Controlled test: no generation"})
            p.on("pageerror",lambda e:errors.append(str(e)));p.on("request",lambda r:saves.append(r.post_data_json) if r.method=="POST" and r.url.endswith("/api/voice") else None)
            p.route("**/api/status",status_route);p.route("**/api/model",model_route);p.route("**/api/clone-preview",preview_route);p.route("**/api/enqueue",queue_route)
            p.goto(url);p.locator("#turns textarea").first.wait_for();p.wait_for_function("!!modelInfo&&!modelInfo.active")
            click_route(p,"design");p.locator("#go").wait_for();assert p.locator("#go").get_attribute("data-action")=="choose" and p.locator("#voiceDesignRequirement").is_visible();assert p.locator("#voiceDesignRequirement").bounding_box()["y"]<p.locator("#desc").bounding_box()["y"] and p.locator("#go").get_attribute("aria-describedby")=="voiceDesignRequirement"
            p.locator("#desc").fill("Keep this design description");p.locator("#script").fill("Keep this original design sample");shot(p,f"voice-design-no-model-{loc}.png")
            p.locator("#go").click();p.locator("#modelPicker").wait_for();assert p.locator("#modelPicker .modelOption").count()==0;p.locator("dialog[open] header button").click();assert p.locator("#desc").input_value()=="Keep this design description" and not models and not queue and not previews
            p.locator('.createHeader button[onclick="createTab(\'clone\')"]').click();f=p.locator("form.cloneForm");test=f.locator("#cloneTest");name=f.locator("[name=title]");words=f.locator("[name=words]");sample=f.locator("[name=sample]");wav=f.locator("[name=wav]")
            def pick(filename):wav.set_input_files({"name":filename,"mimeType":"audio/wav","buffer":record})
            assert test.get_attribute("formnovalidate") is not None and not test.is_disabled() and f.locator(".voiceSaveHint").is_visible();assert f.locator("#clonePreviewRequirement").bounding_box()["y"]<name.bounding_box()["y"] and test.get_attribute("aria-describedby")=="clonePreviewRequirement"
            pick(str(uuid.uuid4())+".wav");assert name.input_value()=="" and f.locator("[data-voice-name-hint]").is_visible()
            # Missing name and transcript must not block opening the model
            # picker or read/submit the reference for an unavailable preview.
            name.press("Enter");p.locator("#modelPicker").wait_for();assert not models and not queue and not previews and not saves;p.locator("dialog[open] header button").click()
            pick("audio_000123.wav");assert name.input_value()==""
            pick("Марина_Спокойный голос.wav");assert name.input_value()=="Марина Спокойный голос"
            pick("Alice_ref.wav");assert name.input_value()=="Alice ref";wav.set_input_files([]);assert name.input_value()==""
            pick("0123456789abcdef01234567.wav");assert name.input_value()==""
            name.fill("Manually chosen name");pick("Another speaker.wav");assert name.input_value()=="Manually chosen name";wav.set_input_files([]);assert name.input_value()=="Manually chosen name"
            name.fill("");pick("Never refill cleared name.wav");assert name.input_value()==""
            name.fill("Exact user name");words.fill("Exact reference transcript");sample.fill("Exact manually entered preview")
            p.evaluate("""()=>{window.voiceFormOwner=document.querySelector('.cloneForm');window.voiceFileOwner=voiceFormOwner.elements.wav.files[0];window.originBlob=voiceFormOwner.querySelector('audio').src;}""")
            def same():assert f.evaluate("""e=>e===voiceFormOwner&&e.elements.wav.files[0]===voiceFileOwner&&e.querySelector('audio').src===originBlob&&e.elements.title.value==='Exact user name'&&e.elements.words.value==='Exact reference transcript'&&e.elements.sample.value==='Exact manually entered preview'""")
            test.click();p.locator("#modelPicker").wait_for();p.locator("#manage").click();p.locator("dialog.voiceDraftAsk[open] button[value=cancel]").click();p.locator("dialog.voiceDraftAsk").wait_for(state="detached");same()
            for width in [1366,390,320]:
                p.set_viewport_size({"width":width,"height":768 if width>500 else 844});p.locator(".createHeader").scroll_into_view_if_needed();shot(p,f"voice-requirements-top-{loc}-{width}.png");test.scroll_into_view_if_needed();assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert test.bounding_box()["height"]>=44 if width<=850 else test.is_visible();shot(p,f"voice-requirements-no-model-{loc}-{width}.png")
            assert not models and not previews and not saves and not queue;same()
            # Real no-model library import saves an explicitly supplied name,
            # no synthesis/model POST. Close/Stay leaves the inline draft.
            click_route(p,"library");p.locator("dialog.voiceDraftAsk[open]").wait_for();p.locator("dialog.voiceDraftAsk button[value=yes]").click();p.locator("#voiceSearch").wait_for();p.locator('#actions button[onclick="importVoice()"]').click();m=p.locator("dialog[open] form[data-voice-draft=import]")
            m.locator("[name=wav]").set_input_files({"name":"Real narrator.wav","mimeType":"audio/wav","buffer":record});assert m.locator("[name=title]").input_value()=="Real narrator" and m.locator(".voiceSaveHint").is_visible();m.locator("[name=title]").fill("My explicit library label");m.locator("[name=words]").fill("Known exact words")
            with p.expect_response(lambda r:r.url.endswith("/api/voice")) as response:m.locator("button.primary").click()
            assert response.value.ok,response.value.text();new=response.value.json();assert new["name"]=="My explicit library label" and len(saves)==1 and not models and not previews and not queue
            p.locator("dialog[open]").wait_for(state="hidden");p.locator(f'.vname[onclick*="{old}"]').click();p.locator(".voiceIdentity code").wait_for();assert p.locator(".voiceIdentity code").inner_text()==old and p.locator("#editVoice input").first.input_value()==old;assert p.locator("#editVoice label").first.inner_text()==("Имя голоса" if loc=="ru-RU" else "Voice name");shot(p,f"voice-technical-id-{loc}.png");p.locator("dialog[open] header button").click()
            with sqlite3.connect(root/"guppy.db") as db:assert json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?",(old,)).fetchone()[0])["name"]==old
            # Controlled local status adds installed options without ever
            # downloading weights; an incompatible active model cannot preview.
            controlled=True;set_status(incompatible);p.evaluate("refreshModel()");click_route(p,"design");f=p.locator("form.cloneForm");f.wait_for();test=f.locator("#cloneTest");name=f.locator("[name=title]");words=f.locator("[name=words]");sample=f.locator("[name=sample]");wav=f.locator("[name=wav]")
            pick("Another descriptive voice.wav");name.fill("Exact user name");words.fill("Exact reference transcript");sample.fill("Exact manually entered preview")
            p.evaluate("""()=>{window.voiceFormOwner=document.querySelector('.cloneForm');window.voiceFileOwner=voiceFormOwner.elements.wav.files[0];window.originBlob=voiceFormOwner.querySelector('audio').src;}""");same();test.click();p.locator("#modelPicker").wait_for();assert p.locator("#modelPicker .modelOption").count()==1 and p.locator("#modelPicker .modelOption").first.get_attribute("value")==capable["id"];p.locator("#modelPicker .modelOption").click();p.wait_for_function("modelInfo.ready&&modelInfo.active==='1234567890abcdef1234'");same();assert len(models)==1 and not previews and not queue
            assert test.get_attribute("formnovalidate") is None
            status["target"]=incompatible["id"];p.evaluate("refreshModel()");assert test.is_disabled() and not previews
            status.pop("target");p.evaluate("refreshModel()");assert not test.is_disabled() and test.get_attribute("formnovalidate") is None
            capable["integrity"]="invalid";p.evaluate("refreshModel()");assert test.get_attribute("formnovalidate") is not None and not previews and len(models)==1
            capable["integrity"]="unchecked";p.evaluate("refreshModel()");assert test.get_attribute("formnovalidate") is None
            words.fill("");test.click();assert not previews and not words.evaluate("e=>e.validity.valid");words.fill("Exact reference transcript")
            # Stale ready UI followed by real fresh selected-but-idle status:
            # preview must not issue an implicit load or a preview request.
            set_status(capable,"idle");test.click();p.wait_for_function("!document.querySelector('.cloneForm').dataset.submitting&&modelInfo.phase==='idle'");assert len(models)==1 and not previews and test.get_attribute("formnovalidate") is not None;same();test.click();p.locator("#modelPicker .modelOption").click();p.wait_for_function("modelInfo.ready");same();assert len(models)==2 and not previews
            test.click();f.locator("#cloneAudio").wait_for(state="visible");p.wait_for_function("!document.querySelector('.cloneForm').dataset.submitting");assert len(previews)==1 and len(models)==2 and previews[0]["sample"]=="Exact manually entered preview";same()
            for width in [320,390,1366]:
                p.set_viewport_size({"width":width,"height":768 if width>500 else 844});test.scroll_into_view_if_needed();assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1");shot(p,f"voice-ready-{loc}-{width}.png")
            # A late preview from a superseded model cannot reappear.
            hold_preview=True;test.click();p.wait_for_function("document.querySelector('.cloneForm').dataset.submitting==='1'")
            for _ in range(120):
                if held:break
                p.wait_for_timeout(25)
            assert held;set_status(other);p.evaluate("refreshModel()");p.wait_for_function("modelInfo.active==='34567890abcdef123456'");assert f.locator("#cloneAudio").is_hidden();held.pop().fulfill(status=200,content_type="audio/wav",body=record);p.wait_for_function("!document.querySelector('.cloneForm').dataset.submitting");assert f.locator("#cloneAudio").is_hidden() and test.get_attribute("formnovalidate") is not None;same();assert words.evaluate("e=>e.required")
            # Retained design description survives choosing a compatible
            # model; a model-selection click itself never queues a preview.
            p.locator('.createHeader button[onclick="createTab(\'design\')"]').click();p.locator("dialog.voiceDraftAsk[open] button[value=yes]").click();p.locator("#go").wait_for();assert p.locator("#go").get_attribute("data-action")=="choose";p.locator("#go").click();p.locator("#modelPicker .modelOption").click();p.wait_for_function("modelInfo.ready&&modelInfo.active==='1234567890abcdef1234'");p.locator("#desc").wait_for();assert p.locator("#desc").input_value()=="Keep this design description" and p.locator("#script").input_value()=="Keep this original design sample" and p.locator("#go").get_attribute("data-action")=="generate" and not queue and len(models)==3 and len(previews)==2 and len(saves)==1
            # A ready-looking design has the same no-implicit-load rule.
            set_status(capable,"idle");p.locator("#go").click();p.wait_for_function("modelInfo.phase==='idle'&&voiceDesignPreparing===null");assert p.locator("#go").get_attribute("data-action")=="choose" and not queue and len(models)==3 and p.locator("#desc").input_value()=="Keep this design description" and p.locator("#script").input_value()=="Keep this original design sample"
            # A held accepted-status read must not render an older design
            # text after a new edit, or duplicate on a repeated shortcut.
            set_status(capable);p.evaluate("refreshModel()");hold_status=True;p.locator("#go").click()
            for _ in range(120):
                if held_status:break
                p.wait_for_timeout(25)
            assert held_status and p.locator("#go").get_attribute("data-action")=="prepare" and p.locator("#go").is_disabled()
            p.locator("#desc").fill("New design edit during held status");p.keyboard.press("Control+Enter");hold_status=False
            for r in held_status:r.fulfill(json=status)
            held_status.clear();p.wait_for_function("voiceDesignPreparing===null");assert not queue and p.locator("#desc").input_value()=="New design edit during held status" and len(models)==3
            # An unchanged, explicitly requested design can queue normally,
            # exactly once; the test intercepts the request, not inference.
            hold_status=True;p.locator("#go").click()
            for _ in range(120):
                if held_status:break
                p.wait_for_timeout(25)
            assert held_status;p.locator("#desc").focus();p.keyboard.press("Control+Enter");hold_status=False
            for r in held_status:r.fulfill(json=status)
            held_status.clear();p.wait_for_function("voiceDesignPreparing===null&&!busy");assert len(queue)==1 and queue[0]["body"]["description"]=="New design edit during held status" and queue[0]["body"]["modelKey"]==capable["id"] and queue[0]["readyOnly"] is True and queue[0]["readyReceipt"]==status["designPreviewReceipt"] and len(models)==3
            assert hashlib.sha256((root/"voices"/(old+".wav")).read_bytes()).hexdigest()==source_sha and not errors,errors
            c.close();print("PASS",loc,"real no-model choose, actual SQLite save, untouched legacy ID/name, filename suggestion/manual-clear, incompatible/idle/ready picker, exact File/blob/draft, zero hidden model or preview, late preview ignored, design fields and 1366/390/320",flush=True)
        finally:process.terminate();process.wait(timeout=10)
    browser.close()
