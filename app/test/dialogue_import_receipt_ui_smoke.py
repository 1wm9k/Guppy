"""Actual browser/HTTP/SQLite guarded-import receipt fault injection. Own technical PCM fixture."""
import json, os, socket, sqlite3, subprocess, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
calls=[]
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):calls.append(self.path);self.send_response(500);self.end_headers()
backend=ThreadingHTTPServer(("127.0.0.1",0),Fixture);threading.Thread(target=backend.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="guppy-review-import-refused-") as temp, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for named,refusal in [(False,"insert"),(True,"insert"),(False,"update"),(False,"position"),(True,"workspace")]:
            state=Path(temp)/f"{named}-{refusal}"
            ids=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-paste-state.mjs"),str(state)]))
            with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
            url=f"http://127.0.0.1:{port}"
            app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(250):
                    try:
                        if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError("Guppy unavailable")
                ctx=browser.new_context(locale="en-US",viewport={"width":1366,"height":768});ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=url)
                a=ctx.new_page();responses=[]
                a.on("response",lambda r:responses.append((r.status,r.request.post_data_json)) if r.request.method=="POST" and r.url.endswith("/api/state") else None)
                a.goto(url);a.wait_for_selector("#turns textarea");a.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===5")
                a.evaluate("storage.flush()")
                def snapshot():
                    with sqlite3.connect(state/"guppy.db") as db:
                        p=db.execute("SELECT rev,value FROM workspaces WHERE id=?",(ids["workspace"],)).fetchone()
                        l=db.execute("SELECT id,pos,value FROM lines WHERE workspace=? ORDER BY pos",(ids["workspace"],)).fetchall()
                        m=db.execute("SELECT kind,id,value FROM media ORDER BY kind,id").fetchall()
                        return p,l,m
                old=snapshot();local=a.evaluate("structuredClone(lines)")
                payload="{Alice} First\n-\n{Bob} Second" if named else "First\n-\nSecond"
                with sqlite3.connect(state/"guppy.db") as db:
                    trigger={
                        "insert":"CREATE TRIGGER refused BEFORE INSERT ON lines WHEN NOT EXISTS (SELECT 1 FROM lines WHERE workspace=NEW.workspace AND id=NEW.id) BEGIN SELECT RAISE(IGNORE); END",
                        "update":"CREATE TRIGGER refused BEFORE UPDATE ON lines WHEN NEW.id=OLD.id AND json_extract(NEW.value,'$.text')='First' BEGIN SELECT RAISE(IGNORE); END",
                        "position":"CREATE TRIGGER refused BEFORE UPDATE ON lines WHEN NEW.pos<>OLD.pos BEGIN SELECT RAISE(IGNORE); END",
                        "workspace":"CREATE TRIGGER refused BEFORE UPDATE ON workspaces BEGIN SELECT RAISE(IGNORE); END",
                    }[refusal]
                    db.execute(trigger)
                source=Path(temp)/f"{named}-{refusal}.txt";source.write_bytes(payload.encode())
                def confirm():
                    a.locator("#turns textarea").first.focus()
                    if named:
                        a.evaluate("x=>navigator.clipboard.writeText(x)",payload);a.keyboard.press("Control+V")
                    else:
                        with a.expect_file_chooser() as fc:a.locator("#importDialogue").click()
                        fc.value.set_files(str(source))
                    a.wait_for_selector("#dialoguePastePreview");assert a.locator("#pasteApply").is_enabled()
                    a.locator("#pasteApply").click()
                confirm()
                a.wait_for_function("!document.querySelector('dialog').open || document.querySelector('dialog').textContent.includes('Could not confirm the save')")
                new=snapshot();live=a.evaluate("structuredClone(lines)")
                # An exact previous take and source voice owners were not altered.
                assert old[2]==new[2] and not calls
                print(json.dumps({"named":named,"refusal":refusal,"http":[status for status,_ in responses],"originalCount":len(old[1]),"dbCount":len(new[1]),"liveCount":len(live),"oldRevision":old[0][0],"newRevision":new[0][0],"dbTexts":[json.loads(r[2])["text"] for r in new[1]],"liveTexts":[r["text"] for r in live],"dialogOpen":a.locator("dialog").evaluate("e=>e.open"),"dbUnchanged":new==old},ensure_ascii=False),flush=True)
                assert new==old and live==local and responses[-1][0]==500, "refused import did not roll back"
                assert responses[-1][1].get("dialogueImport") is True
                assert ("voiceLibraryRevision" in responses[-1][1])==named
                assert a.locator("dialog").evaluate("e=>e.open") and "Could not confirm the save" in a.locator("dialog").inner_text()
                assert source.read_bytes()==payload.encode()
                if named:assert a.evaluate("navigator.clipboard.readText()")==payload
                # A definite failure leaves the prior workspace intact. The
                # existing unknown-save UI safely requires reload. Once the
                # refused-write fixture is removed, an explicit retry saves
                # exactly one import, preserving all old media/other rows.
                with sqlite3.connect(state/"guppy.db") as db:db.execute("DROP TRIGGER refused")
                a.on("dialog",lambda d:d.accept());a.reload();a.wait_for_selector("#turns textarea");a.wait_for_function("modelInfo?.external && modelInfo.ready")
                assert snapshot()==old and a.evaluate("structuredClone(lines)")==local
                confirm();a.wait_for_function("!document.querySelector('dialog').open")
                after=snapshot();live=a.evaluate("structuredClone(lines)")
                assert after[0][0]==old[0][0]+1 and len(after[1])==len(old[1])+1 and after[2]==old[2]
                assert live==[json.loads(r[2]) for r in after[1]] and [r["text"] for r in live[:2]]==["First","Second"]
                assert live[2:]==local[1:] and not calls and source.read_bytes()==payload.encode()
                if named:assert [r["voice"] for r in live[:2]]==[ids["alice"],ids["bob"]]
                print("PASS rollback + reload + explicit one-time retry",named,refusal,flush=True)
                ctx.close()
            finally:app.terminate();app.wait(timeout=10)
        browser.close()
finally:backend.shutdown();backend.server_close()
