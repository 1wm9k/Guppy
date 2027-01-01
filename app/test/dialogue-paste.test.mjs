import {test} from "node:test";
import assert from "node:assert/strict";
import Paste from "../../public/dialogue-paste-parser.js";
import {database} from "../database.mjs";
import {DatabaseSync} from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const only=(value={})=>({...Object.fromEntries(["paragraphs","triple","newline","pipe","hyphen","customEnabled"].map(k=>[k,false])),enabled:true,...value});
const parts=(raw,prefs,voices=[])=>Paste.importParse(raw,{...Paste.importOptions(prefs),separator:"configured",commentsEnabled:false},prefs,voices).parts.map(p=>p.raw);

test("safe default suggestions preserve normal text and split exact whole-line markers/blank paragraphs",()=>{
  assert.deepEqual(Paste.preferences(),{enabled:true,paragraphs:true,triple:true,newline:false,pipe:false,hyphen:false,customEnabled:false,custom:"",commentsEnabled:true,commentPrefix:"//"});
  assert.equal(Paste.detect("One\nTwo").trigger,false);assert.equal(Paste.detect("One | Two").trigger,false);assert.equal(Paste.detect("One --- Two").trigger,false);
  assert.deepEqual(parts("One\r\n\t \r\nTwo\r\n\r\n\r\nThree"),["One","Two","Three"]);
  assert.deepEqual(parts("# Heading\n[whisper] One\n \t--- \nTwo\nnot---a separator"),["# Heading\n[whisper] One","Two\nnot---a separator"]);
  assert.deepEqual(parts("\n---\nOne\n---\n---\nTwo\n---\n"),["One","Two"]);
  assert.equal(Paste.detect("---\n  \n---").separator,"triple");
  assert.deepEqual(Paste.importMaterialize(imported("---\n  \n---","triple")),{error:"no-lines"});
  assert.equal(Paste.detect("One\n---\n").separator,"triple");
  assert.equal(Paste.detect("One\n\nTwo",{enabled:false}).trigger,false);
});

test("explicit configured combination preserves opt-in newline, pipe, standalone hyphen and custom literal without regex",()=>{
  assert.deepEqual(parts("A\r\nB\rC",only({newline:true})),["A","B","C"]);
  assert.deepEqual(parts("A||B| |C",only({pipe:true})),["A","B","C"]);
  assert.deepEqual(parts("well-being\n-\nA - B",only({hyphen:true})),["well-being","A - B"]);
  assert.equal(Paste.detect("a-b",only({hyphen:true})).trigger,false);
  assert.deepEqual(parts("A.*[x]B.*[x]C",only({customEnabled:true,custom:".*[x]"})),["A","B","C"]);
  assert.equal(Paste.detect("A\nB",only({customEnabled:true,custom:"\\n"})).trigger,false);
  assert.deepEqual(parts("A\\nB",only({customEnabled:true,custom:"\\n"})),["A","B"]);
  assert.deepEqual(parts("A\n\n---\nB||C\n-\nD%%E",{paragraphs:true,triple:true,pipe:true,hyphen:true,customEnabled:true,custom:"%%"}),["A","B","C","D","E"]);
  assert.deepEqual(parts("a :: b :: c",only({customEnabled:true,custom:" :: "})),["a","b","c"]);
  for(const custom of ["", "   ","x".repeat(33),"\u0000","\n"]){assert.equal(Paste.preferences({customEnabled:true,custom}).customEnabled,false);assert.equal(Paste.validCustom(custom),false);}
});

