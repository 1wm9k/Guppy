"""Exact source Git ZIP + portable ZIP, actual Linux browser and explicit offline npm.
Requires GUPPY_TEST_NPM_CACHE with the locked tarballs. No network installs.
No Windows execution or actual pinned Node download is claimed."""
import hashlib,io,json,os,shutil,signal,socket,subprocess,tempfile,time,zipfile
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
cache=Path(os.environ["GUPPY_TEST_NPM_CACHE"]).resolve()
assert cache.is_dir(),"Provide a populated npm cache to run this offline smoke"
names=["app/node_modules/lucide/dist/umd/lucide.min.js","app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2","app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2"]
routes=["/icons.js","/latin.woff2","/cyrillic.woff2"]
def digest(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
def freeport():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));return sock.getsockname()[1]
def stop(proc):
    if proc.poll() is None:os.killpg(proc.pid,signal.SIGTERM);proc.wait(timeout=10)
with tempfile.TemporaryDirectory(prefix="guppy-startup-assets-") as raw,sync_playwright() as pw:
    temp=Path(raw);source=temp/"source with spaces";source.mkdir()
    with zipfile.ZipFile(io.BytesIO(subprocess.check_output(["git","-C",str(repo),"archive","--format=zip","HEAD"]))) as z:z.extractall(source)
    assert not (source/"app/node_modules").exists() and not (source/"runtime").exists()
    # Do not let a failed preflight accidentally run curl/npm or a bootstrap.
    spy=temp/"spy";spy.mkdir();marker=temp/"unexpected-tool"
    for cmd in ("curl","npm"):
        script=spy/cmd;script.write_text("#!/bin/sh\nprintf '%s\\n' invoked >> \"$GUPPY_TEST_UNEXPECTED_TOOL\"\nexit 99\n");script.chmod(0o700)
    env={**os.environ,"PATH":str(spy)+os.pathsep+os.environ["PATH"],"GUPPY_TEST_UNEXPECTED_TOOL":str(marker)}
    def failed(command,expected,workdir=source):
        p=subprocess.run(command,cwd=workdir,env=env,text=True,capture_output=True,timeout=10)
        assert p.returncode!=0 and "frontend assets" in p.stderr,p
        assert "npm ci" in p.stderr and all(n in p.stderr for n in expected),p.stderr
        return p
    fail=failed(["sh",str(source/"start.sh")],names,workdir=temp)
    assert not marker.exists() and not (source/"runtime").exists()
    # Direct server startup (same entry point as npm start) must exit before
    # constructing the Studio data root or listening on the local port.
    port=freeport();data=temp/"must-not-be-created";server_env={**env,"PORT":str(port),"STUDIO_DATA":str(data),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")}
    def fail_server(tree,expected):
        p=subprocess.run(["node",str(tree/"app/server.mjs")],cwd=temp,env=server_env,text=True,capture_output=True,timeout=10)
        assert p.returncode==1 and "frontend assets" in p.stderr and "Guppy-x64.zip" in p.stderr and "npm ci" in p.stderr and all(n in p.stderr for n in expected),p.stderr
        assert not data.exists() and not marker.exists()
        with socket.socket() as sock:assert sock.connect_ex(("127.0.0.1",port))!=0
    fail_server(source,names)
    dist=source/"dist";dist.mkdir();prior=dist/"Guppy-x64.zip"
    with zipfile.ZipFile(prior,"w") as z:z.writestr("previous-release-sentinel.txt","keep")
    previous=digest(prior);pack=failed(["python3",str(source/"app/pack.py")],names);assert digest(prior)==previous and "release overwritten" in pack.stderr
    # Explicit offline npm install with an empty cache must fail itself,
    # leaving a clear preflight on the next launch, not downloading silently.
    npm=shutil.which("npm");assert npm and Path(npm).resolve()!=spy/"npm"
    base_npm_env={**os.environ,"npm_config_offline":"true","npm_config_audit":"false","npm_config_fund":"false","npm_config_update_notifier":"false"}
    empty_cache=temp/"empty-cache"
    npm_args=[npm,"ci","--offline","--ignore-scripts","--no-audit","--no-fund"]
    empty=subprocess.run(npm_args+["--cache",str(empty_cache)],cwd=source/"app",env=base_npm_env,capture_output=True,text=True,timeout=40)
    assert empty.returncode!=0 and "ENOTCACHED" in (empty.stderr+empty.stdout),empty.stderr
    fail_server(source,names)
    # Copy the already verified lockfile cache to this disposable workspace.
    copied=temp/"locked-cache";shutil.copytree(cache,copied)
    npm_env={**base_npm_env,"npm_config_cache":str(copied)}
    explicit=subprocess.run(npm_args+["--cache",str(copied)],cwd=source/"app",env=npm_env,capture_output=True,text=True,timeout=40)
    assert explicit.returncode==0,explicit.stderr
    assert all((source/n).is_file() and (source/n).stat().st_size>0 for n in names)
    browser=pw.chromium.launch(executable_path=os.environ.get("GUPPY_TEST_CHROMIUM"))
    def live_browser(tree,label,use_npm=False):
        p=freeport();url=f"http://127.0.0.1:{p}";studio=temp/(label+"-data")
        run_env={**npm_env,"PORT":str(p),"STUDIO_DATA":str(studio),"DRAMA_URL":"","DRAMA_BIN":str(temp/"no-engine")}
        cmd=[npm,"start"] if use_npm else ["node",str(tree/"app/server.mjs")]
        app=subprocess.Popen(cmd,cwd=tree/"app" if use_npm else temp,env=run_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        try:
            for _ in range(250):
                try:
                    if json.load(urlopen(url+"/api/install",timeout=.3))["ready"]:break
                except OSError:pass
                time.sleep(.025)
            else:raise RuntimeError("actual Studio did not start: "+label)
            for lang in ("ru-RU","en-US"):
                page=browser.new_page(locale=lang,viewport={"width":1366,"height":768},reduced_motion="reduce");page.set_default_timeout(12000)
                errors=[];console=[];seen={};page.on("pageerror",lambda e:errors.append(str(e)));page.on("console",lambda m:console.append(m.text) if m.type=="error" else None)
                page.on("response",lambda r:seen.update({r.url.removeprefix(url):r.status}) if r.url.removeprefix(url) in routes else None)
                page.goto(url);page.wait_for_selector("#turns textarea");page.wait_for_function("window.lucide && document.querySelectorAll('nav svg.lucide').length>=6")
                faces=page.evaluate("""async()=>{await Promise.all([document.fonts.load('14px Manrope','English'),document.fonts.load('14px Manrope','Русский')]);await document.fonts.ready;return [...document.fonts].map(f=>({family:f.family,status:f.status}));}""")
                assert seen==dict.fromkeys(routes,200),seen
                assert len(faces)==2 and all(f["family"]=="Manrope" and f["status"]=="loaded" for f in faces),faces
                assert not errors and not console,(errors,console)
                page.set_viewport_size({"width":390,"height":844});assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+2")
                print(f"PASS {label} {lang}: actual browser editor, six SVG nav icons, both WOFF2 assets 200 and loaded, zero console/JS errors, 1366/390",flush=True);page.close()
        finally:stop(app)
    live_browser(source,"source-offline-npm-start",True)
    # Explicit build of the lightweight release. The archive intentionally
    # includes only the UMD/CSS assets and licenses, not full npm packages.
    built=subprocess.run(["python3",str(source/"app/pack.py")],cwd=source/"app",capture_output=True,text=True,timeout=20);assert built.returncode==0,built.stderr
    assert digest(prior)!=previous
    portable=temp/"portable"
    with zipfile.ZipFile(prior) as z:
        assert z.testzip() is None and not any("/test/" in n or n.endswith(".gguf") for n in z.namelist())
        assert all("Guppy/"+n in z.namelist() for n in names)
        assert not any(n.endswith("node_modules/lucide/package.json") for n in z.namelist())
        z.extractall(portable)
    portable=portable/"Guppy"
    live_browser(portable,"portable-no-npm")
    # Simulate incomplete copied source/portable packages, including empty
    # but present generated assets. Guard filenames exactly; no runtime
    # bootstrap or DB creation occurs. A valid asset-only ZIP remains valid.
    font=portable/names[2];original=font.read_bytes();font.write_bytes(b"")
    failed(["sh",str(portable/"start.sh")],[names[2]],workdir=temp);fail_server(portable,[names[2]])
    font.unlink();font.mkdir()
    failed(["sh",str(portable/"start.sh")],[names[2]],workdir=temp);fail_server(portable,[names[2]])
    font.rmdir();font.write_bytes(original)
    if os.getuid()!=0:
        font.chmod(0);failed(["sh",str(portable/"start.sh")],[names[2]],workdir=temp);fail_server(portable,[names[2]]);font.chmod(0o600)
    assert not marker.exists() and not (portable/"runtime").exists()
    # A complete ZIP without cached Node takes the existing explicit
    # launcher download step. Deny curl locally to demonstrate the ordinary
    # offline runtime failure, not a frontend false refusal or npm install.
    curl=spy/"curl";curl.write_text("#!/bin/sh\nprintf 'controlled offline Node download failure\\n' >&2\nexit 79\n");curl.chmod(0o700)
    offline=subprocess.run(["sh",str(portable/"start.sh")],cwd=temp,env=env,capture_output=True,text=True,timeout=10)
    assert offline.returncode==79 and "Downloading Node.js 24.9.0" in offline.stdout and "controlled offline Node download failure" in offline.stderr and "frontend assets" not in offline.stderr and not marker.exists(),offline
    # Launcher uses START.bat/PowerShell on Windows; coverage there is static
    # preflight path/order only. We have no Windows execution here.
    print("PASS missing whole node_modules / partial empty / directory / unreadable: exact preflight before DB/runtime/network; previous packed file preserved",flush=True)
    print("PASS empty offline npm cache ENOTCACHED, explicit locked offline npm ci recovery, portable browser without npm, explicit existing Node runtime offline failure; Windows static paths only",flush=True)
    browser.close()
