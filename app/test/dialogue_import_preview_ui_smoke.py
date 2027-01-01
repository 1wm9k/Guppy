"""Actual local Guppy/browser import workflows (not native inference).
Synthetic text and technical PCM fixture, local chooser+OS clipboard; no models.
"""
import json, os, socket, sqlite3, subprocess, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page

repo=Path(__file__).resolve().parents[2]
shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def shot(page,name):
    if shots:
        Path(shots).mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(Path(shots)/name))
backend_posts=[]
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}'
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):backend_posts.append(self.path);self.send_response(500);self.end_headers()
backend=ThreadingHTTPServer(("127.0.0.1",0),Fixture)
threading.Thread(target=backend.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix="guppy-dialogue-import-preview-") as temp,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in os.environ.get("GUPPY_TEST_LANGS","ru,en").split(","):
        ru=lang=="ru";state=Path(temp)/lang
        fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-paste-state.mjs"),str(state)]))
        port=freeport();url=f"http://127.0.0.1:{port}";server_log=(state/"server.log").open("w")
        app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""},stdout=server_log,stderr=subprocess.STDOUT)
        try:
            for i in range(250):
                try:
                    if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                except OSError:pass
                time.sleep(.025)
            else:raise RuntimeError("Guppy unavailable")
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":1366,"height":768})
            ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=url)
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];actions=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("request",lambda r:actions.append(r.url) if r.method=="POST" and r.url.endswith(("/api/model","/api/enqueue","/api/render","/api/clone-preview","/api/voice","/api/manage")) else None)
            page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===5")
            def rows():return page.evaluate("JSON.parse(JSON.stringify(lines))")
            def field(uid):return page.locator("#turns textarea").nth(next(i for i,r in enumerate(rows()) if r["uid"]==uid))
            def focus(uid,start=None,end=None):
                a=field(uid);a.focus();n=len(a.input_value())
                a.evaluate("(e,p)=>e.setSelectionRange(...p)",[n if start is None else start,n if end is None else end])
                return a
            def paste(uid,text,start=None,end=None):
                focus(uid,start,end);page.evaluate("(text)=>navigator.clipboard.writeText(text)",text);page.keyboard.press("Control+V")
            def choose(uid,name,data,start=None,end=None,mime="text/plain"):
                focus(uid,start,end)
                with page.expect_file_chooser() as fc:
                    page.locator("#importDialogue").click()
                fc.value.set_files({"name":name,"mimeType":mime,"buffer":data})
            def preview():
                page.wait_for_selector("#dialoguePastePreview")
                return page.locator("#dialoguePastePreview")
            def closed():
                page.wait_for_function("!document.querySelector('dialog').open")
                page.wait_for_selector("#dialoguePastePreview",state="detached")
            def group(name):return page.locator(".importGroup").filter(has=page.get_by_text("{"+name+"}",exact=True))
            def select_voice(name,id):
                sel=group(name).locator("select");sel.focus();sel.select_option("voice:"+id)
            def new_blank():
                page.locator("#addLine").click();return rows()[-1]["uid"]
            def settings():
                click_page(page,"settings");page.locator('.prefNav button[aria-controls="prefUI"]').click();page.wait_for_selector("#dialoguePastePrefs")
            def studio():
                click_page(page,"speech");page.wait_for_selector("#turns textarea")
            def layout(width,name):
                page.set_viewport_size({"width":width,"height":844 if width<500 else 768})
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1"),page.locator("dialog").evaluate("e=>[e.scrollWidth,e.clientWidth]")
                for sel in ("#pasteSeparator","#pasteApply","#pasteCancel","#pastePlain"):
                    assert page.locator(sel).bounding_box()["height"]>=43.5,sel
                assert page.locator("dialog").evaluate("e=>{const h=e.querySelector('header').getBoundingClientRect(),a=e.querySelector('#pasteApply').getBoundingClientRect(),d=e.getBoundingClientRect();return h.top>=d.top&&a.bottom<=d.bottom&&a.top>=e.querySelector('.importBody').getBoundingClientRect().bottom}")
                shot(page,f"{name}-{lang}-{width}.png")
            original=rows();blank=fixture["blank"];target=fixture["target"];retained=fixture["retained"]
            for width in (320,390,1366):
                page.set_viewport_size({"width":width,"height":844 if width<500 else 768})
                page.locator("#importDialogue").scroll_into_view_if_needed()
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                for sel in ("#importDialogue","#addLine","#pasteRulesButton"):
                    assert page.locator(sel).bounding_box()["height"]>=43.5
                shot(page,f"toolbar-{lang}-{width}.png")
            script="{voice1} First line\n// stage direction\n-\n{Alice} Hi https://example.test/a\n-\n{voice1} Again\n-\n{voice1}"
            before=rows()
            paste(blank,script);preview();assert rows()==before
            assert page.locator("#pasteSeparator").input_value()=="hyphen"
            assert group("voice1").count()==1 and group("Alice").count()==1
            assert group("Alice").locator("select").input_value()=="voice:"+fixture["alice"]
            assert group("voice1").locator("select").input_value()==""
            assert page.locator("#pasteApply").is_disabled()
            for width in (1366,390,320):
                page.locator(".importBody").evaluate("e=>e.scrollTop=0")
                layout(width,"initial")
            select_voice("voice1",fixture["bob"])
            assert page.locator("#pasteApply").is_disabled() # marker without speech
            page.locator("#pasteEmptyAction").select_option("skip")
            assert page.locator("#pasteApply").is_enabled()
            assert "stage direction" not in page.locator(".pasteParts").inner_text()
            assert "https://example.test/a" in page.locator(".pasteParts").inner_text()
            page.locator("#pasteIgnored summary").click()
            page.wait_for_function("document.querySelector('#pasteIgnored .importRaw').textContent.includes('stage direction')")
            page.locator("#pasteRaw summary").click()
            page.wait_for_function("(raw)=>document.querySelector('#pasteRaw pre').textContent===raw",arg=script)
            page.locator("#pasteRaw summary").click()
            page.locator("#pasteIgnored summary").click()
            for width in (1366,390,320):
                layout(width,"clipboard")
            clipboard_preview=page.locator(".pasteParts").inner_text()
            page.locator("#pasteCancel").click();closed()
            assert rows()==before and page.evaluate("navigator.clipboard.readText()")==script
            # Actual local chooser opens the same controls, not another parser.
            choose(blank,"dialogue.txt",script.encode());preview()
            assert "dialogue.txt" in page.locator(".importSource").inner_text()
            assert page.locator("#pasteSeparator").input_value()=="hyphen"
            assert group("voice1").count()==1 and group("Alice").count()==1
            assert rows()==before
            select_voice("voice1",fixture["bob"]);page.locator("#pasteEmptyAction").select_option("skip")
            assert page.locator(".pasteParts").inner_text()==clipboard_preview
            page.locator("#pasteCommentsEnabled").uncheck()
            assert "stage direction" in page.locator(".pasteParts").inner_text()
            assert page.locator("#pasteIgnored").is_hidden()
            page.locator("#pasteCommentsEnabled").check()
            page.locator("#pasteCommentPrefix").fill("##")
            assert "stage direction" in page.locator(".pasteParts").inner_text()
            page.locator("#pasteCommentPrefix").fill("//")
            assert "stage direction" not in page.locator(".pasteParts").inner_text()
            assert group("voice1").locator("select").input_value()=="voice:"+fixture["bob"]
            for width in (1366,390,320):layout(width,"file")
            page.locator("#pasteApply").click();closed()
            assert len(rows())==5 and [r["text"] for r in rows()[:3]]==["First line","Hi https://example.test/a","Again"]
            assert [r["voice"] for r in rows()[:3]]==[fixture["bob"],fixture["alice"],fixture["bob"]]
            assert rows()[0]["uid"]==blank and rows()[3:]==original[1:]
            assert page.evaluate("navigator.clipboard.readText()")==script
            # Insertion at an existing selection uses the same planner, preserving
            # old take/gap/pin/identity and both surrounding fragments.
            before=rows();raw="{Bob} Replacement\n-\n{Nobody} Second\n-\n{Nobody} Third"
            choose(target,"replace.md",raw.encode(),7,14);preview()
            assert group("Nobody").count()==1 and page.locator("#pasteApply").is_disabled()
            select_voice("Nobody",fixture["alice"]);page.locator("#pasteApply").click();closed()
            old=next(r for r in rows() if r["uid"]==target);baseline=next(r for r in before if r["uid"]==target)
            assert old=={**baseline,"text":"Before "}
            i=next(i for i,r in enumerate(rows()) if r["uid"]==target)
            assert [r["text"] for r in rows()[i+1:i+5]]==["Replacement","Second","Third"," After"]
            assert [r["voice"] for r in rows()[i+1:i+5]]==[fixture["bob"],fixture["alice"],fixture["alice"],fixture["alice"]]
            assert all("chosen" not in r and "recordings" not in r for r in rows()[i+1:i+5])
            # Ambiguous input is never automatically split; explicit literal
            # custom option can be selected in the same form.
            uid=new_blank();before=rows()
            choose(uid,"mixed.txt",b"A\n-\nB\n---\nC");preview()
            assert page.locator("#pasteSeparator").input_value()=="" and page.locator("#pasteApply").is_disabled()
            assert len(page.locator(".pastePart").all())==1
            page.locator("#pasteSeparator").select_option("none")
            assert page.locator("#pasteApply").is_enabled()
            page.locator("#pasteSeparator").select_option("hyphen")
            assert len(page.locator(".pastePart").all())==2
            page.locator("#pasteCancel").click();closed();assert rows()==before
            choose(uid,"literal.txt",b"One***Two***Three");preview()
            page.locator("#pasteSeparator").select_option("custom")
            page.locator("#pasteCustomSeparator").fill("***")
            assert len(page.locator(".pastePart").all())==3
            page.locator("#pasteApply").click();closed()
            assert [r["text"] for r in rows()[-3:]]==["One","Two","Three"]
            # The master setting governs Ctrl+V only. Explicit file import
            # still previews even a one-line .md and Plain text preserves raw.
            settings();page.locator("#pasteRule-enabled").uncheck();studio()
            uid=new_blank();paste(uid,"Ordinary\n\nPaste")
            page.wait_for_function("lines.at(-1).text==='Ordinary\\n\\nPaste'")
            assert not page.locator("#dialoguePastePreview").count()
            uid=new_blank();before=rows()
            choose(uid,"single.md",b"# Heading");preview()
            assert rows()==before and page.locator("#pasteSeparator").input_value()=="none"
            page.locator("#pastePlain").click();closed();assert rows()[-1]["text"]=="# Heading"
            # Invalid local UTF-8/binary does not open a preview or change draft.
            before=rows();choose(uid,"bad.txt",b"\x00\xff\xfe")
            page.wait_for_selector("#dialogueFileError")
            assert rows()==before and not page.locator("#dialoguePastePreview").count()
            page.keyboard.press("Escape");closed()
            settings();page.locator("#pasteRule-enabled").check();studio()
            uid=new_blank();before=rows()
            paste(uid,"{Nobody} Missing\n-\n{Twins} Duplicate\n-\n{NoTranscript} Incompatible");preview()
            assert page.locator(".importGroup").count()==3 and page.locator("#pasteApply").is_disabled()
            for name in ("Nobody","Twins","NoTranscript"):
                group(name).locator("select").select_option("literal")
            page.locator("#pasteApply").click();closed()
            assert [r["text"] for r in rows()[-3:]]==["{Nobody} Missing","{Twins} Duplicate","{NoTranscript} Incompatible"]
            # Real oversized structured clipboard and files must not be
            # partially inserted or materialized as unbounded preview DOM.
            uid=new_blank();before=rows();oversized="one\n-\n"+"x"*360001
            paste(uid,oversized);preview()
            assert page.locator("#pasteApply").is_disabled() and page.locator("#pastePlain").is_disabled() and page.locator("#pasteRaw").is_hidden()
            page.locator("#pasteCancel").click();closed();assert rows()==before and page.evaluate("navigator.clipboard.readText()")==oversized
            choose(uid,"large.txt",b"x"*1440004);page.wait_for_selector("#dialogueFileError");assert rows()==before
            page.keyboard.press("Escape");closed()
            choose(uid,"wrong.bin",b"Not an allowed extension");page.wait_for_selector("#dialogueFileError");assert rows()==before
            page.keyboard.press("Escape");closed()
            many_comments="\n".join("// note "+str(i) for i in range(105))+"\nSpeech"
            paste(uid,many_comments);preview();assert page.locator(".pastePartText").all_inner_texts()==["Speech"]
            assert "105" in page.locator("#pasteIgnored summary").inner_text()
            page.locator("#pasteIgnored summary").click()
            page.wait_for_function("document.querySelector('#pasteIgnored .importRaw').textContent.includes("+json.dumps("Ещё строк: 5" if ru else "More lines: 5")+")")
            assert page.locator("#pasteIgnored .importRaw").evaluate("e=>e.childNodes.length")<=1
            page.locator("#pasteCancel").click();closed();assert rows()==before
            paste(uid,"// Only comment\n// Another");preview();assert page.locator("#pasteApply").is_disabled()
            page.locator("#pasteCancel").click();closed();assert rows()==before
            # Persist the configurable comment prefix independent of the
            # clipboard master; local file uses it after an actual reload.
            settings();page.locator("#pasteRule-commentPrefix").fill("#");page.evaluate("storage.flush()")
            page.reload();page.wait_for_selector("#pasteRule-commentPrefix")
            assert page.locator("#pasteRule-commentPrefix").input_value()=="#";studio()
            choose(uid,"comment.txt",b"# note\nSpeech with https://example.test/a");preview()
            assert page.locator("#pasteCommentPrefix").input_value()=="#" and page.locator(".pastePartText").all_inner_texts()==["Speech with https://example.test/a"]
            page.locator("#pasteApply").click();closed();assert rows()[-1]["text"]=="Speech with https://example.test/a"
            # Original saved take and voice rows remain untouched.
            page.evaluate("storage.flush()");db=sqlite3.connect(state/"guppy.db")
            stored=[json.loads(r[0]) for r in db.execute("SELECT value FROM lines WHERE workspace=? ORDER BY pos",(fixture["workspace"],))]
            assert stored==rows()
            assert db.execute("SELECT COUNT(*) FROM media WHERE kind='takes'").fetchone()[0]==1
            assert db.execute("SELECT COUNT(*) FROM media WHERE kind='voices'").fetchone()[0]==5
            db.close();assert not actions and not errors,(actions,errors)
            ctx.close();print(f"PASS {lang} 1366/390/320: local TXT/MD and Ctrl+V same preview, repeated marker mapping, exact voice, comments/URL/raw, empty marker, ambiguous/custom separator, old takes/selection, master toggle, no inference",flush=True)
        finally:
            app.terminate();app.wait(timeout=10);server_log.close()
    browser.close();assert not backend_posts,backend_posts
backend.shutdown();backend.server_close()
