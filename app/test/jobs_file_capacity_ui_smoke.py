"""Actual Guppy HTTP+SQLite+Chromium retained file-task capacity regression.
Uses synthetic terminal metadata, never model inference. Invalid payloads are
injected only into the local browser to exercise the bounded Retry path.
"""
import copy,json,os,socket,sqlite3,subprocess,tempfile,time,uuid
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[2]
base_tasks=['asr','vad','s2s','diar','spk']
extra_tasks=[('vc','conversion','voice-conversion'),('sep','separation','speech-separation'),('restore','restoration','audio-restoration'),('align','alignment','forced-alignment')]
with tempfile.TemporaryDirectory(prefix='guppy-jobs-capacity-') as tmp,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'))
    for count in (7,8,9):
        root=Path(tmp)/str(count);root.mkdir()
        subprocess.check_output(['node',str(repo/'app/test/fixtures/jobs-overview-state.mjs'),str(root),'2'])
        with sqlite3.connect(root/'guppy.db') as db:
            for task,config,operation in extra_tasks[:count-len(base_tasks)]:
                sid,other=str(uuid.uuid4()),str(uuid.uuid4())
                job={'id':str(uuid.uuid4()),'state':'error','time':1715000000000,'modelKey':'1234567890abcdef1234','error':'Controlled failed request'}
                if task=='vc':job.update(sourceAId=sid,sourceBId=other,seed=42)
                else:job.update(sourceId=sid)
                if task=='align':job.update(language='en',textSha='a'*64,sourceReceipt={'id':sid})
                draft={'operation':operation,'job':job,'resultId':None,'sourceId':sid}
                if task=='vc':draft.update(sourceAId=sid,sourceBId=other,seed=42)
                db.execute('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)',('toolDraft:'+config,json.dumps(draft)))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}'
        app=subprocess.Popen(['node',str(repo/'app/server.mjs')],env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(root),'DRAMA_URL':'','DRAMA_BIN':str(root/'no-engine')},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for _ in range(250):
                try:
                    with urlopen(url+'/api/jobs-overview',timeout=.3) as r:
                        assert r.status==200
                        payload=json.load(r)
                    break
                except OSError:time.sleep(.03)
            else:raise RuntimeError('No app')
            expected={j['task']:j['id'] for j in payload['fileRecent']}
            assert len(payload['fileRecent'])==count and len(expected)==count,payload
            assert set(expected)==set(base_tasks+[row[0] for row in extra_tasks[:count-len(base_tasks)]]),expected
            for locale in ('ru-RU','en-US'):
                page=browser.new_page(locale=locale,viewport={'width':390,'height':844});page.set_default_timeout(12000)
                errors=[];actions=[]
                page.on('pageerror',lambda e:errors.append(str(e)))
                page.on('request',lambda r:actions.append(r.url) if r.method=='POST' and any(x in r.url for x in ('/api/model','/api/generate','/api/asr/','/api/tools/')) else None)
                page.goto(url);page.locator('#queueBadge').click();page.locator('#jobsFileTab').click()
                rows=page.locator('#jobsFileList .jobsRow');retry=page.locator('#jobsRetry')
                def assert_rows():
                    page.wait_for_function('(count)=>document.querySelectorAll("#jobsFileList .jobsRow").length===count&&document.querySelector("#jobsRetry").hidden',arg=count)
                    actual={r.get_attribute('data-job-task'):r.get_attribute('data-job-id') for r in rows.all()}
                    assert actual==expected and page.locator('#jobsFilesTotal').inner_text()==str(count),actual
                    assert not retry.is_visible() and rows.count()==count
                assert_rows()
                print(f'PASS {locale}: actual HTTP200 {count} typed file jobs, exact row owners and count',flush=True)
                if count==9:
                    # Reject too many entries even if each looks like a valid job;
                    # separately reject in-bound duplicates, unknown and TTS types.
                    pattern='**/api/jobs-overview?*'
                    for altered in ([*payload['fileRecent'],payload['fileRecent'][0]],
                                    [*payload['fileRecent'][:-1],payload['fileRecent'][0]],
                                    [{**payload['fileRecent'][0],'task':'unexpected'},*payload['fileRecent'][1:]],
                                    [{**payload['fileRecent'][0],'task':'tts'},*payload['fileRecent'][1:]],
                                    [None,*payload['fileRecent'][1:]]):
                        malformed=copy.deepcopy(payload);malformed['fileRecent']=altered
                        # Reopen the modal to immediately fetch, without waiting for
                        # polling or depending on any prior snapshot remaining.
                        page.keyboard.press('Escape');page.wait_for_selector('#jobsOverview',state='detached')
                        page.route(pattern,lambda route:route.fulfill(status=200,json=malformed))
                        page.locator('#queueBadge').click();page.locator('#jobsFileTab').click();retry.wait_for(state='visible')
                        assert rows.count()==0 and page.locator('#jobsFilesTotal').inner_text()==''
                        page.unroute(pattern);retry.click();assert_rows()
                    print(f'PASS {locale}: over-bound, duplicate, unknown, TTS and null rows rejected; Retry restored actual nine typed owners',flush=True)
                assert not errors and not actions,(errors,actions)
                page.close()
        finally:
            app.terminate();app.wait(timeout=10)
    browser.close()
