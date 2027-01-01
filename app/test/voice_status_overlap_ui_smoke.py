"""Model ACKs may update status but cannot own a later modal or discard a draft.
Real Chromium, Guppy + SQLite, generated fixture WAV; only model responses are mocked.
"""
import json
import os
import socket
import sqlite3
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

# Reuse exact model status schema and request waiting helper from the
# ownership regression rather than duplicating them.
from voice_modal_owner_ui_smoke import REPO, A, B, state_for, one

def run(browser, root, locale, scenario):
    fixture = json.loads(subprocess.check_output(
        ['node', str(REPO/'app/test/fixtures/jobs-overview-state.mjs'), str(root), '0']))
    original = fixture['files']['voice']
    with sqlite3.connect(root/'guppy.db') as db:
        raw = db.execute("SELECT value FROM media WHERE kind='voices' AND id=?", (original['id'],)).fetchone()[0]
        ids = [str(uuid.uuid4()) for _ in range(3)]
        for idx, key in enumerate(ids):
            voice = dict(json.loads(raw), id=key, name=f'Untranscribed {idx}', text='', source='import')
            voice.pop('take', None)
            db.execute("INSERT INTO media(kind,id,created,value) VALUES(?,?,?,?)",
                       ('voices', key, time.time_ns()//1000000+idx, json.dumps(voice)))
            (root/'voices'/f'{key}.wav').write_bytes(Path(original['file']).read_bytes())
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        url = f'http://127.0.0.1:{sock.getsockname()[1]}'
    env = dict(os.environ, PORT=url.rsplit(':',1)[1], STUDIO_DATA=str(root),
               DRAMA_URL='', DRAMA_BIN=str(root/'missing-engine'))
    app = subprocess.Popen(['node', str(REPO/'app/server.mjs')], env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(250):
            try:
                status = state_for(json.load(urlopen(url+'/api/status', timeout=.3)))
                break
            except OSError:
                time.sleep(.03)
        else:
            raise RuntimeError('No Guppy server')

        p = browser.new_page(locale=locale, viewport={'width':1366,'height':768})
        p.set_default_timeout(10000)
        errors, model, manage, acks, posts = [], [], [], [], []
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.on('request', lambda req: posts.append(req.url) if req.method=='POST' else None)
        p.on('response', lambda r: acks.append(r.status) if r.url.endswith('/api/manage') else None)
        p.route('**/api/status', lambda r: r.fulfill(json=status))
        p.route('**/api/model', lambda r: model.append(r))
        p.route('**/api/manage', lambda r: manage.append(r))
        p.goto(url)
        p.wait_for_selector('#turns textarea')
        p.wait_for_function('id=>modelInfo?.active===id', arg=A)

        # Positive route uses existing complete transcript.
        target=original['id']
        p.locator('nav [data-page=library]').click()
        p.locator(f'article button[onclick="pickLibraryVoice(\'{target}\')"]').click()
        p.locator(f'dialog[open] button[onclick^="loadForVoice(\'{B}\'"]').click()
        lagged=one(p,model)
        assert lagged.request.post_data_json=={'action':'load','id':B}
        # Let the normal application's status poll naturally interleave with
        # the chooser's own refresh after successful model ACK. Control only
        # timing of these valid HTTP status replies, not the application JS.
        states=[]; status.update(active=B,family='fish_drama3',ready=True,phase='ready',changing=False)
        p.route('**/api/status',lambda r:states.append(r))
        before=p.evaluate('modelRevision')
        lagged.fulfill(json={})
        p.wait_for_function('!dlg.open')
        for _ in range(320):
            if len(states)>=2:break
            p.wait_for_timeout(25)
        assert len(states)>=2,('No natural status poll overlapped',len(states))
        assert p.evaluate('modelRevision')>=before+2
        # The earlier chooser refresh must not be interpreted as a model
        # error simply because the newer poll has not yet finished.
        # Also prove the inverse delivery order: a hung superseded
        # response cannot prevent the already accepted newer result.
        earlier=states.pop(0)
        if scenario!='latest-first':earlier.fulfill(json=status)
        p.wait_for_timeout(200)
        afterFirst=p.evaluate('({page,active:modelInfo.active,notice:$("#toast").textContent,dialog:dlg.open,voice:lines[active].voice,rev:modelRevision})')
        assert afterFirst['page']=='library' and afterFirst['active']==A and not afterFirst['notice'] and not afterFirst['dialog'],afterFirst
        assert afterFirst['voice']!=target
        if scenario=='leave':
            p.locator(f'.vname[onclick*="{ids[0]}"]').click()
            p.locator('#missingTranscript').fill('Keep pending user text')
            p.evaluate('window.laterForm=document.querySelector("#editVoice")')
        if scenario=='hung-status':
            p.wait_for_function('document.querySelector("#toast").textContent.includes("Could not confirm") || document.querySelector("#toast").textContent.includes("Не удалось подтвердить")',timeout=20000)
            states.pop(0).fulfill(json=status)
            p.wait_for_function('id=>modelInfo.active===id',arg=B)
            assert p.evaluate('id=>page==="library" && lines[active].voice!==id',arg=target)
        elif scenario=='failed-status':
            states.pop(0).fulfill(status=503,json={'error':'controlled missing status'})
            p.wait_for_function('document.querySelector("#toast").textContent.includes("controlled missing status")')
            assert p.evaluate('([a,target])=>page==="library" && modelInfo.active===a && lines[active].voice!==target',arg=[A,target])
        else:
            states.pop(0).fulfill(json=status)
            p.wait_for_function('id=>modelInfo.active===id',arg=B)
            if scenario in ('complete','latest-first'):
                p.wait_for_function('id=>page==="speech" && lines[active].voice===id && !dlg.open',arg=target)
            else:
                assert p.evaluate('page==="library" && dlg.open && document.querySelector("#editVoice")===window.laterForm')
                assert p.locator('#missingTranscript').input_value()=='Keep pending user text'
                assert p.evaluate('id=>lines[active].voice!==id',arg=target)
        if scenario=='latest-first':
            earlier.fulfill(json=status)
            p.wait_for_timeout(100)
            assert p.evaluate('id=>page==="speech" && lines[active].voice===id',arg=target)
        for r in states:r.fulfill(json=status)
        print(f'PASS {locale} {scenario}: natural overlapping valid model status reads; no false unavailable, stale owner hand-off or hidden inference',flush=True)
        assert not errors,errors
        assert not [u for u in posts if any(u.endswith('/api/'+r) for r in ('render','enqueue','voice','clone-preview'))]
        p.close()
    finally:
        app.terminate();app.wait(timeout=10)
if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='guppy-keel-repro-') as tmp,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        try:
            for locale in ('ru-RU','en-US'):
                for scenario in ('complete','latest-first','leave','failed-status','hung-status'):
                    run(browser,Path(tmp)/f'{locale}-{scenario}',locale,scenario)
        finally:browser.close()