test("named markers match exact unambiguous compatible names; unresolved and empty markers require explicit choices",()=>{
  const library=[{id:"a",name:"Alice",compatible:true},{id:"b",name:"Bob",compatible:false},{id:"c",name:"Twins",compatible:true},{id:"d",name:"Twins",compatible:false},{id:"e",name:"Марина",compatible:true}];
  const raw="{Alice} First [laugh]\n\n{alice} Case sensitive\n\n{Bob} Incompatible\n\n{Twins} Both names\n\n  {Марина}  Текст\n\n{Alice}\n\nQuote {Alice} here\n\n{Nobody} Unknown";
  const parsed=Paste.importParse(raw,{...Paste.importOptions(),separator:"paragraphs"},{},library);
  assert.deepEqual(parsed.parts.map(p=>p.status),["resolved","unknown","incompatible","duplicate","resolved","empty","plain","unknown"]);
  const literal=new Map([["alice",null],["Bob",null],["Twins",null],["Nobody",null]]);
  const rows=Paste.importMaterialize(parsed,literal,"keep").parts;
  assert.deepEqual(rows,[{text:"First [laugh]",voiceId:"a"},{text:"{alice} Case sensitive"},{text:"{Bob} Incompatible"},{text:"{Twins} Both names"},{text:"   Текст",voiceId:"e"},{text:"{Alice}"},{text:"Quote {Alice} here"},{text:"{Nobody} Unknown"}]);
  literal.set("alice","e");literal.set("Twins","c");literal.set("Марина",null);
  const selected=Paste.importMaterialize(parsed,literal,"keep").parts;
  assert.deepEqual(selected[1],{text:"Case sensitive",voiceId:"e"});assert.deepEqual(selected[3],{text:"Both names",voiceId:"c"});assert.deepEqual(selected[4],{text:"  {Марина}  Текст"});assert.deepEqual(selected[5],{text:"{Alice}"});
  assert.equal(Paste.detect("{Alice} Just one line").trigger,false);
  assert.equal(Paste.importParse("{ Alice} Before\n\nText",{...Paste.importOptions(),separator:"paragraphs"},{},library).parts[0].status,"unknown");
});

test("insertion retains exact nonselected prefix/suffix in order and reuses one original identity",()=>{
  const imported=[{text:"One",voiceId:"a"},{text:"Two",voiceId:"b"}];
  assert.deepEqual(Paste.insertion("",0,0,imported,1),{rows:[{kind:"existing",text:"One",voiceId:"a"},{kind:"import",text:"Two",voiceId:"b"}],first:0});
  assert.deepEqual(Paste.insertion("Before REPLACE After",7,14,imported,4),{rows:[{kind:"existing",text:"Before "},{kind:"import",text:"One",voiceId:"a"},{kind:"import",text:"Two",voiceId:"b"},{kind:"suffix",text:" After"}],first:1});
  assert.deepEqual(Paste.insertion("Keep",0,0,imported,2),{rows:[{kind:"import",text:"One",voiceId:"a"},{kind:"import",text:"Two",voiceId:"b"},{kind:"existing",text:"Keep"}],first:0});
  assert.deepEqual(Paste.insertion("Keep",4,4,imported,2),{rows:[{kind:"existing",text:"Keep"},{kind:"import",text:"One",voiceId:"a"},{kind:"import",text:"Two",voiceId:"b"}],first:1});
  assert.deepEqual(Paste.insertion("Replace",0,7,imported,1).rows,[{kind:"existing",text:"One",voiceId:"a"},{kind:"import",text:"Two",voiceId:"b"}]);
  assert.equal(Paste.plainText("Before X After",7,8,"A\r\n\r\n{Someone} B"),"Before A\n\n{Someone} B After");
});

