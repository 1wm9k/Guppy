"""Actual Guppy Chromium and SQLite; Shift+click is only a dialogue-row
shortcut, never a keyboard or permanent-media deletion bypass. No inference.
"""
import hashlib,json,os,socket,sqlite3,subprocess,tempfile,threading,time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS");calls=[]
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):calls.append(self.path);self.send_response(500);self.end_headers()
backend=ThreadingHTTPServer(("127.0.0.1",0),Fixture);threading.Thread(target=backend.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="guppy-shift-delete-") as temp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ("ru","en"):
            ru=lang=="ru"
            for width in (1366,390,320):
                state=Path(temp)/f"{lang}-{width}";fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/shift-delete-state.mjs"),str(state)]));ids=fixture["ids"]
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
                    ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":width,"height":844 if width<600 else 768})
                    page=ctx.new_page();errors=[];actions=[];page.on("pageerror",lambda e:errors.append(str(e)));page.on("request",lambda r:actions.append(r.url) if r.method=="POST" and r.url.endswith(("/api/model","/api/enqueue","/api/render","/api/clone-preview","/api/manage","/api/voice")) else None)
                    page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===2 && takes.length===2")
                    def rows():return page.evaluate("JSON.parse(JSON.stringify(lines))")
                    def row(uid):return page.locator("#turns .turn").nth(next(i for i,r in enumerate(rows()) if r["uid"]==uid))
                    def remove(uid):return row(uid).get_by_role("button",name="Удалить реплику" if ru else "Remove line",exact=True)
                    def active(uid):
                        assert page.evaluate("active>=0 && lines[active].uid") == uid
                        assert row(uid).locator("textarea").evaluate("e=>document.activeElement===e")
                    def ask():page.locator("dialog.ask[open]").wait_for();assert ("Удалить реплику?" if ru else "Remove line?") in page.locator("dialog.ask h2").inner_text()
                    def closed():page.locator("dialog.ask").wait_for(state="detached")
                    def flush():page.evaluate("storage.flush()")
                    before=rows();media={f"{kind}/{fixture[key]}.wav":hashlib.sha256(urlopen(url+f"/{kind}/{fixture[key]}.wav").read()).hexdigest() for kind,key in (("voices","alice"),("voices","bob"),("takes","t1"),("takes","t2"))}
                    button=remove(ids[0]);assert ("Shift+клик" if ru else "Shift+click") in button.get_attribute("title") and ("Shift+клик" if ru else "Shift+click") in button.get_attribute("aria-description")
                    # Ordinary click confirms and cancel preserves every row,
                    # previous active identity and the triggering button focus.
                    row(ids[1]).locator("textarea").focus();button.click();ask()
                    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/f"shift-confirm-{lang}-{width}.png"))
                    page.locator('dialog.ask button[value="cancel"]').click();closed();assert rows()==before and page.evaluate("lines[active].uid")==ids[1];assert button.evaluate("e=>document.activeElement===e")
                    button.focus();page.keyboard.press("Shift+Enter");ask();page.keyboard.press("Escape");closed();assert rows()==before
                    # Explicit normal confirmation removes only the target,
                    # retains its saved take and keeps the previous active row.
                    button.click();ask();page.locator('dialog.ask button[value="yes"]').click();closed();assert rows()==before[1:];active(ids[1]);assert row(ids[1]).locator(".pinTake").get_attribute("aria-pressed")=="true"
                    # Existing empty row behavior is unchanged.
                    remove(ids[2]).click();assert not page.locator("dialog.ask").count();assert rows()==[before[1],before[3],before[4]];active(ids[1])
                    # Actual physical click modifier, no keyboard bypass.
                    row(ids[3]).locator("textarea").focus();remove(ids[3]).click(modifiers=["Shift"]);assert not page.locator("dialog.ask").count();assert rows()==[before[1],before[4]];active(ids[4])
                    remove(ids[1]).click(modifiers=["Shift"]);assert rows()==[before[4]] and not page.locator("dialog.ask").count();active(ids[4]);assert not page.locator('#turns button[onclick^="removeLine"]').count()
                    page.evaluate("removeLine(0,true)");assert rows()==[before[4]],"final line cannot be removed even through stale handler"
                    flush();page.reload();page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===2");assert rows()==[before[4]]
                    # Shift-click permanent voice deletion is still guarded.
                    page.evaluate("id=>openVoice(id)",fixture["alice"]);page.locator("#removeVoice").click(modifiers=["Shift"]);page.locator("dialog.ask[open]").wait_for();assert ("Удалить голос" if ru else "Delete voice") in page.locator("dialog.ask h2").inner_text();page.locator('dialog.ask button[value="cancel"]').click();closed();page.locator('dialog:not(.ask) header button').click()
                    with sqlite3.connect(state/"guppy.db") as db:
                        stored=[json.loads(r[0]) for r in db.execute("SELECT value FROM lines WHERE workspace=? ORDER BY pos",(fixture["workspace"],))];assert stored==[before[4]]
                        assert db.execute("SELECT count(*) FROM media WHERE kind='takes'").fetchone()[0]==2 and db.execute("SELECT count(*) FROM media WHERE kind='voices'").fetchone()[0]==2
                    for path,sha in media.items():assert hashlib.sha256(urlopen(url+"/"+path).read()).hexdigest()==sha
                    assert not errors and not actions and not calls,(errors,actions,calls)
                    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                    ctx.close();print(f"PASS {lang} {width}: ordinary/keyboard confirm, cancel, empty, Shift+click, focus/metadata, final-line, voice deletion still guarded, history unchanged",flush=True)
                finally:app.terminate();app.wait(timeout=10)
        browser.close()
finally:backend.shutdown();backend.server_close()
