// Pure bounded clipboard parsing and insertion. Custom separators are literal
// strings, never regular expressions or executable input.
const DialoguePaste=(()=>{
  const maxLines=80,maxText=4000,maxClipboard=360000,maxCustom=32,maxRanges=32000;
  const defaults=Object.freeze({enabled:true,paragraphs:true,triple:true,newline:false,pipe:false,hyphen:false,customEnabled:false,custom:"",commentsEnabled:true,commentPrefix:"//"});
  const flags=["enabled","paragraphs","triple","newline","pipe","hyphen","customEnabled","commentsEnabled"];
  function validCustom(value){return typeof value==="string"&&value.length<=maxCustom&&value.trim().length>0&&!/[\r\n\u0000]/.test(value);}
  function validCommentPrefix(value){return validCustom(value)&&value===value.trimStart()&&!/[\u0000-\u001f\u007f]/.test(value);}
  function preferences(value){
    const result={...defaults};for(const key of flags)if(typeof value?.[key]==="boolean")result[key]=value[key];
    if(typeof value?.custom==="string"&&value.custom.length<=maxCustom&&!/[\r\n\u0000]/.test(value.custom))result.custom=value.custom;
    if(!validCustom(result.custom))result.customEnabled=false;
    if(validCommentPrefix(value?.commentPrefix))result.commentPrefix=value.commentPrefix;
    return result;
  }
  const normalize=text=>text.replace(/\r\n?/g,"\n");
  function delimiterPatterns(p){
    const patterns=[];
    if(p.paragraphs)patterns.push(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/g);
    // Whole lines only. Their preceding/following LF are separators too,
    // not part of an utterance, and merge with other selected delimiters.
    if(p.triple)patterns.push(/(?:^|\n)[^\S\n]*---[^\S\n]*(?=\n|$)/g);
    if(p.hyphen)patterns.push(/(?:^|\n)[^\S\n]*-[^\S\n]*(?=\n|$)/g);
    if(p.newline)patterns.push(/\n/g);
    return patterns;
  }
  function insertion(target,start,end,parts,count){
    if(typeof target!=="string"||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>target.length||!Array.isArray(parts)||parts.length<1||!Number.isInteger(count)||count<1)return {error:"invalid"};
    const prefix=target.slice(0,start),suffix=target.slice(end),rows=[];
    if(prefix)rows.push({kind:"existing",text:prefix});
    const first=rows.length;
    parts.forEach((p,i)=>rows.push({...p,kind:!prefix&&!suffix&&i===0?"existing":"import"}));
    if(suffix)rows.push({kind:prefix?"suffix":"existing",text:suffix});
    if(count-1+rows.length>maxLines)return {error:"lines"};
    if(rows.some(r=>typeof r.text!=="string"||r.text.length>maxText))return {error:"text"};
    return {rows,first};
  }
  function plainText(target,start,end,raw){
    const text=target.slice(0,start)+normalize(raw)+target.slice(end);return text.length<=maxText?text:null;
  }
  // The shared importer uses exactly one selected split strategy. Legacy
  // combined settings remain an explicit choice, never silently consume a
  // second kind of separator selected by automatic detection.
  const separatorKinds=Object.freeze(["none","paragraphs","triple","newline","pipe","hyphen","custom","configured"]);
  const configuredKinds=["paragraphs","triple","newline","pipe","hyphen","custom"];
  function selectedKinds(options,rules){
    return options.separator==="configured"?configuredKinds.filter(k=>k==="custom"?rules.customEnabled&&validCustom(options.custom):rules[k]):
      options.separator==="none"?[]:[options.separator];
  }
  function importOptions(settings){
    const rules=preferences(settings);
    return {separator:"none",custom:rules.custom,commentsEnabled:rules.commentsEnabled,commentPrefix:rules.commentPrefix};
  }
  function removeComments(text,options){
    if(!options.commentsEnabled)return {text,comments:[]};
    const comments=[],kept=[];
    for(const [i,line] of text.split("\n").entries()){
      if(line.trimStart().startsWith(options.commentPrefix))comments.push({line:i+1,text:line});
      else kept.push(line);
    }
    return {text:kept.join("\n"),comments};
  }
  function splitForImport(text,kinds,custom){
    if(kinds.includes("custom")&&!validCustom(custom))return {error:"separator",chunks:[]};
    const ranges=[],flags=Object.fromEntries(kinds.map(k=>[k,true]));
    for(const pattern of delimiterPatterns(flags))for(const m of text.matchAll(pattern)){
      let end=m.index+m[0].length;
      if((m[0].trim()==="---"||m[0].trim()==="-")&&text[end]==="\n")end++;
      ranges.push([m.index,end]);if(ranges.length>maxRanges)return {error:"clipboard",chunks:[]};
    }
    for(const literal of new Set([...(flags.pipe?["|"]:[]),...(flags.custom?[custom]:[])])){
      let from=0;for(;;){const at=text.indexOf(literal,from);if(at<0)break;ranges.push([at,at+literal.length]);if(ranges.length>maxRanges)return {error:"clipboard",chunks:[]};from=at+literal.length;}
    }
    ranges.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    const merged=[];
    for(const r of ranges){const last=merged.at(-1);if(last&&r[0]<=last[1])last[1]=Math.max(last[1],r[1]);else merged.push(r);}
    const chunks=[];let start=0,blankCount=0;
    for(const [a,b] of merged){const part=text.slice(start,a);if(part.trim())chunks.push(part);else blankCount++;start=b;if(chunks.length>maxLines)return {error:"lines",chunks:[]};}
    const last=text.slice(start);if(last.trim())chunks.push(last);else if(last||merged.length)blankCount++;
    if(chunks.length>maxLines)return {error:"lines",chunks:[]};
    return {chunks,blankCount};
  }
  const markerPattern=/^([ \t]*)\{([^{}\r\n]+)\}([ \t]?)/;
  function detect(raw,settings,{file=false}={}){
    const rules=preferences(settings),options=importOptions(rules);
    const empty={separator:"none",candidates:[],reason:"none",trigger:file};
    if(typeof raw!=="string"||!raw)return empty;
    if(!file&&!rules.enabled)return empty;
    // We never silently truncate a structured paste. Oversized ordinary
    // text stays in the browser's normal paste path if it has no signal.
    const normalized=normalize(raw);
    if(raw.length>maxClipboard){
      let hasComment=false;
      if(rules.commentsEnabled&&normalized.includes("\n")){
        // No unbounded split/DOM expansion when rejecting oversized source.
        let start=0;
        while(start<normalized.length){
          let stop=normalized.indexOf("\n",start);if(stop<0)stop=normalized.length;
          if(normalized.slice(start,stop).trimStart().startsWith(rules.commentPrefix)){hasComment=true;break;}
          start=stop+1;
        }
      }
      const trigger=file||hasComment||/\n[^\S\n]*(?:\n|---[^\S\n]*(?:\n|$)|-[^\S\n]*(?:\n|$))/.test(normalized)||
        (rules.newline&&normalized.includes("\n"))||(rules.pipe&&normalized.includes("|"))||
        (rules.customEnabled&&normalized.includes(rules.custom))||markerPattern.test(normalized);
      return {...empty,trigger};
    }
    const removed=removeComments(normalized,options),text=removed.text;
    const split=k=>{const r=splitForImport(text,[k],options.custom);return !!r.error||r.chunks.length>=2;};
    const candidates=[];
    // Standalone marker lines are strong signals even outside old selected
    // defaults. In ordinary prose a single LF, inline hyphen and pipe are
    // not strong enough unless the user enabled the corresponding preset.
    for(const [k,literal] of [["triple","---"],["hyphen","-"]]){
      // An explicitly marked but empty or one-utterance source still needs
      // review; do not reinterpret a bare separator as spoken dialogue.
      if(split(k)||(text.includes("\n")&&text.split("\n").some(l=>l.trim()===literal)))candidates.push(k);
    }
    if(rules.customEnabled&&split("custom"))candidates.push("custom");
    if(rules.pipe&&split("pipe"))candidates.push("pipe");
    // Blank lines are often just visual spacing around a whole-line marker.
    // Prefer those explicit markers rather than creating duplicate splits.
    if(!candidates.length&&(file||rules.paragraphs)&&split("paragraphs"))candidates.push("paragraphs");
    const content=text.split("\n").filter(l=>l.trim());
    const allTagged=content.length>=2&&content.every(l=>markerPattern.test(l));
    if(!candidates.length&&(rules.newline||allTagged)&&split("newline"))candidates.push("newline");
    // Detect a legacy selected strategy even when its combination rather than
    // one separator yields enough parts. The UI explicitly asks which to use.
    const combo=selectedKinds({...options,separator:"configured"},rules);
    if(!candidates.length&&combo.length>1){
      const result=splitForImport(text,combo,options.custom);
      if(result.error||result.chunks.length>=2)candidates.push("configured");
    }
    const trigger=file||candidates.length>0||(options.commentsEnabled&&removed.comments.length>0&&normalized.includes("\n"));
    const confident=candidates.length===1&&candidates[0]!=="configured";
    return {separator:confident?candidates[0]:"none",candidates,reason:confident?"confident":candidates.length?"ambiguous":"none",trigger};
  }
  function importParse(raw,options,settings,voices=[]){
    const blank={parts:[],groups:[],comments:[],emptyCount:0,blankCount:0};
    const fail=error=>({...blank,error});
    if(typeof raw!=="string"||!options||!separatorKinds.includes(options.separator))return fail("separator");
    if(raw.length>maxClipboard)return fail("clipboard");
    const text=normalize(raw),rules=preferences(settings);
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))return fail("encoding");
    const kinds=selectedKinds(options,rules);
    if(options.separator==="configured"&&!kinds.length)return fail("separator");
    if(kinds.includes("custom")&&!validCustom(options.custom))return fail("separator");
    if(options.commentsEnabled){
      if(!validCommentPrefix(options.commentPrefix))return fail("comment-prefix");
      // A prefix that would consume selected standalone or literal separators
      // is a conflict, not an instruction to silently change split behavior.
      const delimiters=kinds.flatMap(k=>k==="triple"?["---"]:k==="hyphen"?["-"]:k==="pipe"?["|"]:k==="custom"?[options.custom.trimStart()]:[]);
      if(delimiters.some(d=>d.startsWith(options.commentPrefix)))return fail("comment-prefix");
    }
    const removed=removeComments(text,options);
    const separated=splitForImport(removed.text,kinds,options.custom);
    if(separated.error)return {...fail(separated.error),comments:removed.comments};
    const byName=new Map();
    for(const v of voices)if(typeof v?.name==="string"&&typeof v.id==="string"){
      if(!byName.has(v.name))byName.set(v.name,new Map());
      byName.get(v.name).set(v.id,v);
    }
    const groups=new Map();let emptyCount=0;
    const parts=separated.chunks.map(raw=>{
      const m=markerPattern.exec(raw);
      if(!m)return {raw,text:raw,status:"plain"};
      const name=m[2],body=m[1]+raw.slice(m[0].length);
      if(!body.trim()){emptyCount++;return {raw,text:body,name,status:"empty"};}
      const matches=byName.get(name),size=matches?.size||0,voice=size===1?matches.values().next().value:null;
      const status=!size?"unknown":size>1?"duplicate":!voice.compatible?"incompatible":"resolved";
      const part={raw,text:body,name,status,...(status==="resolved"?{voiceId:voice.id}:{})};
      if(!groups.has(name))groups.set(name,{name,status,count:0,...(part.voiceId?{voiceId:part.voiceId}:{})});
      groups.get(name).count++;
      return part;
    });
    return {parts,groups:[...groups.values()],comments:removed.comments,emptyCount,blankCount:separated.blankCount};
  }
  function importMaterialize(parsed,choices=new Map(),emptyAction){
    if(parsed.error)return {error:parsed.error};
    if(!(choices instanceof Map))return {error:"invalid"};
    if(parsed.emptyCount&&!["skip","keep"].includes(emptyAction))return {error:"empty-markers"};
    for(const group of parsed.groups){
      const chosen=choices.has(group.name)?choices.get(group.name):group.voiceId;
      if(chosen===undefined)return {error:"unresolved"};
      if(chosen!==null&&(typeof chosen!=="string"||!chosen))return {error:"invalid"};
    }
    const parts=[];
    for(const part of parsed.parts){
      if(part.status==="plain"){parts.push({text:part.raw});continue;}
      if(part.status==="empty"){if(emptyAction==="keep")parts.push({text:part.raw});continue;}
      const chosen=choices.has(part.name)?choices.get(part.name):part.voiceId;
      parts.push(chosen===null?{text:part.raw}:{text:part.text,voiceId:chosen});
    }
    return parts.length?{parts}:{error:"no-lines"};
  }
  return Object.freeze({defaults,preferences,validCustom,validCommentPrefix,insertion,plainText,detect,importOptions,importParse,importMaterialize,separatorKinds,maxLines,maxText,maxClipboard,maxCustom});
})();
if(typeof module!=="undefined"&&module.exports)module.exports=DialoguePaste;
