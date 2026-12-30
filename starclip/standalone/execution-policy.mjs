// Native StarClip execution governance. Pure functions: no model, network,
// timers, filesystem, implicit grants, retries, or configuration changes.
// Admission MUST be called synchronously against the current durable task ledger
// before reserving/submitting. Global lifetime billing remains the outer guard.
import {createHash} from 'node:crypto';
import {MODEL_PROFILES,modelProfile} from './model-profiles.mjs';

export const LIFETIME_CAP_MICROS=10_000_000; // $10, USD microdollars
const SCOPES=Object.freeze(['project','workflow','agent']);
const SCOPE_FIELD={project:'projectId',workflow:'workflowId',agent:'agentId'};
const STATUSES=new Set(['backlog','queued','running','needs_review','done','cancelled','failed']);
const SHA=/^[a-f0-9]{64}$/i;
const ID=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const error=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
const own=(object,key)=>Object.hasOwn(object,key);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exactKeys=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(k=>own(value,k));
const idField=(value)=>{if(typeof value!=='string'||!ID.test(value))throw error('Invalid execution scope or task ID');return value;};
const scopeField=(value)=>{if(!SCOPES.includes(value))throw error('Invalid execution scope');return value;};
const micros=(value,label='Microdollars')=>{if(!Number.isSafeInteger(value)||value<0)throw error(label+' must be a non-negative safe integer in USD microdollars');return value;};
const checkedAdd=(a,b)=>{const v=a+b;if(!Number.isSafeInteger(v))throw error('Execution ledger totals exceed the safe integer range',409);return v;};
const capField=(value)=>{if(value===null)return null;micros(value,'Scope cap');if(value>LIFETIME_CAP_MICROS)throw error('Scope cap cannot exceed the lifetime USD cap');return value;};
const order=(a,b)=>SCOPES.indexOf(a.scope)-SCOPES.indexOf(b.scope)||(a.id<b.id?-1:a.id>b.id?1:0);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function emptyExecutionPolicy(){return {version:1,revision:0,caps:[]};}
function validatePolicy(policy){
 if(policy===undefined)return emptyExecutionPolicy();
 if(!exactKeys(policy,['version','revision','caps'])||policy.version!==1||!Number.isSafeInteger(policy.revision)||policy.revision<0||!Array.isArray(policy.caps)||policy.caps.length>5000)throw error('Invalid stored execution policy; review configuration',409);
 const seen=new Set();const caps=policy.caps.map(c=>{
  if(!exactKeys(c,['scope','id','capMicros']))throw error('Invalid stored execution cap',409);
  const scope=scopeField(c.scope),id=idField(c.id),capMicros=capField(c.capMicros),key=scope+':'+id;
  if(capMicros===null||seen.has(key))throw error('Invalid or duplicate stored execution cap',409);seen.add(key);return {scope,id,capMicros};
 }).sort(order);
 return {version:1,revision:policy.revision,caps};
}
function taskMoney(t){
 if(!object(t))throw error('Invalid durable task ledger',409);
 const a=t.reserveMicros,b=t.reservedMicros,u=t.unknownCharge,v=t.billingUncertain;
 if(a!=null&&b!=null&&a!==b)throw error('Conflicting reservation evidence',409);
 if(u!==undefined&&typeof u!=='boolean'||v!==undefined&&typeof v!=='boolean'||u!==undefined&&v!==undefined&&u!==v)throw error('Invalid or conflicting billing uncertainty evidence',409);
 return {spentMicros:micros(t.costMicros??0,'Recorded charge'),reservedMicros:micros(a??b??0,'Recorded reservation'),uncertain:u===true||v===true,settledKnown:t.costMicros!=null};
}
function tokenCounts(t){
 // No estimation from text length. Only provider-reported named integer counts.
 const v=t.providerUsage??t.usage;if(!object(v))return null;
 const input=v.inputTokens??v.prompt_tokens,output=v.outputTokens??v.completion_tokens;
 if(!Number.isSafeInteger(input)||input<0||!Number.isSafeInteger(output)||output<0)return null;
 return {inputTokens:input,outputTokens:output};
}
function accumulator(){return {spentMicros:0,reservedMicros:0,uncertainCount:0,taskCount:0,recordedChargeCount:0,unmeteredTaskCount:0,reportedTokenTaskCount:0,inputTokens:0,outputTokens:0,statuses:{backlog:0,queued:0,running:0,needs_review:0,done:0,cancelled:0,failed:0,unknown:0}};}
function add(target,t,m,tokens){
 target.spentMicros=checkedAdd(target.spentMicros,m.spentMicros);target.reservedMicros=checkedAdd(target.reservedMicros,m.reservedMicros);
 target.taskCount++;if(m.uncertain)target.uncertainCount++;if(m.settledKnown)target.recordedChargeCount++;
 if(t.executionHarness==='codex'||t.resultHarness==='codex'||t.executionKind==='codex')target.unmeteredTaskCount++;
 if(tokens){target.reportedTokenTaskCount++;target.inputTokens=checkedAdd(target.inputTokens,tokens.inputTokens);target.outputTokens=checkedAdd(target.outputTokens,tokens.outputTokens)}
 target.statuses[STATUSES.has(t.status)?t.status:'unknown']++;
}
function collect(tasks,{groups=true}={}){
 if(!Array.isArray(tasks))throw error('Actual task ledger is required',409);
 const global=accumulator(),sums=new Map(),byId=new Map();
 for(const t of tasks){
  if(!object(t))throw error('Invalid task ledger record',409);
  const id=idField(t.id);if(byId.has(id))throw error('Duplicate task ledger identity; reconcile before dispatch',409);
  byId.set(id,t);const m=taskMoney(t),tokens=tokenCounts(t);add(global,t,m,tokens);
  if(groups)for(const scope of SCOPES){
   const value=t[SCOPE_FIELD[scope]];if(value!==null&&value!==undefined)idField(value);
   const ref=value??null,key=scope+':'+(ref??'');let entry=sums.get(key);
   if(!entry){entry={scope,id:ref,...accumulator()};sums.set(key,entry)}add(entry,t,m,tokens);
  }
 }
 return {global,sums,byId};
}
function ledgerRow(stats,capMicros=null){
 const chargedAndReservedMicros=checkedAdd(stats.spentMicros,stats.reservedMicros);
 return {...stats,statuses:{...stats.statuses},capMicros,chargedAndReservedMicros,uncertain:stats.uncertainCount>0,
  remainingMicros:capMicros===null?null:Math.max(0,capMicros-chargedAndReservedMicros),
  overCapMicros:capMicros===null?0:Math.max(0,chargedAndReservedMicros-capMicros),
  tokensReported:stats.reportedTokenTaskCount>0,unreportedTokenTaskCount:stats.taskCount-stats.reportedTokenTaskCount,unreportedChargeTaskCount:stats.taskCount-stats.recordedChargeCount};
}
function requestedChange(value){
 if(!object(value))throw error('Execution cap change is required');
 return {scope:scopeField(value.scope),id:idField(value.id),capMicros:capField(value.capMicros)};
}
/** A review snapshot binds the exact scope, previous policy revision and
 * current ledger commitment. Cap removal is reviewed as capMicros:null. */
