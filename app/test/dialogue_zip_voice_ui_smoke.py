"""Actual Edit dialogue -> Export -> Separate files in ZIP, original PCM and FFmpeg.
Synthetic owners/technical audio only, no real model or personal voice data.
"""
import hashlib,io,json,os,re,socket,sqlite3,struct,subprocess,tempfile,time,zipfile
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
def port():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def launch(root):
    url="http://127.0.0.1:"+str(port())
    process=subprocess.Popen(["node",str(repo/"app/server.mjs")],env={**os.environ,"PORT":url.split(":")[-1],"GUPPY_ENGINE_PORT":str(port()),"STUDIO_DATA":str(root),"DRAMA_URL":"","DRAMA_BIN":str(root/"no-engine")},stdout=subprocess.DEVNULL)
    for _ in range(160):
        try:
            if json.load(urlopen(url+"/api/install",timeout=1))["ready"]:return url,process
        except OSError:pass
        time.sleep(.04)
    process.terminate();raise RuntimeError("Server unavailable")
def source_hashes(fixture):return {key:hashlib.sha256(Path(info["file"]).read_bytes()).hexdigest() for key,info in fixture["files"].items()}
def metadata(root):
    with sqlite3.connect(root/"guppy.db") as db:return db.execute("SELECT kind,id,value FROM media WHERE kind IN ('voices','takes') ORDER BY kind,id").fetchall()
def zip_parts(data,expected,format):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        info=archive.infolist();names=[x.filename for x in info]
        assert names==[f"Line-{i+1:02d}-{label}.{format}" for i,label in enumerate(expected)],names
        assert len(set(n.casefold() for n in names))==len(names)
        for entry in info:
            encoded=entry.filename.encode("utf-8")
            assert entry.flag_bits & 0x800 and len(encoded)<=112 and not re.search(r'[<>:"/\\|?*\x00-\x1f]',entry.filename),entry.filename
            # Verify local header and central directory both mark UTF-8.
            local=entry.header_offset;assert data[local:local+4]==b"PK\x03\x04" and struct.unpack_from("<H",data,local+6)[0]&0x800
            length=struct.unpack_from("<H",data,local+26)[0];assert length==len(encoded) and data[local+30:local+30+length]==encoded
        return [archive.read(entry) for entry in info]
def shot(p,name):
    if os.environ.get("GUPPY_TEST_UI_SCREENSHOTS"):
        d=Path(os.environ["GUPPY_TEST_UI_SCREENSHOTS"]);d.mkdir(parents=True,exist_ok=True);p.screenshot(path=str(d/name))
