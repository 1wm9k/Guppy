"""Actual Guppy local HTTP/SQLite and Chromium model-folder discovery.
Technical GGUF headers/tensor table only; never load or download any model."""
import hashlib,json,os,socket,sqlite3,struct,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen,Request
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];runtime=Path(os.environ.get("GUPPY_TEST_RELEASE_ROOT",repo));shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def s(value):
    b=value.encode();return struct.pack("<Q",len(b))+b
def gguf(family="fish_drama3",name=None,metadata_only=False):
    keys={"general.architecture":"audiocpp","audiocpp.model_spec.family":family}
    if name:keys["general.name"]=name
    head=struct.pack("<4sIQQ",b"GGUF",3,1,len(keys))+b"".join(s(k)+struct.pack("<I",8)+s(v) for k,v in keys.items())
    if metadata_only:return head
    table=s("fixture.tensor")+struct.pack("<IQIQ",1,4,0,0)
    prefix=head+table;return prefix+b"\0"*((-len(prefix))%32)+b"\x01"*16
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def req(url,route,body=None):
    q=Request(url+route,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json"})
    try:
        with urlopen(q,timeout=10) as r:return r.status,json.load(r)
    except HTTPError as e:return e.code,json.load(e)
def get(url,route):
    status,value=req(url,route);assert status==200,(route,status,value);return value
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
def write_file(p,bytes_,size=None):
    p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(bytes_)
    if size is not None:
        with p.open("r+b") as f:f.truncate(size)
with tempfile.TemporaryDirectory(prefix="guppy-model-scan-ui-") as raw,sync_playwright() as pw:
    temp=Path(raw);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in ("ru","en"):
        data=temp/lang;data.mkdir();root=temp/(lang+" Model folder");root.mkdir();initial=temp/(lang+" Initial folder");initial.mkdir();second=temp/(lang+" Second folder");second.mkdir()
        a=root/"Own voice Q3.gguf";b=root/"Bundles"/"Nested"/"Own Q4.gguf";broken=root/"broken.gguf";fake1=root/"metadata-only.gguf";fake2=root/"Bundles"/"legacy header.gguf";unsupported=root/"unsupported.gguf";pinned=root/"Native"/"PulseVAD-GGUF"/"pulsevad-81k-f32.gguf"
        for p,value in ((a,gguf()),(b,gguf()),(broken,b"Not GGUF"),(fake1,gguf(metadata_only=True)),(fake2,gguf(metadata_only=True)),(unsupported,gguf("unsupported_family"))):write_file(p,value)
        write_file(pinned,gguf("pulsevad","81k"),394240)
        outside=temp/(lang+" Outside")/"outside.gguf";write_file(outside,gguf())
        symlink=False
        try:(root/"redirect").symlink_to(outside.parent,target_is_directory=True);symlink=True
        except OSError:pass
        denied=root/"Cannot read";denied.mkdir();unreadable=denied/"Secret.gguf";write_file(unreadable,gguf())
        second_model=second/"Nested"/"Second folder model.gguf";write_file(second_model,gguf());originals={p:digest(p) for p in (a,b,broken,fake1,fake2,unsupported,pinned,outside,unreadable,second_model)};denied.chmod(0)
        offline=data/'offline.mjs';offline.write_text("const f=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0.1:\\d+\\//.test(a))return f(u,o);throw Error('disabled network in discovery UI fixture');};")
        with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
        url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(data),"DRAMA_URL":"","DRAMA_BIN":subprocess.check_output(["which","node"],text=True).strip()}
        app=None
        def launch():
            global app
            app=subprocess.Popen(["node","--import",str(offline),str(runtime/"app/server.mjs")],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            for i in range(250):
                try:
                    if get(url,"/api/install")["ready"] and not get(url,"/api/status")["changing"]:return
                except OSError:pass
                time.sleep(.04)
            raise RuntimeError("Guppy unavailable")
        def stop():
            if app and app.poll() is None:app.terminate();app.communicate(timeout=10)
        try:
            launch();base_settings={"action":"settings","dir":str(initial),"auto":False,"idle":15,"backend":"vulkan"};assert req(url,"/api/model",base_settings)[0]==200
            context=browser.new_context(locale="ru-RU" if lang=="ru" else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if lang=="ru" else "dark")
            p=context.new_page();p.set_default_timeout(12000);errors=[];actions=[];held=[];control={"browse":"normal","scan":True}
            p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:actions.append(r.post_data_json) if r.method=="POST" and r.url.endswith("/api/model") else None)
            def intercept(route):
                if route.request.method!="POST":return route.continue_()
                action=route.request.post_data_json.get("action")
                if action=="browse":
                    if control["browse"]=="hold":held.append(route);return
                    if control["browse"]=="cancel":return route.fulfill(json={})
                    return route.fulfill(json={"path":str(root)}) # controlled desktop chooser return only
                if action=="scan" and control["scan"]:control["scan"]=False;held.append(route);return
                route.continue_()
            p.route("**/api/model",intercept)
            def wait_held():
                for _ in range(160):
                    if held:return held.pop(0)
                    p.wait_for_timeout(25)
                raise AssertionError("Expected held model request")
            def settled():p.wait_for_function("!startupPreferenceIntent&&!modelCommandIntent&&!modelScanBusy&&!dlg.open")
            p.goto(url);p.wait_for_selector("#turns textarea");p.locator('nav [data-page="models"]').click();p.locator("#catalogTab").click();p.locator("#mmChooseFolder").wait_for()
            assert get(url,"/api/status")["items"]==[] and p.locator("#mmScan").is_visible()
            # User's actual Catalog entry. Folder-only dialog has no engine
            # settings; native Browse is controlled at the OS-return boundary.
            p.locator("#modelTaskFilter").select_option("asr");p.locator("#mmChooseFolder").click();assert not p.locator("#mmBackend,#mmIdle,#mmAuto").count();p.locator("#mmBrowseDir").click()
            route=wait_held();assert route.request.post_data_json=={"action":"scan","expectedDir":str(root)}
            p.wait_for_function("modelCommandIntent?.action==='scan'&&startupPreferenceIntent?.scanDir===modelInfo.dir")
            assert p.locator("#saveModels").is_disabled() and p.locator("#mmChooseFolder").is_disabled() and p.locator("#mmScan").is_disabled()
            assert get(url,"/api/status")["dir"]==str(root) and get(url,"/api/status")["items"]==[]
            count=len(actions);assert p.evaluate("api('model',{action:'load',id:'0123456789abcdef0123'}).then(()=>false,()=>true)");assert p.evaluate("beginModelPreference({auto:true})===null");assert len(actions)==count
            route.continue_();settled();p.wait_for_selector("#modelScanReport")
            state=get(url,"/api/status");assert state["dir"]==str(root) and len(state["items"])==3 and not state.get("active") and not state["ready"]
            assert all(i["owned"] is False and i["discovered"] is True for i in state["items"])
            assert actions==[{"action":"browse","folder":True},{"action":"settings","dir":str(root)},{"action":"scan","expectedDir":str(root)}],actions
            assert {k:state[k] for k in ("auto","idle","backend")}=={"auto":False,"idle":15,"backend":"vulkan"}
            assert p.locator("#installedTab").get_attribute("aria-pressed")=="true" and p.locator("#modelTaskFilter").input_value()==""
            if not p.locator("#modelScanReport").evaluate("e=>e.open"):p.locator("#modelScanReport summary").click()
            report=p.locator("#modelScanReport").inner_text()
            for word in ("Own voice Q3.gguf","Bundles","Own Q4.gguf","pulsevad-81k-f32.gguf","broken.gguf","metadata-only.gguf","legacy header.gguf","unsupported.gguf","Cannot read"):
                assert word in report,(word,report)
            if symlink:assert "redirect" in report
            assert ("SHA-256 ещё не проверена" if lang=="ru" else "SHA-256 pending") in p.locator("#modelList").inner_text()
            screenshot(p,f"{lang}-scan.png")
            for width in (390,320):
                p.set_viewport_size({"width":width,"height":844});assert p.locator("#modelScan").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert p.locator(".modelScanRows").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert p.locator("#mmScan").is_visible();screenshot(p,f"{lang}-scan-{width}.png")
            p.set_viewport_size({"width":1366,"height":768});p.wait_for_function("lastNavMode===navMode()")
            # Found catalog copy is not labeled verified/installed-ready. The
            # same direct folder/rescan bar remains visible in Catalog.
            p.locator("#catalogTab").click();p.locator("#modelTaskFilter").select_option("vad");card=p.locator("#catalogResults .mmItem[data-family=pulsevad]");card.wait_for();assert ("Найдена" if lang=="ru" else "Found") in card.inner_text();assert p.locator("#mmChooseFolder").is_visible();screenshot(p,f"{lang}-catalog-found.png")
            control["scan"]=True;p.locator("#mmScan").click();route=wait_held();p.wait_for_function("modelCommandIntent?.action==='scan'&&!startupPreferenceIntent")
            p.locator("#installedTab").click();assert p.locator("#modelList .mmItem button.outline").first.is_disabled() and p.locator("#mmChooseFolder").is_disabled() and p.locator("#mmSettings").is_disabled();count=len(actions)
            assert p.evaluate("api('model',{action:'load',id:modelInfo.items[0].id}).then(()=>false,()=>true)");assert p.evaluate("beginModelPreference({auto:true})===null") and len(actions)==count
            route.continue_();settled();p.wait_for_function("modelScanResult.report?.added===0");assert len(get(url,"/api/status")["items"])==3;p.locator("#modelTaskFilter").select_option("")
            # Scoped persisted scan failure. Existing inventory and files exact;
            # retry registers only the newly added valid GGUF.
            newest=root/"Late nested"/"Fresh.gguf";write_file(newest,gguf());originals[newest]=digest(newest)
            before=get(url,"/api/status")["items"]
            with sqlite3.connect(data/"guppy.db") as db:
                db.execute("CREATE TRIGGER refused_scan BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END")
            p.locator("#mmScan").click();p.wait_for_function("!modelScanBusy&&modelScanResult.error")
            assert get(url,"/api/status")["items"]==before
            with sqlite3.connect(data/"guppy.db") as db:db.execute("DROP TRIGGER refused_scan")
            p.locator("#mmScan").click();p.wait_for_function("!modelScanBusy&&modelScanResult.report?.added===1")
            committed=get(url,"/api/status")["items"];assert len(committed)==4
            # A late native Browse response cannot replace a newer manual
            # path or submit it. Manual Save chooses the second folder and
            # keeps previously imported registrations exactly intact.
            p.locator("#catalogTab").click();p.locator("#mmChooseFolder").click();control["browse"]="hold";p.locator("#mmBrowseDir").click();browse=wait_held();assert browse.request.post_data_json=={"action":"browse","folder":True};p.locator("#mmDir").fill(str(second));count=len(actions);browse.fulfill(json={"path":str(root)});p.wait_for_timeout(100);assert p.locator("#mmDir").input_value()==str(second) and len(actions)==count
            p.locator("#saveModels").click();settled();p.wait_for_function("modelScanResult.report?.added===1");changed=get(url,"/api/status");assert changed["dir"]==str(second) and changed["items"][:4]==committed and len(changed["items"])==5 and {k:changed[k] for k in ("auto","idle","backend")}=={"auto":False,"idle":15,"backend":"vulkan"};committed=changed["items"]
            # Cancelling native selection or supplying an unavailable path
            # performs no scan and cannot discard the accepted folder.
            p.locator("#mmChooseFolder").click();control["browse"]="cancel";count=len(actions);p.locator("#mmBrowseDir").click();p.wait_for_timeout(100);assert len(actions)==count+1 and actions[-1]=={"action":"browse","folder":True};assert p.locator("#mmDir").input_value()==str(second);p.locator("#mmDir").fill(str(temp/"missing folder"));p.locator("#saveModels").click();p.wait_for_function("!startupPreferenceIntent&&document.querySelector('#modelError').textContent.length>0");assert get(url,"/api/status")["dir"]==str(second) and get(url,"/api/status")["items"]==committed;assert actions[-1]["action"]=="settings";p.keyboard.press("Escape");p.wait_for_function("!dlg.open")
            assert all(row["action"] in ("browse","settings","scan") for row in actions),actions
            assert not (data/"audio.log").exists() and not errors,errors
            stop();launch();p.reload();p.wait_for_selector("#modelList .mmItem")
            assert get(url,"/api/status")["items"]==committed and get(url,"/api/status")["dir"]==str(second)
            denied.chmod(0o700)
            assert {f:digest(f) for f in originals}==originals
            assert not (data/"audio.log").exists()
            print("PASS",lang,"actual Catalog folder-only selection → automatic scan, controlled native Browse return/cancel and manual path, exact preserved backend/auto/idle, held compound/direct owner locks, nested structural GGUF, skipped reasons, Found checksum pending, Rescan idempotent, SQLite refusal/retry, stale Browse, folder switch preserves prior models, exact restart and source bytes, no Model Load/download/warm, 1366/390/320",flush=True)
            context.close()
        finally:
            denied.chmod(0o700);stop()
    browser.close()
