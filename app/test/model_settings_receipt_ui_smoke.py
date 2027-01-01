"""Real local Guppy SQLite and Chromium. No actual model, native load or external network."""
import json,os,socket,sqlite3,subprocess,tempfile,time
from pathlib import Path
from urllib.request import Request,urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def req(url,end,b=None):return json.load(urlopen(Request(url+end,data=json.dumps(b).encode() if b is not None else None,headers={"Content-Type":"application/json"}),timeout=6))
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in ("ru","en"):
        ru=lang=="ru"
        with tempfile.TemporaryDirectory(prefix="guppy-model-settings-ui-") as raw:
            root=Path(raw);data=root/"data";before=root/"before";after=root/"after";before.mkdir();after.mkdir()
            guard=root/"loopback.mjs";guard.write_text("const real=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href); if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('outside QA loopback');return real(i,o)}")
            port=freeport();url=f"http://127.0.0.1:{port}";env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(data),"GUPPY_ENGINE_PORT":str(freeport()),"DRAMA_URL":"","DRAMA_BIN":subprocess.check_output(["which","node"],text=True).strip()}
            def launch():
                app=subprocess.Popen(["node","--import",str(guard),str(repo/"app/server.mjs")],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                for _ in range(250):
                    try:
                        if req(url,"/api/install")["ready"] and not req(url,"/api/status")["changing"]:return app
                    except OSError:pass
                    time.sleep(.025)
                app.terminate();app.wait(timeout=10);raise RuntimeError("Guppy unavailable")
            a=dict(auto=False,backend="auto",idle=0,dir=str(before));b=dict(auto=True,backend="cpu",idle=15,dir=str(after))
            app=launch();p=browser.new_page(locale="ru-RU" if ru else "en-US",viewport={"width":1366,"height":768});p.set_default_timeout(12000);errors=[];p.on("pageerror",lambda e:errors.append(str(e)))
            try:
                req(url,"/api/model",dict(action="settings",**a))
                db=sqlite3.connect(data/"guppy.db",timeout=6)
                def saved():
                    return json.loads(db.execute("SELECT value FROM config WHERE key='model'").fetchone()[0])
                def same(expected):
                    assert {k:saved()[k] for k in expected}==expected
                    s=req(url,"/api/status");assert {k:s[k] for k in expected}==expected
                    assert not s.get("active") and not s["changing"]
                def deny():db.execute("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END");db.commit()
                def allow():db.execute("DROP TRIGGER refusal");db.commit()
                def fault_text():return "Не удалось сохранить настройки модели" if ru else "Could not save model settings"
                p.goto(url);p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo && !modelInfo.external && !modelInfo.changing");same(a)
                p.locator('nav [data-page="models"]').click();p.locator("#mmSettings").click()
                p.locator("#mmAuto").check();p.locator("#mmIdle").select_option("15");p.locator("#mmBackend").select_option("cpu");p.locator("#mmDir").fill(str(after))
                deny();p.locator("#saveModels").click();p.wait_for_function("(x)=>document.querySelector('#modelError')?.textContent.includes(x)",arg=fault_text())
                p.wait_for_function("!startupPreferenceIntent && !document.querySelector('#saveModels').disabled")
                assert p.locator("dialog").is_visible() and p.locator("#saveModels").is_enabled()
                assert p.locator("#mmAuto").is_checked() and p.locator("#mmDir").input_value()==str(after)
                same(a)
                allow();p.locator("#saveModels").click();p.wait_for_function("!dlg.open && modelInfo.auto && modelInfo.backend==='cpu'");same(b)
                p.locator('nav [data-page="settings"]').click();p.locator('.prefNav [aria-controls="prefEngine"]').click();p.locator("#loadOnStartup").wait_for()
                deny();p.locator("#loadOnStartup").uncheck();p.wait_for_function("(x)=>document.querySelector('#toast').textContent.includes(x)",arg=fault_text())
                p.wait_for_function('document.querySelector("#loadOnStartup").checked&&!document.querySelector("#loadOnStartup").disabled')
                assert p.locator("#loadOnStartup").is_checked() and p.locator("#loadOnStartup").is_enabled();same(b)
                allow();p.locator("#loadOnStartup").uncheck();p.wait_for_function("!modelInfo.auto && !document.querySelector('#loadOnStartup').disabled");same(dict(b,auto=False))
                app.terminate();app.wait(timeout=10);app=launch();p.reload();p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.backend==='cpu' && !modelInfo.auto")
                same(dict(b,auto=False));assert not errors,errors;db.close()
                print(f"PASS {lang} real SQLite refusal visible; full settings draft/checkbox preserved, startup toggle reverted, explicit retry, true restart, no model load",flush=True)
            finally:p.close();app.terminate();app.wait(timeout=10)
    browser.close()