with tempfile.TemporaryDirectory(prefix="guppy-split-voice-names-") as directory,sync_playwright() as pw:
    temp=Path(directory);browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    for lang in ["ru","en"]:
        root=temp/lang;fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-zip-voice-state.mjs"),str(root)],text=True).splitlines()[-1])
        ids=fixture["ids"].copy();before=source_hashes(fixture);url,process=launch(root)
        try:
            db_before=metadata(root);ru=lang=="ru";ctx=browser.new_context(locale="ru-RU" if ru else "en-US",color_scheme="light" if ru else "dark",viewport={"width":1366,"height":768},accept_downloads=True)
            page=ctx.new_page();page.set_default_timeout(30000);errors=[];posts=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("request",lambda r:posts.append((r.url,r.post_data_json)) if r.method=="POST" and (r.url.endswith("/api/export") or r.url.endswith("/api/model") or r.url.endswith("/api/enqueue")) else None)
            page.goto(url);page.locator("#turns textarea").first.wait_for();assert page.locator("#editSwitch").get_attribute("aria-pressed")=="true"
            assert page.evaluate("lines[0].chosen") == fixture["old"] and page.evaluate("lines[0].voice")==fixture["voices"]["leo"]
            assert page.locator("#turns .turn").first.locator(".stale").is_visible()
            labels=["Мира-星","Мира-星","Vivian","Голос 1" if ru else "Voice 1","Unknown-voice","Unnamed-voice","Unnamed-voice","𠮷"*24,"CON- A-B","Café","Unknown-voice","Vivian","アスカ 🐟 (v2)"]
            def open_export(format,speed=1,normalize=False,split=True):
                page.locator("#mixExport").click();page.locator("#downloadExport").wait_for()
                page.locator("#format").select_option(format)
                page.locator("#speed").evaluate("(e,v)=>{e.value=String(v);e.dispatchEvent(new Event('input',{bubbles:true}))}",speed)
                page.locator("#normalize").set_checked(normalize)
                page.locator("#splitFiles").set_checked(split)
                assert page.locator("#auditionExport").is_visible()!=split
                assert page.locator("#listenExport").is_visible()!=split
            def download_archive(format,speed=1,normalize=False):
                open_export(format,speed,normalize)
                with page.expect_download(timeout=60000) as downloaded:page.locator("#downloadExport").click()
                item=downloaded.value;assert item.suggested_filename=="Guppy-dialogue.zip"
                request=posts[-1][1];assert request["split"] is True and request["format"]==format and request["speed"]==speed and request["normalize"]==normalize and request["locale"]==lang
                assert [p["id"] for p in request["parts"]]==ids and all(set(p)=={"id","gap"} for p in request["parts"])
                raw=Path(item.path()).read_bytes();page.keyboard.press("Escape");assert not page.locator("dialog[open]").count()
                return raw
            # Actual user-facing ZIP entry point, old chosen take vs current
            # editor voice, duplicates, Unicode and stock profile provenance.
            wav=zip_parts(download_archive("wav"),labels,"wav")
            assert [hashlib.sha256(x).hexdigest() for x in wav]==[before["takes/"+id] for id in ids]
            # Exact existing conversion settings and proper extension. Compare
            # every MP3 to the existing individual export of the same take.
            mp3=zip_parts(download_archive("mp3",1.25,True),labels,"mp3")
            for id,bytes_ in zip(ids,mp3):
                response=page.request.post(url+"/api/export",data={"id":id,"format":"mp3","speed":1.25,"normalize":True})
                assert response.ok and response.headers["content-type"].startswith("audio/mpeg") and response.body()==bytes_
            flac=zip_parts(download_archive("flac"),labels,"flac")
            assert all(x.startswith(b"fLaC") for x in flac)
            checked=page.request.post(url+"/api/export",data={"id":ids[0],"format":"flac","speed":1,"normalize":False})
            assert checked.ok and checked.body()==flac[0]
            # A normal combined export keeps the original filename and exact
            # request contract without split-only locale or naming metadata.
            open_export("wav",split=False);shot(page,f"{lang}-full-export.png")
            with page.expect_download(timeout=60000) as mixed:page.locator("#downloadExport").click()
            assert mixed.value.suggested_filename=="Guppy-dialogue.wav" and Path(mixed.value.path()).read_bytes()[:4]==b"RIFF"
            request=posts[-1][1];assert "locale" not in request and not request.get("split") and all(set(p)=={"id","gap"} for p in request["parts"])
            page.keyboard.press("Escape")
            # User chooses the other saved variant of the first line. Only
            # the selected take's actual label/bytes change; archive index
            # remains stable despite older generation and blank editor row.
            page.locator("#turns .turn").first.locator(".versions").click()
            page.locator("dialog .version button[onclick='pickVersion(0,1)']").click()
            ids[0]=fixture["newer"];labels[0]="Leo"
            wav=zip_parts(download_archive("wav"),labels,"wav")
            assert [hashlib.sha256(x).hexdigest() for x in wav]==[before["takes/"+id] for id in ids]
            # Legacy caller (no locale), extra untrusted name fields, mixed
            # take with more than one line. Never infer a different speaker.
            legacy=page.request.post(url+"/api/export",data={"parts":[{"id":ids[3],"gap":0,"voice":"not-the-voice","label":"../fake"},{"id":fixture["multi"],"gap":0}],"split":True,"format":"wav","speed":1,"normalize":False})
            assert legacy.ok;legacy_bytes=zip_parts(legacy.body(),["Voice 1","Dialogue"],"wav")
            assert hashlib.sha256(legacy_bytes[0]).hexdigest()==before["takes/"+ids[3]] and hashlib.sha256(legacy_bytes[1]).hexdigest()==before["takes/"+fixture["multi"]]
            # Real missing audio fails as before; no partial ZIP/other bytes.
            file=Path(fixture["files"]["takes/"+ids[0]]["file"]);kept=file.with_suffix(".kept")
            file.rename(kept)
            try:
                open_export("wav");downloads=[];page.on("download",lambda d:downloads.append(d));page.locator("#downloadExport").click();page.wait_for_function("document.querySelector('#exportError').textContent.includes('FFmpeg')");assert not downloads;page.keyboard.press("Escape")
            finally:kept.rename(file)
            # Widths and actual localized split option are unchanged.
            for width in [1366,390,320]:
                page.set_viewport_size({"width":width,"height":844});open_export("mp3");assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1");assert page.locator("#splitFiles").is_checked();shot(page,f"{lang}-split-{width}.png");page.keyboard.press("Escape")
            assert metadata(root)==db_before and source_hashes(fixture)==before and not errors,errors
            assert not any(url_.endswith(("/api/model","/api/enqueue")) for url_,_ in posts),posts
            ctx.close();print("PASS",lang,"actual split WAV/MP3/FLAC Unicode names, UTF8 both headers, exact raw/encoded bytes, duplicates/unsafe/unknown/old-selected/builtin variants, stable indices, combined/legacy/missing unchanged, 1366/390/320",flush=True)
        finally:process.terminate();process.wait(timeout=10)
    browser.close()