test("bounded counts, clipboard and text limits never truncate or return a partial insertion",()=>{
  assert.equal(imported(Array.from({length:80},()=>"a").join("\n\n"),"paragraphs").parts.length,80);
  assert.equal(imported(Array.from({length:81},()=>"a").join("\n\n"),"paragraphs").error,"lines");
  assert.equal(imported("a".repeat(360001)+"\n\nb","paragraphs").error,"clipboard");
  assert.equal(imported("a"+"|".repeat(32001)+"b","pipe").error,"clipboard");
  const two=[{text:"x"},{text:"y"}];assert.equal(Paste.insertion("",0,0,two,79).rows.length,2);assert.deepEqual(Paste.insertion("",0,0,two,80),{error:"lines"});
  assert.deepEqual(Paste.insertion("keep",2,2,two,78),{error:"lines"});
  assert.deepEqual(Paste.insertion("",0,0,[{text:"x".repeat(4001)},{text:"y"}],1),{error:"text"});
  assert.equal(Paste.plainText("",0,0,"x".repeat(4001)),null);assert.equal(Paste.plainText("",0,0,"x".repeat(4000)).length,4000);
});


test("authoritative dialogue names project only exact ID/name/transcript presence and fail closed rather than truncate",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-paste-names-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),other=database(root);
  store.save("voices",{id:"a",name:"Alice",text:"PRIVATE WORDS",description:"PRIVATE DESCRIPTION",path:"/PRIVATE/PATH",time:1});
  other.save("voices",{id:"b",name:"Alice",text:" \u2003 ",time:2});store.save("takes",{id:"take",name:"Alice",text:"PRIVATE TAKE"});
  assert.deepEqual(store.dialogueVoiceNames(),[{id:"b",name:"Alice",hasTranscript:false},{id:"a",name:"Alice",hasTranscript:true}]);
  other.save("voices",{id:"b",name:"Bob",text:"words",time:2});
  assert.deepEqual(store.dialogueVoiceNames()[0],{id:"b",name:"Bob",hasTranscript:true});
  other.removeVoice("b");assert.equal(store.dialogueVoiceNames().length,1);
  // An inconsistent owner row is not a trusted name; never strip a marker
  // against missing or corrupt metadata.
  const db=new DatabaseSync(path.join(root,"guppy.db"));
  db.prepare("INSERT INTO media VALUES (?,?,?,?)").run("voices","wrong",3,JSON.stringify({id:"other",name:"Alice",text:"words"}));
  assert.throws(()=>store.dialogueVoiceNames(),/Voice library unavailable/);db.prepare("DELETE FROM media WHERE kind='voices' AND id='wrong'").run();db.close();
  store.transaction(()=>{for(let i=0;i<10000;i++)store.save("voices",{id:"fixture-"+i,name:"same",time:5});});
  assert.throws(()=>store.dialogueVoiceNames(),/Voice library unavailable/);
});


test("voice revision is checked within the existing workspace CAS transaction, not at an earlier metadata read",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-paste-atomic-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),other=database(root);const init=store.bootstrap({ru:false}),old=init.items[0],key="p:"+old.id;
  store.save("voices",{id:"voice-a",name:"Alice",text:"words",time:1});
  const observed=store.dialogueVoiceSnapshot(),next={...structuredClone(old),lines:[{...old.lines[0],text:"First",voice:"voice-a"},{uid:"new-line",text:"Second",voice:""}]};
  const request={databaseId:init.id,voiceLibraryRevision:observed.revision,changes:[{key,value:next,rev:init.revs[key]}]};
  // Another connection changes a name, leaving the workspace revision intact.
  other.save("voices",{id:"voice-b",name:"Alice",text:"words",time:2});
  assert.notEqual(store.dialogueVoiceSnapshot().revision,observed.revision);
  assert.throws(()=>store.change(structuredClone(request)),e=>e.status===409&&e.message==="Voice library changed");
  assert.deepEqual(store.getProject(old.id),old);assert.equal(store.bootstrap({ru:false}).revs[key],init.revs[key]);
  other.removeVoice("voice-b");assert.equal(store.dialogueVoiceSnapshot().revision,observed.revision);
  const rev=store.change(structuredClone(request))[key];assert.equal(rev,init.revs[key]+1);assert.deepEqual(store.getProject(old.id).lines,next.lines);
  // A fresh voice receipt cannot bypass the independent workspace CAS.
  assert.throws(()=>store.change({...structuredClone(request),changes:[{key,value:old,rev:init.revs[key]}]}),e=>e.status===409&&e.message.startsWith("Conflict:"));
  assert.deepEqual(store.getProject(old.id).lines,next.lines);
});