export function previewExecutionCap(policy,tasks,change){
 const p=validatePolicy(policy),c=requestedChange(change),ledger=collect(tasks);
 if(ledger.global.uncertainCount)throw error('Unresolved provider charge; reconcile billing before changing caps',409);
 const key=c.scope+':'+c.id,currentCap=p.caps.find(x=>x.scope===c.scope&&x.id===c.id)?.capMicros??null;
 const scope=ledgerRow(ledger.sums.get(key)??{scope:c.scope,id:c.id,...accumulator()},currentCap);
 if(c.capMicros!==null&&c.capMicros<scope.chargedAndReservedMicros)throw error('New cap is below actual charges plus outstanding reservations',409);
 const current={spentMicros:scope.spentMicros,reservedMicros:scope.reservedMicros,uncertain:scope.uncertain,capMicros:currentCap};
 // Include global commitment as well as the relevant scope to invalidate stale
 // reviews after any provider settlement/reservation races. No prompt content.
 const global={spentMicros:ledger.global.spentMicros,reservedMicros:ledger.global.reservedMicros,uncertain:false};
 const reviewDigest=hash({policy:p,change:c,current,global});
 return {...c,current,global,revision:p.revision,reviewDigest};
}
export function applyExecutionCap(policy,tasks,change){
 if(change?.confirmed!==true||typeof change.reviewDigest!=='string'||!SHA.test(change.reviewDigest))throw error('Review and explicitly confirm this exact scope cap first',409);
 const p=validatePolicy(policy),review=previewExecutionCap(p,tasks,change);
 if(review.reviewDigest!==change.reviewDigest)throw error('Scope cap review expired; inspect the current ledger again',409);
 if(p.revision===Number.MAX_SAFE_INTEGER)throw error('Execution policy revision exhausted',409);
 const caps=p.caps.filter(x=>x.scope!==review.scope||x.id!==review.id);
 if(review.capMicros!==null)caps.push({scope:review.scope,id:review.id,capMicros:review.capMicros});
 const next={version:1,revision:p.revision+1,caps:caps.sort(order)};
 return validatePolicy(next);
}
/** Synchronous admission barrier: all intersecting caps and the lifetime cap
 * apply. Existing reservations are ALWAYS included, including failed/cancelled
 * tasks. AdditionalMicros must be zero when rechecking an already reserved task.
 * This function does not reserve or mutate anything. Caller must atomically
 * save the reservation before yielding and recheck zero at provider admission.
 */
