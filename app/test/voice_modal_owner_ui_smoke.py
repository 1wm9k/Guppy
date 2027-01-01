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
from nav_ui import click_page

REPO = Path(__file__).resolve().parents[2]
A, B = '1' * 20, '2' * 20


def state_for(server_status):
    items = []
    for key, family in ((A, 'tiny_voca'), (B, 'fish_drama3')):
        c = next(c for c in server_status['catalog'] if c['family'] == family)
        items.append(dict(id=key, family=family, variant=c.get('variant'), quant=c['quant'],
            name=c['name'], file='/fixture/'+c['name'], catalogId=c['id'], size=c['size'],
            tuning=server_status['tuning'], integrity='verified'))
    return dict(server_status, items=items, active=A, family='tiny_voca', task='tts',
                ready=True, phase='ready', changing=False, external=False)


def one(page, events):
    for _ in range(160):
        if events:
            return events.pop(0)
        page.wait_for_timeout(25)
    raise AssertionError('Request or acknowledgement did not arrive')


def run(browser, root, locale):
    fixture = json.loads(subprocess.check_output(
        ['node', str(REPO/'app/test/fixtures/jobs-overview-state.mjs'), str(root), '0']))
    original = fixture['files']['voice']
    with sqlite3.connect(root/'guppy.db') as db:
        raw = db.execute("SELECT value FROM media WHERE kind='voices' AND id=?", (original['id'],)).fetchone()[0]
        ids = [str(uuid.uuid4()) for _ in range(6)]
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

        def details():
            p.locator(f'#modelList button[onclick="modelDetails(\'{B}\')"]').click()

        def dbtext(key):
            with sqlite3.connect(root/'guppy.db') as db:
                return json.loads(db.execute("SELECT value FROM media WHERE kind='voices' AND id=?", (key,)).fetchone()[0])['text']

        for mode, key in zip(('task', 'picker', 'row', 'library', 'delete'), ids):
            status.update(active=A, family='tiny_voca', phase='ready', ready=True, changing=False)
            p.evaluate('refreshModel()')
            click_page(p,"models")
            if mode=='task':
                details()
                p.locator('#useSpeech').click()
            elif mode=='picker':
                p.locator('#modelState').click()
                p.locator(f'#modelPicker button[value="{B}"]').click()
            elif mode=='row':
                p.locator(f'#modelList button[onclick="changeModel(\'load\',{{id:\'{B}\'}})"]').click()
            else:
                click_page(p,"library")
                if mode=='library':
                    p.locator(f'button[onclick="pickLibraryVoice(\'{original["id"]}\')"]').click()
                    p.locator(f'button[onclick^="loadForVoice(\'{B}\'"]').click()
                else:
                    p.locator(f'.vname[onclick*="{ids[-1]}"]').click()
                    p.locator('#removeVoice').click()
                    p.locator('dialog.ask[open] [value=yes]').click()
            req = one(p, manage if mode=='delete' else model)
            if mode=='delete':
                assert req.request.post_data_json['remove'] and req.request.post_data_json['id']==ids[-1]
            else:
                assert req.request.post_data_json=={'action':'load','id':B}
            if mode!='row':
                p.keyboard.press('Escape')
                p.wait_for_function('!dlg.open')
            if mode not in ('library','delete'):
                click_page(p,"library")
            p.locator(f'.vname[onclick*="{key}"]').click()
            field = p.locator('#missingTranscript')
            text = 'Keep exactly: '+locale+' / '+mode
            field.fill(text)
            p.evaluate('window.ownerTestForm=document.querySelector("#editVoice")')
            with sqlite3.connect(root/'guppy.db') as db:
                for verb in ('INSERT','UPDATE'):
                    db.execute(f"""CREATE TRIGGER refusal_{verb} BEFORE {verb} ON media
                    WHEN NEW.kind='voices' BEGIN SELECT RAISE(ABORT,'controlled voice refusal'); END""")
            p.locator('#editVoice button.primary').click()
            pending = one(p, manage)
            assert pending.request.post_data_json['text']==text and field.is_disabled()
            p.keyboard.press('Escape')
            p.wait_for_function('dlg.open && document.querySelector("#editVoice")===window.ownerTestForm')
            previous_voice=p.evaluate('lines[active].voice')
            if mode=='delete':
                req.continue_()
                assert one(p, acks)==200
                p.wait_for_function('id=>!voices.some(v=>v.id===id)', arg=ids[-1])
                with sqlite3.connect(root/'guppy.db') as db:
                    assert db.execute("SELECT id FROM media WHERE kind='voices' AND id=?", (ids[-1],)).fetchone() is None
            else:
                status.update(active=B, family='fish_drama3')
                req.fulfill(json={})
                p.wait_for_function('id=>modelInfo.active===id', arg=B)
            assert p.evaluate('lines[active].voice')==previous_voice, 'stale action reassigned an unrelated line'
            assert p.evaluate('dlg.open && page==="library" && document.querySelector("#editVoice")===window.ownerTestForm')
            assert field.input_value()==text and field.is_disabled()
            pending.continue_()
            assert one(p, acks)==400
            p.wait_for_function('document.querySelector("#editVoice")===window.ownerTestForm && !window.ownerTestForm.voiceDraftSaving')
            assert dbtext(key)=='' and field.input_value()==text and field.is_enabled()
            assert p.locator('dialog[open] .inlineNotice').inner_text()
            with sqlite3.connect(root/'guppy.db') as db:
                for verb in ('INSERT','UPDATE'):
                    db.execute('DROP TRIGGER refusal_'+verb)
            p.locator('#editVoice button.primary').click()
            retry = one(p, manage)
            assert retry.request.post_data_json==pending.request.post_data_json
            retry.continue_()
            assert one(p, acks)==200
            p.wait_for_function('!dlg.open')
            assert dbtext(key)==text and not manage and not model and not acks
            print(f'PASS {locale} {mode}: stale ACK; exact pending form survives SQLite HTTP400; one identical retry HTTP200', flush=True)

        # Details can be replaced while still on Models, even by visually
        # identical Details for the same model. Identity is not title/route.
        click_page(p,"models")
        details()
        p.locator('#useSpeech').click()
        req = one(p, model)
        p.keyboard.press('Escape')
        p.wait_for_function('!dlg.open')
        details()
        p.evaluate('window.newDetails=document.querySelector("dialog .modelMenu")')
        status['fixtureRead']='replace'
        req.fulfill(json={})
        p.wait_for_function("modelInfo.fixtureRead==='replace'")
        assert p.evaluate('dlg.open && page==="models" && dlg.querySelector(".modelMenu")===window.newDetails')

        # An error from the old picker must never paint the new picker’s
        # identical #modelError. A failure from its actual owner still must.
        p.locator('#openFolder').click()
        req = one(p, model)
        p.keyboard.press('Escape')
        p.wait_for_function('!dlg.open')
        details()
        status['fixtureRead']='old-error'
        req.fulfill(status=400, json={'error':'controlled older model failure'})
        p.wait_for_function("modelInfo.fixtureRead==='old-error'")
        assert p.locator('dialog[open] #modelError').inner_text()==''
        assert not p.locator('dialog[open] .inlineNotice').count()
        p.locator('#openFolder').click()
        one(p, model).fulfill(status=400, json={'error':'controlled current model failure'})
        p.wait_for_function('document.querySelector("#modelError")?.textContent.length>0')

        # Original owner still current: ordinary selection closes and routes.
        p.locator('#useSpeech').click()
        req = one(p, model)
        status.update(active=B, family='fish_drama3', ready=True)
        req.fulfill(json={})
        p.wait_for_function('!dlg.open && page==="speech" && studioTask==="tts"')

        # After the first ACK closes *its own* Details, opening and dismissing
        # a new one during loading must also cancel the old task navigation.
        click_page(p,"models")
        details()
        p.locator('#useSpeech').click()
        req = one(p, model)
        status.update(phase='loading', changing=True, ready=False)
        req.fulfill(json={})
        p.wait_for_function('!dlg.open && modelInfo.changing')
        details()
        p.keyboard.press('Escape')
        p.wait_for_function('!dlg.open')
        status.update(phase='ready', changing=False, ready=True)
        p.evaluate('refreshModel()')
        p.wait_for_timeout(900)
        assert p.evaluate('page==="models" && !dlg.open && modelInfo.ready')
        # Positive Library path: the selected voice is applied exactly when
        # the originating chooser and editor line still own the intent.
        status.update(active=A, family='tiny_voca')
        p.evaluate('refreshModel()')
        click_page(p,"library")
        p.locator(f'button[onclick="pickLibraryVoice(\'{original["id"]}\')"]').click()
        p.locator(f'button[onclick^="loadForVoice(\'{B}\'"]').click()
        req = one(p, model)
        status.update(active=B, family='fish_drama3')
        req.fulfill(json={})
        p.wait_for_function('id=>page==="speech" && !dlg.open && lines[active].voice===id', arg=original['id'])
        p.evaluate('storage.flush()')

        # Another real, confirmed synthetic removal finishing after leaving the
        # library must not repaint the editor or report an error for its commit.
        click_page(p,"library")
        p.locator(f'.vname[onclick*="{ids[0]}"]').click()
        p.locator('#removeVoice').click()
        p.locator('dialog.ask[open] [value=yes]').click()
        removal=one(p, manage)
        p.keyboard.press('Escape')
        p.wait_for_function('!dlg.open')
        click_page(p,"speech")
        p.locator('#turns textarea').first.fill('Retain current editor')
        removal.continue_()
        assert one(p, acks)==200
        p.wait_for_function('id=>!voices.some(v=>v.id===id)', arg=ids[0])
        assert p.locator('#turns textarea').first.input_value()=='Retain current editor'
        assert p.evaluate('page==="speech" && !dlg.open')
        assert not errors and not model and not acks, (errors, model, acks)
        assert sum(u.endswith('/api/manage') for u in posts)==12
        assert not [u for u in posts if any(u.endswith('/api/'+r) for r in ('render','enqueue','voice','clone-preview'))]
        print(f'PASS {locale}: same-page replacement, regular navigation, post-ACK replaced-and-closed owner, no hidden inference', flush=True)
        p.close()
    finally:
        app.terminate()
        app.wait(timeout=10)


if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='guppy-voice-modal-owner-') as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        try:
            for locale in ('ru-RU','en-US'):
                run(browser, Path(tmp)/locale, locale)
        finally:
            browser.close()