test("shared import detection selects standalone delimiters safely, preserves ordinary paste and offers ambiguous choices",()=>{
  const detect=Paste.detect;
  assert.equal(detect("hello world").trigger,false);
  assert.equal(detect("a\nb").trigger,false);
  assert.equal(detect("A | B").trigger,false);
  assert.equal(detect("single hyphen-like text - not a line").trigger,false);
  assert.deepEqual(detect("{voice1} Привет\r\n-\r\n{alice} Hi\n-\n{voice1} Again"),{separator:"hyphen",candidates:["hyphen"],reason:"confident",trigger:true});
  assert.equal(detect("one\n\n---\n\ntwo").separator,"triple");
  assert.equal(detect("{a} one\n{b} two\n{a} again").separator,"newline");
  assert.equal(detect("one\n\ntwo").separator,"paragraphs");
  assert.deepEqual(detect("one\n-\ntwo\n---\nthree"),{separator:"none",candidates:["triple","hyphen"],reason:"ambiguous",trigger:true});
  assert.equal(detect("a | b",{pipe:true}).separator,"pipe");
  assert.equal(detect("A.*[x]B",{customEnabled:true,custom:".*[x]"}).separator,"custom");
  assert.equal(detect("one\n-\ntwo",{enabled:false}).trigger,false);
  assert.equal(detect("one",{enabled:false},{file:true}).trigger,true);
  assert.equal(detect("// comment").trigger,false);
  assert.equal(detect("one\n// comment").trigger,true);
  assert.equal(detect("a\n// comment",{commentsEnabled:false}).trigger,false);
});

