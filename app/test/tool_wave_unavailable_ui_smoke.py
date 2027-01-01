"""Actual output GET404 after a previously verified paused PCM wave.
Synthetic local recordings only; no native inference or simulated missing response.
"""
import hashlib,json,os,socket,subprocess,tempfile,time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_route
repo=Path(__file__).resolve().parents[2]
server=Path(os.environ.get("GUPPY_TEST_PACKAGED_APP",str(repo/"app")))/"server.mjs"
tasks=[("vc","conversionOutputAudio","conversionExport","conversionOutputStatus","conversionRecent"),
       ("s2s","isolationOutputAudio","isolationExport","isolationOutputStatus","isolationRecent"),
       ("sep","separationTrackAudio1","separationExport1","separationTrackStatus1","separationRecent"),
       ("sep","separationTrackAudio2","separationExport2","separationTrackStatus2","separationRecent"),
       ("restore","restorationOutputAudio","restorationExport","restorationOutputStatus","restorationRecent")]
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def hashes(root):return {str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in root.glob("*/*.wav")}
def visible(p,aid):
    return p.evaluate("""id=>{const a=document.getElementById(id),s=toolWaveStates.get(a);return !!s?.wave&&!s.view.hidden&&!s.view.querySelector('svg').hasAttribute('hidden')&&s.view.getBoundingClientRect().height>0}""",aid)
def ready(p,aid):
    a=p.locator("#"+aid);a.wait_for()
    # The native player may already be visible while its preceding lazy
    # waveform is above the viewport. Explicitly reveal the actual waveform.
    view=a.locator("xpath=preceding-sibling::*[1]");view.wait_for(state="attached");assert view.get_attribute("class")=="toolWaveOverview";view.scroll_into_view_if_needed()
    p.wait_for_function("""id=>{const a=document.getElementById(id),s=toolWaveStates.get(a);return !!s?.wave&&!s.view.hidden&&!s.view.querySelector('svg').hasAttribute('hidden')&&a.paused&&!a.error&&a.readyState>=2&&a.buffered.length&&a.buffered.end(a.buffered.length-1)>=a.duration-.002}""",arg=aid)
    return a