export function assertExecutionAdmission(policy,tasks,task,additionalMicros){
 const p=validatePolicy(policy),additional=micros(additionalMicros,'Additional reservation'),ledger=collect(tasks);
 if(!object(task)||typeof task.id!=='string')throw error('Current task identity required',409);
 const current=ledger.byId.get(task.id);if(!current)throw error('Task not in actual execution ledger',409);
 for(const field of Object.values(SCOPE_FIELD))if((current[field]??null)!==(task[field]??null))throw error('Execution task scope changed; review current assignment',409);
 if(ledger.global.uncertainCount)throw error('Unresolved provider charge; reconcile billing before dispatch',409);
 if(additional>0&&taskMoney(current).reservedMicros>0)throw error('Task already holds a reservation; do not reserve twice',409);
 const global=ledgerRow(ledger.global,LIFETIME_CAP_MICROS);
 if(checkedAdd(global.chargedAndReservedMicros,additional)>LIFETIME_CAP_MICROS)throw error('Lifetime budget exhausted for requested reservation',409);
 const applied=[];
 for(const cap of p.caps){
  if((current[SCOPE_FIELD[cap.scope]]??null)!==cap.id)continue;
  const stats=ledger.sums.get(cap.scope+':'+cap.id)??accumulator(),row=ledgerRow(stats,cap.capMicros);
  if(checkedAdd(row.chargedAndReservedMicros,additional)>cap.capMicros)throw error('Insufficient '+cap.scope+' budget for requested reservation',409);
  applied.push({...cap,spentMicros:row.spentMicros,reservedMicros:row.reservedMicros,remainingAfterMicros:row.remainingMicros-additional});
 }
 return {allowed:true,additionalMicros:additional,globalRemainingAfterMicros:global.remainingMicros-additional,applied};
}
/** An explicitly selected Codex runtime has no trusted USD receipt in the
 * OpenRouter ledger. It may remain available outside custom caps, but cannot
 * consume even a generous custom scope cap through an unmetered lane. Mock
 * and verified local actions are zero-provider-cost; OpenRouter uses the
 * separate monetary admission barrier above. Call this before Codex launch.
 */