const importVoiceLibrary=[
  {id:"a",name:"Alice",compatible:true},
  {id:"b",name:"Bob",compatible:false},
  {id:"c",name:"Twins",compatible:true},
  {id:"d",name:"Twins",compatible:false},
  {id:"r",name:"Рыбка",compatible:true},
];
function imported(raw,separator="hyphen",overrides={},voices=importVoiceLibrary,rules={}){
  return Paste.importParse(raw,{...Paste.importOptions(rules),separator,...overrides},rules,voices);
}
test("shared import one mapping per exact repeated name, explicit unresolved/duplicate/incompatible, no prototype key hazard",()=>{
  const parsed=imported("{voice1} Привет\r\n-\r\n{Alice} Hi\n-\n{voice1} Again\n-\n{alice} Different case\n-\n{Twins} Both\n-\n{Bob} No transcript\n-\n{__proto__} literal");
  assert.deepEqual(parsed.groups.map(g=>[g.name,g.status,g.count]),[["voice1","unknown",2],["Alice","resolved",1],["alice","unknown",1],["Twins","duplicate",1],["Bob","incompatible",1],["__proto__","unknown",1]]);
  assert.deepEqual(Paste.importMaterialize(parsed),{error:"unresolved"});
  const mapped=new Map([["voice1","r"],["alice",null],["Twins","c"],["Bob",null],["__proto__",null]]);
  assert.deepEqual(Paste.importMaterialize(parsed,mapped),{parts:[
    {text:"Привет",voiceId:"r"},{text:"Hi",voiceId:"a"},{text:"Again",voiceId:"r"},
    {text:"{alice} Different case"},{text:"Both",voiceId:"c"},{text:"{Bob} No transcript"},{text:"{__proto__} literal"}
  ]});
  mapped.set("Alice","r");
  assert.deepEqual(Paste.importMaterialize(parsed,mapped).parts[1],{text:"Hi",voiceId:"r"});
  mapped.set("voice1","");
  assert.deepEqual(Paste.importMaterialize(parsed,mapped),{error:"invalid"});
});
test("comments suppress only complete lines explicitly shown, not inline URLs or source contents",()=>{
  const raw="  // narrator note\r\n{Alice} https://example.invalid/x // inline stays\r\n-\r\n\t// second comment\r\n{Alice} second\r\n// last";
  const parsed=imported(raw);
  assert.deepEqual(parsed.comments,[{line:1,text:"  // narrator note"},{line:4,text:"\t// second comment"},{line:6,text:"// last"}]);
  assert.deepEqual(Paste.importMaterialize(parsed).parts,[{text:"https://example.invalid/x // inline stays",voiceId:"a"},{text:"second",voiceId:"a"}]);
  assert.equal(imported(raw,"hyphen",{commentsEnabled:false}).comments.length,0);
  assert.equal(imported(raw,"hyphen",{commentsEnabled:false}).parts[0].raw,"  // narrator note\n{Alice} https://example.invalid/x // inline stays");
  assert.deepEqual(imported("# note\nText\n-\n# more\nOther","hyphen",{commentPrefix:"#"}).comments.map(c=>c.text),["# note","# more"]);
  assert.equal(imported("A//B","custom",{custom:"//"}).error,"comment-prefix");
  assert.equal(imported("A\n---\nB","triple",{commentPrefix:"-"}).error,"comment-prefix");
  assert.equal(imported("A\n-\nB","hyphen",{commentPrefix:""}).error,"comment-prefix");
  assert.equal(imported("A\n-\nB","hyphen",{commentPrefix:" //"}).error,"comment-prefix");
  assert.deepEqual(imported("A\n\u00a0-\u00a0\nB").parts.map(p=>p.raw),["A","B"]);
  assert.equal(imported("A.*[x]B","custom",{custom:".*[x]"}).parts.length,2);
});
test("empty markers require explicit decision and all-comment imports never create an empty utterance",()=>{
  const parsed=imported("{Alice}\n-\n{Alice} Speech\n-\n{Unknown}");
  assert.equal(parsed.emptyCount,2);assert.equal(parsed.groups.length,1);assert.equal(parsed.groups[0].count,1);
  assert.deepEqual(Paste.importMaterialize(parsed),{error:"empty-markers"});
  assert.deepEqual(Paste.importMaterialize(parsed,new Map(),"skip"),{parts:[{text:"Speech",voiceId:"a"}]});
  assert.deepEqual(Paste.importMaterialize(parsed,new Map(),"keep"),{parts:[{text:"{Alice}"},{text:"Speech",voiceId:"a"},{text:"{Unknown}"}]});
  assert.deepEqual(Paste.importMaterialize(imported("{Alice}"),new Map(),"skip"),{error:"no-lines"});
  assert.deepEqual(Paste.importMaterialize(imported("// only comment","none")),{error:"no-lines"});
  assert.deepEqual(Paste.importMaterialize(imported("","none")),{error:"no-lines"});
  assert.deepEqual(Paste.insertion("Original",0,8,[{text:"One"}],1),{rows:[{kind:"existing",text:"One"}],first:0});
  assert.deepEqual(Paste.insertion("Before x after",7,8,[{text:"One"}],1).rows,[{kind:"existing",text:"Before "},{kind:"import",text:"One"},{kind:"suffix",text:" after"}]);
});
test("shared import chosen one delimiter never consumes alternative; legacy combination is explicit",()=>{
  const raw="one\n-\ntwo\n---\nthree\n\nfour";
  assert.deepEqual(imported(raw,"none").parts.map(p=>p.raw),[raw]);
  assert.deepEqual(imported(raw,"hyphen").parts.map(p=>p.raw),["one","two\n---\nthree\n\nfour"]);
  assert.deepEqual(imported(raw,"configured",{},importVoiceLibrary,{hyphen:true,triple:true,paragraphs:true}).parts.map(p=>p.raw),["one","two","three","four"]);
  assert.equal(imported("a","custom",{custom:""}).error,"separator");
  assert.equal(imported("a\x00b","none").error,"encoding");
  assert.equal(imported("a".repeat(360001),"none").error,"clipboard");
  assert.equal(imported("a\r\n".repeat(130000),"newline").error,"clipboard");
  assert.equal(Paste.detect("// comment\n".repeat(40000)).trigger,true);
  assert.equal(imported(Array.from({length:81},()=>"a").join("\n-\n")).error,"lines");
  assert.deepEqual(Paste.importMaterialize(imported(" \n\t","none")),{error:"no-lines"});
  assert.deepEqual(Paste.insertion("",0,0,[{text:"x".repeat(4001)}],1),{error:"text"});
  assert.deepEqual(Paste.insertion("Keep",2,2,[{text:"one"}],79),{error:"lines"});
});

