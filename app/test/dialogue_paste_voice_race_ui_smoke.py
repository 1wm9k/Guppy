"""Two real Chromium tabs against one Guppy SQLite instance. Synthetic own
voice/take fixture, actual library mutations and Ctrl+V, no native inference.
"""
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
    with tempfile.TemporaryDirectory(prefix="guppy-paste-race-") as temp, sync_playwright() as pw:
        state=Path(temp)/"data";ids=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-paste-state.mjs"),str(state)]))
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
            browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"));ctx=browser.new_context(locale="en-US",viewport={"width":1366,"height":768});ctx.grant_permissions(["clipboard-read","clipboard-write"],origin=url)
            a=ctx.new_page();b=ctx.new_page();errors=[];model_actions=[];reads=[]
            a.on("pageerror",lambda e:errors.append(str(e)));a.on("request",lambda r:reads.append(r.url) if r.method=="GET" and r.url.endswith(("/api/voice-library","/api/data")) else model_actions.append(r.url) if r.method=="POST" and r.url.endswith(("/api/model","/api/enqueue","/api/render","/api/clone-preview","/api/voice","/api/manage")) else None)
            for p in (a,b):p.goto(url);p.wait_for_selector("#turns textarea");p.wait_for_function("modelInfo?.external && modelInfo.ready && voices.length===5")
            a.bring_to_front()
            def rows():return a.evaluate("JSON.parse(JSON.stringify(lines))")
            def by_uid(uid):return next(r for r in rows() if r["uid"]==uid)
            def field(uid):return a.locator("#turns textarea").nth(next(i for i,r in enumerate(rows()) if r["uid"]==uid))
            def paste(uid,text,start=0,end=None):
                a.bring_to_front();f=field(uid);f.focus();f.evaluate("(e,p)=>e.setSelectionRange(...p)",[start,len(f.input_value()) if end is None else end]);a.evaluate("x=>navigator.clipboard.writeText(x)",text);a.keyboard.press("Control+V")
            def preview():a.wait_for_selector("#dialoguePastePreview")
            def group(name):return a.get_by_label("Voice for {"+name+"}",exact=True)
            def choose(name,id):
                sel=group(name);sel.focus();sel.select_option("literal" if id is None else "voice:"+id)
            def apply():a.locator("#pasteApply").click();closed()
            def closed():a.wait_for_function("!document.querySelector('dialog').open");a.wait_for_selector("#dialoguePastePreview",state="detached")
            def flush():a.evaluate("storage.flush()")
            def saved():
                with sqlite3.connect(state/"guppy.db") as db:return [json.loads(r[0]) for r in db.execute("SELECT value FROM lines WHERE workspace=? ORDER BY pos",(ids["workspace"],))]
            def api_b(route,body):
                return b.evaluate("async ([route,body])=>{const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.json()}",[route,body])
            def new_blank():
                a.locator("#addLine").click();# test fixture: no conflicting preselected speaker
                a.evaluate("lines.at(-1).voice='';persist();turns()");return rows()[-1]["uid"]
            def read_count(suffix):return sum(r.endswith(suffix) for r in reads)
            with urlopen(url+"/api/voice-library") as response:
                assert response.headers["Cache-Control"]=="no-store";projection=json.load(response)
            assert len(projection["revision"])==64 and all(set(v)=={"id","name","hasTranscript"} for v in projection["voices"])
            assert next(v for v in projection["voices"] if v["id"]==ids["incompatible"])["hasTranscript"] is False
            assert "Technical transcript" not in json.dumps(projection)
            # Unnamed split and unsplit marker text must not fetch names.
            before=read_count("/api/voice-library");initial=ids["blank"]
            paste(initial,"{Alice} Single line");a.wait_for_function("lines[0].text==='{Alice} Single line'");field(initial).fill("");n=len(rows());paste(initial,"First\n\nSecond");preview();assert len(rows())==n;apply();a.wait_for_function(f"lines.length==={n+1}");assert read_count("/api/voice-library")==before
            # Rename after preview, from a different real tab. No workspace
            # revision is changed by a library rename.
            old=rows();flush();payload="{Alice} New spoken line\n\nSecond line";paste(ids["target"],payload);preview();assert a.locator(".pasteResolved").first.inner_text()=="Alice"
            assert api_b("/api/manage",{"id":ids["bob"],"name":"Alice"})["name"]=="Alice"
            assert a.evaluate("voices.filter(v=>v.name==='Alice').length")==1
            a.locator("#pasteApply").click();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')")
            assert "{Alice}" in a.locator(".importGroup").first.inner_text() and a.locator("#pasteApply").is_disabled() and a.locator(".pastePartText").first.inner_text()=="{Alice} New spoken line"
            assert rows()==old and saved()==old and a.evaluate("navigator.clipboard.readText()")==payload
            a.locator("#pasteCancel").click();closed();assert rows()==old
            # Rename preceded a new blank-target paste. It must not strip an
            # ambiguous marker from stale cached Alice; explicit ID works.
            uid=new_blank();n=len(rows());paste(uid,"{Alice} Explicit speaker\n\nNext");preview();assert "{Alice}" in a.locator(".importGroup").first.inner_text() and a.locator("#pasteApply").is_disabled() and len(rows())==n
            choose("Alice",ids["bob"]);reads_before=read_count("/api/data");a.locator("#pasteApply").click();closed();assert by_uid(uid)["voice"]==ids["bob"] and by_uid(uid)["text"]=="Explicit speaker";assert read_count("/api/data")==reads_before+1
            assert a.evaluate("get(lines.find(l=>l.uid===%s).voice).name"%json.dumps(uid))=="Alice"
            # New library voice (actual saved take reused, no ffmpeg/model).
            fresh=api_b("/api/voice",{"name":"Fresh","text":"Synthetic reference","take":ids["take"]});assert not a.evaluate("id=>voices.some(v=>v.id===id)",fresh["id"])
            uid=new_blank();n=len(rows());reads_before=read_count("/api/data");paste(uid,"{Fresh} Newly created\n\nNext");preview();assert len(rows())==n;apply();a.wait_for_function(f"lines.length==={n+1}");assert not a.locator("#dialoguePastePreview").count() and by_uid(uid)["voice"]==fresh["id"] and by_uid(uid)["text"]=="Newly created";assert read_count("/api/data")==reads_before+1
            assert a.evaluate("id=>get(id).text",fresh["id"])=="Synthetic reference"
            # A fresh projection and subsequent full-record refresh must
            # agree. Rename in the gap; the actual text remains untouched.
            newer=api_b("/api/voice",{"name":"DuringRefresh","text":"Synthetic reference","take":ids["take"]});uid=new_blank();old=rows();flush();held_data=[]
            def hold_data(r):held_data.append((r,r.fetch()))
            a.route("**/api/data",hold_data)
            paste(uid,"{DuringRefresh} Before refresh\n\nNext");preview();a.locator("#pasteApply").click()
            for _ in range(50):
                if held_data:break
                a.wait_for_timeout(20)
            assert held_data;route,response=held_data.pop();assert any(v["id"]==newer["id"] and v["name"]=="DuringRefresh" for v in response.json()["voices"])
            api_b("/api/manage",{"id":newer["id"],"name":"RenamedDuringRefresh"});route.fulfill(response=response);preview();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')");assert rows()==old and saved()==old and a.locator(".pastePartText").first.inner_text()=="{DuringRefresh} Before refresh";a.locator("#pasteCancel").click();closed();a.unroute("**/api/data",hold_data)
            # Cached record and a delayed *delivered* minimal response: even
            # without a full refresh, the exact guarded state write refuses.
            uid=new_blank();old=rows();flush();held_names=[];name_read_once=[False]
            def hold_names(r):
                if name_read_once[0]:r.continue_()
                else:name_read_once[0]=True;held_names.append((r,r.fetch()))
            paste(uid,"{Fresh} Delayed minimal snapshot\n\nNext");preview();a.route("**/api/voice-library",hold_names);a.locator("#pasteApply").click()
            for _ in range(50):
                if held_names:break
                a.wait_for_timeout(20)
            assert held_names;route,response=held_names.pop();assert any(v["id"]==fresh["id"] and v["name"]=="Fresh" for v in response.json()["voices"])
            api_b("/api/manage",{"id":fresh["id"],"name":"AfterMinimal"});route.fulfill(response=response);preview();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')");assert rows()==old and saved()==old and a.locator(".pastePartText").first.inner_text()=="{Fresh} Delayed minimal snapshot";a.locator("#pasteCancel").click();closed();a.unroute("**/api/voice-library",hold_names);api_b("/api/manage",{"id":fresh["id"],"name":"Fresh"})
            # A rename after ALL HTTP reads but before the actual workspace
            # write must also fail; no optimistic UI or DB mutation.
            uid=new_blank();old=rows();flush();guarded=[]
            def hold_guard(r):
                if r.request.method=="POST" and r.request.post_data_json.get("voiceLibraryRevision"):guarded.append(r)
                else:r.continue_()
            a.route("**/api/state",hold_guard);payload="{Fresh} Before atomic write\n\nNext";paste(uid,payload);preview();a.locator("#pasteApply").click()
            for _ in range(50):
                if guarded:break
                a.wait_for_timeout(20)
            assert guarded and a.locator("#pasteSaving").is_visible() and rows()==old and saved()==old
            a.keyboard.press("Escape");assert a.locator("#pasteSaving").is_visible()
            api_b("/api/manage",{"id":fresh["id"],"name":"AfterGuard"});r=guarded.pop();response=r.fetch();assert response.status==409 and response.json()["error"]=="Voice library changed" and saved()==old;r.fulfill(response=response);a.unroute("**/api/state",hold_guard)
            preview();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')");assert rows()==old and saved()==old and a.locator(".pastePartText").first.inner_text()=="{Fresh} Before atomic write" and a.evaluate("navigator.clipboard.readText()")==payload;a.locator("#pasteCancel").click();closed();api_b("/api/manage",{"id":fresh["id"],"name":"Fresh"})
            # Delete an exact unique voice during confirmation; preserve its
            # literal marker instead of assigning the vanished ID.
            gone=api_b("/api/voice",{"name":"Gone","text":"Synthetic reference","take":ids["take"]});target=ids["retained"];old=rows();paste(target,"{Gone} Removed\n\nNext");preview();assert a.locator(".pasteResolved").first.inner_text()=="Gone"
            api_b("/api/manage",{"id":gone["id"],"remove":True});a.locator("#pasteApply").click();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')");assert rows()==old and a.locator(".pastePartText").first.inner_text()=="{Gone} Removed"
            choose("Gone",None);a.locator("#pasteApply").click();closed();assert by_uid(target)["text"]=="{Gone} Removed" and by_uid(target)["voice"]==next(r["voice"] for r in old if r["uid"]==target)
            # Read error is not an authoritative empty library. Keep the
            # original text, expose retry/plain; retry must re-preview.
            unavailable=lambda r:r.fulfill(status=503,json={"error":"Voice library unavailable"})
            a.route("**/api/voice-library",unavailable);uid=new_blank();old=rows();paste(uid,"{Fresh} Offline\n\nNext");preview();assert "not verified" in a.locator(".pasteWarning").first.inner_text() and "Could not check" in a.locator(".pasteNotice").inner_text();assert rows()==old
            a.locator("#pasteRetryVoices").click();a.wait_for_function("!document.querySelector('#pasteRetryVoices').disabled");assert rows()==old and a.locator(".pastePartText").first.inner_text()=="{Fresh} Offline"
            a.unroute("**/api/voice-library",unavailable);a.locator("#pasteRetryVoices").click();a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')");assert rows()==old and a.locator(".pasteResolved").first.inner_text()=="Fresh";a.locator("#pasteCancel").click();closed()
            # A delayed initial fetch cannot replay after the user edits or
            # changes selection; a newer ordinary paste supersedes it.
            held=[];hold=lambda r:held.append(r);a.route("**/api/voice-library",hold)
            uid=new_blank();paste(uid,"{Fresh} Delayed\n\nNext")
            for _ in range(50):
                if held:break
                a.wait_for_timeout(20)
            assert held;field(uid).fill("Newer user text");old=rows();held.pop().continue_();a.wait_for_timeout(250);assert rows()==old and not a.locator("#dialoguePastePreview").count()
            # A changed selection without changing the text also invalidates
            # the pending import. Keep exact newer selected range and content.
            paste(uid,"{Fresh} Selected\n\nNext");a.wait_for_timeout(50);assert held;field(uid).evaluate("e=>e.setSelectionRange(3,8)");old=rows();held.pop().continue_();a.wait_for_timeout(250);assert rows()==old and field(uid).evaluate("e=>[e.selectionStart,e.selectionEnd]")==[3,8] and not a.locator("#dialoguePastePreview").count()
            paste(uid,"{Fresh} Again\n\nNext");a.wait_for_timeout(50);assert held;paste(uid,"Plain newer paste");a.wait_for_function("lines.at(-1).text==='Plain newer paste'");old=rows();held.pop().continue_();a.wait_for_timeout(250);assert rows()==old and not a.locator("#dialoguePastePreview").count()
            a.unroute("**/api/voice-library",hold)
            # Delayed Apply is not allowed after Cancel/Plain or a later UI.
            target=ids["target"];old=rows();paste(target,"{Fresh} Cancel after click\n\nNext");preview();a.route("**/api/voice-library",hold);a.locator("#pasteApply").click();a.wait_for_timeout(50);assert held and a.locator("#pasteApply").is_disabled();a.locator("#pasteCancel").click();closed();held.pop().continue_();a.wait_for_timeout(250);assert rows()==old
            a.unroute("**/api/voice-library",hold)
            # Unknown clipboard markup remains literal even after a real
            # authoritative library lookup, not executable DOM.
            uid=new_blank();payload='{<img src=x onerror=window.PASTE_XSS=1>} <svg/onload=window.PASTE_XSS=2>\n\n</textarea><script>window.PASTE_XSS=3</script>';paste(uid,payload);preview();assert not a.locator("#dialoguePastePreview img,#dialoguePastePreview svg,#dialoguePastePreview script").count();choose("<img src=x onerror=window.PASTE_XSS=1>",None);a.locator("#pasteApply").click();closed();assert by_uid(uid)["text"].startswith("{<img") and a.evaluate("typeof window.PASTE_XSS")=="undefined"
            flush();assert saved()==rows();assert not model_actions and not errors and not calls,(model_actions,errors,calls)
            # While a successful guarded response is held, a controlled
            # queue-style take/metadata update on the original local object
            # schedules ordinary autosave. It must wait and retain the new
            # split plus the exact newer take, rather than serialize old rows.
            uid=new_blank();old=rows();flush();pending_success=[];ordinary_writes=[]
            def hold_success(r):
                if r.request.method=="POST" and r.request.post_data_json.get("voiceLibraryRevision"):pending_success.append((r,r.fetch()))
                else:ordinary_writes.append(r.request.url);r.continue_()
            a.route("**/api/state",hold_success);paste(uid,"{Fresh} Queue metadata\n\nNext");preview();a.locator("#pasteApply").click()
            for _ in range(50):
                if pending_success:break
                a.wait_for_timeout(20)
            assert pending_success;route,response=pending_success.pop();assert response.ok and rows()==old and a.locator("#pasteSaving").is_visible()
            a.evaluate("([uid,take])=>{const l=lines.find(l=>l.uid===uid);l.recordings=[take];l.chosen=take;l.pinned=true;l.gap=321;persist()}",[uid,ids["take"]]);a.wait_for_timeout(300);assert not ordinary_writes
            route.fulfill(response=response);closed();flush();a.unroute("**/api/state",hold_success)
            row=by_uid(uid);assert row["text"]=="Queue metadata" and row["chosen"]==ids["take"] and row["recordings"]==[ids["take"]] and row["pinned"] and row["gap"]==321 and rows()==saved()
            # Explicit local file and clipboard share the SAME guarded
            # path. A delayed real file read must not replace a newer draft.
            file_source=Path(temp)/"dialogue.txt"
            raw_file="{Fresh} File first\n-\n{Fresh} File second"
            file_source.write_bytes(raw_file.encode())
            original_bytes=file_source.read_bytes()
            def pick_file(uid):
                f=field(uid);f.focus();f.evaluate("e=>e.setSelectionRange(0,e.value.length)")
                with a.expect_file_chooser() as chooser:a.locator("#importDialogue").click()
                chooser.value.set_files(str(file_source))
            uid=new_blank()
            a.evaluate("""() => {window._fixtureRead=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(){return window._fixtureRead.call(this).then(bytes=>new Promise(resolve=>window._fixtureRelease=()=>resolve(bytes)))}}""")
            pick_file(uid);a.wait_for_function("typeof window._fixtureRelease==='function'")
            field(uid).fill("Newer after file read");old=rows()
            a.evaluate("window._fixtureRelease();File.prototype.arrayBuffer=window._fixtureRead;delete window._fixtureRelease;delete window._fixtureRead")
            a.wait_for_timeout(250);assert rows()==old and not a.locator("#dialoguePastePreview").count() and file_source.read_bytes()==original_bytes
            # Two occurrences, one authoritative assignment and write.
            uid=new_blank();old=rows();flush();file_guard=[]
            def hold_file_guard(r):
                if r.request.method=="POST" and r.request.post_data_json.get("voiceLibraryRevision"):file_guard.append(r)
                else:r.continue_()
            pick_file(uid);preview();assert a.locator(".importGroup").count()==1 and a.locator(".pasteResolved").count()==2
            a.route("**/api/state",hold_file_guard);a.locator("#pasteApply").click()
            for _ in range(50):
                if file_guard:break
                a.wait_for_timeout(20)
            assert file_guard and rows()==old and saved()==old and a.locator("#pasteSaving").is_visible()
            api_b("/api/manage",{"id":fresh["id"],"name":"AfterFileGuard"})
            route=file_guard.pop();response=route.fetch();assert response.status==409 and response.json()["error"]=="Voice library changed";route.fulfill(response=response)
            a.unroute("**/api/state",hold_file_guard);preview()
            a.wait_for_function("document.querySelector('.pasteNotice')?.textContent.includes('library changed')")
            assert a.locator(".pastePartText").all_inner_texts()==["{Fresh} File first","{Fresh} File second"]
            assert rows()==old and saved()==old and file_source.read_bytes()==original_bytes and a.locator("#pasteApply").is_disabled()
            a.locator("#pasteCancel").click();closed();api_b("/api/manage",{"id":fresh["id"],"name":"Fresh"})
            # Actual server write succeeds, acknowledgement is lost. No
            # optimistic UI, no retry, reload shows the single saved edit.
            uid=new_blank();old=rows();flush();held_commit=[]
            def lose_ack(r):
                if r.request.method=="POST" and r.request.post_data_json.get("voiceLibraryRevision"):held_commit.append((r,r.fetch()))
                else:r.continue_()
            a.route("**/api/state",lose_ack);payload="{Fresh} Saved once\n\nNext";paste(uid,payload);preview();a.locator("#pasteApply").click()
            for _ in range(50):
                if held_commit:break
                a.wait_for_timeout(20)
            assert held_commit;route,response=held_commit.pop();assert response.ok and rows()==old and next(r for r in saved() if r["uid"]==uid)["text"]=="Saved once";route.abort();a.unroute("**/api/state",lose_ack)
            a.wait_for_function("document.querySelector('dialog').textContent.includes('Could not confirm the save')");assert rows()==old and a.evaluate("navigator.clipboard.readText()")==payload
            a.on("dialog",lambda d:d.accept());a.reload();a.wait_for_selector("#turns textarea");assert by_uid(uid)["text"]=="Saved once" and by_uid(uid)["voice"]==fresh["id"] and len(rows())==len(old)+1 and rows()==saved()
            # Even without a voice revision, confirmed structured import
            # uses the workspace CAS. Another tab's actual text edit wins.
            uid=new_blank();flush();b.reload();b.wait_for_selector("#turns textarea");b.wait_for_function("modelInfo?.external && modelInfo.ready")
            old=rows();payload="Plain first\n-\nPlain second";paste(uid,payload);preview();assert rows()==old
            b.locator("#turns textarea").first.fill("Other tab newer text");b.evaluate("storage.flush()")
            a.locator("#pasteApply").click();a.wait_for_function("document.querySelector('dialog').textContent.includes('Could not confirm the save')")
            assert rows()==old and saved()[0]["text"]=="Other tab newer text" and next(r for r in saved() if r["uid"]==uid)["text"]=="" and a.evaluate("navigator.clipboard.readText()")==payload
            a.reload();a.wait_for_selector("#turns textarea");assert rows()==saved() and by_uid(uid)["text"]=="" and rows()[0]["text"]=="Other tab newer text"
            assert not model_actions and not errors and not calls,(model_actions,errors,calls)
            browser.close();print("PASS real 2-tab rename before/after preview, duplicate explicit ID, added/removed voice, minimal no-store names, delayed delivered full/minimal snapshots, atomic 409 before clipboard/file write, stale actual file read, lost acknowledgement/reload, delayed initial/apply, ordinary no fetch, XSS literal, persisted unchanged until authorized, no generation")
        finally:app.terminate();app.wait(timeout=10)
finally:backend.shutdown();backend.server_close()
