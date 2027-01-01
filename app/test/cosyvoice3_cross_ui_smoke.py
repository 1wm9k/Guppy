"""CosyVoice3 zero-shot/cross-lingual and existing instruct UX regression with actual browser and server.

Model status/load and generation/voice-form response are declared fixtures. A
technical PCM WAV verifies real browser FileReader, reference-player and exact
HTTP payload, not speaker similarity or native synthesis. No model downloads.
Run GUPPY_TEST_CHROMIUM=/path/to/chrome python app/test/cosyvoice3_cross_ui_smoke.py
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
no_text,with_text,legacy_take,cross_take,styled_take,mixed_take,saved_cross,saved_styled=map(uid,range(1,9));ref_text='Exact reference transcript for the test.'
# Nonmusical technical noise envelope; no user recording and no real inference.
rng=random.Random(44);pcm=bytearray()
for i in range(16000*2):pcm+=struct.pack('<h',round(rng.uniform(-1,1)*max(0,math.sin(i/16000*9))*5000))
buf=io.BytesIO()
with wave.open(buf,'wb') as w:w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(pcm)
audio=buf.getvalue()
for loc in ['ru-RU','en-US']:
 ru=loc.startswith('ru');print(loc,flush=True)
 with tempfile.TemporaryDirectory(prefix='guppy-cosy-mode-ui-') as d,sync_playwright() as pw:
  root=Path(d);data=root/'data';(data/'voices').mkdir(parents=True);(data/'takes').mkdir();source=root/'reference.wav';source.write_bytes(audio)
  for id in (no_text,with_text,saved_cross,saved_styled):(data/'voices'/f'{id}.wav').write_bytes(audio)
  for id in (legacy_take,cross_take,styled_take,mixed_take):(data/'takes'/f'{id}.wav').write_bytes(audio)
  def voice(id,name,text):return dict(id=id,name=name,text=text,source='import',description='',time=1767225600000)
  sampling=dict(num_inference_steps=10,synthesisSpeed=1,top_k=25)
  take=dict(family='cosyvoice3',quant='Q8_0',modelKey='cosy8',seed=321,time=1767225600000,context={'name':'Test workspace','number':1},metrics={'elapsed':.1,'rtf':.05},sampling=sampling)
  cross={**sampling,'cross_lingual':True}
  seed=[['voices',voice(no_text,'QA WAV only','')],['voices',voice(with_text,'QA with transcript',ref_text)],
   ['takes',{**take,'id':legacy_take,'lines':[{'text':'Old zero-shot take.','voice':with_text,'instruct':''}]}],
   ['takes',{**take,'id':cross_take,'time':1767225601000,'sampling':cross,'lines':[{'text':'Cross-lingual take.','voice':no_text,'instruct':''}]}],
   ['takes',{**take,'id':styled_take,'time':1767225602000,'sampling':cross,'lines':[{'text':'All styled take.','voice':no_text,'instruct':'Calm and measured.'}]}],
   ['takes',{**take,'id':mixed_take,'time':1767225603000,'sampling':cross,'lines':[{'text':'Styled line.','voice':no_text,'instruct':'Calm and measured.'},{'text':'Unstyled line.','voice':no_text,'instruct':''}]}],
   ['voices',{**voice(saved_cross,'QA saved cross','Cross-lingual take.'),'source':'cosyvoice3','take':cross_take,'sampling':cross}],
   ['voices',{**voice(saved_styled,'QA saved styled','All styled take.'),'source':'cosyvoice3','take':styled_take,'sampling':cross}]]
  js="import {database} from './app/database.mjs';const db=database(process.argv[1]);for(const [kind,x] of JSON.parse(process.argv[2]))db.save(kind,x);"
  subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps(seed)],cwd=repo,check=True)
  offline=root/'offline.mjs';offline.write_text("const fetch0=globalThis.fetch; globalThis.fetch=(u,o)=>{const a=typeof u==='string'?u:u.url;if(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(a))return fetch0(u,o);throw Error('offline CosyVoice3 UI fixture');};")
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  url=f'http://127.0.0.1:{port}';env={**os.environ,'PORT':str(port),'STUDIO_DATA':str(data),'DRAMA_BIN':str(root/'no-runtime'),'DRAMA_URL':''};app=subprocess.Popen(['node','--import',str(offline),str(repo/'app/server.mjs')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   for _ in range(160):
    try:initial=json.load(urlopen(url+'/api/status',timeout=1));break
    except OSError:time.sleep(.05)
   else:raise RuntimeError('No Guppy')
   rows=[]
   for id,family,variant,quant in [('cosy8','cosyvoice3',None,'Q8_0'),('cosy32','cosyvoice3',None,'F32'),('base6','qwen3_tts','0.6B-Base',None),('vox2','voxcpm2',None,'Q8_0'),('vox1','voxcpm1',None,None),('pocket','pocket_tts','English',None)]:
    c=next(c for c in initial['catalog'] if c['family']==family and c.get('variant')==variant and (quant is None or c['quant']==quant));rows.append(dict(id=id,family=family,variant=variant,quant=c.get('quant'),name=c['name'],file='/QA/Models/'+c['name'],catalogId=c['id'],size=c['size'],tuning=initial['tuning'],integrity='unchecked'))
   status={**initial,'items':rows,'active':'cosy8','family':'cosyvoice3','variant':None,'task':'tts','phase':'ready','ready':True,'changing':False,'external':False};cat={'catalog':initial['catalog'],'stats':{},'checked':0,'updated':False,'live':0};model_calls=[];queue=[];forms=[];errors=[]
   def model(r):
    body=r.request.post_data_json;model_calls.append(body);assert body['action']=='load',body;row=next(x for x in rows if x['id']==body['id']);status.update(active=row['id'],family=row['family'],variant=row['variant']);r.fulfill(json={})
   def queue_fixture(r):queue.append(r.request.post_data_json);r.fulfill(status=409,json={'error':'QA payload captured; native generation not run'})
   def form_fixture(r):
    body=r.request.post_data_json;forms.append((r.request.url.split('/')[-1],body));assert base64.b64decode(body['audio'])==audio
    if r.request.url.endswith('/clone-preview'):
     assert body['modelKey']==status['active'];r.fulfill(status=200,content_type='audio/wav',body=audio);return
    id=uid(20+len(forms));v=voice(id,body['name'],body['text']);(data/'voices'/f'{id}.wav').write_bytes(audio);subprocess.run(['node','--input-type=module','-e',js,str(data),json.dumps([['voices',v]])],cwd=repo,check=True);r.fulfill(json=v)
   br=pw.chromium.launch(executable_path=os.environ.get('GUPPY_TEST_CHROMIUM'));ctx=br.new_context(locale=loc,viewport={'width':1366,'height':768},color_scheme='light' if ru else 'dark');p=ctx.new_page();p.add_init_script("localStorage.setItem('studio', JSON.stringify({modelPresets:{cosyvoice3:[{name:'Legacy Cosy preset',sampling:{num_inference_steps:12,synthesisSpeed:1,top_k:25},seed:'19',count:1}]}}));");p.set_default_timeout(12000);p.on('pageerror',lambda e: errors.append(str(e)));p.route('**/api/status',lambda r:r.fulfill(json=status));p.route('**/api/catalog',lambda r:r.fulfill(json=cat));p.route('**/api/model',model);p.route('**/api/enqueue',queue_fixture);p.route('**/api/voice',form_fixture);p.route('**/api/clone-preview',form_fixture)
   def snap(n):
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1');
    if p.locator('dialog[open]').count():assert p.locator('dialog[open]').first.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    # Mode label, select and help must each have full-width rows even in the narrow parameter drawer.
    for field in p.locator('.cloneModeField:visible').all():
     assert field.evaluate('e=>{const b=e.getBoundingClientRect(),s=e.querySelector("select").getBoundingClientRect(),h=e.querySelector("small").getBoundingClientRect();return s.width>=b.width-2&&h.top>=s.bottom-1&&h.width>=b.width-2}')
    if shots:
     if p.locator('#toast.show').count():p.locator('#toast').wait_for(state='hidden')
     p.screenshot(path=str(Path(shots)/f'{loc}-{p.viewport_size["width"]}-{n}.png'))
   def close():p.locator('dialog[open] header button').first.click()
   def assert_mode(field,key,only):
    assert field.input_value()==('wav' if only else 'icl')
    text=field.locator('option[value=icl]').inner_text();wav=field.locator('option[value=wav]').inner_text()
    if key=='cross_lingual':assert 'Zero-shot' in text and 'Cross-lingual' in wav and 'ICL' not in text
    elif key=='ultimate_clone':assert 'Ultimate Clone' in text and 'Cross-lingual' not in wav
    else:assert 'ICL' in text and 'Cross-lingual' not in wav
    assert field.locator('option').first.get_attribute('value')==('wav' if key=='ultimate_clone' else 'icl')
   def style(index,text):
    p.locator('#turns button.qStyle').nth(index).click();p.locator('#qInstruction').fill(text)
    assert ('отдельный режим' if ru else 'separate mode') in p.locator('dialog form small').inner_text()
    p.locator('dialog form button.primary').click();assert p.evaluate(f'instruction(lines[{index}])')==text
   def open_picker(index=0):p.locator('#turns button.select').nth(index).click();p.locator('#findVoice').wait_for()
   def row(id):return p.locator(f'#choices button.select[onclick="choose(\'{id}\')"]')
   def pick_model(id,inline=False):
    if inline:p.locator('.designer .taskModel').click()
    else:
     if p.viewport_size['width']<851:p.locator('#mobileTags').click()
     p.locator('aside .taskModel').click()
    p.locator(f'#modelPicker .modelOption[value="{id}"]').click();p.wait_for_function('modelInfo.active==='+json.dumps(id))
   def mode(value,key='cross_lingual'):
    if p.viewport_size['width']<851 and not p.locator('aside.pop').count():p.locator('#mobileTags').click()
    p.locator('#'+key).select_option(value);assert p.evaluate('sampling['+json.dumps(key)+']')==(value=='icl' if key=='ultimate_clone' else value=='wav');
    if p.viewport_size['width']<851:p.locator('aside .close:visible').first.click()
   def wait_queue(before):p.wait_for_function('!busy');assert len(queue)==before+1,(before,len(queue));return queue[-1]
   def restore(id):
    click_page(p,"history");article=p.locator(f'button[onclick="restore(\'{id}\')"]');article.click();yes=p.locator('#yes');
    if yes.is_visible():yes.click()
    p.locator('#turns textarea').first.wait_for()
   p.goto(url);p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='cosy8'")
   p.locator('#turns textarea').first.wait_for();p.locator('#turns textarea').first.fill('A new test line.')
   field=p.locator('#cross_lingual');assert_mode(field,'cross_lingual',False);assert p.evaluate('sampling.cross_lingual') is False
   # Existing reference/style, seed and speed remain; no extra unsupported mode.
   assert p.locator('#turns button.qStyle').count()==1 and p.locator('#seed').count()==1 and p.locator('#synthesisSpeed').count()==1
   assert p.locator('#x_vector_only_mode,#ultimate_clone').count()==0;snap('editor-zero-shot')
   badge='Нужен текст для Zero-shot' if ru else 'Needs transcript for Zero-shot'
   open_picker();assert_mode(p.locator('#pickerCloneMode'),'cross_lingual',False);assert badge in row(no_text).inner_text();assert not row('').count();snap('picker-zero-shot')
   # Unlike ICL, a textless voice remains assignable in zero-shot because that
   # line can use the existing independent instruct template. Unstyled submit
   # remains strict, never silently falls back to cross-lingual.
   row(no_text).click();assert p.evaluate('lines[0].voice')==no_text
   before=len(queue);p.locator('#go').click();p.locator('#missingTranscript').wait_for();assert len(queue)==before and p.evaluate('sampling.cross_lingual') is False;assert 'Zero-shot' in p.locator('dialog').inner_text();close()
   style(0,'Calm and measured.');open_picker();assert badge not in row(no_text).inner_text();close()
   before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['cross_lingual'] is False and payload['body']['lines'][0]['voice']==no_text and payload['body']['lines'][0]['instruct']=='Calm and measured.'
   # Cross-lingual can coexist with the *existing* styled lines, without changing
   # their style/template. A separate unstyled line accepts the same WAV-only voice.
   p.locator('#addLine').click();p.locator('#turns textarea').nth(1).fill('Another line.');open_picker(1);row(no_text).click()
   before=len(queue);p.locator('#go').click();p.locator('#missingTranscript').wait_for();assert len(queue)==before;close()
   open_picker(1);p.locator('#findVoice').fill('QA WAV');p.locator('#pickerCloneMode').select_option('wav');assert p.locator('#findVoice').input_value()=='QA WAV';assert badge not in row(no_text).inner_text();snap('picker-cross-lingual');row(no_text).click()
   assert_mode(field,'cross_lingual',True);assert p.evaluate('instruction(lines[0])')=='Calm and measured.';snap('editor-cross-lingual')
   before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['cross_lingual'] is True and [l['voice'] for l in payload['body']['lines']]==[no_text,no_text] and [l['instruct'] for l in payload['body']['lines']]==['Calm and measured.','']
   open_picker(1);row(with_text).click();before=len(queue);p.locator('#go').click();payload=wait_queue(before);assert payload['body']['sampling']['cross_lingual'] is True and payload['body']['lines'][1]['voice']==with_text
   # Legacy preset maps missing flag to false, stays selected, and Reset
   # returns to native zero-shot. Explicit cross preset round-trips separately.
   p.locator('#preset').select_option('0');assert_mode(field,'cross_lingual',False);assert p.locator('#preset').input_value()=='0';assert p.locator('#num_inference_steps').input_value()=='12'
   mode('wav');p.locator('#savePreset').click();p.locator('#presetName').fill('Cross test preset');p.locator('dialog form button.primary').click();p.wait_for_function('!dlg.open');assert p.evaluate('prefs.modelPresets.cosyvoice3.find(p=>p.name==="Cross test preset").sampling.cross_lingual') is True
   p.locator('#resetParams').click();assert_mode(field,'cross_lingual',False);p.locator('#preset').select_option(label='Cross test preset');assert_mode(field,'cross_lingual',True);p.locator('#resetParams').click()
   # Actual browser file input/import: strict default, explicit alternate,
   # saved reference transcript remains unchanged when toggling modes.
   click_page(p,"library");p.locator('#actions button').click();form=p.locator('dialog form');fmode=form.locator('[name=cloneMode]')
   # A mode switch must not clear an unrelated missing-name notice.
   form.locator('button.primary').click();assert p.locator('dialog .inlineNotice').is_visible();fmode.select_option('wav');assert p.locator('dialog .inlineNotice').is_visible();fmode.select_option('icl')
   form.locator('[name=title]').fill('Imported QA voice');form.locator('[name=wav]').set_input_files(str(source));assert_mode(fmode,'cross_lingual',False);assert form.locator('[name=words]').get_attribute('required') is not None;snap('import-zero-shot')
   before=len(forms);form.locator('button.primary').click();assert len(forms)==before and not form.locator('[name=words]').evaluate('e=>e.validity.valid') and p.locator('dialog .inlineNotice').is_visible()
   # The required transcript is now optional, so its obsolete validation
   # message clears immediately; previously entered words are still retained.
   fmode.select_option('wav');assert not p.locator('dialog .inlineNotice').count();assert form.locator('[name=words]').get_attribute('required') is None;assert 'Zero-shot' in form.locator('[data-transcript-help]').inner_text();form.locator('[name=words]').fill(ref_text)
   fmode.select_option('icl');assert form.locator('[name=words]').input_value()==ref_text;fmode.select_option('wav');assert form.locator('[name=words]').input_value()==ref_text;snap('import-cross-lingual')
   form.locator('button.primary').click();p.wait_for_function("page==='library' && !dlg.open");assert len(forms)==before+1 and forms[-1][1]['sampling']=={'cross_lingual':True} and forms[-1][1]['text']==ref_text
   # Saved voice derived from a styled-only take must not falsely label the
   # unused selected ordinary clone mode; actual cross provenance is visible.
   for id,expected in [(saved_cross,True),(saved_styled,False)]:
    p.locator(f'button.manage[onclick="openVoice(\'{id}\')"]').click();p.locator('dialog details summary').click();text=p.locator('dialog details small').inner_text();assert ('Cross-lingual' in text)==expected;close()
   # Clone preview, exact bool and retained words/sample/file through the
   # physical Q8/F32 entries and unrelated Qwen, VoxCPM2, VoxCPM1, Pocket models.
   click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');fmode=form.locator('[name=cloneMode]')
   form.locator('[name=title]').fill('Cosy QA preview');form.locator('[name=wav]').set_input_files(str(source));form.locator('[name=sample]').fill('My exact preview text.');assert_mode(fmode,'cross_lingual',False)
   before=len(forms);form.locator('#cloneTest').click();assert len(forms)==before and p.locator('#toast.show').count();fmode.select_option('wav');assert not p.locator('#toast.show').count();form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][0]=='clone-preview' and forms[-1][1]['sampling']=={'cross_lingual':True} and forms[-1][1]['text']=='';snap('clone-cross-lingual')
   form.locator('[name=words]').fill(ref_text);fmode.select_option('icl');assert form.locator('#cloneAudio').is_hidden();form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][1]['sampling']=={'cross_lingual':False} and forms[-1][1]['text']==ref_text;snap('clone-zero-shot')
   fmode.select_option('wav');pick_model('cosy32',inline=True);assert_mode(fmode,'cross_lingual',True)
   pick_model('base6',inline=True);assert_mode(fmode,'x_vector_only_mode',False);fmode.select_option('wav');form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert forms[-1][1]['sampling']=={'x_vector_only_mode':True}
   pick_model('vox2',inline=True);assert_mode(fmode,'ultimate_clone',True);fmode.select_option('icl');pick_model('cosy8',inline=True);assert_mode(fmode,'cross_lingual',True)
   pick_model('vox1',inline=True);assert form.locator('[data-clone-mode]').is_hidden() and fmode.is_disabled();assert form.locator('[name=words]').get_attribute('required') is not None;form.locator('#cloneTest').click();form.locator('#cloneAudio').wait_for(state='visible');assert 'sampling' not in forms[-1][1]
   pick_model('pocket',inline=True);assert form.locator('[data-clone-mode]').is_hidden() and fmode.is_disabled();pick_model('vox2',inline=True);assert_mode(fmode,'ultimate_clone',False);pick_model('base6',inline=True);assert_mode(fmode,'x_vector_only_mode',True);pick_model('cosy8',inline=True);assert_mode(fmode,'cross_lingual',True)
   assert form.locator('[name=wav]').evaluate('e=>e.files.length')==1 and form.locator('[name=words]').input_value()==ref_text and form.locator('[name=sample]').input_value()=='My exact preview text.'
   # Form mode is local (not a project setting). Editor mode remains separate
   # and round-trips across families, quantizations and a reload.
   # The preceding inline clone contains unsaved file/transcript/preview edits.
   click_page(p,"speech");p.locator('dialog.voiceDraftAsk[open]').wait_for();assert p.evaluate("page==='design'");p.locator('dialog.voiceDraftAsk button[value=yes]').click();p.locator('#turns textarea').first.wait_for();assert_mode(field,'cross_lingual',False);mode('wav');pick_model('cosy32');assert_mode(field,'cross_lingual',True)
   pick_model('base6');assert_mode(p.locator('#x_vector_only_mode'),'x_vector_only_mode',False);mode('wav','x_vector_only_mode');pick_model('vox2');assert_mode(p.locator('#ultimate_clone'),'ultimate_clone',True);mode('icl','ultimate_clone')
   pick_model('vox1');assert p.locator('.cloneModeField').count()==0 and 'cross_lingual' not in p.evaluate('sampling');pick_model('cosy8');assert_mode(field,'cross_lingual',True);p.evaluate('storage.flush()');p.reload();p.wait_for_function("typeof modelInfo!=='undefined' && modelInfo?.active==='cosy8'");field.wait_for();assert_mode(field,'cross_lingual',True)
   pick_model('base6');assert_mode(p.locator('#x_vector_only_mode'),'x_vector_only_mode',True);pick_model('vox2');assert_mode(p.locator('#ultimate_clone'),'ultimate_clone',False);pick_model('cosy8');assert_mode(field,'cross_lingual',True)
   # Exact old takes use their recorded mode on Retry, regardless of the
   # current editor mode. A legacy zero-shot and mixed style/cross take differ.
   restore(legacy_take);assert_mode(field,'cross_lingual',False);mode('wav');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==legacy_take and payload['body']['sampling'].get('cross_lingual',False) is False
   restore(cross_take);assert_mode(field,'cross_lingual',True);mode('icl');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==cross_take and payload['body']['sampling']['cross_lingual'] is True and payload['body']['lines'][0]['voice']==no_text
   restore(styled_take);assert_mode(field,'cross_lingual',False);assert p.evaluate('instruction(lines[0])')=='Calm and measured.';before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==styled_take and payload['body']['sampling']['cross_lingual'] is True and payload['body']['lines'][0]['instruct']=='Calm and measured.'
   restore(mixed_take);assert_mode(field,'cross_lingual',True);mode('icl');before=len(queue);p.locator('#player button[onclick^=again]').click();payload=wait_queue(before);assert payload['retry']==mixed_take and payload['body']['sampling']['cross_lingual'] is True and [l['instruct'] for l in payload['body']['lines']]==['Calm and measured.','']
   # Honest history labels even while another family is active; mixed take
   # specifies the mode only for unstyled lines, all-styled shows no claim.
   pick_model('vox1');click_page(p,"history")
   for id,expected in [(legacy_take,'Zero-shot'),(cross_take,'Cross-lingual'),(styled_take,None),(mixed_take,'Cross-lingual')]:
    card=p.locator('.card').filter(has=p.locator(f'button[onclick="restore(\'{id}\')"]'));card.locator('details summary').click();value=card.locator('details small').inner_text()
    if expected:assert expected in value,(id,value)
    else:assert 'Zero-shot' not in value and 'Cross-lingual' not in value and ('Режим клонирования' if ru else 'Clone mode') not in value
    if id==mixed_take:assert ('реплик без стиля' if ru else 'unstyled lines') in value
   restore(cross_take);assert p.locator('#cross_lingual').count()==0 and p.evaluate('modelInfo.active')=='vox1';pick_model('cosy8');assert_mode(field,'cross_lingual',True)
   pick_model('vox1');restore(legacy_take);pick_model('cosy8');assert_mode(field,'cross_lingual',False)
   pick_model('vox1');restore(styled_take);pick_model('cosy8');assert_mode(field,'cross_lingual',False)
   # Narrow desktop-to-mobile transition, actual picker, form and parameter controls.
   for width in [390,320]:
    p.set_viewport_size({'width':width,'height':844});p.wait_for_timeout(150);p.locator('#mobileTags').click();assert field.is_visible();assert_mode(field,'cross_lingual',False);snap('mobile-zero-shot');field.select_option('wav');snap('mobile-cross-lingual');p.locator('aside .close:visible').first.click();open_picker();assert_mode(p.locator('#pickerCloneMode'),'cross_lingual',True);snap('mobile-picker-cross-lingual');p.locator('#pickerCloneMode').select_option('icl');snap('mobile-picker-zero-shot');close();assert p.evaluate('sampling.cross_lingual') is False
    click_page(p,"design");p.locator('[onclick="createTab(\'clone\')"]').click();form=p.locator('form.cloneForm');fmode=form.locator('[name=cloneMode]');assert fmode.is_visible();fmode.select_option('wav');snap('mobile-clone-cross-lingual');assert form.locator('[name=words]').get_attribute('required') is None;fmode.select_option('icl');snap('mobile-clone-zero-shot');assert form.locator('[name=words]').get_attribute('required') is not None;click_page(p,"speech");p.locator('#turns textarea').first.wait_for()
   assert not errors,errors;print('PASS',loc,'CosyVoice3 zero-shot/cross-lingual, independent styled lines, strict per-line preflight, exact form/preset/history/retry, preserved other models, 1366/390/320',flush=True);ctx.close();br.close()
  finally:app.terminate();app.wait(timeout=10)
print('PASS CosyVoice3 explicit cross-lingual UI RU/EN all widths; no actual native inference')