test("guarded dialogue import verifies every physical workspace/line receipt under the existing transaction",async t=>{
  const faults=[
    ["insert","CREATE TRIGGER refused BEFORE INSERT ON lines WHEN NEW.id='new-line' BEGIN SELECT RAISE(IGNORE); END"],
    ["content","CREATE TRIGGER refused BEFORE UPDATE ON lines WHEN json_extract(NEW.value,'$.text')='Edited' BEGIN SELECT RAISE(IGNORE); END"],
    ["position","CREATE TRIGGER refused BEFORE UPDATE ON lines WHEN NEW.id='keep-line' AND NEW.pos<>OLD.pos BEGIN SELECT RAISE(IGNORE); END"],
    ["workspace-revision","CREATE TRIGGER refused BEFORE UPDATE ON workspaces BEGIN SELECT RAISE(IGNORE); END"],
    ["workspace-meta","CREATE TRIGGER refused AFTER UPDATE ON workspaces WHEN NEW.value<>OLD.value BEGIN UPDATE workspaces SET value=OLD.value WHERE id=NEW.id; END"],
    ["unexpected-line","CREATE TRIGGER refused BEFORE DELETE ON lines WHEN OLD.id='drop-line' BEGIN SELECT RAISE(IGNORE); END"],
  ];
  for(const [label,trigger] of faults)await t.test(label,sub=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-import-receipt-"));sub.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const store=database(root),init=store.bootstrap({ru:false}),old=init.items[0],key="p:"+old.id;
    const keep={uid:"keep-line",text:"Retained",voice:"existing",chosen:"prior-take",recordings:["prior-take"],pinned:true,gap:321};
    const drop={uid:"drop-line",text:"Old",voice:""};
    const existing={...old,lines:[old.lines[0],keep,drop]};
    const rev=store.change({changes:[{key,value:structuredClone(existing),rev:init.revs[key]}],databaseId:init.id})[key];
    store.save("voices",{id:"existing",name:"Existing",text:"Fixture"});
    store.save("takes",{id:"prior-take",text:"Retained"});
    const db=new DatabaseSync(path.join(root,"guppy.db"));
    const snapshot=()=>({
      workspace:db.prepare("SELECT rev,value FROM workspaces WHERE id=?").get(old.id),
      lines:db.prepare("SELECT id,pos,value FROM lines WHERE workspace=? ORDER BY pos,id").all(old.id),
      media:db.prepare("SELECT kind,id,value FROM media ORDER BY kind,id").all()
    });
    const before=snapshot();
    const edited={...old.lines[0],text:"Edited"},next={uid:"new-line",text:"New",voice:""};
    const value={...existing,name:"Imported",lines:[edited,next]};
    const order=[edited.uid,next.uid,keep.uid,...(label==="unexpected-line"?[]:[drop.uid])];
    const request={databaseId:init.id,dialogueImport:true,changes:[{key,rev,value,order}]};
    db.exec(trigger);
    assert.throws(()=>store.change(structuredClone(request)),e=>e.status===500&&e.message==="Dialogue import could not be saved");
    assert.deepEqual(snapshot(),before,"all intended writes, revision and any partial result rolled back");
    db.exec("DROP TRIGGER refused");
    assert.equal(store.change(structuredClone(request))[key],rev+1);
    const stored=store.getProject(old.id);
    assert.equal(stored.name,"Imported");assert.deepEqual(stored.lines.map(l=>l.uid),order);
    assert.deepEqual(stored.lines,[edited,next,keep,...(label==="unexpected-line"?[]:[drop])]);
    assert.deepEqual(snapshot().media,before.media);
    db.close();
  });
});