with tempfile.TemporaryDirectory(prefix="guppy-wave-unavailable-") as raw,sync_playwright() as pw:
    temp=Path(raw);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for loc in ["ru-RU","en-US"]:
        root=temp/loc;subprocess.run(["node",str(repo/"app/test/fixtures/tool-layout-state.mjs"),str(root)],check=True,stdout=subprocess.DEVNULL)
        original=hashes(root);url="http://127.0.0.1:"+str(port());guard=temp/(loc+"-offline.mjs")
        guard.write_text("const actual=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href);if(u.hostname!=='127.0.0.1')throw Error('offline synthetic QA');return actual(i,o)}")
        process=subprocess.Popen(["node","--import",str(guard),str(server)],env={**os.environ,"PORT":url.split(":")[-1],"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
        try:
            for i in range(160):
                try:
                    if json.load(urlopen(url+"/api/install",timeout=.5))["ready"]:break
                except OSError:pass
                time.sleep(.04)
            else:raise RuntimeError("Server unavailable")
            for task,aid,bid,sid,recent in tasks:
                c=browser.new_context(locale=loc,viewport={"width":1366,"height":768});p=c.new_page();p.set_default_timeout(12000)
                errors=[];writes=[];downloads=[];replies=[]
                p.on("pageerror",lambda e:errors.append(str(e)));p.on("download",lambda d:downloads.append(d.suggested_filename))
                p.on("request",lambda r:writes.append(r.url) if r.method=="POST" and (r.url.endswith("/api/model") or "/api/tools" in r.url) else None)
                p.on("response",lambda r:replies.append((r.url,r.status,r.request.resource_type)) if "/tool-outputs/" in r.url else None)
                p.goto(url);p.locator("#turns textarea").first.wait_for();click_route(p,task)
                a=ready(p,aid);src=a.get_attribute("src");file=root/src.lstrip("/");kept=file.with_suffix(".kept");button=p.locator("#"+bid)
                assert button.is_enabled() and visible(p,aid)
                p.evaluate("""id=>{window.failedWave=toolWaveStates.get(document.getElementById(id));window.siblingWaves=[...toolWaveStates.values()].filter(s=>s!==failedWave&&s.wave)}""",aid)
                file.rename(kept)
                try:
                    with p.expect_response(lambda r:r.url==url+src and r.status==404):button.click()
                    p.locator("#"+sid).wait_for(state="visible");assert button.is_disabled()
                    p.wait_for_function("""()=>failedWave.invalid&&failedWave.abort.signal.aborted&&!failedWave.wave&&failedWave.view.hidden&&failedWave.view.querySelector('svg').hasAttribute('hidden')&&!failedWave.view.querySelector('.toolWaveSignal').hasAttribute('d')""")
                    assert not visible(p,aid) and not downloads and not writes
                    assert p.evaluate("""()=>siblingWaves.every(s=>toolWaveStates.get(s.audio)===s&&!!s.wave&&!s.invalid&&!s.view.hidden&&!s.view.querySelector('svg').hasAttribute('hidden'))""")
                    if task!="s2s":assert a.is_hidden() # Existing native-player contract.
                finally:kept.rename(file)
                before=len(replies);p.wait_for_timeout(200);assert len(replies)==before and not visible(p,aid),"Restoring a file must not cause background retry"
                # Isolation has no verified availability re-check in its
                # legacy selector; a full new page is the existing valid
                # fresh owner path. Other tools explicitly re-select.
                if task=="s2s":p.reload()
                else:
                    r=p.locator("#"+recent);r.locator("summary").click();r.locator("button").first.click()
                a=ready(p,aid);assert a.get_attribute("src")==src and visible(p,aid) and button.is_enabled()
                if task!="s2s":assert p.evaluate("""id=>{const newState=toolWaveStates.get(document.getElementById(id));return newState!==failedWave&&!newState.invalid&&!failedWave.wave&&failedWave.abort.signal.aborted}""",aid)
                assert p.locator("#"+sid).is_hidden() and not errors and not downloads
                assert any(r[0]==url+src and r[1]==200 and r[2]=="fetch" for r in replies[before:]),replies[before:]
                assert len(writes)==(0 if task=="s2s" else 1) and all(x.endswith("/select") for x in writes),writes
                print("PASS",loc,aid,"actual paused output GET404 invalidates and clears waveform immediately; sibling untouched; no automatic retry; restored explicit owner selection gets fresh verified PCM",flush=True)
                c.close()
            # Hold the real original successful waveform response across a
            # later explicit missing Export. Its stale resolution cannot
            # resurrect the visual, including when native audio was cached.
            ctx=browser.new_context(locale=loc,viewport={"width":1366,"height":768});p=ctx.new_page();p.set_default_timeout(12000)
            p.goto(url);p.locator("#turns textarea").first.wait_for()
            p.evaluate("""()=>{const real=fetch;window.fetch=async(u,o)=>{const response=await real(u,o);if(String(u).includes('/tool-outputs/')&&o?.signal&&!window.heldWave){window.heldWave=o.signal;await new Promise(r=>window.releaseWave=r);}return response;}}""")
            click_route(p,"vc");a=p.locator("#conversionOutputAudio");a.scroll_into_view_if_needed();p.wait_for_function("!!window.releaseWave")
            p.wait_for_function("""()=>{const a=document.querySelector('#conversionOutputAudio');return a.readyState>=2&&a.buffered.length&&a.buffered.end(a.buffered.length-1)>=a.duration-.002&&a.paused}""")
            src=a.get_attribute("src");file=root/src.lstrip("/");kept=file.with_suffix(".held");file.rename(kept)
            try:
                with p.expect_response(lambda r:r.url==url+src and r.status==404):p.locator("#conversionExport").click()
                p.locator("#conversionOutputStatus").wait_for(state="visible");p.wait_for_function("heldWave.aborted")
                p.evaluate("releaseWave()");p.wait_for_function("""()=>{const s=toolWaveStates.get(document.querySelector('#conversionOutputAudio'));return s.invalid&&!s.pending&&!s.wave&&s.abort.signal.aborted&&s.view.hidden}""")
                assert not visible(p,"conversionOutputAudio")
            finally:kept.rename(file)
            ctx.close();assert hashes(root)==original
            print("PASS",loc,"held actual successful old PCM response cannot resurrect unavailable output after Export404; all owners byte exact",flush=True)
        finally:process.terminate();process.wait(timeout=10)
    browser.close()
