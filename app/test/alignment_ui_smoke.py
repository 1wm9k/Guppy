"""Actual Chromium + Guppy UI on real isolated alignment service/SQLite.
Controlled native word response only. No weights, private recording or music.
"""
import io,json,os,socket,sqlite3,struct,subprocess,tempfile,time,uuid,wave
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
from nav_ui import click_route,click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS");key="0123456789abcdef0fed"
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def http(url,body=None):
    req=Request(url,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json"})
    try:
        with urlopen(req,timeout=10) as r:return r.status,r.read(),r.headers.get("Content-Type","")
    except HTTPError as e:return e.code,e.read(),e.headers.get("Content-Type","")
def req(url,body=None):
    status,data,_=http(url,body);assert status==200,(url,status,data);return json.loads(data)
def wav(rate,channels,seconds=1):
    out=io.BytesIO()
    with wave.open(out,"wb") as w:
        w.setparams((channels,2,rate,0,"NONE","not compressed"))
        w.writeframes(struct.pack("<h",500)*round(rate*seconds)*channels)
    return out.getvalue()
A=wav(24000,2);B=wav(16000,1)
for lang in ("ru","en"):
    ru=lang=="ru";known="Тест речи." if ru else "Known words."
    with tempfile.TemporaryDirectory(prefix="guppy-align-ui-") as raw,sync_playwright() as pw:
        temp=Path(raw);root=temp/"state";root.mkdir();fp=freeport();furl=f"http://127.0.0.1:{fp}"
        fixture=subprocess.Popen(["node",str(repo/"app/test/fixtures/alignment-ui-service.mjs"),str(root),str(fp)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE);app=None
        try:
            for _ in range(250):
                try:req(furl+"/api/tools/alignment");break
                except OSError:time.sleep(.04)
            else:raise RuntimeError("Alignment fixture unavailable")
            port=freeport();url=f"http://127.0.0.1:{port}";offline=temp/"offline.mjs"
            offline.write_text("const f=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return f(u,o);throw Error('offline alignment UI fixture');};")
            app=subprocess.Popen(["node","--import",str(offline),str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")},stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for _ in range(250):
                try:
                    if req(url+"/api/install")["ready"]:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError("Guppy unavailable")
            initial=req(url+"/api/status");rows=[]
            for family,id in (("qwen3_forced_aligner",key),("cosyvoice3","1"*20),("tinyasr","2"*20),("pulsevad","3"*20)):
                c=next(c for c in initial["catalog"] if c["family"]==family)
                rows.append(dict(id=id,family=family,variant=c.get("variant"),quant=c["quant"],name=c["name"],file="/QA/"+c["name"],catalogId=c["id"],size=c["size"],tuning=initial["tuning"],integrity="verified"))
            status={**initial,"items":rows,"active":"1"*20,"family":"cosyvoice3","variant":None,"task":"tts","ready":True,"phase":"ready","changing":False,"external":False}
            models=[];writes=[];errors=[]
            def snap():return req(furl+"/api/tools/alignment")
            def proxy(route):
                parsed=urlsplit(route.request.url);endpoint=parsed.path+("?"+parsed.query if parsed.query else "");body=route.request.post_data_json if route.request.method=="POST" else None
                if body is not None:writes.append((parsed.path,body))
                code,data,mime=http(furl+endpoint,body);route.fulfill(status=code,body=data,content_type=mime)
            def model_status(route):
                overview=req(furl+"/api/jobs-overview");gate=req(url+"/api/status")["generationRecovery"]
                route.fulfill(json={**status,"busy":bool(overview["summary"]["total"]),"jobSummary":overview["summary"],"generationRecovery":gate,"ready":status["ready"] and not gate,"phase":"error" if gate else status["phase"]})
            def model_action(route):
                body=route.request.post_data_json;models.append(body);assert body["action"]=="load"
                row=next(r for r in rows if r["id"]==body["id"]);assert row["family"]=="qwen3_forced_aligner"
                status.update(active=key,family=row["family"],variant=row["variant"],task="align",ready=True,phase="ready");req(furl+"/fixture/model",{"ready":True});route.fulfill(json={})
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1366,"height":768},accept_downloads=True)
            p=ctx.new_page();p.set_default_timeout(12000);p.on("pageerror",lambda e:errors.append(str(e)))
            p.route("**/api/status",model_status);p.route("**/api/model",model_action);p.route("**/api/catalog",lambda r:r.fulfill(json={"catalog":initial["catalog"],"stats":{},"checked":0,"updated":False,"live":0}));p.route("**/api/tools/alignment**",proxy);p.route("**/api/jobs-overview?*",proxy)
            def tool(next):
                click_route(p,next)
            def align():
                tool("align");p.locator("#alignmentRun").wait_for();p.wait_for_function("!alignmentBusy&&!alignmentReading")
            def speech():
                click_route(p,"tts");p.locator("#turns textarea").first.wait_for()
            def upload(name,data):
                p.locator("#alignmentFile").set_input_files({"name":name,"mimeType":"audio/wav","buffer":data});p.wait_for_function("!alignmentBusy&&!alignmentReading")
            def wait_state(state):p.wait_for_function("alignmentSnapshot?.draft?.job?.state==="+json.dumps(state))
            def layout(width,name):
                p.set_viewport_size({"width":width,"height":844 if width<500 else 768})
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert p.locator("#alignmentDraft").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                for selector in ("#alignmentRun","#alignmentLanguage"):
                    assert p.locator(selector).bounding_box()["height"]>=43.5
                if shots:p.screenshot(path=str(Path(shots)/(name+"-"+lang+"-"+str(width)+".png")))
            p.goto(url);p.locator("#turns textarea").first.wait_for();p.locator("#turns textarea").first.fill("Existing TTS dialogue")
            align();assert not models and p.locator("#alignmentRun").is_disabled()
            assert ("не распознавание" if ru else "not speech recognition") in p.locator("#alignmentDraft").inner_text()
            upload("bad.wav",b"not a wav");p.locator("#alignmentNotice").wait_for(state="visible");assert snap()["source"] is None
            upload("Own technical stereo.wav",A);p.wait_for_function("alignmentSnapshot?.source?.name==='Own technical stereo.wav'");original=snap()["source"];assert http(url+"/tool-inputs/"+original["id"]+".wav")[1]==A
            assert p.locator("#alignmentRun").is_disabled()
            p.locator("#alignmentLanguage").select_option(lang);p.locator("#alignmentText").fill(known);assert p.locator("#alignmentRun").is_disabled()
            p.locator("#alignmentDraft .taskModel").click();picker=p.locator("#modelPicker .modelOption[value='"+key+"']");picker.wait_for();assert p.locator("#modelPicker .modelOption").count()==1
            picker.click();p.wait_for_function("modelInfo.active==="+json.dumps(key)+"&&!document.querySelector('#alignmentRun').disabled")
            assert models==[{"action":"load","id":key}]
            for width in (1366,390,320):layout(width,"inputs")
            p.locator("#alignmentText").fill("...?!");assert p.locator("#alignmentRun").is_disabled();p.locator("#alignmentText").fill("x"*4001);assert p.locator("#alignmentRun").is_disabled();p.locator("#alignmentText").fill(known)
            rows[0]["integrity"]="invalid";p.evaluate("refreshModel()");p.wait_for_function("document.querySelector('#alignmentRun').disabled")
            rows[0]["integrity"]="verified";status["external"]=True;p.evaluate("refreshModel()");p.wait_for_function("modelInfo.external===true");assert p.locator("#alignmentRun").is_disabled()
            status["external"]=False;p.evaluate("refreshModel()");p.wait_for_function("modelInfo.external===false&&!document.querySelector('#alignmentRun').disabled")
            # Actual durable shared Stop recovery guard with a local model.
            barrier={"version":1,"id":str(uuid.uuid4()),"jobId":None,"kind":"managed","state":"unconfirmed","time":int(time.time()*1000),"ownerPid":os.getpid(),"ownerToken":str(uuid.uuid4())}
            with sqlite3.connect(root/"guppy.db") as db:db.execute("INSERT OR REPLACE INTO config(key,value) VALUES(?,?)",("generationStopRecovery",json.dumps(barrier,separators=(",",":"))))
            p.evaluate("refreshModel()");p.wait_for_function("generationRecoveryBlocked()&&document.querySelector('#alignmentRun').disabled")
            assert p.locator("#generationRecoveryStudio").is_visible() and req(furl+"/fixture/calls")["calls"]==0
            token=snap()["draftToken"];assert http(furl+"/api/tools/alignment/start",{"draftToken":token,"modelKey":key,"sourceId":original["id"],"language":lang,"text":known})[0]==409
            assert req(url+"/api/stop-recovery",{"id":barrier["id"],"confirm":True})=={"recovered":True}
            p.evaluate("refreshModel()");p.wait_for_function("!generationRecoveryBlocked()&&!document.querySelector('#alignmentRun').disabled")
            p.locator("#alignmentRun").click();wait_state("running");assert p.locator("#alignmentText").is_disabled()
            done=req(furl+"/fixture/settle",{});wait_state("ready");rid=done["result"]["id"]
            assert done["result"]["analysis_sample_rate"]==24000 and done["result"]["analysisFrames"]==24000
            assert len(p.locator("#alignmentWords button").all())==2 and len(p.locator(".alignmentTimeline span").all())==2
            assert not any("confidence" in w for w in done["result"]["words"])
            player=p.locator("#alignmentSourceAudio");p.wait_for_function("document.querySelector('#alignmentSourceAudio')?.readyState>=1")
            p.locator("#alignmentWords button").nth(1).click();assert abs(player.evaluate("e=>e.currentTime")-.25)<.03 and player.evaluate("e=>e.paused")
            with p.expect_download() as downloaded:p.locator("#alignmentExport").click()
            exported=json.loads(Path(downloaded.value.path()).read_text());assert exported["text"]==known and exported["words"]==done["result"]["words"]
            assert exported["analysis_sample_rate"]==24000 and exported["timestamp_rate_source"]=="original-input"
            for width in (1366,390,320):
                p.locator("#alignmentExport").scroll_into_view_if_needed();layout(width,"result")
            p.locator("#alignmentText").fill("Changed words");assert p.locator("#alignmentStale").is_visible()
            with p.expect_download() as downloaded:p.locator("#alignmentExport").click()
            assert json.loads(Path(downloaded.value.path()).read_text())["text"]==known
            p.locator("#alignmentRun").click();wait_state("running");p.locator("#alignmentCancel").click();wait_state("cancelling")
            assert p.locator("#alignmentCancel").is_disabled();req(furl+"/fixture/settle",{});wait_state("cancelled");assert snap()["result"]["id"]==rid
            p.locator("#alignmentRun").click();wait_state("running");req(furl+"/fixture/settle",{"bad":True});wait_state("error");assert snap()["result"]["id"]==rid and p.locator("#alignmentExport").is_enabled()
            p.evaluate("() => {const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(f){if(f.name==='late.wav'){const self=this;window.releaseLate=()=>real.call(self,f);return;}return real.call(this,f)}}")
            n=len(writes);p.locator("#alignmentFile").set_input_files({"name":"late.wav","mimeType":"audio/wav","buffer":B});p.wait_for_function("typeof releaseLate==='function'");tool("vad");align();p.evaluate("releaseLate()");p.wait_for_timeout(200)
            assert len(writes)==n and snap()["source"]["id"]==original["id"]
            speech();assert p.locator("#turns textarea").first.input_value()=="Existing TTS dialogue";align();assert p.locator("#alignmentText").input_value()=="Changed words" and len(models)==1
            source_file=root/"tool-inputs"/(original["id"]+".wav");kept=source_file.with_suffix(".keep");source_file.rename(kept)
            tool("vad");align();p.locator("#alignmentSourceStatus").wait_for(state="visible");assert p.locator("#alignmentRun").is_disabled() and p.locator("#alignmentWords button").first.is_disabled() and p.locator("#alignmentExport").is_enabled()
            kept.rename(source_file);p.locator("#alignmentRecent summary").click();p.locator("#alignmentRecent button").first.click();p.wait_for_function("!alignmentBusy&&!alignmentSourceMissing()")
            assert snap()["result"]["id"]==rid and p.locator("#alignmentText").input_value()==known
            click_page(p,"history");p.locator(".historyModes button").nth(1).click();p.locator("#mediaFilter").select_option("tools")
            row=p.locator('[data-media-key="tool-inputs/'+original["id"]+'"]');row.wait_for();row.locator('[data-media-action=result]').click();p.locator("#alignmentRun").wait_for();p.wait_for_function("alignmentSnapshot?.result?.id==="+json.dumps(rid)+"&&!alignmentBusy")
            click_page(p,"models");p.locator("#modelTaskFilter").select_option("align");assert p.locator("#modelList .mmItem").count()==1 and "Qwen3 Forced Aligner" in p.locator("#modelList").inner_text()
            p.locator("#catalogTab").click();p.locator("#catalogResults [data-family=qwen3_forced_aligner]").wait_for();assert p.locator("#catalogResults .mmItem").count()==1
            assert models==[{"action":"load","id":key}] and not errors,(models,errors)
            assert http(url+"/tool-inputs/"+original["id"]+".wav")[1]==A
            print("PASS",lang,"1366/390/320: separate align model, exact source+known text, real typed result seek/JSON, stale edit/cancel/error/missing source, Stop gate, Library links and TTS retained",flush=True)
            ctx.close();browser.close()
        finally:
            if app:app.terminate();app.wait(timeout=10)
            fixture.terminate();fixture.wait(timeout=10)
