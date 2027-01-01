"""Actual Guppy + Chromium, controlled owned native metadata fixture only.
No model weights or inference: a synthetic GGUF identity header tests manager state.
"""
import json,os,shutil,socket,struct,subprocess,tempfile,time
from pathlib import Path
from urllib.request import Request,urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,path,body=None):
    return json.load(urlopen(Request(url+path,data=json.dumps(body).encode() if body is not None else None,headers={"Content-Type":"application/json"}),timeout=10))
def wait(fn):
    for _ in range(250):
        try:
            if value:=fn():return value
        except OSError:pass
        time.sleep(.025)
    raise RuntimeError("Timed out waiting for fixture")
def shot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
def gguf(path):
    string=lambda v:struct.pack("<Q",len(v.encode()))+v.encode()
    field=lambda k,v:string(k)+struct.pack("<I",8)+string(v)
    path.write_bytes(b"GGUF"+struct.pack("<IQQ",3,1,2)+field("general.architecture","audiocpp")+field("audiocpp.model_spec.family","fish_drama3"))
with tempfile.TemporaryDirectory(prefix="guppy-diagnostics-ui-") as temp,sync_playwright() as pw:
    root=Path(temp);engine=root/"engine.mjs";trace=root/"trace.ndjson";control=root/"control.json";model=root/"PRIVATE_MODEL_FILE.gguf";control.write_text("{}");gguf(model)
    shutil.copyfile(repo/"app/test/fixtures/diagnostics-engine.mjs",engine);engine.chmod(0o700)
    preload=root/"no-network.mjs";preload.write_text(r'const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const u=typeof input==="string"?input:input.url;if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(u))throw Error("Non-loopback fixture request refused");return original(input,opts);};')
    port=freeport();native_port=freeport();url=f"http://127.0.0.1:{port}";native=f"http://127.0.0.1:{native_port}"
    app=subprocess.Popen(["node","--import",str(preload),str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root/"data"),"DRAMA_URL":"","DRAMA_BIN":str(engine),"GUPPY_ENGINE_PORT":str(native_port),"GUPPY_TEST_DIAG_CONTROL":str(control),"GUPPY_TEST_DIAG_TRACE":str(trace)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    external=None
    try:
        wait(lambda:req(url,"/api/install").get("ready"))
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ("ru","en"):
            ru=lang=="ru";ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":1366,"height":768})
            ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=url);page=ctx.new_page();page.set_default_timeout(12000)
            count=[];actions=[];errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
            def on_req(r):
                if r.url.endswith("/api/diagnostics"):count.append(r.url)
                if r.method=="POST" and r.url.endswith(("/api/model","/api/install","/api/render","/api/enqueue")):actions.append(r.url)
            page.on("request",on_req);page.goto(url);page.wait_for_selector("#turns textarea");assert page.locator("nav [data-page]").count()==6 and not count
            click_page(page,"settings");page.wait_for_selector(".prefNav");assert page.locator(".prefNav button").count()==7 and not count
            def open_diag():
                page.locator('.prefNav button[aria-controls="prefDiagnostics"]').click();page.wait_for_selector("#diagnosticContent .diagnosticCard")
            def snapshot():return page.evaluate("diagnosticsView.snapshot")
            open_diag();assert len(count)==1
            if ru:
                assert snapshot()["engine"]["kind"]=="stopped" and len(snapshot()["commands"])==1;page.locator('.prefNav button[aria-controls="prefUI"]').click()
                # Explicit test setup, not UI diagnostic actions.
                req(url,"/api/model",{"action":"settings","dir":str(root),"backend":"cpu","auto":False,"idle":0});req(url,"/api/model",{"action":"use","path":str(model)})
                wait(lambda:(s:=req(url,"/api/status"))["phase"]=="ready" and not s["changing"] and not s.get("target"));page.wait_for_function("modelInfo?.ready && !modelInfo?.changing");open_diag()
            current=snapshot();assert current["engine"]["base"]==native and current["selected"]["ready"] and current["selected"]["integrity"]=="unknown" and current["selected"]["nativeLoaded"]=="yes"
            assert len(current["commands"])==3 and current["selected"]["nativeRegistration"]=="registered"
            # Real rendered diagnostics, controlled exact selected family.
            # Both operations have native task s2s; projected JSON must stay
            # truthful while the visible task label distinguishes them.
            selected=page.evaluate("""snapshot=>{const value=structuredClone(snapshot);Object.assign(value.selected,{name:'Overtone',family:'overtone',variant:'Small',task:'s2s'});diagnosticRender(diagnosticsView,value);return value.selected;}""",current)
            task_name="Задача" if ru else "Task";task_label=page.locator("#diagnosticContent .diagnosticCard").nth(1).locator("dt").filter(has_text=task_name).locator("xpath=following-sibling::dd[1]")
            assert task_label.inner_text()==("Восстановление аудио" if ru else "Audio restoration") and selected["task"]=="s2s" and snapshot()["selected"]["family"]=="overtone"
            page.locator("#diagnosticCopy").click();page.wait_for_function("document.querySelector('.diagnosticNotice')?.textContent.length>0")
            assert json.loads(page.evaluate("navigator.clipboard.readText()"))["selected"]["task"]=="s2s"
            page.evaluate("""snapshot=>{const value=structuredClone(snapshot);Object.assign(value.selected,{name:'Voice Isolator v1',family:'voice_isolator',variant:'Realtime',task:'s2s'});diagnosticRender(diagnosticsView,value);}""",current)
            assert task_label.inner_text()==("Очистка голоса" if ru else "Voice isolation")
            page.evaluate("snapshot=>{diagnosticRender(diagnosticsView,snapshot);diagnosticsView.notice.textContent='';}",current)
            assert not any(token in page.locator("#prefDiagnostics").inner_text() for token in ["PRIVATE_MODEL_FILE","PRIVATE_PATH_DO_NOT_EXPOSE","SECRET_PROMPT","SECRET_TOKEN"])
            page.locator("#diagnosticCopy").click();page.wait_for_function("document.querySelector('.diagnosticNotice')?.textContent.length>0");assert json.loads(page.evaluate("navigator.clipboard.readText()"))==current
            page.locator(".diagnosticCommands summary").click();page.locator(".diagnosticCommand button").nth(1).click();page.wait_for_timeout(100);assert page.evaluate("navigator.clipboard.readText()") ==current["commands"][1]["command"]
            assert native+"/health" in current["commands"][1]["command"]
            for width in (1366,390,320):
                page.set_viewport_size({"width":width,"height":844});page.wait_for_timeout(80)
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),width
                assert page.locator("#prefDiagnostics").evaluate("e=>e.scrollWidth<=e.clientWidth+1"),width
                assert page.locator("#diagnosticRefresh").bounding_box()["height"]>=44
                page.locator("#diagnosticRefresh").scroll_into_view_if_needed();shot(page,f"ready-{lang}-{width}.png")
            n=len(count);page.evaluate("show('settings')");page.wait_for_selector("#diagnosticContent .diagnosticCard");page.wait_for_timeout(300);assert len(count)==n,"a settings repaint must not perform an extra probe"
            for mode,connection in (("unloaded","ok"),("wrong-path","mismatch"),("down","unavailable")):
                control.write_text(json.dumps({"mode":mode}));page.locator("#diagnosticRefresh").click();page.wait_for_function("diagnosticsView.snapshot && diagnosticsView.snapshot.engine.probe==="+json.dumps(connection)+" && !diagnosticsView.snapshot.selected.ready")
                assert snapshot()["selected"]["nativeLoaded"]==("no" if mode=="unloaded" else "yes" if mode=="wrong-path" else "unknown")
                if mode=="down":assert len(snapshot()["commands"])==1;shot(page,f"unavailable-{lang}-320.png")
            control.write_text("{}");page.locator("#diagnosticRefresh").click();page.wait_for_function("diagnosticsView.snapshot?.selected?.ready")
            # Delayed result cannot replace another section, even if a wrapper
            # ignores abort and delivers the earlier response.
            page.evaluate("""() => {const real=window.fetch;window.fetch=async (u,o)=>{const r=await real(u,o);if(typeof u==='string'&&u==='/api/diagnostics'&&window.holdDiagnostic){await new Promise(ok=>window.releaseDiagnostic=ok);}return r;};window.holdDiagnostic=true;}""")
            page.locator("#diagnosticRefresh").click();page.wait_for_function("!!window.releaseDiagnostic");page.locator('.prefNav button[aria-controls="prefData"]').click();page.wait_for_selector("#backup");page.evaluate("window.holdDiagnostic=false;window.releaseDiagnostic()");page.wait_for_timeout(300);assert page.locator("#prefDiagnostics").is_hidden();assert page.evaluate("diagnosticsView===null")
            n=len(count);page.wait_for_timeout(1000);assert len(count)==n;open_diag();assert len(count)==n+1;assert snapshot()["selected"]["ready"]
            assert not actions and not errors,(actions,errors);ctx.close();print(f"PASS {lang} desktop/390/320: actual managed/stopped/unloaded/mismatch/unavailable, clipboard, refresh-only, stale response, no actions",flush=True)
        # External UI deliberately uses synthetic credentials at a non-listening
        # loopback port. Ordinary legacy status may check it; diagnostics cannot.
        ep=freeport();external_url=f"http://127.0.0.1:{ep}";external=subprocess.Popen(["node","--import",str(preload),str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(ep),"STUDIO_DATA":str(root/"external"),"DRAMA_BIN":"","DRAMA_URL":f"http://private-user:private-hf-token@127.0.0.1:{freeport()}","DRAMA_MODEL":"SECRET_TOKEN"},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        wait(lambda:req(external_url,"/api/install").get("ready"))
        ctx=browser.new_context(locale="ru-RU",viewport={"width":320,"height":844});page=ctx.new_page();page.goto(external_url);page.wait_for_selector("#turns textarea");click_page(page,"settings");page.locator('.prefNav button[aria-controls="prefDiagnostics"]').click();page.wait_for_selector("#diagnosticContent .diagnosticCard")
        value=page.evaluate("diagnosticsView.snapshot");assert value["engine"]=={"kind":"external","probe":"external"} and value["selected"] is None and len(value["commands"])==1
        assert not any(x in (json.dumps(value)+page.locator("#prefDiagnostics").inner_text()) for x in ["private-user","private-hf-token","SECRET_TOKEN"]);shot(page,"external-ru-320.png");ctx.close();browser.close();print("PASS external actual GUI: no address/ID/credentials or native commands",flush=True)
    finally:
        if external is not None:external.terminate();external.wait(timeout=10)
        app.terminate();app.wait(timeout=10)