export function assertUnmeteredExecutionAllowed(policy,task,harness){
 const p=validatePolicy(policy);
 if(!object(task)||!['codex','mock','local','openrouter'].includes(harness))throw error('Invalid execution harness or task');
 if(harness==='codex')for(const cap of p.caps){
  if((task[SCOPE_FIELD[cap.scope]]??null)===cap.id)throw error('Codex is unmetered in the USD ledger; use a reviewed metered harness for this capped '+cap.scope,409);
 }
 return {allowed:true,unmetered:harness==='codex',scopeCapsEnforced:harness==='openrouter'};
}
/** No estimates mixed with actual ledger data. Unassigned scopes are reported
 * as id:null; caps are optional and never silently attached to unassigned work. */
export function executionPolicySummary(policy,tasks){
 const p=validatePolicy(policy),ledger=collect(tasks),caps=new Map(p.caps.map(c=>[c.scope+':'+c.id,c.capMicros]));
 for(const c of p.caps)if(!ledger.sums.has(c.scope+':'+c.id))ledger.sums.set(c.scope+':'+c.id,{scope:c.scope,id:c.id,...accumulator()});
 const rows=[...ledger.sums.values()].sort((a,b)=>order({scope:a.scope,id:a.id??''},{scope:b.scope,id:b.id??''})).map(row=>ledgerRow(row,caps.get(row.scope+':'+(row.id??''))??null));
 return {version:1,revision:p.revision,currency:'USD',unit:'microdollars',caps:p.caps,global:ledgerRow(ledger.global,LIFETIME_CAP_MICROS),groups:rows};
}