test("strict import verifies the final merged workspace after later queue events and rejects malformed or stale preconditions",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-import-receipt-events-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),init=store.bootstrap({ru:false}),old=init.items[0],key="p:"+old.id;
  const target=old.lines[0],edited={...target,text:"First"},second={uid:"second",text:"Second",voice:""};
  const request={databaseId:init.id,dialogueImport:true,changes:[{key,rev:init.revs[key],order:[target.uid,second.uid],value:{...old,lines:[edited,second]}}]};
  const capture=()=>store.getProject(old.id);
  const oldState=capture();
  for(const bad of [
    {...request,dialogueImport:false},
    {...request,changes:[{...request.changes[0],key:"studio"}]},
    {...request,changes:[{...request.changes[0],order:[target.uid,target.uid]}]},
    {...request,changes:[{...request.changes[0],order:[target.uid]}]},
    {...request,changes:[{...request.changes[0],value:{...old,lines:[edited,edited]}}]},
    {...request,changes:[{...request.changes[0],order:undefined}]}
  ]){assert.throws(()=>store.change(structuredClone(bad)),/Invalid dialogue import precondition/);assert.deepEqual(capture(),oldState);}
  // Another committed generation event increments cursor and takes without
  // bumping the editor CAS revision. Import must verify the replayed state,
  // not discard the event or compare against only the browser delta.
  store.save("takes",{id:"new-queue-take",text:"Original"});
  const seq=store.record(old.id,{track:target.uid,take:"new-queue-take",dest:"result"});
  assert.equal(store.bootstrap({ru:false}).revs[key],init.revs[key]);
  assert.equal(store.change(structuredClone(request))[key],init.revs[key]+1);
  const result=capture();assert.equal(result.cursor,Number(seq));
  assert.deepEqual(result.lines,[{...edited,recordings:["new-queue-take"],chosen:"new-queue-take"},second]);
  const stale={databaseId:init.id,dialogueImport:true,changes:[{key,rev:init.revs[key],order:result.lines.map(l=>l.uid),value:result}]};
  assert.throws(()=>store.change(structuredClone(stale)),e=>e.status===409&&e.message.startsWith("Conflict:"));
  assert.deepEqual(capture(),result);
});

test("guarded import rechecks exact voice inventory if a write side effect changes it inside the transaction",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-import-voice-receipt-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),init=store.bootstrap({ru:false}),old=init.items[0],key="p:"+old.id;
  store.save("voices",{id:"a",name:"Alice",text:"Fixture"});const observed=store.dialogueVoiceSnapshot();
  const edited={...old.lines[0],text:"Named",voice:"a"};
  const request={databaseId:init.id,dialogueImport:true,voiceLibraryRevision:observed.revision,changes:[{key,rev:init.revs[key],order:[edited.uid],value:{...old,lines:[edited]}}]};
  const db=new DatabaseSync(path.join(root,"guppy.db"));
  db.exec("CREATE TRIGGER changed AFTER UPDATE ON lines BEGIN UPDATE media SET value=json_set(value,'$.name','Changed') WHERE kind='voices' AND id='a'; END");
  assert.throws(()=>store.change(structuredClone(request)),e=>e.status===409&&e.message==="Voice library changed");
  assert.deepEqual(store.getProject(old.id),old);assert.equal(store.dialogueVoiceSnapshot().revision,observed.revision);
  assert.equal(store.bootstrap({ru:false}).revs[key],init.revs[key]);db.close();
});
