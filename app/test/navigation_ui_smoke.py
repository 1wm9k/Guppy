"""Real server/Chromium, no engine/weights. Guarded routes, not mocked navigation."""
import json,os,socket,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route,group_toggle,mobile_task
repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
routes={"tts":"#turns textarea","asr":"#asrRun","vad":"#toolRun","s2s":"#isolationRun","diar":"#diarRun","spk":"#similarityRun","vc":"#conversionRun","sep":"#separationRun","restore":"#restorationRun","align":"#alignmentRun","design":".createHeader","library":"#voiceSearch","history":"#query","models":"#modelPanel","settings":".preferences"}
def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def select(p,key):
    click_route(p,key)
    p.wait_for_function("currentRoute()==="+json.dumps(key))
    p.locator(routes[key]).first.wait_for()
    leaf=p.locator(f'nav [data-route="{key}"]')
    assert leaf.evaluate("e=>e.classList.contains('selected')")
    current=p.locator('nav [aria-current="page"]')
    assert current.count()==int(leaf.is_visible())
    if leaf.is_visible():assert current.get_attribute("data-route")==key
def shot(p,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        d=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);d.mkdir(parents=True,exist_ok=True)
        p.screenshot(path=str(d/name))
with tempfile.TemporaryDirectory(prefix="guppy-nav-ui-") as directory,sync_playwright() as pw:
    temp=Path(directory);root=temp/"data"
    subprocess.run(["node",str(repo/"app/test/fixtures/jobs-overview-state.mjs"),str(root),"0"],check=True,stdout=subprocess.DEVNULL)
    url="http://127.0.0.1:"+str(port())
    process=subprocess.Popen(["node",str(server)],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")},stdout=subprocess.DEVNULL)
    try:
        for i in range(160):
            try:
                if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("Server unavailable")
        browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ["ru","en"]:
            ru=lang=="ru";ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1440,"height":900})
            p=ctx.new_page();p.set_default_timeout(12000);errors=[];model_actions=[];p.on("pageerror",lambda e:errors.append(str(e)))
            p.on("request",lambda r:model_actions.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or r.url.endswith("/start") or r.url.endswith("/api/job")) else None)
            p.goto(url);p.locator("#turns textarea").first.wait_for()
            p.evaluate("""()=>{const actual=show;window.transitions=[];show=(next)=>{window.transitions.push([next,studioTask,toolOperation]);return actual(next);};}""")
            assert p.locator('nav [data-route]').count()==15
            assert p.locator('nav [data-group="tools"] [data-route]').count()==8
            dialogue=p.locator("#turns textarea").first;draft="Черновик TTS" if ru else "Dialogue draft"
            dialogue.fill(draft);p.evaluate("storage.flush()")
            for key in ["asr","vad","s2s","diar","spk","vc","sep","restore","align","tts"]:
                before=p.evaluate("transitions.length");select(p,key);assert p.evaluate("transitions.length")==before+1,(key,p.evaluate("transitions"))
            assert dialogue.input_value()==draft
            for key in ["library","history","models","settings"]:
                select(p,key)
            p.keyboard.press("Escape");p.locator("#modelPanel").wait_for();assert p.evaluate("currentRoute()==='models'")
            select(p,"tts");assert dialogue.input_value()==draft
            shot(p,f"tts-{lang}.png")
            before=p.evaluate("transitions.length");select(p,"tts");assert p.evaluate("transitions.length")==before
            select(p,"asr");p.locator("#asrText").fill("Independent ASR manual draft")
            select(p,"vad");select(p,"asr");assert p.locator("#asrText").input_value()=="Independent ASR manual draft"
            toggle=group_toggle(p,"studio");toggle.click();assert toggle.get_attribute("aria-expanded")=="false"
            assert ("Расшифровка" if ru else "Transcribe") in toggle.get_attribute("aria-label")
            assert p.locator('nav [data-route="asr"]').is_hidden()
            select(p,"tts");assert dialogue.input_value()==draft
            select(p,"design");p.locator('.createHeader button[onclick="createTab(\'clone\')"]').click();form=p.locator(".cloneForm");form.wait_for()
            name=form.locator('input[name="title"]');name.fill("Uncommitted voice");name.evaluate("e=>e.setSelectionRange(2,8)")
            state=p.evaluate("sessionStorage.guppyNavigation")
            p.evaluate("window.originalVoice=document.querySelector('.cloneForm')")
            click_route(p,"spk");p.locator("dialog.voiceDraftAsk[open]").wait_for()
            assert p.evaluate("currentRoute()==='design' && studioTask==='tts' && sessionStorage.guppyNavigation === "+json.dumps(state))
            p.locator("dialog.voiceDraftAsk button[value=cancel]").click();p.locator("dialog.voiceDraftAsk").wait_for(state="detached")
            assert p.evaluate("document.querySelector('.cloneForm')===originalVoice") and name.input_value()=="Uncommitted voice"
            assert name.evaluate("e=>document.activeElement===e&&e.selectionStart===2&&e.selectionEnd===8")
            click_route(p,"spk");p.locator("dialog.voiceDraftAsk button[value=yes]").click()
            p.locator("#similarityRun").wait_for();assert p.evaluate("currentRoute()==='spk'")
            group_toggle(p,"tools").click();assert group_toggle(p,"tools").get_attribute("aria-expanded")=="false"
            select(p,"asr")
            if p.locator("#asrSave").is_enabled():p.locator("#asrSave").click()
            p.wait_for_function("asrSnapshot.result?.editedText==='Independent ASR manual draft'")
            select(p,"spk");p.reload();p.locator("#similarityRun").wait_for()
            assert group_toggle(p,"tools").get_attribute("aria-expanded")=="true"
            group_toggle(p,"tools").click();p.reload();p.locator("#similarityRun").wait_for()
            assert group_toggle(p,"tools").get_attribute("aria-expanded")=="false"
            other=ctx.new_page();other.goto(url);other.locator("#turns textarea").first.wait_for();assert other.evaluate("currentRoute()")=="tts";other.close()
            p.locator("#navToggle").click();assert p.evaluate("document.body.classList.contains('compactNav')")
            toggle=group_toggle(p,"tools");toggle.focus();p.keyboard.press("Enter")
            assert toggle.get_attribute("aria-expanded")=="true" and p.locator('nav [data-route="spk"]').evaluate("e=>e===document.activeElement")
            p.keyboard.press("Escape");assert toggle.get_attribute("aria-expanded")=="false" and toggle.evaluate("e=>e===document.activeElement")
            toggle.click();shot(p,f"compact-{lang}.png")
            # Keyboard selection follows ordinary tab order (real button,
            # not a simulated menu). From current SPK, next leaf is VC.
            p.keyboard.press("Tab");assert p.locator('nav [data-route="vc"]').evaluate("e=>e===document.activeElement")
            p.keyboard.press("Enter");p.locator("#conversionRun").wait_for();assert p.evaluate("currentRoute()==='vc'")
            select(p,"align")
            assert toggle.get_attribute("aria-expanded")=="false"
            p.locator("#navToggle").click()
            for width,height in [(1920,1080),(1024,680),(390,844),(320,440)]:
                p.set_viewport_size({"width":width,"height":height});p.wait_for_timeout(70)
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),(lang,width)
                if width<=850:
                    if width==390:assert group_toggle(p,"library").evaluate("e=>e===document.activeElement")
                    assert mobile_task(p).is_visible() and mobile_task(p).inner_text()==p.evaluate("routeTitle()")
                    toggle=group_toggle(p,"tools");assert toggle.bounding_box()["height"]>=44
                    if width==320:
                        toggle.focus();p.keyboard.press("Enter")
                    else:toggle.click()
                    popup=p.locator("#navGroup-tools");assert popup.is_visible()
                    for b in popup.locator("button").all():assert b.bounding_box()["height"]>=44
                    if height==440:assert popup.evaluate("e=>e.scrollHeight>e.clientHeight")
                    def visible_focus():
                        p.wait_for_function("""()=>{const popup=document.querySelector('#navGroup-tools'),row=document.activeElement;if(!popup.contains(row))return false;
                          const b=popup.getBoundingClientRect(),r=row.getBoundingClientRect();return r.top>=b.top+popup.clientTop-1&&r.bottom<=b.top+popup.clientTop+popup.clientHeight+1}""")
                    assert p.locator('nav [data-route="align"]').evaluate("e=>e===document.activeElement")
                    visible_focus()
                    if width==390:
                        # Keep a genuine open popup while shrinking; the
                        # bottom leaf must be fully visible without scrolling
                        # the document or underlying tool workspace.
                        before=p.evaluate("({doc:document.scrollingElement.scrollTop,workspace:document.querySelector('.asrStudio').scrollTop})")
                        p.set_viewport_size({"width":320,"height":440});visible_focus()
                        assert p.evaluate("({doc:document.scrollingElement.scrollTop,workspace:document.querySelector('.asrStudio').scrollTop})")==before
                        popup.evaluate("e=>e.scrollTop=0");p.evaluate("syncNavigation()")
                        assert popup.evaluate("e=>e.scrollTop")==0,"ordinary repaint stole manual scroll"
                        p.set_viewport_size({"width":390,"height":844});p.wait_for_timeout(70);visible_focus()
                    shot(p,f"mobile-{lang}-{width}.png");p.keyboard.press("Escape")
                    assert not popup.is_visible() and mobile_task(p).is_visible()
                    shot(p,f"mobile-closed-{lang}-{width}.png")
                    select(p,"asr");assert p.locator("#asrText").input_value()=="Independent ASR manual draft"
                    select(p,"align")
                else:
                    for group in ["studio","tools","library"]:
                        t=group_toggle(p,group)
                        if t.get_attribute("aria-expanded")=="false":t.click()
                    assert p.locator('nav [data-route="settings"]').is_visible() and p.locator('nav [data-route="models"]').is_visible()
                    assert p.locator("#navGroups").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                    # At both expanded breakpoints, the group title fits
                    # the real font in one line; no orphan letters/clipping.
                    group_label=group_toggle(p,"tools").locator(".navGroupNarrow:visible,.navGroupLabel:visible")
                    assert group_label.evaluate("e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().height<23"),(lang,width)

                    history=p.locator('nav [data-route="history"]');history.focus()
                    p.wait_for_function("""()=>{const hit=document.querySelector('[data-route=history]').getBoundingClientRect(),scroll=document.querySelector('#navGroups').getBoundingClientRect();return hit.top>=scroll.top-1&&hit.bottom<=scroll.bottom+1}""")
                    shot(p,f"expanded-{lang}-{width}.png")
            assert not errors and not model_actions,(errors,model_actions)
            ctx.close();print("PASS",lang,"all 15 routes, 10 studio tasks once, no model start, Voice Stay/Discard, per-result ASR preservation, persisted collapse, compact/mobile keyboard and 4 viewports",flush=True)
        browser.close()
    finally:process.terminate();process.wait(timeout=10)
