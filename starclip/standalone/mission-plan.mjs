import {createHash} from 'node:crypto';

// Native, private, serializable mission records. No IO, model calls, retries or
// execution grants. The privileged engine must persist returned values atomically
// and bind the synchronous trusted verifier to exact task artifact/receipt bytes.
const VERSION=1,MAX_EVENTS=64,MAX_REQUIREMENTS=12,MAX_REVISIONS=8;
const HASH=/^[a-f0-9]{64}$/;
const ID=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
const MAGIC=/^(?:__proto__|constructor|prototype)$/i;
const SECRET=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-or-v1-|sk-proj-|ghp_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]+|\b(?:sk-|hf_|AIza)[A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:password|passphrase|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|client[ _-]?secret|authorization|credential|cookie|private[ _-]?key)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,}|[?&](?:token|secret|password|signature|session|auth|api[_-]?key)=)/i;
const PRIVATE_PATH=/(?:^|\s|["'(])(?:\/(?:home|Users|root|etc|var|proc|run|workspace|tmp|mnt|opt|srv)\/|[A-Z]:\\Users\\|~\/\.ssh\/|\.\.\/)/i;
const PRIVATE_HOST=/(?:https?:\/\/)(?:localhost(?:[:/]|$)|(?:127|10|0)\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|\[?::1\]?|[^/\s]+\.(?:internal|local|corp|home)(?:[:/]|$))/i;
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const isPlain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
function fields(value,keys,label){if(!isPlain(value)||Object.keys(value).some(k=>!keys.includes(k)))throw err('Invalid '+label);}
function string(value,label,max,{optional=false}={}){
 if(value===undefined&&optional)return '';
 if(typeof value!=='string')throw err('Invalid '+label);
 const v=value.normalize('NFKC').trim();
 if((!optional&&!v)||v.length>max||SECRET.test(v)||PRIVATE_PATH.test(v)||PRIVATE_HOST.test(v)||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v))throw err('Invalid or credential-like '+label);
 return v;
}
function identifier(value,label){if(typeof value!=='string'||!ID.test(value)||MAGIC.test(value))throw err('Invalid '+label);return value;}
function hash(value,label){if(typeof value!=='string'||!HASH.test(value))throw err('Invalid '+label);return value;}
function canonical(value){
 if(value===null||typeof value==='boolean'||typeof value==='string')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(isPlain(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 throw err('Mission plan contains unsupported record data');
}
const digestOf=x=>createHash('sha256').update(canonical(x)).digest('hex');
function stamp(now){if(now!==undefined&&typeof now!=='function')throw err('Invalid mission clock');const d=now?new Date(now()):new Date();if(!Number.isFinite(+d))throw err('Invalid mission clock');return d.toISOString();}
function checkStamp(value){if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)throw err('Invalid mission timestamp');return value;}
function requirements(value){
 if(!Array.isArray(value)||!value.length||value.length>MAX_REQUIREMENTS)throw err('Mission requires 1–12 acceptance requirements');
 const ids=new Set();return value.map(r=>{fields(r,['id','text'],'requirement');const id=identifier(r.id,'requirement ID');if(ids.has(id.toLowerCase()))throw err('Duplicate requirement ID');ids.add(id.toLowerCase());return {id,text:string(r.text,'requirement text',700)}});
}
function scopeOf(value){return {title:string(value.title,'mission title',160),goal:string(value.goal,'mission goal',1800),requirements:requirements(value.requirements)};}
function scopeDigest(taskId,revision,scope){return digestOf({taskId,revision,...scope});}
const EVENT_TYPES=new Set(['create','amend','checkpoint','evidence','finalize']);
const ACTIVE_STATES=new Set(['active','held','failed']);
function parsedEvidence(raw,p){
 fields(raw,['reference','artifactDigest','revision','scopeDigest','outcome','note'],'evidence');
 const artifactDigest=hash(raw.artifactDigest,'artifact digest');
 if(typeof raw.reference!=='string'||! /^(?:artifact|receipt):[a-f0-9]{64}$/.test(raw.reference)||raw.reference.split(':')[1]!==artifactDigest)throw err('Evidence must use an exact artifact or receipt SHA-256 reference');
 if(raw.revision!==p.revision||raw.scopeDigest!==p.scopeDigest)throw err('Evidence scope or revision is stale',409);
 if(!['pass','fail'].includes(raw.outcome))throw err('Invalid evidence outcome');
 return {reference:raw.reference,artifactDigest,revision:p.revision,scopeDigest:p.scopeDigest,outcome:raw.outcome,note:string(raw.note,'evidence note',700,{optional:true})};
}
function currentEvidence(p){return p.requirements.flatMap(r=>p.evidence.filter(x=>x.requirementId===r.id));}
function remaining(p){return p.requirements.filter(r=>!p.evidence.some(e=>e.requirementId===r.id&&e.outcome==='pass'));}
function replay(taskId,events){
 if(!Array.isArray(events)||!events.length||events.length>MAX_EVENTS)throw err('Mission event capacity exceeded',409);
 let p=null,prev='';
 for(let i=0;i<events.length;i++){
  const e=events[i];fields(e,['seq','at','type','data'],'mission event');if(e.seq!==i+1||!EVENT_TYPES.has(e.type)||checkStamp(e.at)<prev)throw err('Invalid or out-of-order mission event');prev=e.at;
  if(i===0){
   if(e.type!=='create')throw err('Mission creation event missing');fields(e.data,['title','goal','requirements','nextAction'],'creation event');const scope=scopeOf(e.data),nextAction=string(e.data.nextAction,'next action',500);const exact={...scope,nextAction};if(canonical(e.data)!==canonical(exact))throw err('Invalid mission scope');
   p={id:'mission:'+taskId,version:VERSION,taskId,...scope,revision:1,scopeDigest:scopeDigest(taskId,1,scope),state:'active',nextAction,evidence:[],createdAt:e.at,updatedAt:e.at};continue;
  }
  if(e.type==='create')throw err('Duplicate creation event');
  if(e.type==='amend'){
   fields(e.data,['title','goal','requirements','nextAction','reason'],'scope amendment');if(p.revision>=MAX_REVISIONS)throw err('Mission revision capacity reached',409);
   const scope=scopeOf(e.data),reason=string(e.data.reason,'amendment reason',500),nextAction=string(e.data.nextAction,'next action',500),exact={...scope,reason,nextAction};if(canonical(e.data)!==canonical(exact))throw err('Invalid scope amendment');
   // Even same textual scope is a new reviewed revision (e.g. rebuilt artifact).
   p={...p,...scope,revision:p.revision+1,scopeDigest:scopeDigest(taskId,p.revision+1,scope),state:'active',nextAction,evidence:[]};
  }else if(e.type==='checkpoint'){
   fields(e.data,['state','nextAction','note'],'checkpoint');if(p.state==='complete'||!ACTIVE_STATES.has(e.data.state))throw err('Completed mission requires a new reviewed amendment',409);
   const exact={state:e.data.state,nextAction:string(e.data.nextAction,'next action',500),note:string(e.data.note,'checkpoint note',700)};
   if(canonical(e.data)!==canonical(exact))throw err('Invalid checkpoint');p={...p,state:exact.state,nextAction:exact.nextAction};
  }else if(e.type==='evidence'){
   fields(e.data,['requirementId','evidence'],'evidence event');if(p.state==='complete')throw err('Completed mission requires a new reviewed amendment',409);
   const id=identifier(e.data.requirementId,'requirement ID');if(!p.requirements.some(r=>r.id===id))throw err('Unknown acceptance requirement');
   const evidence=parsedEvidence(e.data.evidence,p);if(canonical(e.data)!==canonical({requirementId:id,evidence}))throw err('Invalid evidence event');
   p={...p,evidence:[...p.evidence.filter(r=>r.requirementId!==id),{requirementId:id,...evidence,verifiedAt:e.at}]};
  }else{
   fields(e.data,[],'finalize event');if(p.state!=='active'||remaining(p).length)throw err('Mission acceptance is incomplete, held or failed',409);
   p={...p,state:'complete',nextAction:'Review verified result; no additional action is queued.'};
  }
  p.updatedAt=e.at;
 }
 p.evidence=currentEvidence(p);return p;
}
function withDigest(p,events){const base={...p,events:structuredClone(events)};return {...base,digest:digestOf(base)};}
function assertRecord(record){
 try{
  if(!isPlain(record)||record.version!==VERSION||!HASH.test(record.digest||''))throw err('Invalid mission record');
  const taskId=identifier(record.taskId,'task ID');const expected=withDigest(replay(taskId,record.events),record.events);
  if(canonical(record)!==canonical(expected))throw err('Mission record digest/integrity mismatch',409);
  return expected;
 }catch(e){throw err('Mission record integrity invalid; reopen the stored plan',409);}
}
function mutation(record,input,keys,label){
 const p=assertRecord(record);fields(input,['expectedDigest','confirmed',...keys],label);
 if(input.confirmed!==true)throw err('Explicit owner confirmation required');if(input.expectedDigest!==p.digest)throw err('Mission digest stale; review the exact current plan',409);return p;
}
function append(p,type,data,now){
 if(p.events.length>=MAX_EVENTS)throw err('Mission event capacity reached; retain this record and open a new reviewed plan',409);
 const at=stamp(now);if(at<p.updatedAt)throw err('Mission clock precedes previous record',409);
 const events=[...p.events,{seq:p.events.length+1,at,type,data}];return withDigest(replay(p.taskId,events),events);
}
function verify(p,requirement,evidence,fn){
 if(typeof fn!=='function')throw err('Trusted evidence verifier required',409);
 const input={taskId:p.taskId,planId:p.id,scopeDigest:p.scopeDigest,revision:p.revision,goal:p.goal,requirement:structuredClone(requirement),evidence:structuredClone(evidence)};
 // Do not accept truthy objects, promises, or model assertions as evidence.
 let ok=false;try{ok=fn(input)===true}catch{}if(!ok)throw err('Trusted verifier could not verify current acceptance evidence',409);
}
export function createMissionPlan(input,{now}={}){
 fields(input,['taskId','title','goal','requirements','nextAction','confirmed'],'mission plan');if(input.confirmed!==true)throw err('Explicit owner confirmation required');
 const taskId=identifier(input.taskId,'task ID'),at=stamp(now),scope=scopeOf(input),nextAction=string(input.nextAction,'next action',500);
 const events=[{seq:1,at,type:'create',data:{...scope,nextAction}}];return withDigest(replay(taskId,events),events);
}
export function amendMissionPlan(record,input,{now}={}){
 const p=mutation(record,input,['title','goal','requirements','nextAction','reason'],'amendment');
 const scope=scopeOf({title:input.title??p.title,goal:input.goal??p.goal,requirements:input.requirements??p.requirements});
 return append(p,'amend',{...scope,nextAction:string(input.nextAction,'next action',500),reason:string(input.reason,'scope amendment reason',500)},now);
}
export function checkpointMissionPlan(record,input,{now}={}){
 const p=mutation(record,input,['state','nextAction','note'],'checkpoint');if(!ACTIVE_STATES.has(input.state)||p.state==='complete')throw err('Completed mission requires a new reviewed amendment',409);
 return append(p,'checkpoint',{state:input.state,nextAction:string(input.nextAction,'next action',500),note:string(input.note,'checkpoint note',700)},now);
}
export function recordMissionEvidence(record,input,{now,verifyEvidence}={}){
 const p=mutation(record,input,['requirementId','evidence'],'evidence update');if(p.state==='complete')throw err('Completed mission requires a new reviewed amendment',409);
 const requirement=p.requirements.find(r=>r.id===input.requirementId);if(!requirement)throw err('Unknown acceptance requirement');const evidence=parsedEvidence(input.evidence,p);
 verify(p,requirement,evidence,verifyEvidence);
 return append(p,'evidence',{requirementId:requirement.id,evidence},now);
}
function evidenceFor(p,r){return p.evidence.find(e=>e.requirementId===r.id);}
export function finalizeMissionPlan(record,input,{now,verifyEvidence}={}){
 const p=mutation(record,input,[],'finalization');if(p.state!=='active')throw err('Mission must be active before final acceptance; hold or failure requires explicit review',409);
 if(remaining(p).length)throw err('Mission acceptance incomplete: all requirements need current passing evidence',409);
 for(const r of p.requirements)verify(p,r,evidenceFor(p,r),verifyEvidence);
 return append(p,'finalize',{},now);
}
export function getMissionStatus(record,{verifyEvidence}={}){
 const p=assertRecord(record),stale=[];
 if(typeof verifyEvidence==='function')for(const r of p.requirements){const e=evidenceFor(p,r);if(!e||e.outcome!=='pass')continue;try{verify(p,r,e,verifyEvidence)}catch{stale.push(r.id);}}
 const rem=p.requirements.filter(r=>remaining(p).some(x=>x.id===r.id)||stale.includes(r.id));
 const state=p.state==='complete'&&stale.length?'held':p.state;
 return {id:p.id,taskId:p.taskId,title:p.title,goal:p.goal,revision:p.revision,scopeDigest:p.scopeDigest,digest:p.digest,state,recordedState:p.state,nextAction:stale.length?'Re-verify changed or unavailable evidence before any acceptance.':p.nextAction,requirements:structuredClone(p.requirements),evidence:structuredClone(p.evidence),remaining:structuredClone(rem),staleEvidence:stale,currentlyVerified:typeof verifyEvidence==='function'?p.state==='complete'&&!rem.length:null,eventCount:p.events.length,createdAt:p.createdAt,updatedAt:p.updatedAt};
}
export const MISSION_PLAN_LIMITS=Object.freeze({maxEvents:MAX_EVENTS,maxRequirements:MAX_REQUIREMENTS,maxRevisions:MAX_REVISIONS});
