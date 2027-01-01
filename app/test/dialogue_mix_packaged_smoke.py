"""Build and launch the actual extracted Guppy ZIP, then exercise mix/export.
Own technical PCM, local FFmpeg and loopback-only fake runtime; no models.
"""
import hashlib, io, json, os, socket, sqlite3, subprocess, sys, tempfile, time, wave
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile

repo=Path(__file__).resolve().parents[2]
subprocess.run([sys.executable,str(repo/"app/pack.py")],check=True)
archive=repo/"dist/Guppy-x64.zip"
def digest(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
with tempfile.TemporaryDirectory(prefix="guppy-packaged-mix-") as raw,ZipFile(archive) as z:
    names=z.namelist()
    assert z.testzip() is None
    for name in ("app/dialogue-mix.mjs","app/server.mjs","public/mix-visual.js","public/dialogue.js","public/dialogue-import-preview.js","app/tts/generation-recovery.mjs","app/tts/stop-generation.mjs"):
        assert "Guppy/"+name in names, name
    assert not any(n.lower().endswith((".gguf",".wav",".sqlite",".db",".log")) for n in names)
    z.extractall(raw);temp=Path(raw);root=temp/"Guppy";state=temp/"state"
    fixture=json.loads(subprocess.check_output(["node",str(repo/"app/test/fixtures/dialogue-mix-state.mjs"),str(state)]))
    def snapshot():
        with sqlite3.connect(state/"guppy.db") as db:
            return [db.execute(q).fetchall() for q in (
                "SELECT id,value,rev FROM workspaces ORDER BY id",
                "SELECT workspace,id,pos,value FROM lines ORDER BY workspace,pos,id",
                "SELECT id,value FROM jobs ORDER BY id",
                "SELECT kind,id,value FROM media ORDER BY kind,id")]
    before=snapshot()
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
    url=f"http://127.0.0.1:{port}";offline=temp/"offline.mjs"
    offline.write_text("const real=fetch;globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return real(u,o);throw Error('offline packaged fixture');};")
    log=temp/"server.log"
    with log.open("w") as out:
        app=subprocess.Popen(["node","--import",str(offline),str(root/"app/server.mjs")],cwd=root,env={**os.environ,"PORT":str(port),"STUDIO_DATA":str(state),"DRAMA_URL":"http://127.0.0.1:9","DRAMA_BIN":""},stdout=out,stderr=subprocess.STDOUT)
        def request(route,body=None):
            return urlopen(Request(url+route,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json"}),timeout=10)
        try:
            for _ in range(250):
                if app.poll() is not None:raise AssertionError(log.read_text())
                try:
                    with request("/api/install") as r:
                        if json.load(r)["ready"]:break
                except OSError:pass
                time.sleep(.025)
            else:raise AssertionError("Extracted ZIP did not start: "+log.read_text())
            for route in ("/mix-visual.js","/dialogue.js","/dialogue-import-preview.js"):
                with request(route) as r:assert r.status==200 and len(r.read())>100
            parts=[{"id":fixture["a"],"gap":450},{"id":fixture["missing"],"gap":9999},{"id":fixture["b"],"gap":0},{"id":fixture["c"],"gap":9999}]
            with request("/api/dialogue-mix",{"parts":parts}) as r:
                assert r.status==200 and r.headers["Content-Type"].startswith("audio/wav")
                tl=json.loads(r.headers["X-Guppy-Dialogue-Timeline"]);audio=r.read()
            with wave.open(io.BytesIO(audio),"rb") as wav:
                assert wav.getframerate()==tl["rate"] and wav.getnchannels()==tl["channels"] and wav.getnframes()==tl["frames"]
                pcm=wav.readframes(wav.getnframes())
            assert [s[0] for s in tl["segments"]]==[0,2,3]
            pos=0
            for index,start,end,gap_end in tl["segments"]:
                assert start==pos and end>start and gap_end>=end
                assert not any(pcm[end*tl["channels"]*2:gap_end*tl["channels"]*2])
                pos=gap_end
            assert pos==tl["frames"]
            with request("/api/export",{"parts":[parts[0],parts[2],parts[3]],"format":"wav","speed":1}) as r:
                assert r.status==200 and r.headers.get("X-Guppy-Dialogue-Timeline") is None and r.read()==audio
            assert snapshot()==before
            for item in fixture["files"].values():
                if not item["missing"]:assert digest(item["file"])==item["sha"]
            print("PASS actual extracted ZIP startup, static assets, mix WAV/timeline and previous export equality, original owners/workspace/jobs unchanged",len(names),"entries",digest(archive),flush=True)
        finally:
            app.terminate();app.wait(timeout=10)
