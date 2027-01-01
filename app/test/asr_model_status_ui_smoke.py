"""Chromium + Guppy + SQLite. Model status/actions and the saved audio/transcript are synthetic. No inference."""
import json, os, socket, sqlite3, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route

repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        return sock.getsockname()[1]

for lang in ["ru","en"]:
  with tempfile.TemporaryDirectory(prefix="guppy-asr-status-") as tmp,sync_playwright() as pw:
    root=Path(tmp)/"data"
    f=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/subtitles-state.mjs"),str(root)]))
    result=f["result"]
    first=result["modelKey"]
    second="a"*20
    def model(key):
        return dict(id=key,family="tinyasr",variant="EN-RU-UK",quant="Q4_0",name=key+".gguf",
                    file=str(root/(key+".gguf")),size=42735040,catalogId="tinyasr-en-ru-uk-q4_0")
    with sqlite3.connect(root/"guppy.db") as db:
        draft=json.loads(db.execute("SELECT value FROM config WHERE key='asrDraft'").fetchone()[0])
        draft["job"]=dict(id=f["silent"]["id"],state="ready",sourceId=result["sourceId"],modelKey=first,language="en",time=result["time"])
        db.execute("UPDATE config SET value=? WHERE key='asrDraft'",(json.dumps(draft),))
        # Imported history may contain no model metadata at all.
        legacy=f["legacy"]
        for key in ("modelKey","family","variant"):legacy.pop(key)
        db.execute("UPDATE media SET value=? WHERE kind='transcripts' AND id=?",(json.dumps(legacy),legacy["id"]))
    url="http://127.0.0.1:"+str(port())
    proc=subprocess.Popen(["node",str(server)],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
    try:
        for i in range(120):
            try:
                if json.load(urlopen(url+"/api/install"))["ready"]:break
            except OSError:pass
            time.sleep(.06)
        else:raise AssertionError("Server unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        ru=lang=="ru"
        ctx=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768})
        p=ctx.new_page()
        p.set_default_timeout(7000)
        errors,actions,starts=[],[],[]
        p.on("pageerror",lambda e:errors.append(str(e)))
        p.on("request",lambda r:starts.append(r.url) if r.url.endswith("/api/asr/start") else None)
        base=json.load(urlopen(url+"/api/status"))
        models=[dict(model(key),integrity="verified") for key in (first,second)]
        def state(active=first,phase="idle",**extra):
            return {**base,"items":models,"task":"asr","family":"tinyasr","active":active,
                    "phase":phase,"ready":phase=="ready",**extra}
        current=state()
        def action(route):
            payload=route.request.post_data_json
            actions.append(payload)
            if payload["action"]=="load":
                current.update(phase="loading",target=payload["id"],changing=True)
            elif payload["action"]=="unload":
                current.update(phase="idle",ready=False)
            route.fulfill(json={})
        p.route("**/api/model",action)
        p.route("**/api/status",lambda r:r.fulfill(json=current))
        def show(*args,**kwargs):
            current.clear()
            current.update(state(*args,**kwargs))
            p.evaluate("refreshModel()")
        p.goto(url)
        p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.phase==='idle'")
        if not p.locator("#asrDraft").count():click_route(p,"asr")
        text=p.locator("#asrText")
        hint=p.locator("#asrModelHint")
        load=p.locator("#asrLoad")
        run=p.locator("#asrRun")
        picker=p.locator("#asrDraft .taskModel")
        heading=p.locator(".asrResult h2")
        meta=p.locator(".asrResult > small").first
        different=p.locator("#asrDifferentModel")
        text.wait_for()
        p.wait_for_function("document.querySelector('#asrAudio')?.readyState>=1")
        assert p.evaluate("asrSnapshot.draft.job.state==='ready'")
        assert heading.inner_text()==("Сохранённая расшифровка" if ru else "Saved transcript")
        assert "TinyASR EN-RU-UK" in meta.inner_text() and not p.locator("#asrJob").inner_text()
        assert hint.inner_text()==("Модель не загружена в память" if ru else "Model not loaded")
        assert load.inner_text()==("Загрузить TinyASR" if ru else "Load TinyASR")
        assert run.is_disabled() and load.is_enabled() and not actions
        for width in [1366,390,320]:
            p.set_viewport_size({"width":width,"height":768 if width>1000 else 844})
            assert p.evaluate("""document.documentElement.scrollWidth<=innerWidth+1 &&
                [...document.querySelectorAll('.asrStudio,.asrSection')].every(e=>e.scrollWidth<=e.clientWidth+1)""")
            for el in [picker,hint,load,run,heading,meta,text]:
                rect=el.bounding_box()
                assert rect["x"]>=0 and rect["x"]+rect["width"]<=width+1,rect
            assert load.bounding_box()["height"]>=42
            print(lang,width,heading.inner_text(),meta.inner_text(),hint.inner_text(),load.inner_text(),flush=True)
        edit="local "+lang
        text.fill(edit)
        p.evaluate("""()=>{window.originalPlayer=document.querySelector('#asrAudio');originalPlayer.currentTime=1;
            window.originalInput=document.querySelector('#asrText')}""")
        load.press("Enter")
        p.wait_for_function("modelInfo.phase==='loading'")
        assert run.is_disabled() and load.is_hidden() and not hint.evaluate("e=>e.classList.contains('asrReady')")
        show(first,"ready")
        assert run.is_enabled() and load.is_hidden() and different.is_hidden()
        assert hint.inner_text()==("Модель в памяти · локально на CPU" if ru else "Model loaded · local CPU")
        # Switch installed copies while the previous active model still reports ready.
        picker.press("Enter")
        p.locator(f'#modelPicker [value="{second}"]').press("Enter")
        p.wait_for_function("modelInfo.changing")
        assert run.is_disabled() and picker.get_attribute("value")==second
        show(second,"ready")
        assert run.is_enabled() and "TinyASR EN-RU-UK" in meta.inner_text() and different.is_visible()
        assert p.evaluate("document.querySelector('.asrStudio').scrollWidth<=innerWidth")
        # Hold a real response until the newer unload status is accepted.
        p.evaluate("""()=>{const fetchNow=window.fetch;window.fetch=async(...args)=>{
          window.fetch=fetchNow;const res=await fetchNow(...args);
          await new Promise(resolve=>window.releaseOld=resolve);return res};
          window.oldStatus=refreshModel()}""")
        p.wait_for_function("!!window.releaseOld")
        picker.press("Enter")
        p.locator("#release").press("Enter")
        p.wait_for_function("modelInfo.phase==='idle'")
        assert p.evaluate("()=>{releaseOld();return oldStatus}") is False
        assert run.is_disabled() and load.is_visible() and load.get_attribute("value")==second
        assert p.evaluate("""originalPlayer===document.querySelector('#asrAudio') && originalPlayer.currentTime===1 &&
                            originalInput===document.querySelector('#asrText')""")
        p.set_viewport_size({"width":1366,"height":768})
        p.locator('nav [data-route="tts"]').wait_for()
        click_route(p,"tts")
        click_route(p,"asr")
        text.wait_for()
        assert load.is_visible() and text.input_value()==edit
        show(None,"select")
        assert hint.inner_text()==("Выберите модель распознавания." if ru else "Choose a transcription model.")
        assert load.is_hidden() and run.is_disabled() and text.is_editable() and different.is_hidden()
        assert "TinyASR EN-RU-UK" in meta.inner_text()
        show(second,items=models[1:])
        assert different.is_visible() and "TinyASR EN-RU-UK" in meta.inner_text()
        for s in [state(first,"ready",task="tts"),state(first,"ready",external=True),state(first,"error",error="Busy"),
                  state(items=[dict(models[0],integrity="invalid")]),state(first,"ready",changing=True)]:
            current=s
            p.evaluate("refreshModel()")
            assert run.is_disabled() and load.is_hidden() and text.input_value()==edit
        show(second)
        p.locator("#asrSave").click()
        p.wait_for_function("!asrEdits.size")
        assert json.load(urlopen(url+"/api/asr"))["result"]["editedText"]==edit
        p.locator("#asrRecent summary").click()
        p.locator(f'#asrRecent button[onclick*="{legacy["id"]}"]').click()
        p.wait_for_function("!asrBusy && asrSnapshot.result.id==="+json.dumps(legacy["id"]))
        assert "TinyASR" not in meta.inner_text() and load.is_visible()
        p.evaluate("asrApply({...asrSnapshot,result:null,draft:{...asrSnapshot.draft,resultId:null,job:null}})")
        assert not heading.count() and not p.locator("#asrJob").inner_text() and load.is_visible()
        # A ready job without a result must never present a completed transcript.
        p.evaluate("asrApply({...asrSnapshot,result:null,draft:{...asrSnapshot.draft,job:{state:'ready'}}})")
        assert not text.count() and not heading.count() and run.is_disabled()
        assert p.locator("#asrJob").inner_text()==("Расшифровка недоступна" if ru else "Transcript unavailable")
        assert not starts and not errors,(starts,errors)
        assert actions==[{"action":"load","id":first},{"action":"load","id":second},{"action":"unload"}],actions
        print("PASS",lang,"keyboard, load/change/unload, stale status, retained player/edit, navigation, save, unknown producer, missing result",flush=True)
        ctx.close()
        browser.close()
    finally:proc.terminate();proc.wait(timeout=10)
