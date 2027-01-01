"""Actual Chromium beforeunload and real disposable Guppy SQLite state.
No models, no user media; external native endpoint holds technical PCM.
"""
import json,os,socket,subprocess,tempfile,time,threading,io,wave,queue,sqlite3
from pathlib import Path
from urllib.request import urlopen
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from playwright.sync_api import sync_playwright,Error as PWError
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2]
native_calls=[];native_gates=queue.Queue()
buf=io.BytesIO()
with wave.open(buf,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(b'\x11\x00\xef\xff'*8000)
class Native(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def reply(self,status,mime,data):
        self.send_response(status);self.send_header('Content-type',mime);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):self.reply(200,'application/json',b'{"data":[{"id":"drama3","loaded":true}]}')
    def do_POST(self):
        data=self.rfile.read(int(self.headers.get('Content-Length',0)));native_calls.append((self.path,data))
        gate=threading.Event();native_gates.put(gate)
        if not gate.wait(30):return self.reply(500,'application/json',b'{"error":"fixture timeout"}')
        self.reply(200,'audio/wav',buf.getvalue())
native=ThreadingHTTPServer(('127.0.0.1',0),Native);threading.Thread(target=native.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix='guppy-autosave-unload-') as tmp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        for lang in os.environ.get('GUPPY_TEST_LANGS','ru,en').split(','):
            state=Path(tmp)/lang;fixture=json.loads(subprocess.check_output(['node',str(repo/'app/test/fixtures/dialogue-paste-state.mjs'),str(state)]))
            with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            url=f'http://127.0.0.1:{port}';app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(state),'DRAMA_URL':f'http://127.0.0.1:{native.server_port}','DRAMA_BIN':''},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(250):
                    try:
                        if json.load(urlopen(url+'/api/install',timeout=.3))['ready']:break
                    except OSError:pass
                    time.sleep(.025)
                else:raise RuntimeError('Guppy unavailable')
                ctx=browser.new_context(locale='ru-RU' if lang=='ru' else 'en-US',color_scheme='dark' if lang=='ru' else 'light',viewport={'width':1366,'height':768},accept_downloads=True)
                ctx.grant_permissions(['clipboard-read','clipboard-write'],origin=url)
                def ready(p):
                    p.wait_for_function('typeof modelInfo!=="undefined" && modelInfo?.external && modelInfo.ready');p.wait_for_selector('#turns textarea')
                def page():
                    p=ctx.new_page();p.set_default_timeout(12000);p.goto(url);ready(p);return p
                def flush(p):p.evaluate('storage.flush()')
                def first(p):return p.locator('#turns textarea').first
                def select_same_workspace(p):
                    project_id=p.evaluate('project.id')
                    p.locator('#projectName').click();p.locator('dialog .project button.selected').click()
                    assert p.evaluate('project.id')==project_id
                def reset_defaults(p):
                    if not p.locator('#resetParams').is_visible():p.locator('#controls').click()
                    p.locator('#resetParams').click()
                def pref(p,section):
                    click_page(p,"settings");p.locator('.prefNav button[aria-controls="'+section+'"]').click()
                def studio(p):click_page(p,"speech");p.wait_for_selector('#turns textarea')
                def reload(p,label,expect_warning,accept=False):
                    # Actual browser reload, NOT a synthetic beforeunload
                    # event. Dismiss the standard prompt to keep dirty data.
                    prompts=[]
                    def on_dialog(d):
                        prompts.append(d.type)
                        if accept:d.accept()
                        else:d.dismiss()
                    p.on('dialog',on_dialog)
                    try:
                        try:p.reload(wait_until='commit',timeout=4000)
                        except PWError as e:
                            if not expect_warning or accept:raise
                            assert 'ERR_ABORTED' in str(e) or 'Navigation' in str(e) or 'Timeout' in str(e),str(e)
                        p.wait_for_timeout(150)
                    finally:p.remove_listener('dialog',on_dialog)
                    assert ('beforeunload' in prompts)==expect_warning,(label,prompts)
                    if not expect_warning or accept:ready(p)
                def wait_list(p,items,n=1):
                    for _ in range(100):
                        if len(items)>=n:return
                        p.wait_for_timeout(30)
                    raise AssertionError('Expected held state request')
                def recovery_text(p,text):
                    with p.expect_download() as downloaded:p.locator('#saveWarning').click()
                    data=json.loads(Path(downloaded.value.path()).read_text())
                    assert any(r['text']==text for workspace in data['projects'] for r in workspace['lines'])
                a=page()
                # Canonicalize initial default metadata once with an actual
                # controls action; both tabs then have the same baseline.
                reset_defaults(a);flush(a)
                pref(a,'prefKeys');a.locator('#resetKeys').click();flush(a);studio(a)
                click_page(a,"history");click_page(a,"speech")
                a.locator('#turns .turn').nth(1).locator('.clip .listen').click()
                a.wait_for_function("document.querySelectorAll('#turns .clip audio')[0].currentTime>0.1")
                a.locator('#turns .turn').nth(1).locator('.clip .listen').click()
                flush(a);reload(a,'clean after route/audio',False)
                b=page();before_b=b.evaluate('JSON.stringify(project)');requests=[];responses=[]
                b.on('request',lambda r:requests.append(r.post_data_json) if r.method=='POST' and r.url.endswith('/api/state') else None)
                b.on('response',lambda r:responses.append(r.status) if r.url.endswith('/api/state') else None)
                # Reproduce original false-positive path: A saves a newer
                # draft, B merely chooses the already selected workspace.
                first(a).fill('A new authoritative line');flush(a)
                pref(a,'prefAudio');autoplay=a.locator('#autoplay');autoplay.set_checked(not autoplay.is_checked())
                expected_autoplay=autoplay.is_checked();flush(a);studio(a)
                focus=b.locator('#turns textarea').nth(1);focus.focus();focus.evaluate('e=>e.setSelectionRange(3,8)')
                select_same_workspace(b);flush(b)
                assert b.evaluate('JSON.stringify(project)')==before_b and not requests and not b.locator('#saveWarning').count()
                assert focus.evaluate('e=>[e.selectionStart,e.selectionEnd]')==[3,8]
                # Independently exercise storage pruning, not just navigation:
                # actual Reset Parameters on already-default values invokes
                # persist() twice; the stale tab must submit zero state POSTs.
                reset_defaults(b);flush(b)
                assert b.evaluate('JSON.stringify(project)')==before_b and not requests and not b.locator('#saveWarning').count()
                # Settings are mutable objects too. A changed autoplay in
                # its own tab; B resets already-default shortcuts, not an
                # actual preference edit, so no stale settings revision POST.
                pref(b,'prefKeys');old_prefs=b.evaluate('JSON.stringify(prefs)')
                b.locator('#resetKeys').click();flush(b)
                assert b.evaluate('JSON.stringify(prefs)')==old_prefs and not requests and not b.locator('#saveWarning').count()
                studio(b);reload(b,'no false warning after stale no-op',False)
                assert first(b).input_value()=='A new authoritative line' and b.evaluate('prefs.autoplay')==expected_autoplay
                # Reverted edit before debounce is provably unchanged; exercise
                # the real editor input handler twice in one browser event turn.
                n=len(requests);old=first(b).input_value()
                first(b).evaluate("(e,v)=>{for(const text of ['Temporary local edit',v]){e.value=text;e.dispatchEvent(new Event('input',{bubbles:true}));}}",old)
                flush(b);assert len(requests)==n and first(b).input_value()==old
                reload(b,'reverted before send',False)
                # Immediate reload in the SAME event turn as an editor
                # change+revert is a proven no-op, not an unacknowledged
                # request. beforeunload must prune it synchronously.
                n=len(requests);old=first(b).input_value();prompts=[];first(b).click()
                def no_op_dialog(d):prompts.append(d.type);d.accept()
                b.on('dialog',no_op_dialog)
                try:
                    with b.expect_navigation(wait_until='domcontentloaded'):
                        first(b).evaluate("(e,v)=>{for(const text of ['Temporary local edit',v]){e.value=text;e.dispatchEvent(new Event('input',{bubbles:true}));}location.reload()}",old)
                    ready(b)
                finally:b.remove_listener('dialog',no_op_dialog)
                assert not prompts and len(requests)==n and first(b).input_value()==old
                # Actual true conflicting draft must still be protected and
                # recoverable, with another tab's persisted value untouched.
                first(a).fill('A second authoritative line');flush(a)
                first(b).fill('B unsaved text must be retained');b.wait_for_selector('#saveWarning')
                assert responses[-1]==409;reload(b,'true edited conflict',True)
                recovery_text(b,'B unsaved text must be retained')
                reload(b,'accept after recovery export',True,accept=True)
                assert first(b).input_value()=='A second authoritative line'
                # Actual failed write, real standard dialog, successful Retry.
                fail=lambda route:route.fulfill(status=500,json={'error':'Fixture save refused'})
                b.route('**/api/state',fail);first(b).fill('Retry this unsaved text');b.wait_for_selector('#saveWarning')
                reload(b,'true failed autosave',True)
                b.unroute('**/api/state',fail);b.locator('#saveWarning').click();b.wait_for_selector('#saveWarning',state='detached')
                flush(b);reload(b,'retry success',False);assert first(b).input_value()=='Retry this unsaved text'
                # Previously, a tiny keepalive state write could be refused
                # by SQLite after an immediate browser reload with NO
                # prompt, losing the actual textarea. Force a real DB
                # refusal, not a mocked HTTP client result; reload in the
                # same input event turn and choose Stay in Chromium.
                with sqlite3.connect(state/'guppy.db') as db:
                    db.execute("CREATE TRIGGER controlled_small_save_refusal BEFORE UPDATE ON workspaces BEGIN SELECT RAISE(ABORT,'controlled write refusal'); END")
                tiny='Small unconfirmed text must survive reload';prompts=[];n=len(requests);first(b).click()
                def stay(d):prompts.append(d.type);d.dismiss()
                b.on('dialog',stay)
                try:
                    first(b).evaluate("(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));location.reload()}",tiny)
                    b.wait_for_selector('#saveWarning')
                finally:b.remove_listener('dialog',stay)
                assert prompts==['beforeunload'] and first(b).input_value()==tiny,(prompts,first(b).input_value())
                assert len(requests)==n+1 and len(json.dumps(requests[-1],ensure_ascii=False).encode())<60000 and responses[-1]>=400
                # Recovery of the actual failed transaction leaves the
                # same local text available for a normal acknowledged retry.
                with sqlite3.connect(state/'guppy.db') as db:
                    db.execute("DROP TRIGGER controlled_small_save_refusal")
                b.locator('#saveWarning').click();b.wait_for_selector('#saveWarning',state='detached')
                flush(b);reload(b,'small refused write retried and acknowledged',False)
                assert first(b).input_value()==tiny
                # A revert while the earlier different value is in flight
                # cannot be discarded against the old acknowledged snapshot.
                old=first(b).input_value();held=[]
                def hold_two(route):
                    if len(held)<2:held.append(route)
                    else:route.continue_()
                b.route('**/api/state',hold_two)
                first(b).evaluate("(e)=>{e.value='In-flight different text';e.dispatchEvent(new Event('input',{bubbles:true}));window.firstFlushDone=false;void storage.flush().then(()=>window.firstFlushDone=true);}")
                wait_list(b,held);first(b).fill(old);reload(b,'unsaved revert behind writer',True)
                # The beforeunload flush and this explicit caller both
                # await the first ACK. One will launch the second writer;
                # the other must NOT resolve just because dirty is empty.
                b.evaluate("()=>{window.flushProbeDone=false;void storage.flush().then(()=>window.flushProbeDone=true);}")
                held[0].continue_();wait_list(b,held,2);b.wait_for_timeout(100)
                pending=b.evaluate("[window.firstFlushDone,window.flushProbeDone]")
                assert pending==[False,False],('flush resolved while the second actual write was held',pending)
                held[1].continue_();b.unroute('**/api/state',hold_two)
                b.wait_for_function('window.firstFlushDone===true&&window.flushProbeDone===true');flush(b)
                reload(b,'confirmed revert after in-flight write',False);assert first(b).input_value()==old
                # Actual durable native job, no false dirty warning merely
                # because the server is still synthesizing one saved request.
                native_before=len(native_calls)
                b.locator('#turns .turn').nth(1).locator('button[onclick="generate(1)"]').click()
                gate=native_gates.get(timeout=10);b.wait_for_function('busy');flush(b)
                reload(b,'active durable generation',False);assert len(native_calls)==native_before+1
                gate.set();b.wait_for_function('!busy');flush(b);reload(b,'committed generation',False)
                # New shared structured import remains an exact guarded CAS,
                # not an optimistic local edit or an ignored no-op write.
                first(b).fill('');flush(b);first(b).click()
                raw='{Alice} New sentence\n-\n{Bob} Reply'
                b.evaluate('(s)=>navigator.clipboard.writeText(s)',raw);b.keyboard.press('Control+V');b.wait_for_selector('#dialoguePastePreview')
                baseline=b.evaluate('JSON.stringify(lines)');held_import=[];n=len(requests)
                def hold_import(route):
                    if route.request.post_data_json.get('dialogueImport'):held_import.append(route)
                    else:route.continue_()
                b.route('**/api/state',hold_import);b.locator('#pasteApply').click()
                wait_list(b,held_import);b.wait_for_selector('#pasteSaving')
                assert b.evaluate('JSON.stringify(lines)')==baseline
                assert len(requests)==n+1 and requests[-1]['dialogueImport'] is True and len(requests[-1]['voiceLibraryRevision'])==64
                reload(b,'guarded import pending',True)
                b.evaluate("()=>{window.guardFlushDone=false;void storage.flush().then(()=>window.guardFlushDone=true);}")
                b.wait_for_timeout(100);assert not b.evaluate('window.guardFlushDone')
                held_import[0].continue_();b.unroute('**/api/state',hold_import)
                b.wait_for_function('window.guardFlushDone===true');b.wait_for_selector('#pasteSaving',state='detached')
                b.wait_for_function("lines[0].text==='New sentence'&&lines[1].text==='Reply'")
                flush(b);n=len(requests);reset_defaults(b);flush(b);assert len(requests)==n
                reload(b,'guarded import acknowledged',False)
                assert b.evaluate("lines[0].voice") == fixture['alice'] and b.evaluate("lines[1].voice")==fixture['bob']
                # Ordinary large payload still requires real protection.
                # Make a large valid draft by explicit local structured import
                # then use the real editor input handlers to change all rows
                # before its single normal autosave beyond keepalive limit.
                first(b).fill('');flush(b);first(b).click()
                large='\n\n'.join('Block '+str(i)+' '+('x'*3500) for i in range(20))
                b.evaluate('(s)=>navigator.clipboard.writeText(s)',large);b.keyboard.press('Control+V');b.wait_for_selector('#dialoguePastePreview')
                b.locator('#pasteApply').click();b.wait_for_function('lines.length>=20');flush(b)
                held_large=[];sizes=[]
                def hold_large(route):
                    size=len((route.request.post_data or '').encode());sizes.append(size)
                    if size>=60000:held_large.append(route)
                    else:route.continue_()
                b.route('**/api/state',hold_large)
                b.evaluate("""()=>{for(const [i,e] of [...document.querySelectorAll('#turns textarea')].slice(0,20).entries()){e.value='Modified '+i+' '+'y'.repeat(3500);e.dispatchEvent(new Event('input',{bubbles:true}));}}""")
                wait_list(b,held_large);assert max(sizes)>=60000
                reload(b,'large keepalive-ineligible save',True)
                held_large[0].continue_();b.unroute('**/api/state',hold_large);flush(b)
                reload(b,'large write confirmed',False);assert first(b).input_value().startswith('Modified 0 ')
                # Real server commit followed by a lost transport ACK. The
                # editor reverts to the old confirmed text while the request
                # is still in-flight. Retry must *not* prune that uncertain
                # value, and must preserve local recovery on real 409.
                old=first(b).input_value();lost=[]
                def hold_lost(route):
                    if not lost:lost.append(route)
                    else:route.continue_()
                b.route('**/api/state',hold_lost);first(b).fill('Committed but response deliberately lost')
                wait_list(b,lost);first(b).fill(old)
                response=lost[0].fetch();assert response.ok
                lost[0].abort('failed');b.unroute('**/api/state',hold_lost);b.wait_for_selector('#saveWarning')
                n=len(requests);b.locator('#saveWarning').click();b.wait_for_function("document.querySelector('#saveWarning')?.textContent.includes('"+("другой вкладке" if lang=='ru' else "another tab")+"')")
                assert len(requests)>=n+1 and responses[-1]==409
                assert first(b).input_value()==old
                reload(b,'uncertain committed write and local revert',True)
                recovery_text(b,old);reload(b,'reload after recovery',True,accept=True)
                assert first(b).input_value()=='Committed but response deliberately lost'
                # Clean actual browser close has no prompt.
                first(b).click();prompts=[];b.on('dialog',lambda d:(prompts.append(d.type),d.dismiss()))
                b.close(run_before_unload=True)
                for _ in range(30):
                    if b.is_closed():break
                    a.wait_for_timeout(50)
                assert b.is_closed() and not prompts
                ctx.close()
                print(f'PASS {lang}: actual no-op stale tab selection/default/shortcut reset, zero POST/false native warning; reverted before send/in-flight, both flush waiters await second ACK, real small SQLite refusal/Stay + 409/500 recovery, durable job, exact guarded import, large pending write and lost ACK retain native protection',flush=True)
            finally:app.terminate();app.wait(timeout=10)
        browser.close()
finally:native.shutdown();native.server_close()