const timeMs=value=>{
 const ms=value instanceof Date?value.getTime():typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
 if(!Number.isSafeInteger(ms))throw error('Invalid execution timestamp');return ms;
};
const clockMs=({now=()=>new Date()}={})=>timeMs(typeof now==='function'?now():now);
function deadlineMs(value){
 // Absolute ISO timestamps only; local/no timezone is ambiguous and forbidden.
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw error('Deadline must be an absolute ISO timestamp with timezone');
 const ms=timeMs(value);
 // Reject normalized impossible dates, e.g. 2028-02-30. A calendar day is
 // validated as written before timezone conversion.
 const parts=value.slice(0,10).split('-').map(Number),year=parts[0],month=parts[1],day=parts[2];
 const leap=year%4===0&&(year%100!==0||year%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(month<1||month>12||day<1||day>days[month-1]||Number(value.slice(11,13))>23||Number(value.slice(14,16))>59)throw error('Invalid calendar deadline');
 return ms;
}
export function normalizeDeadline(value,options={}){
 if(value===null||value===undefined)return null;
 const ms=deadlineMs(value);if(ms<=clockMs(options))throw error('Deadline must be in the future');return new Date(ms).toISOString();
}
/** Use an explicit execution deadline, never the separate owner-facing dueDate.
 * Invalid persisted timestamp fails closed. Timer/abort/charge settlement are
 * the caller's responsibility; this helper never retries or changes state. */
export function deadlineState(task,options={}){
 if(!object(task))throw error('Task is required');
 if(task.deadlineAt===undefined||task.deadlineAt===null)return {deadlineAt:null,remainingMs:null,expired:false,stopReason:null};
 const ms=deadlineMs(task.deadlineAt),left=ms-clockMs(options);
 return {deadlineAt:new Date(ms).toISOString(),remainingMs:Math.max(0,left),expired:left<=0,stopReason:left<=0?'deadline_exceeded':null};
}

/** Model routing is just a suggestion from the curated profiles. No cost claim
 * (live endpoint pricing determines actual reservation), no agent mutation,
 * no fallback or provider switch. An owner must review resulting config. */
export function recommendModel({complexity,agent,task}={}){
 if(!agent||!object(agent))throw error('Agent is required');
 if(complexity===undefined){
  const text=String(task?.title??'')+' '+String(task?.description??'');
  complexity=/\b(?:security|audit|architecture|complex|engineering|debug|refactor|independent verification|proof|regression)\b/i.test(text)?'complex':/\b(?:classify|classific(?:ation|y)|format|extract|deduplicate|dedup|sort|tag|short summary)\b/i.test(text)?'routine':'standard';
 }
 if(!['routine','standard','complex'].includes(complexity))throw error('Invalid task complexity');
 const tier={routine:'Economy',standard:'Balanced',complex:'Advanced'}[complexity];
 const active=modelProfile(agent.model),preferred=active?.provider??'openai';
 // Preserve current model if it already meets the tier. Prefer the current
 // provider where a matching tier exists; otherwise suggest (not select) one.
 const candidates=MODEL_PROFILES.filter(x=>x.tier===tier);
 const profile=active?.tier===tier?active:candidates.find(x=>x.provider===preferred)??candidates[0];
 return {complexity,tier,model:profile.model,provider:profile.provider,currentModel:active?.model??null,keepCurrent:active?.model===profile.model,
  reason:{routine:'Bounded classification or extraction; review if task needs richer reasoning.',standard:'General multi-part drafting or implementation planning.',complex:'Complex engineering, verification or audit; prefer quality and independent checks.'}[complexity],
  requiresOwnerReview:true,availabilityVerified:false,pricesVerified:false,automaticSwitch:false,appliesToOpenRouter:agent.harness===undefined||agent.harness==='openrouter'};
}

function validTime(value){try{return timeMs(value)}catch{return null}}
function proofCandidate(task){
 const candidates=[task.websiteBundle?.bundleSha256,task.codeBundle?.bundleSha256,task.textDelivery?.sha256,task.toolReceipt?.sha256,task.artifactDelivery?.sha256,task.documentAnalysis?.sha256];
 return candidates.find(x=>typeof x==='string'&&SHA.test(x))?.toLowerCase()??null;
}
function matchingSources(sources){return Array.isArray(sources)&&sources.length>0&&sources.every(s=>{try{const u=new URL(s?.url);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.hostname.includes('.')&&!u.hostname.endsWith('.local')&&!u.hostname.endsWith('.internal')&&!/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)}catch{return false}})}
function trustedCheck(check,task,reference){try{return typeof check==='function'&&check(task,reference)===true}catch{return false}}
/** Evidence evaluation is deterministic and deliberately modest. A paid text
 * response or recorded draft is not proof of external work. Artifact integrity
 * requires trusted re-verification callback against the actual storage. */
