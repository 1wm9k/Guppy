"""Qwen Base clone-mode UX regression with actual browser and server.

Model status/load and generation/voice-form response are declared fixtures. A
technical PCM WAV verifies real browser FileReader, reference-player and exact
HTTP payload, not speaker similarity or native synthesis. No model downloads.
Run GUPPY_TEST_CHROMIUM=/path/to/chrome python app/test/qwen_xvector_ui_smoke.py
Optional GUPPY_TEST_UI_SCREENSHOTS stores actual RU/EN captures.
"""
import base64, io, json, math, os, random, socket, struct, subprocess, tempfile, time, wave
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from nav_ui import click_page
repo=Path(__file__).resolve().parents[2]
shots=os.environ.get('GUPPY_TEST_UI_SCREENSHOTS')
if shots:Path(shots).mkdir(parents=True,exist_ok=True)
def uid(n):return f'00000000-0000-4000-8000-{n:012d}'
no_text,with_text,legacy_take,wav_take=map(uid,range(1,5));ref_text='Exact reference transcript for the test.'
# Nonmusical technical noise envelope; no user recording and no real inference.
rng=random.Random(44);pcm=bytearray()
for i in range(16000*2):pcm+=struct.pack('<h',round(rng.uniform(-1,1)*max(0,math.sin(i/16000*9))*5000))
buf=io.BytesIO()
with wave.open(buf,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(pcm)
audio=buf.getvalue()
for loc in ['ru-RU','en-US']:
 ru=loc.startswith('ru');print(loc,flush=True)
 with tempfile.TemporaryDirectory(prefix='guppy-qwen-mode-ui-') as d,sync_playwright() as pw:
  root=Path(d);data=root/'data';(data/'voices').mkdir(parents=True);(data/'takes').mkdir();source=root/'reference.wav';source.write_bytes(audio)
  for id in (no_text,with_text):(data/'voices'/f'{id}.wav').write_bytes(audio)
  for id in (legacy_take,wav_take):(data/'takes'/f'{id}.wav').write_bytes(audio)
  def voice(id,name,text):return dict(id=id,name=name,text=text,source='import',description='',time=1767225600000)
  sampling=dict(temperature=.9,top_p=1,top_k=50,max_tokens=1024,language='auto')
  take=dict(family='qwen3_tts',variant='0.6B-Base',quant='Q8_0',modelKey='base6',seed=321,time=1767225600000,context={'name':'Test workspace','number':1},metrics={'elapsed':.1,'rtf':.05},sampling=sampling)
  seed=[['voices',voice(no_text,'QA WAV only','')],['voices',voice(with_text,'QA with transcript',ref_text)],['takes',{**take,'id':legacy_take,'lines':[{'text':'Old legacy ICL take.','voice':with_text,'instruct':''}]}],['takes',{**take,'id':wav_take,'time':1767225601000,'sampling':{**sampling,'x_vector_only_mode':True},'lines':[{'text':'Old WAV only take.','voice':no_text,'instruct':''}]}]]
  js="import {database} from './app/database.mjs';const db=database(process.argv[1]);for(const [kind,x] of JSON.parse(process.argv[2]))db.save(kind,x);"
  subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps(seed)],cwd=repo,check=True)
  offline=root/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline Qwen UI fixture');};")
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-runtime'),'DRAMA_URL':''};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   for _ in range(160):
    try:initial=json.load(urlopen(url+'/api/status',timeout=1));break
    except OSError:time.sleep(.05)
   else:raise RuntimeError('No Guppy')
   rows=[]
   for id,family,variant in [('base6','qwen3_tts','0.6B-Base'),('base17','qwen3_tts','1.7B-Base'),('custom','qwen3_tts','1.7B-CustomVoice'),('design','qwen3_tts','1.7B-VoiceDesign'),('pocket','pocket_tts','English')]:
    c=next(c for c in initial['catalog'] if c['family']==family and c.get('variant')==variant);rows.append(dict(id=id,family=family,variant=variant,quant=c.get('quant'),name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='unchecked'))
   status={**initial,'items':rows,'active':'base6','family':'qwen3_tts','variant':'0.6B-Base','task':'tts','phase':'ready','ready':True,'changing':False,'external':False};cat={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0};model_calls=[];queue=[];forms=[];errors=[]
   def model(r):
    body=r.request.post_data_json;model_calls.append(body);assert body['action']=='load',body;row=next(x for x in rows if x['id']==body['id']);status.update(active=row['id'],family=row['family'],variant=row['variant']);r.fulfill(json={})
   def queue_fixture(r):queue.append(r.request.post_data_json);r.fulfill(status=409,json={'error':'QA payload captured; native generation not run'})
   def form_fixture(r):
    body=r.request.post_data_json;forms.append((r.request.url.split('/')[-1],body));assert base64.b64decode(body['audio'])==audio
    if r.request.url.endswith('/clone-preview'):
     assert body['modelKey']==status['active'];r.fulfill(status=200,content_type='audio/wav',body=audio);return
    id=uid(20+len(forms));v=voice(id,body['name'],body['text']);(data/'voices'/f'{id}.wav').write_bytes(audio);subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps([['voices',v]])],cwd=repo,check=True);r.fulfill(json=v)
   br=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));ctx=br.new_context(locale=loc,viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark');p=ctx.new_page();p.set_default_timeout(12000);p.on('pageerror',lambda e: errors.append(str(e)));p.route('**/api/status',lambda r:r.fulfill(json=status));p.route('**/api/catalog',lambda r:r.fulfill(json=cat));p.route('**/api/model',model);p.route('**/api/enqueue',queue_fixture);p.route('**/api/voice',form_fixture);p.route('**/api/clone-preview',form_fixture)
   def snap(n):
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');
    if p.locator('dialog[open]').count():assert p.locator('dialog[open]').first.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    # Mode label, select and help must each have full-width rows even in the narrow parameter drawer.
    for field in p.locator('.cloneModeField:visible').all():
     assert field.evaluate('e=>{const b=e.getBoundingClientRect(),s=e.querySelector("select").getBoundingClientRect(),h=e.querySelector("small").getBoundingClientRect();return s.width>=b.width-2&&h.top>=s.bottom-1&&h.width>=b.width-2}')
    if shots:
     if p.locator('#toast.show').count() and 'QA payload captured' in p.locator('#toast').inner_text():p.locator('#toast').wait_for(state='hidden')
     p.screenshot(path=str(Path(shots)/f'{loc}-{p.viewport_size["width"]}-{n}.png'))
   def close():p.locator('dialog[open] header button').first.click()
   def open_picker():p.locator('#turns button.select').first.click();p.locator('#findVoice').wait_for()
   def row(id):return p.locator(f'#choices button.select[onclick="choose(\'{id}\')"]')
   def pick_model(id,inline=False):
    if inline:p.locator('.designer .taskModel').click()
    else:
     if p.viewport_size['width']<851:p.locator('#mobileTags').click()
     p.locator('aside .taskModel').click()
    p.locator(f'#modelPicker .modelOption[value="{id}"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(id))
   def mode(value):
    if p.viewport_size['width']<851 and not p.locator('aside.pop').count():p.locator('#mobileTags').click()
    p.locator('#x_vector_only_mode').select_option(value);assert p.evaluate('sampling.x_vector_only_mode')==(value=='wav');
    if p.viewport_size['width']<851:p.locator('aside .close:visible').first.click()
   def wait_queue(before):p.wait_for_function('!busy');assert len(queue)==before+1,(before,len(queue));return queue[-1]
   def restore(id):
    click_page(p,"history");article=p.locator(f'button[onclick="restore(\'{id}\')"]');article.click();yes=p.locator('#yes');
    if yes.is_visible():yes.click()
    p.locator('#turns textarea').first.wait_for()
   p.goto(url);p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='base6'");p.locator('#turns textarea').first.wait_for();p.locator('#turns textarea').first.fill('A new test line.');assert p.locator('#x_vector_only_mode').input_value()=='icl';assert p.evaluate('sampling.x_vector_only_mode') is False;snap('editor-default')
   # In default ICL, choosing a blank transcript must not assign or send it.
   open_picker();assert p.locator('#pickerCloneMode').input_value()=='icl';assert ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();snap('picker-default');row(no_text).click();p.locator('#missingTranscript').wait_for();assert p.evaluate('lines[0].voice')!=no_text;close();
   # Explicit choice in picker synchronizes the pane; no text mutation or automatic fallback.
   open_picker();p.locator('#findVoice').fill('QA WAV');p.locator('#pickerCloneMode').select_option('wav');assert p.locator('#findVoice').input_value()=='QA WAV';assert p.evaluate('sampling.x_vector_only_mode') is True;assert not ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();snap('picker-wav');row(no_text).click();assert p.evaluate('lines[0].voice')==no_text;assert p.locator('#x_vector_only_mode').input_value()=='wav';snap('editor-wav');before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['x_vector_only_mode'] is True and payload['body']['lines'][0]['voice']==no_text
   # Switching back to ICL with selected blank reference blocks enqueue; it never silently switches to WAV only.
   mode('icl');before=len(queue);p.locator('#go').click();p.locator('#missingTranscript').wait_for();assert len(queue)==before;assert p.evaluate('sampling.x_vector_only_mode') is False;close();open_picker();row(with_text).click();before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['x_vector_only_mode'] is False and payload['body']['lines'][0]['voice']==with_text
   # Modal import no transcript is invalid in ICL, valid only explicit WAV. Toggling mode preserves a typed transcript; save keeps it.
   click_page(p,"library");p.locator('#actions button').click();form=p.locator('dialog form');form.locator('[name=title]').fill('Imported QA voice');form.locator('[name=wav]').set_input_files(str(source));assert form.locator('[name=cloneMode]').input_value()=='icl';assert form.locator('[name=words]').get_attribute('required') is not None;snap('import-icl');before=len(forms);form.locator('button.primary').click();assert len(forms)==before and not form.locator('[name=words]').evaluate('e=>e.validity.valid');form.locator('[name=cloneMode]').select_option('wav');assert form.locator('[name=words]').get_attribute('required') is None;form.locator('[name=words]').fill(ref_text);form.locator('[name=cloneMode]').select_option('icl');assert form.locator('[name=words]').input_value()==ref_text;form.locator('[name=cloneMode]').select_option('wav');assert form.locator('[name=words]').input_value()==ref_text;snap('import-wav');form.locator('button.primary').click();p.wait_for_function('page===\'library\' && !dlg.open');assert len(forms)==before+1;assert forms[-1][0]=='voice' and forms[-1][1]['sampling']=={'x_vector_only_mode':True} and forms[-1][1]['text']==ref_text
   # Actual clone form upload and preview payload, mode toggles retain reference text/file/sample across Base variant/Pocket; unsupported mode hidden, no flag forwarded.
   click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');form.locator('[name=title]').fill('Preview QA voice');form.locator('[name=wav]').set_input_files(str(source));form.locator('[name=sample]').fill('My exact preview text.');assert form.locator('[name=cloneMode]').input_value()=='icl';before=len(forms);form.locator('#cloneTest').click();assert len(forms)==before;form.locator('[name=cloneMode]').select_option('wav');assert form.locator('[name=words]').get_attribute('required') is None;form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][0]=='clone-preview' and forms[-1][1]['sampling']=={'x_vector_only_mode':True} and forms[-1][1]['text']=='';snap('clone-wav-preview');form.locator('[name=words]').fill(ref_text);form.locator('[name=cloneMode]').select_option('icl');assert form.locator('#cloneAudio').is_hidden();form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][1]['sampling']=={'x_vector_only_mode':False} and forms[-1][1]['text']==ref_text
   form.locator('[name=cloneMode]').select_option('wav');pick_model('base17',inline=True);assert form.locator('[name=wav]').evaluate('e=>e.files.length')==1 and form.locator('[name=words]').input_value()==ref_text and form.locator('[name=sample]').input_value()=='My exact preview text.';assert form.locator('[name=cloneMode]').input_value()=='wav';snap('clone-base17');pick_model('pocket',inline=True);assert form.locator('[data-clone-mode]').is_hidden();assert form.locator('[name=cloneMode]').is_disabled();assert form.locator('[name=words]').input_value()==ref_text;form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert 'sampling' not in forms[-1][1];pick_model('base6',inline=True);assert form.locator('[name=cloneMode]').input_value()=='wav' and form.locator('[name=words]').input_value()==ref_text;assert form.locator('[name=wav]').evaluate('e=>e.files.length')==1
   # Per-take settings don't leak into other variants. Mode persists across Base->CustomVoice->Base.
   # The preceding inline clone contains unsaved file/transcript/preview edits.
   click_page(p,"speech");p.locator('dialog.voiceDraftAsk[open]').wait_for();assert p.evaluate("page==='design'");p.locator('dialog.voiceDraftAsk button[value=yes]').click();p.locator('#turns textarea').first.wait_for();mode('wav');pick_model('custom');assert p.locator('#x_vector_only_mode').count()==0;assert 'x_vector_only_mode' not in p.evaluate('sampling');p.locator('#turns textarea').first.fill('CustomVoice test line.');before=len(queue);p.locator('#go').click();assert 'x_vector_only_mode' not in wait_queue(before)['body']['sampling'];pick_model('base17');assert p.locator('#x_vector_only_mode').input_value()=='wav';pick_model('base6');assert p.locator('#x_vector_only_mode').input_value()=='wav';
   # Restore and retry historical takes. Retry uses exact recorded mode while current editor has the opposite choice; older missing flag is ICL.
   restore(legacy_take);assert p.locator('#x_vector_only_mode').input_value()=='icl';mode('wav');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==legacy_take and payload['body']['sampling'].get('x_vector_only_mode',False) is False
   restore(wav_take);assert p.locator('#x_vector_only_mode').input_value()=='wav';mode('icl');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==wav_take and payload['body']['sampling']['x_vector_only_mode'] is True and payload['body']['lines'][0]['voice']==no_text
   # History opened while CustomVoice selected should preserve exact Base mode for later explicit Base switch, no auto change.
   pick_model('custom');restore(wav_take);assert p.locator('#x_vector_only_mode').count()==0;assert p.evaluate('modelInfo.active')=='custom';pick_model('base6');assert p.locator('#x_vector_only_mode').input_value()=='wav';pick_model('custom');restore(legacy_take);pick_model('base6');assert p.locator('#x_vector_only_mode').input_value()=='icl';
   for width in [390,320]:
    p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(150);p.locator('#mobileTags').click();assert p.locator('#x_vector_only_mode').is_visible();p.locator('#x_vector_only_mode').select_option('wav');snap('mobile-parameters');p.locator('aside .close:visible').first.click();open_picker();assert p.locator('#pickerCloneMode').input_value()=='wav';snap('mobile-picker');p.locator('#pickerCloneMode').select_option('icl');assert ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();close();assert p.evaluate('sampling.x_vector_only_mode') is False
    click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');assert form.locator('[name=cloneMode]').is_visible();form.locator('[name=cloneMode]').select_option('wav');snap('mobile-clone');assert form.locator('[name=words]').get_attribute('required') is None;click_page(p,"speech");p.locator('#turns textarea').first.wait_for()
   assert not errors,errors;print('PASS',loc,'both Base modes, native boolean payload capture, strict default, forms and model switches, exact historical restore/retry, 1366/390/320',flush=True);ctx.close();br.close()
  finally:app.terminate();app.wait(timeout=10)
print('PASS explicit Qwen Base WAV-only clone mode UI RU/EN all widths; no actual native inference')
