"""Actual Guppy local UI/SQLite and OS clipboard; external audio endpoint
only returns controlled metadata, no generation or weights. Own fixture audio.
"""
import json,os,socket,sqlite3,subprocess,tempfile,threading,time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2];shots=os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def shot(page,name):
    if shots:Path(shots).mkdir(parents=True,exist_ok=True);page.screenshot(path=str(Path(shots)/name))
backend_calls=[]
class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        data=b'{"data":[{"id":"drama3","loaded":true}]}';self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def do_POST(self):backend_calls.append(self.path);self.send_response(500);self.end_headers()
backend=ThreadingHTTPServer(("127.0.0.1",0),Fixture);worker=threading.Thread(target=backend.serve_forever,daemon=True);worker.start()
with tempfile.TemporaryDirectory(prefix="guppy-dialogue-paste-") as temp,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in ("ru","en"):
        ru=lang=="ru";state=Path(temp)/lang;fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-paste-state.mjs"),str(state)]));port=freeport();url=f"http://127.0.0.1:{port}"
        app=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":f"http://127.0.0.1:{backend.server_port}","DRAMA_BIN":""},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for i in range(250):
                try:
                    if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                except OSError:pass
                time.sleep(.025)
            else:raise RuntimeError("Guppy unavailable")
            ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="dark" if ru else "light",viewport={"width":1366,"height":768});ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=url)
            page=ctx.new_page();page.set_default_timeout(12000);errors=[];actions=[];page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("request",lambda r:actions.append(r.url) if r.method=="POST" and r.url.endswith(("/api/model","/api/enqueue","/api/render","/api/clone-preview","/api/voice","/api/manage")) else None)
            page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===5")
            def rows():return page.evaluate("JSON.parse(JSON.stringify(lines))")
            def by_uid(uid):return next(r for r in rows() if r["uid"]==uid)
            def field(uid):return page.locator("#turns textarea").nth(next(i for i,r in enumerate(rows()) if r["uid"]==uid))
            def paste(uid,text,start=None,end=None):
                a=field(uid);a.focus();n=len(a.input_value());start=n if start is None else start;end=start if end is None else end
                a.evaluate("(e,p)=>e.setSelectionRange(...p)",[start,end]);page.evaluate("(text)=>navigator.clipboard.writeText(text)",text);page.keyboard.press("Control+V")
            def preview():page.wait_for_selector("#dialoguePastePreview")
            def group(name):return page.get_by_label(("Голос для " if ru else "Voice for ")+"{"+name+"}",exact=True)
            def choose(name,id):
                select=group(name);select.focus();select.select_option("literal" if id is None else "voice:"+id)
            def apply():page.locator("#pasteApply").click();closed()
            def closed():page.wait_for_function("!document.querySelector('dialog').open");page.wait_for_selector("#dialoguePastePreview",state="detached")
            def new_blank():
                page.locator("#addLine").click();return rows()[-1]["uid"]
            def settings():
                click_page(page,"settings");page.locator('.prefNav button[aria-controls="prefUI"]').click();page.wait_for_selector("#dialoguePastePrefs")
            def studio():click_page(page,"speech");page.wait_for_selector("#turns textarea")
            def flush():page.evaluate("storage.flush()")
            def assert_unchanged(expected):assert rows()==expected,(rows(),expected)
            original=rows();first=fixture["blank"];target=fixture["target"];retained=fixture["retained"]
            # Native single-Enter paste is unchanged by the default.
            paste(first,"One\nTwo");page.wait_for_function("lines[0].text==='One\\nTwo'");assert len(rows())==3 and not page.locator("#dialoguePastePreview").count()
            field(first).fill("");paste(first,"{Alice} First [laugh]\r\n \t\r\n{Bob} Second");preview();assert len(rows())==3;apply();page.wait_for_function("lines.length===4")
            assert rows()[0]["uid"]==first and rows()[0]["text"]=="First [laugh]" and rows()[0]["voice"]==fixture["alice"]
            assert rows()[1]["text"]=="Second" and rows()[1]["voice"]==fixture["bob"] and rows()[1]["uid"]!=first
            assert by_uid(target)==original[1] and by_uid(retained)==original[2] and not page.locator("#dialoguePastePreview").count()
            # Partial selection: confirm explicitly and keep surrounding text,
            # original line ID, assignments, gap, chosen and pinned old take.
            before=rows();script="{Bob} One\n---\n{Missing} Two";paste(target,script,7,14);preview();assert "{Missing}" in page.locator("#dialoguePastePreview").inner_text()
            page.locator("#pasteCancel").click();closed();assert_unchanged(before);assert field(target).evaluate("e=>[e.selectionStart,e.selectionEnd]")==[7,14];assert page.evaluate("navigator.clipboard.readText()")==script
            paste(target,script,7,14);preview();choose("Missing",fixture["alice"])
            assert "{Missing} Two" not in page.locator(".pastePartText").nth(1).inner_text();shot(page,f"preview-{lang}-1366.png")
            page.locator("#pasteApply").click();closed();assert len(rows())==7
            baseline=before[2];old=by_uid(target);assert old=={**baseline,"text":"Before "};assert old["chosen"]==fixture["take"]
            i=next(i for i,r in enumerate(rows()) if r["uid"]==target);new=rows()[i+1:i+4]
            assert [r["text"] for r in new]==["One","Two"," After"] and [r["voice"] for r in new]==[fixture["bob"],fixture["alice"],fixture["alice"]]
            assert all("chosen" not in r and "recordings" not in r for r in new) and new[2]["assignments"]==baseline["assignments"] and by_uid(retained)==original[2]
            assert page.locator(".turn").nth(i).locator(".stale").is_visible()
            # Fully selected existing target retains UID and take metadata;
            # a different explicitly named voice is visible before commit.
            old=by_uid(target);paste(target,"{Bob} Replacement\n\nMore",0,len(old["text"]));preview()
            assert ("Назначенный голос" if ru else "assigned voice will change") in page.locator("#dialoguePastePreview").inner_text()
            page.locator("#pasteApply").click();closed();assert by_uid(target)=={**old,"text":"Replacement","voice":fixture["bob"]}
            # A background repaint must not authorize stale preview edits.
            before=rows();paste(retained,"One\n\nTwo",0,2);preview();page.evaluate("show('speech')");page.locator("#pasteApply").click();assert page.locator("#pasteApply").is_disabled();assert_unchanged(before);page.locator("#pasteCancel").click();closed()
            # Unknown/duplicate/incompatible marker can remain literal, and
            # the explicit plain option preserves original separator text.
            uid=new_blank();paste(uid,"{Twins} Duplicate\n\n{NoTranscript} Bad\n\n{Nobody} Unknown");preview();assert len(page.locator(".importGroup .pasteWarning").all())==3 and page.locator("#pasteApply").is_disabled()
            for width in (390,320):
                page.set_viewport_size({"width":width,"height":844});assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1");shot(page,f"ambiguous-{lang}-{width}.png")
            for name in ("Twins","NoTranscript","Nobody"):choose(name,None)
            page.locator("#pasteApply").click();closed();assert [r["text"] for r in rows()[-3:]]==["{Twins} Duplicate","{NoTranscript} Bad","{Nobody} Unknown"]
            # Paste into an existing nonempty line to exercise explicit plain.
            target2=retained;original2=by_uid(target2);n=len(rows());paste(target2,"A\n\n{Nobody} B",0,9);preview();page.locator("#pastePlain").click();closed();assert len(rows())==n and by_uid(target2)["text"]=="A\n\n{Nobody} B"+original2["text"][9:] and by_uid(target2)["voice"]==original2["voice"]
            # Disable master; keyboard normal paste is preserved. Settings
            # fields are not intercepted, including the custom literal input.
            settings();page.locator("#pasteRule-enabled").uncheck();page.evaluate("prefs.keys.generate='Ctrl+V';savePrefs()");studio();uid=new_blank();n=len(rows());paste(uid,"No split\n\nHere");page.wait_for_function("lines.at(-1).text==='No split\\n\\nHere'");assert len(rows())==n
            settings();page.evaluate("delete prefs.keys.generate;savePrefs()");page.locator("#pasteRule-enabled").check();page.locator("#pasteRule-paragraphs").uncheck();page.locator("#pasteRule-triple").uncheck();page.locator("#pasteRule-newline").check();page.locator("#pasteRule-pipe").check();page.locator("#pasteRule-hyphen").check()
            custom=page.locator("#pasteRule-custom");custom.focus();page.evaluate("navigator.clipboard.writeText('.*')");page.keyboard.press("Control+V");assert custom.input_value()==".*" and not page.locator("#dialoguePastePreview").count();page.locator("#pasteRule-customEnabled").check();shot(page,f"settings-{lang}-320.png");flush();page.reload();page.wait_for_selector("#dialoguePastePrefs");assert page.locator("#pasteRule-customEnabled").is_checked() and page.locator("#pasteRule-custom").input_value()==".*" and page.locator("#pasteRule-newline").is_checked() and not page.locator("#pasteRule-paragraphs").is_checked()
            studio();uid=new_blank();n=len(rows());paste(uid,"A|B\nC\n-\nD.*E");preview();assert page.locator("#pasteSeparator").input_value()=="";page.locator("#pasteSeparator").select_option("configured");apply();page.wait_for_function(f"lines.length==={n+4}");assert [r["text"] for r in rows()[-5:]]==["A","B","C","D","E"]
            # Controlled metadata for a real builtin-only profile; the
            # reference library voice is incompatible, while its exact
            # installed stock name can be selected. No native model action.
            def stock_status(route):
                value=route.fetch().json();key="1234567890abcdef1234";value.update(external=False,active=key,family="gigaedge_tts",task="tts",phase="ready",ready=True,changing=False,items=[{"id":key,"family":"gigaedge_tts","name":"GigaEdge fixture","file":"/fixture.gguf","quant":"Q8_0","size":1000,"integrity":"unknown"}]);value.pop("target",None);route.fulfill(json=value)
            page.route("**/api/status",stock_status);page.wait_for_function("currentProfile().family==='gigaedge_tts'")
            uid=new_blank();stock_name="Голос 1" if ru else "Voice 1";paste(uid,"{Alice} Foreign|{"+stock_name+"} Stock");preview();assert page.locator(".importGroup .pasteWarning").count()==1 and "{Alice}" in page.locator(".importGroup").first.inner_text();choose("Alice",None)
            page.locator("#pasteApply").click();closed();assert rows()[-2]["text"]=="{Alice} Foreign" and rows()[-1]["text"]=="Stock";assert page.evaluate("assigned(lines.at(-1))")=="voice_1"
            page.unroute("**/api/status",stock_status);page.wait_for_function("modelInfo?.external && currentProfile().family==='fish_drama3'")
            # Controlled setup of an almost-full project; actual Ctrl+V must
            # reject the entire split, not silently insert a subset.
            page.evaluate("""() => {while(lines.length<79)lines.push({uid:crypto.randomUUID(),voice:'',text:'Filler'});lines.at(-1).text='';active=lines.length-1;persist();turns();}""");before=rows();uid=before[-1]["uid"];paste(uid,"A|B|C");preview();assert page.locator("#pasteApply").is_disabled();page.locator("#pasteCancel").click();closed();assert_unchanged(before)
            paste(uid,"x"*4001+"|B");preview();assert page.locator("#pasteApply").is_disabled() and page.locator("#pastePlain").is_disabled();page.keyboard.press("Escape");closed();assert_unchanged(before)
            flush();db=sqlite3.connect(state/"guppy.db");stored=[json.loads(r[0]) for r in db.execute("SELECT value FROM lines WHERE workspace=? ORDER BY pos",(fixture["workspace"],))];assert stored==rows();assert db.execute("SELECT COUNT(*) FROM media WHERE kind='takes'").fetchone()[0]==1;assert db.execute("SELECT COUNT(*) FROM media WHERE kind='voices'").fetchone()[0]==5;db.close()
            assert not actions and not errors,(actions,errors);ctx.close();print(f"PASS {lang} 1366/390/320: actual Ctrl+V, normal/split, exact names, warnings, selected text/old take, settings reload, limits, no model actions",flush=True)
        finally:app.terminate();app.wait(timeout=10)
    browser.close();assert not backend_calls,backend_calls
backend.shutdown();backend.server_close()
