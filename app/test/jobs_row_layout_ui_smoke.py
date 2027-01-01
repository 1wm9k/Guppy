"""Actual Guppy Chromium layout regression for long active Jobs status labels.

Uses the actual persisted Jobs fixture and one explicitly simulated cancellation
snapshot on the existing GET route, solely to exercise the real UI. No native
inference, model downloads, user media, or backend state changes.
"""
import json, os, socket, subprocess, tempfile, time, uuid
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

repo = Path(__file__).resolve().parents[2]
shots = os.environ.get("GUPPY_TEST_UI_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)

def req(url, endpoint):
    return json.load(urlopen(url + endpoint, timeout=10))

# Range geometry detects breaks *inside* words, not acceptable wrapping at spaces.
word_breaks = r"""e => {
    const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),r=document.createRange(),bad=[];
    while(walker.nextNode()) {
        const node=walker.currentNode;
        for(const m of node.textContent.matchAll(/\S+/g)) {
            r.setStart(node,m.index);r.setEnd(node,m.index+m[0].length);
            if(new Set([...r.getClientRects()].filter(b=>b.width>0).map(b=>Math.round(b.top))).size>1)bad.push(m[0]);
        }
    }
    return bad;
}"""
problems = []
with tempfile.TemporaryDirectory(prefix="guppy-jobs-layout-") as raw, sync_playwright() as pw:
    temp = Path(raw)
    root = temp / "state"
    subprocess.check_output(["node", str(repo / "app/test/fixtures/jobs-overview-state.mjs"), str(root), "3"])
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    env = {**os.environ, "PORT":str(port), "STUDIO_DATA":str(root), "DRAMA_URL":"", "DRAMA_BIN":str(temp / "no-engine")}
    app = subprocess.Popen(["node", str(repo / "app/server.mjs")], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for i in range(250):
            try:
                if req(url,"/api/install")["ready"]:break
            except OSError:pass
            time.sleep(.04)
        else:raise RuntimeError("Guppy unavailable")
        browser = pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
        for lang in ("ru", "en"):
            ru = lang == "ru"
            context = browser.new_context(locale="ru-RU" if ru else "en-US", color_scheme="light" if ru else "dark", viewport={"width":1366,"height":768})
            page = context.new_page(); page.set_default_timeout(12000)
            errors=[];model_actions=[]
            page.on("pageerror", lambda e:errors.append(str(e)))
            page.on("request", lambda r:model_actions.append(r.url) if r.method=="POST" and r.url.endswith("/api/model") else None)
            page.goto(url); page.wait_for_selector("#turns textarea")
            draft = "Мой черновик" if ru else "My draft"
            page.locator("#turns textarea").first.fill(draft)
            # Keep actual retained data, use a single active ASR row with the
            # production cancellation state/summary. No impossible parallel jobs.
            layout_id = str(uuid.uuid4())
            layout = req(url,"/api/jobs-overview?activeLimit=24&recentLimit=24")
            layout["summary"].update(queued=0,running=0,stopping=0,cancelling=1,total=1,otherBusy=False,observedAt=int(time.time()*1000)+10000)
            layout["active"]={"total":1,"items":[{"id":layout_id,"task":"asr","state":"cancelling","live":True,"name":"Recording fixture","modelKey":"1234567890abcdef1234","sourceKind":"tool-outputs"}]}
            page.route("**/api/jobs-overview?*",lambda r:r.fulfill(json=layout))
            for width in (1366,390,320):
                page.set_viewport_size({"width":width,"height":844 if width<600 else 768})
                page.locator("#queueBadge").click()
                active = page.locator(f'[data-job-id="{layout_id}"][data-job-state="cancelling"]')
                active.wait_for(); page.evaluate("document.fonts.ready")
                assert active.locator("strong").inner_text()==("Расшифровка" if ru else "Transcribe")
                assert active.locator(".jobsState").inner_text().strip()==("Отмена · ждём завершения" if ru else "Cancelling · waiting for request")
                assert page.locator("#jobsActiveCount").inner_text().endswith("1/1")
                assert page.locator("#jobsOverviewNotice").inner_text().endswith("1")
                assert not any(x in page.locator("#jobsOverview").inner_text() for x in ["PRIVATE_PROMPT_DO_NOT_EXPOSE","RAW_ERROR_DO_NOT_EXPOSE","/private/","%"])
                if shots:page.screenshot(path=str(Path(shots)/f"jobs-cancelling-{lang}-{width}.png"))
                for head in page.locator(".jobsRowHead:visible").all():
                    for selector in ("strong", ".jobsState"):
                        split=head.locator(selector).evaluate(word_breaks)
                        if split:problems.append((lang,width,selector,"mid-word break",split))
                    if not head.evaluate("e=>e.scrollWidth<=e.clientWidth+1"):problems.append((lang,width,"header overflow"))
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                assert page.locator("dialog").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                assert page.locator("#jobs").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
                if width<600:
                    for b in page.locator(".jobsRecentTabs button").all():assert b.bounding_box()["height"]>=44
                page.locator("#jobsFileTab").click();assert page.locator("#jobsFileSection").is_visible()
                for head in page.locator("#jobsFileList .jobsRowHead").all():
                    if not head.evaluate("e=>e.scrollWidth<=e.clientWidth+1"):problems.append((lang,width,"retained file header overflow"))
                page.keyboard.press("Escape");page.wait_for_selector("#jobsOverview",state="detached")
                assert page.locator("#queueBadge").evaluate("e=>document.activeElement===e")
                assert page.locator("#turns textarea").first.input_value()==draft
                print(lang,width,"synthetic active cancellation and actual retained rows, focus/draft retained",flush=True)
            assert not errors and not model_actions,(errors,model_actions)
            context.close()
        browser.close()
    finally:
        app.terminate();app.wait(timeout=10)
assert not problems, problems
print("PASS real Jobs row layout RU/EN 1366/390/320: no mid-word breaks or overflow, 44px retained-tab targets, draft/focus and existing status intact")
