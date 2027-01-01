"""Actual Library result intent cannot silently cancel a later file read.
Synthetic PCM16/metadata, local Guppy and SQLite. No native model inference."""
import base64, json, os, socket, subprocess, tempfile, time
from pathlib import Path
from urllib.request import Request, urlopen
from playwright.sync_api import sync_playwright
import sqlite3
from nav_ui import click_route,click_page
repo=Path(__file__).resolve().parents[2]
runtime=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',repo)).resolve()
shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def count(page,n):
    page.wait_for_function("document.querySelectorAll('#mediaFiles .mediaFile').length===%d"%n)
def screenshot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
with tempfile.TemporaryDirectory(prefix="guppy-library-ui-") as temp,sync_playwright() as pw:
    temp=Path(temp);root=temp/"state"
    fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/media-library-state.mjs"),str(root),"50"]))
    files,results=fixture["files"],fixture["results"]
    port=freeport();url=f"http://127.0.0.1:{port}"
    env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")}
    app=subprocess.Popen(["node",str(runtime/"app/server.mjs")],env=env)
    try:
        for i in range(250):
            try:
                if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("App unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";context=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},color_scheme="light" if ru else "dark",accept_downloads=True)
            page=context.new_page();page.set_default_timeout(12000);errors=[];model_actions=[];requests=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            def request(r):
                requests.append((r.method,r.url))
                if r.url.endswith("/api/model") and r.method=="POST":model_actions.append(r.post_data_json)
            page.on("request",request)
            page.goto(url);page.wait_for_selector("#turns textarea");draft="Мой TTS черновик" if ru else "My TTS draft";page.locator("#turns textarea").first.fill(draft);page.evaluate("storage.flush()")
            def row(name):
                f=files[name];return page.locator('[data-media-key="'+f["kind"]+"/"+f["id"]+'"]')
            def action(name,kind):return row(name).locator('[data-media-action="'+kind+'"]')
            def select(kind,n=None):
                page.locator("#mediaFilter").select_option(kind)
                if n is not None:count(page,n)
                else:page.wait_for_function("!mediaFetch")
            cases=[("vad","tool","vad","/api/tools","sourceId","toolFile"),("s2s","isolation","iso","/api/tools/isolation","sourceId","isolationFile"),("diar","diar","diar","/api/tools/diarization","sourceId","diarFile"),("spk","similarity","simA","/api/tools/similarity","sourceAId","similarityFileA")]
            for mode in ('newest','conflict'):
                for kind,prefix,name,endpoint,slot,input_id in cases:
                    def open_history():
                        click_page(page,"history")
                        if not page.locator("#mediaFiles").count():
                            page.wait_for_selector("#historyCards .card")
                            page.locator(".historyModes button").nth(1).click()
                        select("tools")
                        # A single real fixture intentionally accumulates
                        # the registered WAVs across all cases. Retrieve
                        # further inventory pages rather than lose the
                        # original, older row when it leaves page one.
                        for _ in range(10):
                            if action(name,"result").count():break
                            more=page.locator("#mediaMore")
                            if not more.is_visible():break
                            n=page.locator("#mediaFiles .mediaFile").count()
                            more.click();page.wait_for_function("document.querySelectorAll('#mediaFiles .mediaFile').length>"+str(n))
                        action(name,"result").wait_for()
                    # Warm real cached tool view, then hold the old History
                    # handoff status requests. Nothing is mocked except
                    # delivery timing of real local HTTP and FileReader.
                    click_route(page,kind);page.wait_for_function(f"{prefix}Snapshot?.draftToken && document.querySelector('#{input_id}') && !document.querySelector('#{input_id}').disabled")
                    open_history();held=[]
                    def hold_status(r):held.append(r)
                    page.route("**"+endpoint,hold_status)
                    page.evaluate("""()=>{const real=FileReader.prototype.readAsDataURL;window.keepOriginalReader=real;delete window.finishNewestRead;FileReader.prototype.readAsDataURL=function(file){const self=this;window.finishNewestRead=()=>real.call(self,file);};}""")
                    old_selects=sum(m=="POST" and u.endswith(endpoint+"/select") for m,u in requests)
                    old_uploads=sum(m=="POST" and u.endswith(endpoint+"/upload") for m,u in requests)
                    action(name,"result").click()
                    for _ in range(120):
                        if len(held)>=2:break
                        page.wait_for_timeout(25)
                    assert len(held)>=2 and page.evaluate("currentRoute()==="+json.dumps(kind))
                    field=page.locator("#"+input_id);assert field.is_enabled()
                    def input_count():
                        with sqlite3.connect(root/"guppy.db") as db:return db.execute("SELECT COUNT(*) FROM media WHERE kind='tool-inputs'").fetchone()[0]
                    before=input_count();new_name=f"Newest explicitly chosen {kind} {mode}.wav"
                    original=Path(files[name]["file"]).read_bytes()
                    field.set_input_files({"name":new_name,"mimeType":"audio/wav","buffer":original})
                    page.wait_for_function("typeof window.finishNewestRead==='function'")
                    revision=page.evaluate(prefix+"FileRevision")
                    held_token=page.evaluate(prefix+"Snapshot.draftToken")
                    if mode=='conflict':
                        # A distinct legitimate local HTTP client writes a
                        # different source while the two older GETs are held.
                        payload={"name":"Concurrent writer.wav","audio":base64.b64encode(original).decode(),"draftToken":held_token}
                        if kind=="spk":payload["slot"]="a"
                        with urlopen(Request(url+endpoint+"/upload",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"}),timeout=10) as response:
                            assert response.status==200;other=json.load(response)
                        other_id=other["draft"][slot];assert other["draftToken"]!=held_token
                    # Require the actual accepted status before releasing
                    # FileReader. An ignored diagnostic tag proves delivery
                    # of the freshest real HTTP reply without touching its draft.
                    for index,route in enumerate(held):
                        real=route.fetch();assert real.status==200
                        data=real.json();data["qaStatusReceipt"]=index
                        route.fulfill(json=data)
                    page.wait_for_function(f"{prefix}Snapshot?.qaStatusReceipt==={len(held)-1}")
                    assert page.evaluate(prefix+"FileRevision")==revision
                    assert sum(m=="POST" and u.endswith(endpoint+"/select") for m,u in requests)==old_selects
                    page.unroute("**"+endpoint,hold_status)
                    page.evaluate("()=>{finishNewestRead();FileReader.prototype.readAsDataURL=window.keepOriginalReader;}")
                    source="sourceA" if kind=="spk" else "source"
                    if mode=="conflict":
                        notice=page.locator("#"+prefix+"Notice");notice.wait_for(state="visible")
                        assert ("Выбор записи изменился" if ru else "Recording selection changed") in notice.inner_text()
                        assert sum(m=="POST" and u.endswith(endpoint+"/upload") for m,u in requests)==old_uploads
                        assert input_count()==before+1 and page.evaluate(prefix+"Snapshot.draft."+slot)==other_id
                        # User explicitly retries against the actual refreshed
                        # state; no hidden retry or silently discarded input.
                        page.locator("#"+input_id).set_input_files({"name":new_name,"mimeType":"audio/wav","buffer":original})
                    page.wait_for_function(f"{prefix}Snapshot?.{source}?.name==="+json.dumps(new_name))
                    assert sum(m=="POST" and u.endswith(endpoint+"/upload") for m,u in requests)==old_uploads+1
                    assert sum(m=="POST" and u.endswith(endpoint+"/select") for m,u in requests)==old_selects
                    assert not page.locator("#"+prefix+"Notice").is_visible()
                    assert input_count()==before+(2 if mode=="conflict" else 1)
                    config={"vad":"toolDraft:vad","s2s":"toolDraft:isolation","diar":"toolDraft:diar","spk":"toolDraft:similarity"}[kind]
                    with sqlite3.connect(root/"guppy.db") as db:
                        saved=json.loads(db.execute("SELECT value FROM config WHERE key=?",(config,)).fetchone()[0])
                    new_id=saved[slot];assert new_id!=files[name]["id"]
                    assert (root/"tool-inputs"/(new_id+".wav")).read_bytes()==original
                    # Ordinary newest History action is still supported and
                    # does not delete the WAV that was just registered.
                    open_history();action(name,"result").click()
                    page.wait_for_function(f"{prefix}Snapshot?.result?.id==="+json.dumps(results[kind]))
                    assert sum(m=="POST" and u.endswith(endpoint+"/select") for m,u in requests)==old_selects+1
                    assert (root/"tool-inputs"/(new_id+".wav")).read_bytes()==original
                    assert not errors and not model_actions,(errors,model_actions)
                    print(f"PASS {lang} {kind} {mode}: no stale Library select, explicit newer WAV retained and registered; changed token visibly refused, one explicit retry when needed; ordinary History result selection still works",flush=True)
            context.close()
        browser.close()
    finally:app.terminate();app.wait(timeout=10)
