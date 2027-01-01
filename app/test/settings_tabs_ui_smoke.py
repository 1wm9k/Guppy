"""Actual settings subsection navigation, keyboard, persisted selection, all locales."""
import os,socket,json,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
ids=["prefUI","prefEngine","prefAudio","prefKeys","prefData","prefDiagnostics","prefUpdate"]
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def shot(p,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        d=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);d.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(d/name))
def layout(p,expected):
    rows=p.locator(".prefNav button").evaluate_all("""bs=>Object.values(bs.reduce((acc,b)=>{const y=Math.round(b.getBoundingClientRect().top);(acc[y]??=[]).push(b.innerText);return acc},{}))""")
    assert [len(row) for row in rows]==expected,rows
    assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    nav=p.locator(".prefNav");assert nav.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
    for button in nav.locator("button").all():
        assert button.bounding_box()["height"]>=44
        assert button.evaluate("""b=>{if(b.scrollWidth>b.clientWidth+1)return false;const range=document.createRange();range.selectNodeContents(b);const box=b.getBoundingClientRect();return [...range.getClientRects()].every(r=>r.left>=box.left-1&&r.right<=box.right+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1)}""")
with tempfile.TemporaryDirectory(prefix="guppy-settings-tabs-") as raw,sync_playwright() as pw:
    temp=Path(raw);url="http://127.0.0.1:"+str(port())
    process=subprocess.Popen(["node",str(server)],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(temp/"data"),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")},stdout=subprocess.DEVNULL)
    try:
        for i in range(160):
            try:
                if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("Server unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";c=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1440,"height":900})
            p=c.new_page();p.set_default_timeout(12000);errors=[];model_actions=[]
            p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:model_actions.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or r.url.endswith(("/api/backup","/api/update/check","/api/update/prepare"))) else None)
            p.goto(url);p.locator("#turns textarea").first.wait_for();p.locator('nav [data-route="settings"]').click();p.locator(".prefNav").wait_for()
            group=p.locator(".prefNav");assert group.get_attribute("aria-label")==("Разделы настроек" if ru else "Settings sections")
            assert group.locator("button").count()==7
            assert p.locator("#prefUI").bounding_box()["width"]==640
            for width,height,expected in [(1440,900,[7]),(1024,680,[7]),(680,844,[3,3,1]),(390,844,[2,2,2,1]),(320,844,[2,2,2,1])]:
                p.set_viewport_size({"width":width,"height":height});p.wait_for_timeout(70);layout(p,expected)
                shot(p,f"settings-tabs-{lang}-{width}.png")
            # Exercise all native tab buttons in order using keyboard; each
            # opens only its own existing section and focus remains stable.
            group.locator("button").first.focus()
            for i,id in enumerate(ids):
                button=group.locator(f'button[aria-controls="{id}"]')
                assert button.evaluate("e=>e===document.activeElement")
                p.keyboard.press("Enter")
                assert button.get_attribute("aria-pressed")=="true" and p.locator("#"+id).is_visible()
                assert group.locator('[aria-pressed="true"]').count()==1
                for other in ids:
                    if other!=id:assert p.locator("#"+other).is_hidden()
                if i<len(ids)-1:p.keyboard.press("Tab")
            p.locator("#diagnostics").count()  # Optional internal section, not a model action.
            p.reload();group.wait_for();assert group.locator('[aria-pressed="true"]').get_attribute("aria-controls")=="prefUpdate"
            layout(p,[2,2,2,1]);assert not errors and not model_actions,(errors,model_actions)
            c.close();print("PASS",lang,"one row 1440/1024, balanced 680/390/320, all labels fit, keyboard all 7, exact persisted section, no model/backup/update action",flush=True)
        browser.close()
    finally:process.terminate();process.wait(timeout=10)