export function evaluateTaskEvidence(task,{verifyArtifact,verifyReceipt}={}){
 if(!object(task))throw error('Task record required');
 const money=taskMoney(task),start=validTime(task.startedAt),finish=validTime(task.finishedAt),created=validTime(task.createdAt);
 const latencyMs=start!==null&&finish!==null&&finish>=start?finish-start:null;
 const queueMs=created!==null&&start!==null&&start>=created?start-created:null;
 const receiptRef=typeof task.providerGenerationId==='string'&&task.providerGenerationId.startsWith('gen-')?task.providerGenerationId:null;
 const paid=task.resultHarness==='openrouter'||String(task.executionKind??'').startsWith('openrouter')||receiptRef!==null||money.spentMicros>0||money.reservedMicros>0||money.uncertain;
 const approval=task.approvalFingerprint??task.dispatchApprovalDigest??null;
 const approvalRecorded=typeof approval==='string'&&SHA.test(approval);
 const artifactDigest=proofCandidate(task),artifactVerified=artifactDigest!==null&&trustedCheck(verifyArtifact,task,'artifact:'+artifactDigest);
 const receiptVerified=receiptRef!==null&&trustedCheck(verifyReceipt,task,receiptRef);
 const web=task.webEvidence,publicEvidence=Number.isSafeInteger(web?.searches)&&web.searches>=1&&web.searches<=2&&matchingSources(web.sources);
 const handoff=task.toolRequest?.status==='completed'&&task.toolReceipt?.status==='verified'&&task.toolReceipt?.externalSend===false;
 const handoffKind=handoff?(task.toolRequest.kind==='public_research'?'public-evidence-recorded':task.toolRequest.kind==='outreach_draft'?'private-draft-recorded':'tool-handoff-recorded'):null;
 const complete=task.status==='done';
 let outcome='not-complete';
 if(complete){
  if(task.resultHarness==='mock'||task.executionKind==='mock')outcome='mock-fixture-only';
  else if(artifactDigest)outcome=artifactVerified?'artifact-verified':'artifact-unverified';
  else if(handoffKind)outcome=handoffKind;
  else if(publicEvidence)outcome='provider-citations-recorded';
  else if(typeof task.result==='string'&&task.result.trim())outcome='text-only';
  else outcome='completion-unsubstantiated';
 }
 const issues=[];
 if(task.status==='done'&&(money.uncertain||money.reservedMicros))issues.push('Completed status retains unresolved billing or reservation');
 if(paid&&!money.uncertain&&!money.settledKnown&&['done','failed','cancelled'].includes(task.status))issues.push('Missing recorded settled charge');
 if(paid&&!approvalRecorded&&['running','done','failed','cancelled','needs_review'].includes(task.status))issues.push('Approval fingerprint not present in supplied record');
 if(artifactDigest&&!artifactVerified)issues.push('Artifact not re-verified against actual storage');
 if(complete&&outcome==='completion-unsubstantiated')issues.push('No result or trusted artifact evidence supplied');
 if(start!==null&&finish!==null&&finish<start)issues.push('Invalid execution timestamps');
 return {taskId:task.id??null,status:task.status??'unknown',complete,outcome,issues,
  billing:{spentMicros:money.spentMicros,reservedMicros:money.reservedMicros,uncertain:money.uncertain,recordedCharge:money.settledKnown,receiptVerified},
  approval:{recorded:approvalRecorded,requiredForPaid:paid},artifact:{reference:artifactDigest?'artifact:'+artifactDigest:null,verified:artifactVerified},
  latency:{executionMs:latencyMs,queueMs,measured:latencyMs!==null},tokens:tokenCounts(task),externalDeliveryVerified:false};
}
/** Offline trace review. Duplicate provider generation IDs are surfaced, never
 * silently deduplicated in the accounting totals. Nothing is submitted. */
export function evaluateExecutionTrace(tasks,options={}){
 const ledger=collect(tasks),rows=tasks.map(t=>evaluateTaskEvidence(t,options));
 const seen=new Map(),duplicates=[];for(const t of tasks){const gen=t.providerGenerationId;if(typeof gen!=='string'||!gen.startsWith('gen-'))continue;if(seen.has(gen))duplicates.push({firstTaskId:seen.get(gen),duplicateTaskId:t.id});else seen.set(gen,t.id)}
 const outcomes={};let rowsWithIssues=0;const measured=[];for(const row of rows){outcomes[row.outcome]=(outcomes[row.outcome]??0)+1;if(row.issues.length)rowsWithIssues++;if(row.latency.measured)measured.push(row.latency.executionMs)}
 measured.sort((a,b)=>a-b);const p50=measured.length?measured[Math.floor((measured.length-1)*0.5)]:null;
 return {ledger:ledgerRow(ledger.global,LIFETIME_CAP_MICROS),outcomes,duplicates,rowsWithIssues,latency:{measuredTaskCount:measured.length,p50ExecutionMs:p50},rows};
}
