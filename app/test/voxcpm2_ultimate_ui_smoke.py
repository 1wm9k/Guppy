"""VoxCPM2 ordinary/Ultimate Clone UX regression with actual browser and server.

Model status/load and generation/voice-form response are declared fixtures. A
technical PCM WAV verifies real browser FileReader, reference-player and exact
HTTP payload, not speaker similarity or native synthesis. No model downloads.
Run GUPPY_TEST_CHROMIUM=/path/to/chrome python app/test/voxcpm2_ultimate_ui_smoke.py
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
no_text,with_text,legacy_take,ultimate_take,plain_take=map(uid,range(1,6));ref_text='Exact reference transcript for the test.'
# Nonmusical technical noise envelope; no user recording and no real inference.
rng=random.Random(44);pcm=bytearray()
for i in range(16000*2):pcm+=struct.pack('<h',round(rng.uniform(-1,1)*max(0,math.sin(i/16000*9))*5000))
buf=io.BytesIO()
with wave.open(buf,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(pcm)
audio=buf.getvalue()
for loc in ['ru-RU','en-US']:
 ru=loc.startswith('ru');print(loc,flush=True)
 with tempfile.TemporaryDirectory(prefix='guppy-vox2-mode-ui-') as d,sync_playwright() as pw:
  root=Path(d);data=root/'data';(data/'voices').mkdir(parents=True);(data/'takes').mkdir();source=root/'reference.wav';source.write_bytes(audio)
  for id in (no_text,with_text):(data/'voices'/f'{id}.wav').write_bytes(audio)
  for id in (legacy_take,ultimate_take,plain_take):(data/'takes'/f'{id}.wav').write_bytes(audio)
  def voice(id,name,text):return dict(id=id,name=name,text=text,source='import',description='',time=1767225600000)
  sampling=dict(num_inference_steps=10,guidance_scale=2)
  take=dict(family='voxcpm2',quant='Q8_0',modelKey='vox2',seed=321,time=1767225600000,context={'name':'Test workspace','number':1},metrics={'elapsed':.1,'rtf':.05},sampling=sampling)
  seed=[['voices',voice(no_text,'QA WAV only','')],['voices',voice(with_text,'QA with transcript',ref_text)],['takes',{**take,'id':legacy_take,'lines':[{'text':'Old ordinary styled take.','voice':no_text,'instruct':'Calm and measured.'}]}],['takes',{**take,'id':ultimate_take,'time':1767225601000,'sampling':{**sampling,'ultimate_clone':True},'lines':[{'text':'Old Ultimate take.','voice':with_text,'instruct':''}]}],['takes',{**take,'id':plain_take,'time':1767225602000,'sampling':{**sampling,'ultimate_clone':True},'description':'Warm narrator','lines':[{'text':'Voice design take.','voice':'','instruct':''}]}]]
  js="import {database} from './app/database.mjs';const db=database(process.argv[1]);for(const [kind,x] of JSON.parse(process.argv[2]))db.save(kind,x);"
  subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps(seed)],cwd=repo,check=True)
  offline=root/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline VoxCPM2 UI fixture');};")
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-runtime'),'DRAMA_URL':''};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   for _ in range(160):
    try:initial=json.load(urlopen(url+'/api/status',timeout=1));break
    except OSError:time.sleep(.05)
   else:raise RuntimeError('No Guppy')
   rows=[]
   for id,family,variant in [('vox2','voxcpm2',None),('vox1','voxcpm1',None),('base6','qwen3_tts','0.6B-Base'),('pocket','pocket_tts','English')]:
    c=next(c for c in initial['catalog'] if c['family']==family and c.get('variant')==variant and (family!='voxcpm2' or c.get('quant')=='Q8_0'));rows.append(dict(id=id,family=family,variant=variant,quant=c.get('quant'),name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='unchecked'))
   status={**initial,'items':rows,'active':'vox2','family':'voxcpm2','variant':None,'task':'tts','phase':'ready','ready':True,'changing':False,'external':False,'designPreviewReceipt':uid(1000)};cat={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0};model_calls=[];queue=[];forms=[];errors=[]
   def model(r):
    body=r.request.post_data_json;model_calls.append(body);assert body['action']=='load',body;row=next(x for x in rows if x['id']==body['id']);status.update(active=row['id'],family=row['family'],variant=row['variant'],designPreviewReceipt=uid(1000+len(model_calls)) if row['id']=='vox2' else None);r.fulfill(json={})
   def queue_fixture(r):queue.append(r.request.post_data_json);r.fulfill(status=409,json={'error':'QA payload captured; native generation not run'})
   def form_fixture(r):
    body=r.request.post_data_json;forms.append((r.request.url.split('/')[-1],body));assert base64.b64decode(body['audio'])==audio
    if r.request.url.endswith('/clone-preview'):
     assert body['modelKey']==status['active'];r.fulfill(status=200,content_type='audio/wav',body=audio);return
    id=uid(20+len(forms));v=voice(id,body['name'],body['text']);(data/'voices'/f'{id}.wav').write_bytes(audio);subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps([['voices',v]])],cwd=repo,check=True);r.fulfill(json=v)
   br=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));ctx=br.new_context(locale=loc,viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark');p=ctx.new_page();p.add_init_script("localStorage.setItem('studio', JSON.stringify({modelPresets:{voxcpm2:[{name:'Legacy Vox preset',sampling:{num_inference_steps:12,guidance_scale:1.6},seed:'19',count:1}]}}));");p.set_default_timeout(12000);p.on('pageerror',lambda e: errors.append(str(e)));p.route('**/api/status',lambda r:r.fulfill(json=status));p.route('**/api/catalog',lambda r:r.fulfill(json=cat));p.route('**/api/model',model);p.route('**/api/enqueue',queue_fixture);p.route('**/api/voice',form_fixture);p.route('**/api/clone-preview',form_fixture)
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
   def assert_mode(field,ultimate_model,only):
    assert field.input_value()==('wav' if only else 'icl')
    text=field.locator('option[value=icl]').inner_text()
    assert ('Ultimate Clone' in text)==ultimate_model,text
    assert ('ICL' in text)!=ultimate_model,text
    assert field.locator('option').first.get_attribute('value')==('wav' if ultimate_model else 'icl')
   def style(index,text,hint=False):
    p.locator('#turns button.qStyle').nth(index).click();p.locator('#qInstruction').fill(text)
    if hint:assert 'Ultimate Clone' in p.locator('dialog form small').inner_text()
    p.locator('dialog form button.primary').click()
    assert p.evaluate(f'instruction(lines[{index}])')==text
   def open_picker(index=0):p.locator('#turns button.select').nth(index).click();p.locator('#findVoice').wait_for()
   def row(id):return p.locator(f'#choices button.select[onclick="choose(\'{id}\')"]')
   def pick_model(id,inline=False):
    if inline:p.locator('.designer .taskModel').click()
    else:
     if p.viewport_size['width']<851:p.locator('#mobileTags').click()
     p.locator('aside .taskModel').click()
    p.locator(f'#modelPicker .modelOption[value="{id}"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(id))
   def mode(value,key='ultimate_clone'):
    if p.viewport_size['width']<851 and not p.locator('aside.pop').count():p.locator('#mobileTags').click()
    p.locator('#'+key).select_option(value);assert p.evaluate('sampling['+json.dumps(key)+']')==(value=='icl' if key=='ultimate_clone' else value=='wav');
    if p.viewport_size['width']<851:p.locator('aside .close:visible').first.click()
   def wait_queue(before):
    # Design preparation obtains a fresh readiness receipt before runBatch sets busy.
    p.wait_for_function('!voiceDesignPreparing&&!busy');assert len(queue)==before+1,(before,len(queue));return queue[-1]
   def restore(id):
    click_page(p,"history");article=p.locator(f'button[onclick="restore(\'{id}\')"]');article.click();yes=p.locator('#yes');
    if yes.is_visible():yes.click()
    p.locator('#turns textarea').first.wait_for()
   p.goto(url);p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='vox2'");p.locator('#turns textarea').first.wait_for();p.locator('#turns textarea').first.fill('A new test line.');field=p.locator('#ultimate_clone');assert_mode(field,True,True);assert p.evaluate('sampling.ultimate_clone') is False;assert p.locator('#x_vector_only_mode').count()==0;snap('editor-ordinary')
   # Ordinary model voice and blank-transcript WAV are selectable; style remains valid with WAV-only.
   open_picker();assert_mode(p.locator('#pickerCloneMode'),True,True);assert not ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();assert ('Голос модели' if ru else 'Model voice') in row('').inner_text();snap('picker-ordinary');row(no_text).click();style(0,'Calm and measured.');before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['ultimate_clone'] is False and payload['body']['lines'][0]['voice']==no_text and payload['body']['lines'][0]['instruct']=='Calm and measured.'
   # Explicit Ultimate mode rejects style+reference without mutating either, then enforces transcript.
   mode('icl');assert_mode(field,True,False);before=len(queue);p.locator('#go').click();p.locator('#toast.show').wait_for();assert 'Ultimate Clone' in p.locator('#toast').inner_text();assert len(queue)==before and p.evaluate('instruction(lines[0])')=='Calm and measured.' and p.evaluate('lines[0].voice')==no_text;snap('style-conflict');style(0,'',hint=True);before=len(queue);p.locator('#go').click();p.locator('#missingTranscript').wait_for();assert len(queue)==before and p.evaluate('sampling.ultimate_clone') is True;close();open_picker();assert_mode(p.locator('#pickerCloneMode'),True,False);assert ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();snap('picker-ultimate');row(with_text).click();before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['ultimate_clone'] is True and payload['body']['lines'][0]['voice']==with_text and not payload['body']['lines'][0]['instruct']
   # Model voice and style without a reference remain valid even while Ultimate is selected.
   p.locator('#addLine').click();p.locator('#turns textarea').nth(1).fill('Another line.');open_picker(1);row('').click();style(1,'Warm narrator.');before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert [l['voice'] for l in payload['body']['lines']]==[with_text,''];assert payload['body']['sampling']['ultimate_clone'] is True and payload['body']['lines'][1]['instruct']=='Warm narrator.'
   # Switching via picker synchronizes the pane and reference badges without clearing search.
   open_picker();p.locator('#findVoice').fill('QA WAV');p.locator('#pickerCloneMode').select_option('wav');assert p.locator('#findVoice').input_value()=='QA WAV';assert p.evaluate('sampling.ultimate_clone') is False;assert not ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();row(no_text).click();assert_mode(field,True,True);mode('icl');p.locator('#preset').select_option('0');assert_mode(field,True,True);assert p.locator('#preset').input_value()=='0';assert p.locator('#num_inference_steps').input_value()=='12';assert p.locator('#guidance_scale').input_value()=='1.6';p.locator('#resetParams').click();assert_mode(field,True,True)
   # Voice design has no reference. No irrelevant clone control, no hidden mode loss via reset/apply/save.
   mode('icl');click_page(p,"design");p.locator('[onclick="createTab(\'design\')"]').click();p.locator('#desc').wait_for();p.locator('#controls').click();assert p.locator('#ultimate_clone').count()==0 and p.locator('.cloneModeField').count()==0;assert p.evaluate('sampling.ultimate_clone') is True;snap('design-no-clone-mode');p.locator('#resetParams').click();assert p.evaluate('sampling.ultimate_clone') is True and not p.locator('#controls').evaluate('e=>e.classList.contains("changed")');p.locator('#preset').select_option('0');assert p.evaluate('sampling.ultimate_clone') is True and p.locator('#preset').input_value()=='0';p.locator('#savePreset').click();p.locator('#presetName').fill('Design only preset');p.locator('dialog form button.primary').click();p.wait_for_function('!dlg.open');assert 'ultimate_clone' not in p.evaluate('prefs.modelPresets.voxcpm2.find(p=>p.name==="Design only preset").sampling');assert p.evaluate('sampling.ultimate_clone') is True;p.locator('#desc').fill('A warm, calm narrator.');p.locator('#script').fill('Original test phrase.');before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['description']=='A warm, calm narrator.' and payload['body']['lines'][0]['voice']=='' and payload['readyOnly'] is True and payload['readyReceipt']==status['designPreviewReceipt']
   click_page(p,"speech");p.locator('#turns textarea').first.wait_for();assert_mode(field,True,False);p.locator('#preset').select_option('1');assert_mode(field,True,True);p.locator('#resetParams').click()
   # Library import defaults to WAV-only with optional words. Explicit Ultimate requires exact words; retain typed text on toggles.
   click_page(p,"library");p.locator('#actions button').click();form=p.locator('dialog form');fmode=form.locator('[name=cloneMode]');form.locator('[name=title]').fill('Imported QA voice');form.locator('[name=wav]').set_input_files(str(source));assert_mode(fmode,True,True);assert form.locator('[name=words]').get_attribute('required') is None;snap('import-ordinary');fmode.select_option('icl');assert form.locator('[name=words]').get_attribute('required') is not None;before=len(forms);form.locator('button.primary').click();assert len(forms)==before and not form.locator('[name=words]').evaluate('e=>e.validity.valid');form.locator('[name=words]').fill(ref_text);fmode.select_option('wav');assert form.locator('[name=words]').input_value()==ref_text;fmode.select_option('icl');assert form.locator('[name=words]').input_value()==ref_text;snap('import-ultimate');fmode.select_option('wav');form.locator('button.primary').click();p.wait_for_function('page===\'library\' && !dlg.open');assert len(forms)==before+1 and forms[-1][1]['sampling']=={'ultimate_clone':False} and forms[-1][1]['text']==ref_text
   # Actual browser upload/preview payloads and separate Qwen/Vox choices despite opposite boolean semantics.
   click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');fmode=form.locator('[name=cloneMode]');form.locator('[name=title]').fill('Vox QA preview');form.locator('[name=wav]').set_input_files(str(source));form.locator('[name=sample]').fill('My exact preview text.');assert_mode(fmode,True,True);form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][0]=='clone-preview' and forms[-1][1]['sampling']=={'ultimate_clone':False} and forms[-1][1]['text']=='';snap('clone-ordinary');fmode.select_option('icl');assert form.locator('#cloneAudio').is_hidden();assert form.locator('[name=words]').get_attribute('required') is not None;before=len(forms);form.locator('#cloneTest').click();assert len(forms)==before;form.locator('[name=words]').fill(ref_text);form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][1]['sampling']=={'ultimate_clone':True} and forms[-1][1]['text']==ref_text;snap('clone-ultimate')
   pick_model('base6',inline=True);assert_mode(fmode,False,False);fmode.select_option('wav');form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][1]['sampling']=={'x_vector_only_mode':True};pick_model('vox2',inline=True);assert_mode(fmode,True,False);fmode.select_option('wav');pick_model('base6',inline=True);assert_mode(fmode,False,True);pick_model('vox1',inline=True);assert form.locator('[data-clone-mode]').is_hidden() and fmode.is_disabled();assert form.locator('[name=words]').get_attribute('required') is not None;form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert 'sampling' not in forms[-1][1];pick_model('pocket',inline=True);assert form.locator('[data-clone-mode]').is_hidden() and fmode.is_disabled();pick_model('vox2',inline=True);assert_mode(fmode,True,True);assert form.locator('[name=wav]').evaluate('e=>e.files.length')==1 and form.locator('[name=words]').input_value()==ref_text and form.locator('[name=sample]').input_value()=='My exact preview text.'
   # Editor mode is model-scoped, persists through reload and leaves VoxCPM1 unchanged.
   # The preceding inline clone contains unsaved file/transcript/preview edits.
   click_page(p,"speech");p.locator('dialog.voiceDraftAsk[open]').wait_for();assert p.evaluate("page==='design'");p.locator('dialog.voiceDraftAsk button[value=yes]').click();p.locator('#turns textarea').first.wait_for();mode('icl');pick_model('base6');assert_mode(p.locator('#x_vector_only_mode'),False,False);mode('wav','x_vector_only_mode');pick_model('vox1');assert p.locator('.cloneModeField').count()==0;assert 'ultimate_clone' not in p.evaluate('sampling') and 'x_vector_only_mode' not in p.evaluate('sampling');pick_model('vox2');assert_mode(field,True,False);p.evaluate('storage.flush()');p.reload();p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='vox2'");field.wait_for();assert_mode(field,True,False);pick_model('base6');assert_mode(p.locator('#x_vector_only_mode'),False,True);pick_model('vox2');assert_mode(field,True,False)
   # Old ordinary styled takes retry exactly despite current Ultimate; new Ultimate retry remains explicit.
   restore(legacy_take);assert_mode(field,True,True);mode('icl');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==legacy_take and payload['body']['sampling'].get('ultimate_clone',False) is False and payload['body']['lines'][0]['instruct']=='Calm and measured.'
   restore(ultimate_take);assert_mode(field,True,False);mode('wav');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==ultimate_take and payload['body']['sampling']['ultimate_clone'] is True and payload['body']['lines'][0]['voice']==with_text
   # History labels describe actual clone takes only, not a pure design result saved while Ultimate was selected.
   pick_model('vox1');click_page(p,"history");
   for id,expected in [(legacy_take,'Только WAV' if ru else 'WAV only'),(ultimate_take,'Ultimate Clone'),(plain_take,None)]:
    card=p.locator('.card').filter(has=p.locator(f'button[onclick="restore(\'{id}\')"]'));card.locator('details summary').click();text=card.locator('details small').inner_text();assert ((expected in text) if expected else ('Ultimate Clone' not in text and ('Режим клонирования' if ru else 'Clone mode') not in text))
   restore(ultimate_take);assert p.locator('#ultimate_clone').count()==0 and p.evaluate('modelInfo.active')=='vox1';pick_model('vox2');assert_mode(field,True,False);pick_model('vox1');restore(legacy_take);pick_model('vox2');assert_mode(field,True,True)
   # A no-reference design take saved with raw true did not use Ultimate; restoring it must preserve ordinary.
   click_page(p,"history");p.locator(f'button[onclick="restore(\'{plain_take}\')"]').click();yes=p.locator('dialog.ask button[value=yes]');
   if yes.is_visible():yes.click()
   p.locator('#desc').wait_for();assert p.evaluate('sampling.ultimate_clone') is False;click_page(p,"speech");p.locator('#turns textarea').first.wait_for();assert_mode(field,True,True)
   for width in [390,320]:
    p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(150);p.locator('#mobileTags').click();assert field.is_visible();assert_mode(field,True,True);snap('mobile-ordinary');field.select_option('icl');snap('mobile-ultimate');p.locator('aside .close:visible').first.click();open_picker();assert_mode(p.locator('#pickerCloneMode'),True,False);snap('mobile-picker-ultimate');p.locator('#pickerCloneMode').select_option('wav');assert not ('Нужна расшифровка' if ru else 'Needs transcript') in row(no_text).inner_text();snap('mobile-picker-ordinary');close();assert p.evaluate('sampling.ultimate_clone') is False
    click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');fmode=form.locator('[name=cloneMode]');assert fmode.is_visible();fmode.select_option('icl');snap('mobile-clone-ultimate');assert form.locator('[name=words]').get_attribute('required') is not None;click_page(p,"speech");p.locator('#turns textarea').first.wait_for()
   assert not errors,errors;print('PASS',loc,'VoxCPM2 ordinary/Ultimate, style conflict retention, mixed lines, pure design hidden mode/presets, forms and model isolation, reload/history/retry, 1366/390/320',flush=True);ctx.close();br.close()
  finally:app.terminate();app.wait(timeout=10)
print('PASS VoxCPM2 explicit Ultimate Clone UI RU/EN all widths; no actual native inference')
