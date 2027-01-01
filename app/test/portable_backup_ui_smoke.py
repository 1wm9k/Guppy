"""Actual 409 on a live separate owner; localized Data notice, old backup
retained, explicit retry after settlement, and positive completion modal.
Local Chromium, real SQLite and tiny synthetic technical PCM, no models.
"""
import hashlib,json,os,queue,socket,subprocess,tempfile,threading,time
from pathlib import Path
from urllib.request import urlopen,Request
from playwright.sync_api import sync_playwright
from nav_ui import click_route

REPO=Path(__file__).resolve().parents[2]
RUNTIME=Path(os.environ.get('GUPPY_TEST_RELEASE_ROOT',REPO)).resolve()

def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]

def api(url,end,body=None):
    return json.load(urlopen(Request(url+end,headers={'Content-Type':'application/json'},data=None if body is None else json.dumps(body).encode()),timeout=10))

def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()

def stop(proc):
    if proc.poll() is None:proc.terminate();proc.wait(timeout=10)

def run(browser,root,lang,task):
    root.mkdir();data=root/'db';offline=root/'loopback.mjs'
    offline.write_text("const real=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href); if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('outside QA loopback');return real(i,o)}")
    processes=[];env={**os.environ,'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-engine'),'DRAMA_URL':''}
    def app():
        n=port();url=f'http://127.0.0.1:{n}'
        proc=subprocess.Popen(['node','--import',str(offline),str(RUNTIME/'app/server.mjs')],env={**env,'PORT':str(n),'GUPPY_ENGINE_PORT':str(port())},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);processes.append(proc)
        for _ in range(250):
            try:
                if api(url,'/api/install')['ready']:return proc,url
            except OSError:pass
            time.sleep(.035)
        raise RuntimeError('No server')
    p=None
    try:
        initial,url=app();good=Path(api(url,'/api/backup',{})['path']);backups=good.parent
        names=sorted(x.name for x in backups.iterdir());hashes=[sha(good/f) for f in ('guppy.db','complete.txt')];stop(initial)
        owner=subprocess.Popen(['node',str(RUNTIME/'app/test/fixtures/portable-backup-owner.mjs'),task,str(data)],env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True);processes.append(owner)
        messages=queue.Queue()
        def read():
            for line in owner.stdout:messages.put(json.loads(line))
        threading.Thread(target=read,daemon=True).start()
        running=messages.get(timeout=15);assert running['stage']=='running' and running['job']['state']=='running'
        proc,url=app();ctx=browser.new_context(locale='ru-RU' if lang=='ru' else 'en-US',viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000)
        errors=[];posts=[];p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:posts.append(r.url.split('/')[-1]) if r.method=='POST' else None)
        p.goto(url);p.wait_for_selector('#turns textarea');click_route(p,'settings');p.locator('.prefNav [aria-controls=prefData]').click()
        p.wait_for_function('(path)=>document.querySelector("#backupPath")?.textContent===path',arg=str(good))
        with p.expect_response(lambda r:r.url.endswith('/api/backup')) as response:p.locator('#backup').click()
        blocked=response.value;assert blocked.status==409 and 'path' not in blocked.json(),blocked.json()
        expected=(('Есть генерации в очереди' if task=='tts' else 'Аудиозадача выполняется') if lang=='ru' else ('Busy: queued or running generation' if task=='tts' else 'Busy: audio task in progress'))
        p.wait_for_function('(s)=>document.querySelector("#toast")?.classList.contains("show")&&document.querySelector("#toast").textContent.includes(s)',arg=expected)
        assert not p.locator('dialog[open]').count() and p.locator('#backup').is_enabled()
        assert sorted(x.name for x in backups.iterdir())==names and [sha(good/f) for f in ('guppy.db','complete.txt')]==hashes
        assert api(url,'/api/backup-info',{})['location']==str(good)
        if task=='tts':assert api(url,'/api/status')['generationRecovery']['id']==running['lease']['id']
        else:assert api(url,'/api/tools/alignment')['draft']['job']['id']==running['job']['id']
        owner.stdin.write('settle\n');owner.stdin.flush();settled=messages.get(timeout=15)
        assert settled['stage']=='settled' and settled['result'] and owner.poll() is None
        with p.expect_response(lambda r:r.url.endswith('/api/backup')) as response:p.locator('#backup').click()
        retry=response.value;assert retry.status==200,retry.json();path=retry.json()['path']
        p.locator('dialog[open]').wait_for();assert path in p.locator('dialog[open]').inner_text()
        assert path!=str(good) and (Path(path)/'complete.txt').exists()
        assert api(url,'/api/backup-info',{})['location']==path and [sha(good/f) for f in ('guppy.db','complete.txt')]==hashes
        assert posts.count('backup')==2 and not errors and owner.poll() is None
        assert not [k for k in posts if k in ('model','render','generate','enqueue','clone-preview')]
        print(f'PASS {lang} {task}: actual HTTP409, localized nonblocking notice, unchanged previous backup & live receipt, explicit HTTP200 retry with complete marker while source owner alive',flush=True)
        ctx.close();p=None
    finally:
        if p:p.context.close()
        for proc in reversed(processes):stop(proc)

if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='guppy-portable-backup-ui-') as name,sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
        try:
            for lang in ('ru','en'):
                for task in ('alignment','tts'):run(browser,Path(name)/f'{lang}-{task}',lang,task)
        finally:browser.close()
