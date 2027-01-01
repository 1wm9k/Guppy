"""Both model settings surfaces share one unresolved same-window write.
Actual local Chromium, HTTP and SQLite with the *older* request held before
server arrival. Both directions and actual refusal/retry; no native inference.
"""
import json, os, socket, sqlite3, subprocess, tempfile, time
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route
REPO=Path(__file__).resolve().parents[2]
RUNTIME=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',REPO)).resolve()

def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]

def api(url,end,body=None):
    return json.load(urlopen(Request(url+end,headers={'Content-Type':'application/json'},data=None if body is None else json.dumps(body).encode() if body is not None else None),timeout=10))

def run(browser,root,lang,old_kind,initial_auto,refused):
    ru=lang=='ru';root.mkdir();data=root/'db';dir_a=root/'Initial model folder';dir_b=root/'Older requested folder';dir_c=root/'New explicit folder'
    for d in (dir_a,dir_b,dir_c):d.mkdir()
    offline=root/'loopback.mjs';offline.write_text("const real=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href); if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('outside QA loopback');return real(i,o)}")
    pnum=port();url=f'http://127.0.0.1:{pnum}';env={**os.environ,'STUDIO_DATA':str(data),'PORT':str(pnum),'DRAMA_BIN':str(root/'no-engine'),'DRAMA_URL':''}
    app=subprocess.Popen(['node','--import',str(offline),str(RUNTIME/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for i in range(250):
            try:
                if not api(url,'/api/status')['changing']:break
            except OSError:pass
            time.sleep(.035)
        else:raise RuntimeError('No server')
        initial={'auto':initial_auto,'idle':0,'backend':'auto','dir':str(dir_a)}
        older={**initial,'auto':not initial_auto}
        if old_kind=='settings':older.update(idle=15,backend='cpu',dir=str(dir_b))
        api(url,'/api/model',{'action':'settings',**initial})
        def saved():
            with sqlite3.connect(data/'guppy.db') as d:
                record=json.loads(d.execute("SELECT value FROM config WHERE key='model'").fetchone()[0])
            return {k:record[k] for k in initial}
        assert saved()==initial
        p=browser.new_page(locale='ru-RU' if ru else 'en-US',viewport={'width':1366,'height':768})
        p.set_default_timeout(12000);held=[];replies=[];posts=[];err=[]
        p.on('pageerror',lambda e:err.append(str(e)))
        p.on('request',lambda r:posts.append(r.post_data_json) if r.method=='POST' and r.url.endswith('/api/model') else None)
        p.on('response',lambda r:replies.append((r.request.post_data_json,r.status)) if r.request.method=='POST' and r.url.endswith('/api/model') else None)
        def hold(r):
            if r.request.post_data_json.get('action')==old_kind and not held:held.append(r)
            else:r.continue_()
        p.route('**/api/model',hold)
        p.goto(url);p.wait_for_function('typeof modelInfo!=="undefined" && modelInfo && !modelInfo.changing')
        def startup():
            click_route(p,'settings');p.locator('.prefNav [aria-controls=prefEngine]').click()
            t=p.locator('#loadOnStartup');t.wait_for();return t
        def settings():
            click_route(p,'models');p.locator('#mmSettings').click()
            p.locator('#mmAuto').wait_for()
        def choose(t,value):
            if value:t.check()
            else:t.uncheck()
        def fill(values):
            choose(p.locator('#mmAuto'),values['auto'])
            p.locator('#mmIdle').select_option(str(values['idle']))
            p.locator('#mmBackend').select_option(values['backend'])
            p.locator('#mmDir').fill(values['dir'])
        def fields():
            return dict(auto=p.locator('#mmAuto').is_checked(),idle=int(p.locator('#mmIdle').input_value()),backend=p.locator('#mmBackend').input_value(),dir=p.locator('#mmDir').input_value())
        def durable(values):
            p.wait_for_function('(v)=>!startupPreferenceIntent&&Object.entries(v).every(([k,x])=>modelInfo?.[k]===x)',arg=values)
            assert saved()==values and {k:api(url,'/api/status')[k] for k in values}==values
        def wait_held():
            for _ in range(160):
                if held:return held[0]
                p.wait_for_timeout(25)
            raise AssertionError('No older request')
        def locked_full():
            assert all(p.locator('#'+k).is_disabled() for k in ('mmAuto','mmIdle','mmBackend','mmDir','saveModels'))
            assert p.locator('#saveModels').get_attribute('aria-busy')=='true'
            assert p.locator('#mmSettingsPending').is_visible()
            # Even a direct handler attempt must not enqueue a stale write.
            p.locator('#saveModels').evaluate('e=>e.onclick()')
            assert len(posts)==1
        def locked_engine(t):
            assert t.is_disabled() and t.get_attribute('aria-busy')=='true' and t.is_checked()==older['auto']
            assert p.locator('#startupPreferencePending').is_visible()
            t.evaluate('e=>{e.checked=!e.checked;e.dispatchEvent(new Event("change"))}')
            assert t.is_disabled() and t.is_checked()==older['auto'] and len(posts)==1
        if old_kind=='startup':
            t=startup();assert t.is_checked()==initial_auto;choose(t,older['auto'])
            request=wait_held();assert request.request.post_data_json=={'action':'startup','auto':older['auto']}
            settings();locked_full()
            assert fields()==older and saved()==initial
            # A pre-settlement accepted status is not a POST receipt.
            p.evaluate('refreshModel()');locked_full()
            p.evaluate('window.laterSettings=document.querySelector("#saveModels")')
        else:
            settings();fill(older);p.locator('#saveModels').click()
            request=wait_held();assert request.request.post_data_json=={'action':'settings',**older}
            locked_full();assert fields()==older and saved()==initial
            p.keyboard.press('Escape');p.wait_for_function('!dlg.open')
            # A second full form cannot initiate another request either.
            settings();locked_full();assert fields()==older
            p.keyboard.press('Escape');p.wait_for_function('!dlg.open')
            t=startup();locked_engine(t);p.evaluate('refreshModel()');locked_engine(t)
        if refused:
            with sqlite3.connect(data/'guppy.db') as d:
                d.execute("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END")
        request.continue_()
        accepted=initial if refused else older
        durable(accepted)
        expected=[({'action':old_kind,**({'auto':older['auto']} if old_kind=='startup' else older)},400 if refused else 200)]
        if old_kind=='settings' and not refused:
            expected.append(({'action':'scan','expectedDir':older['dir']},200))
        assert posts==[body for body,_ in expected] and replies==expected,(posts,replies,expected)
        if refused:
            with sqlite3.connect(data/'guppy.db') as d:d.execute('DROP TRIGGER refusal')
        # The second operation is deliberately explicit AFTER reconciliation.
        if old_kind=='startup':
            assert p.evaluate('dlg.open && document.querySelector("#saveModels")===window.laterSettings')
            assert fields()==accepted and p.locator('#saveModels').is_enabled() and not p.locator('#mmSettingsPending').is_visible()
            newer=dict(auto=initial_auto,idle=30,backend='cpu',dir=str(dir_c))
            fill(newer);p.locator('#saveModels').click();p.wait_for_function('!dlg.open')
        else:
            assert t.is_checked()==accepted['auto'] and t.is_enabled() and not p.locator('#startupPreferencePending').is_visible()
            newer={**accepted,'auto':not accepted['auto']}
            choose(t,newer['auto'])
        durable(newer)
        if old_kind=='startup':
            expected.extend([({'action':'settings',**newer},200),({'action':'scan','expectedDir':newer['dir']},200)])
        else:
            expected.append(({'action':'startup','auto':newer['auto']},200))
        assert posts==[body for body,_ in expected] and replies==expected,(posts,replies,expected)
        st=api(url,'/api/status')
        assert not err and not st['ready'] and not st.get('active')
        print(f'PASS {lang} {old_kind}-first initial={int(initial_auto)} old HTTP{400 if refused else 200}: shared visible lock, exact POST order incl. scan only after explicit successful settings, accepted current state, explicit newer write HTTP200 exact SQLite',flush=True)
        p.close()
    finally:app.terminate();app.wait(timeout=10)

if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='guppy-shared-model-settings-') as name,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        try:
            for lang in ('ru','en'):
                for old_kind in ('startup','settings'):
                    for initial_auto in (False,True):
                        for refused in (False,True):
                            run(browser,Path(name)/f'{lang}-{old_kind}-{int(initial_auto)}-{int(refused)}',lang,old_kind,initial_auto,refused)
        finally:browser.close()
