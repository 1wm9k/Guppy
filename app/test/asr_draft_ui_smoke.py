"""Actual local Guppy + SQLite + Chromium. No microphone, weights or native inference."""
import hashlib, json, os, socket, sqlite3, subprocess, tempfile, time
from pathlib import Path
from urllib.request import Request, urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route

repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def api(path,payload=None):
    return json.load(urlopen(Request(url+path,data=None if payload is None else json.dumps(payload).encode(),
        headers={"Content-Type":"application/json"}),timeout=10))
def js(value):return json.dumps(value,ensure_ascii=False)
def wait(p,code):p.wait_for_function(code,timeout=12000)
def txt(p):return p.locator("#asrText")
def fill(p,value):txt(p).fill(value)
def status(p,key):wait(p,"document.querySelector('#asrEditStatus').textContent.includes("+js(key)+")")
def save(p):p.locator("#asrSave").click()
def enter(p):
    p.goto(url);wait(p,"typeof navigateRoute==='function' && !!document.querySelector('[data-route=asr]')")
    if not p.locator("#asrText").count():
        click_route(p,"asr")
    p.locator("#asrText").wait_for()
def persisted(id):
    with sqlite3.connect(root/"guppy.db") as db:
        data=json.loads(db.execute("SELECT value FROM media WHERE kind='transcripts' AND id=?",(id,)).fetchone()[0]);return data.get("editedText",data["text"])
def execute(sql):
    with sqlite3.connect(root/"guppy.db") as db:db.executescript(sql)
def hold(p,mode):
    p.evaluate("""(mode)=>{const actual=window.fetch;window.fetch=async(...args)=>{
      if(String(args[0])!=='/api/asr/edit')return actual(...args);window.fetch=actual;
      const response=await actual(...args);await new Promise(r=>window.releaseEdit=r);delete window.releaseEdit;
      if(mode==='drop')throw Error('test response lost');return response;};}""",mode)
def reload_stay(p):
    events=[]
    def stay(d):
        events.append(d.type);d.dismiss()
    p.once("dialog",stay);p.evaluate("setTimeout(()=>location.reload(),25)");wait(p,"document.readyState==='complete'")
    for _ in range(50):
        if events:break
        p.wait_for_timeout(20)
    assert events==["beforeunload"],events
def clean_reload(p):
    events=[]
    def record(d):events.append(d.type);d.dismiss()
    p.on("dialog",record);p.reload();p.remove_listener("dialog",record);assert not events,events
    p.locator("#asrText").wait_for()
def select(p,id):
    if not p.locator("#asrRecent").evaluate("e=>e.open"):p.locator("#asrRecent summary").click()
    p.locator(f'#asrRecent button[onclick*="{id}"]').click()
    wait(p,"asrSnapshot.result?.id==="+js(id))
def win(p,value):
    fill(p,value);save(p);wait(p,"!document.querySelector('#asrConflict').hidden || (document.querySelector('#asrSave').disabled&&!asrEdits.size)")
    assert persisted(rid)==value

with tempfile.TemporaryDirectory(prefix="guppy-asr-draft-ui-") as tmp,sync_playwright() as pw:
    tmp=Path(tmp);root=tmp/"data";fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/subtitles-state.mjs"),str(root)]))
    rid=fixture["result"]["id"];clean=fixture["cleaned"]["id"];physical=lambda:{str(f.relative_to(root)):hashlib.sha256(f.read_bytes()).hexdigest() for f in root.glob("*/*.wav")}
    original=physical();url="http://127.0.0.1:"+str(port())
    proc=subprocess.Popen(["node",str(server)],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(tmp/"no-engine")},stdout=subprocess.DEVNULL)
    try:
        for i in range(120):
            try:
                if api("/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.06)
        else:raise AssertionError("Server unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";initial="Исходный" if ru else "Original"
            api("/api/asr/select",{"id":rid});api("/api/asr/edit",{"id":rid,"text":initial})
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768},accept_downloads=True)
            errors=[];implicit=[]
            ctx.on("request",lambda r:implicit.append(r.url) if r.method=="POST" and (r.url.endswith("/api/asr/start") or r.url.endswith("/api/model")) else None)
            a,b,c=[ctx.new_page() for i in range(3)]
            for p in (a,b,c):
                p.on("pageerror",lambda e:errors.append(str(e)));enter(p);assert txt(p).input_value()==initial
            # A is editing, B writes. Never overwrite B or replace A's field.
            fill(a,"first local");fill(b,"ack from B");save(b)
            wait(b,"!asrEdits.size");assert persisted(rid)=="ack from B"
            save(a);a.locator("#asrConflict").wait_for()
            assert txt(a).input_value()=="first local" and a.locator("#asrOtherText").text_content()=="ack from B"
            reload_stay(a);assert txt(a).input_value()=="first local"
            for width in [1366,390,320]:
                a.set_viewport_size({"width":width,"height":768 if width>1000 else 844});a.locator("#asrConflict").scroll_into_view_if_needed()
                assert a.evaluate("document.documentElement.scrollWidth <= innerWidth+1 && document.querySelector('.asrStudio').scrollWidth <= document.querySelector('.asrStudio').clientWidth+1")
                for btn in a.locator("#asrConflict button").all():
                    g=btn.bounding_box();assert g["x"]>=0 and g["x"]+g["width"]<=width+1 and g["height"]>=42,g
                if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
                    dst=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);dst.mkdir(exist_ok=True,parents=True);a.screenshot(path=str(dst/f"asr-draft-{lang}-{width}.png"))
            # C sees B and saves a third version before A confirms.
            clean_reload(c);win(c,"third from C")
            a.locator("#asrConflict button").last.click();wait(a,"document.querySelector('#asrOtherText').textContent==='third from C'")
            assert persisted(rid)=="third from C" and txt(a).input_value()=="first local"
            execute("CREATE TRIGGER reject_resolution BEFORE INSERT ON media WHEN NEW.kind='transcripts' BEGIN SELECT RAISE(IGNORE); END;")
            a.locator("#asrConflict button").last.click();status(a,"не подтверждено" if ru else "not confirmed")
            assert txt(a).input_value()=="first local" and persisted(rid)=="third from C"
            execute("DROP TRIGGER reject_resolution")
            a.locator("#asrConflict button").last.click();wait(a,"!asrEdits.size");assert persisted(rid)=="first local"
            # Taking saved version is also CAS: if B changes again after
            # discovery we show the newer text, never an obsolete version.
            fill(a,"may discard");clean_reload(b);win(b,"saved for A");save(a);a.locator("#asrConflict").wait_for()
            clean_reload(c);win(c,"newest saved");a.locator("#asrConflict button").first.click()
            wait(a,"document.querySelector('#asrOtherText').textContent==='newest saved'")
            assert txt(a).input_value()=="may discard"
            a.locator("#asrConflict button").first.click();wait(a,"!asrEdits.size");assert txt(a).input_value()=="newest saved"
            # Even an edit back to the OLD base is not clean if a passive
            # refresh has already observed an externally committed version.
            fill(a,"local draft");win(c,"new remote");a.evaluate("refreshAsr()")
            a.locator("#asrConflict").wait_for();fill(a,"newest saved");reload_stay(a)
            a.locator("#asrConflict button").first.click();wait(a,"!asrEdits.size");assert txt(a).input_value()=="new remote"
            # Held real response, new edit remains dirty and survives repaint.
            fill(a,"submitted");hold(a,"hold");save(a);wait(a,"!!window.releaseEdit")
            fill(a,"typed after submission");txt(a).evaluate("e=>e.setSelectionRange(2,8)")
            a.evaluate("paintAsr()");assert txt(a).evaluate("e=>document.activeElement===e&&e.selectionStart===2&&e.selectionEnd===8")
            a.evaluate("releaseEdit()");status(a,"несохранённые" if ru else "Unsaved")
            assert txt(a).input_value()=="typed after submission" and persisted(rid)=="submitted"
            # Internal nonlossy navigation and result switch do not prompt.
            events=[]
            def nav_dialog(d):events.append(d.type);d.dismiss()
            a.on("dialog",nav_dialog);select(a,clean);fill(a,"edit on cleaned")
            select(a,rid);click_route(a,"tts");a.locator("#turns textarea").first.wait_for()
            click_route(a,"asr");txt(a).wait_for()
            assert txt(a).input_value()=="typed after submission" and not events
            a.remove_listener("dialog",nav_dialog)
            # Upload is another non-lossy UI path: dirty items remain
            # reachable even when the real server's 40-row history rolls off.
            a.locator("#asrFile").set_input_files({"name":"technical.wav","mimeType":"audio/wav","buffer":(root/"asr-inputs"/(fixture["ordinary"]["id"]+".wav")).read_bytes()})
            wait(a,"asrSnapshot.source?.name==='technical.wav' && !asrSnapshot.result")
            with sqlite3.connect(root/"guppy.db") as db:
                import uuid
                row=db.execute("SELECT value FROM media WHERE kind='transcripts' AND id=?",(rid,)).fetchone()
                generated_ids=[]
                for n in range(41):
                    r=json.loads(row[0]);r.update(id=str(uuid.uuid4()),time=int(time.time()*1000)+n)
                    generated_ids.append(r["id"])
                    db.execute("INSERT INTO media(kind,id,created,value) VALUES ('transcripts',?,?,?)",(r["id"],r["time"],json.dumps(r)))
            a.evaluate("refreshAsr()");wait(a,"!asrSnapshot.recent.some(r=>r.id==="+js(rid)+")")
            select(a,rid);assert txt(a).input_value()=="typed after submission"
            # Actual SQLite refusal; dirty native reload confirms, no hide/write.
            execute("CREATE TRIGGER reject_edits BEFORE INSERT ON media WHEN NEW.kind='transcripts' BEGIN SELECT RAISE(IGNORE); END;")
            save(a);status(a,"не подтверждено" if ru else "not confirmed");assert persisted(rid)=="submitted"
            reload_stay(a);assert txt(a).input_value()=="typed after submission"
            execute("DROP TRIGGER reject_edits")
            # Failed transport after SQLite ACK: idempotent retry, including empty.
            fill(a,"");hold(a,"drop");save(a);wait(a,"!!window.releaseEdit");assert persisted(rid)==""
            a.evaluate("releaseEdit()");status(a,"не подтверждено" if ru else "not confirmed");reload_stay(a)
            save(a);status(a,"Правки сохранены" if ru else "Edits saved");assert txt(a).input_value()==""
            # Fresh edit following ACK takes the NEW base (no spurious conflict).
            fill(a,"after confirmed empty");save(a);status(a,"Правки сохранены" if ru else "Edits saved")
            assert persisted(rid)=="after confirmed empty"
            select(a,clean);assert txt(a).input_value()=="edit on cleaned";fill(a,persisted(clean));wait(a,"!asrEdits.size")
            clean_reload(a);assert txt(a).input_value()==persisted(clean)
            # Page.close via DevTools sends an actual beforeunload. Stay keeps it.
            fill(a,"close protection");events=[];a.once("dialog",lambda d:(events.append(d.type),d.dismiss()))
            a.close(run_before_unload=True)
            for i in range(60):
                if events:break
                a.wait_for_timeout(20)
            assert events==["beforeunload"] and not a.is_closed() and txt(a).input_value()=="close protection",events
            fill(a,persisted(clean));wait(a,"!asrEdits.size")
            assert not errors and not implicit,(errors,implicit)
            assert all(physical().get(p)==digest for p,digest in original.items())
            # No pre-existing media was replaced, and every extra file is the
            # one ordinary WAV that was uploaded explicitly this run.
            assert len(physical())-len(original)==(1 if ru else 2)
            with sqlite3.connect(root/"guppy.db") as db:db.executemany("DELETE FROM media WHERE kind='transcripts' AND id=?",[(id,) for id in generated_ids])
            ctx.close();print("PASS",lang,"three actual tabs, fresh-CAS resolution, refused SQLite, lost/held ACK, second save, empty/revert, reload/close, two-result retention, 1366/390/320",flush=True)
        browser.close()
    finally:proc.terminate();proc.wait(timeout=10)
