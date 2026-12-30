import {createHash} from 'node:crypto';

// Independent Raven-inspired metadata projection. No raw prompts, outputs,
// titles, free-form errors, tool arguments, receipt bodies, files, IO, or replay
// execution. Snapshots and optional observed events only; missing historical timestamps are
// explicitly absent, never reconstructed from later updates.
const MAX_INPUT_TASKS=10000,MAX_PROJECTED_TASKS=500,MAX_EVENTS=32;
const VERSION=1;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const SECRET_ID=/(?:^(?:__proto__|constructor|prototype)$|(?:^|[._-])(?:sk[-_]|ghp_|github_pat_|xox[baprs]-|AKIA|hf_))/i;
const HASH=/^[a-f0-9]{64}$/i;
const STATUSES=new Set(['backlog','queued','running','needs_review','done','failed','cancelled']);
const EVENT_KINDS=new Set(['status','reservation','provider_submission','settlement','expiry']);
const STOP_REASONS=new Set(['owner_cancelled','cancelled','cancel_requested','deadline_exceeded','deadline','budget_exhausted','budget','dispatch_held','hold','dependency_failed','prerequisite_failed','branch_skipped','billing_uncertain','provider_failed','provider_error','needs_review','interrupted','worker_interrupted','agent_paused','completed','failed','no_submission','held','unknown']);
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const hash=s=>createHash('sha256').update(s).digest('hex');
const validId=(x,label,optional=false)=>{if((x===undefined||x===null)&&optional)return null;if(typeof x!=='string'||!ID.test(x)||SECRET_ID.test(x))throw err('Invalid '+label);return x;};
function date(value,field,issues){if(value===undefined||value===null||value==='')return null;if(typeof value!=='string'||!iso.test(value)||!Number.isFinite(Date.parse(value))){issues.push('invalid_'+field);return null}const calendar=new Date(value.slice(0,10)+'T00:00:00Z');if(!Number.isFinite(+calendar)||calendar.toISOString().slice(0,10)!==value.slice(0,10)){issues.push('invalid_'+field);return null}return new Date(value).toISOString();}
function money(x,name,issues){if(x===undefined||x===null)return null;if(!Number.isSafeInteger(x)||x<0){issues.push('invalid_'+name);return null}return x;}
function aliases(a,b,name,issues,normalize){const x=normalize(a,name,issues),y=normalize(b,name,issues);if(x!==null&&y!==null&&x!==y){issues.push('conflicting_'+name);return null}return x??y;}
function boolean(x,name,issues){if(x===undefined||x===null)return null;if(typeof x!=='boolean'){issues.push('invalid_'+name);return null}return x;}
function safeHashes(t){
 const results={};
 // Only field names known to contain an actual stored digest. Never calculate a
 // digest of a task's raw content or infer a receipt exists from a claimed status.
 const fields={providerReceipt:t.providerReceiptSha256??t.providerReceiptDigest??t.receiptSha256??t.receiptDigest,
  toolInvocation:t.toolReceipt?.invocationDigest,toolArtifact:t.toolReceipt?.sha256,
  handoffRequest:t.toolRequest?.digest,handoffResult:t.toolRequest?.resultDigest,
  websiteBundle:t.websiteBundle?.bundleSha256,codeBundle:t.codeBundle?.bundleSha256??t.codeBundle?.zipSha256,
  textDelivery:t.textDelivery?.sha256,billingEvidence:t.billingVerification?.receiptSha256,
  artifactReceipt:t.artifactReceipt?.sha256??t.artifactVerification?.sha256};
 for(const [key,val] of Object.entries(fields)){if(typeof val==='string'&&HASH.test(val))results[key]=val.toLowerCase();}
 return results;
}
function generationHash(t,issues){const a=t.providerGenerationId,b=t.billingVerification?.generationId;if(a&&b&&a!==b){issues.push('conflicting_provider_generation');return null}const v=a??b;if(v===undefined||v===null)return null;if(typeof v!=='string'||!/^gen-[A-Za-z0-9._-]{1,180}$/.test(v)){issues.push('invalid_provider_generation');return null}return hash(v);}
function stopReason(t,uncertain,cancelRequestedAt){
 if(uncertain===true)return 'billing_uncertain';
 if(t.branchSkipped===true)return 'branch_skipped';
 if(typeof t.stopReason==='string'&&STOP_REASONS.has(t.stopReason))return t.stopReason;
 if(cancelRequestedAt&&t.status==='cancelled')return 'owner_cancelled';
 if(cancelRequestedAt&&['running','needs_review'].includes(t.status))return 'cancel_requested';
 return ({done:'completed',failed:'failed',cancelled:'cancelled',needs_review:'needs_review'})[t.status]??null;
}
function dependencies(t){const direct=t.dependsOnIds??(t.dependsOn==null?[]:[t.dependsOn]);if(!Array.isArray(direct)||direct.length>12)throw err('Invalid dependency identities');return [...new Set(direct.map(x=>validId(x,'dependency ID')))].sort(cmp);}
function projectEvents(task,issues){
 const events=task.executionEvents;
 if(events===undefined||events===null)return {history:'snapshot_only',executionEvents:[],eventHistoryTruncated:false,eventHistoryMissing:true,eventHistoryInvalid:false};
 if(!Array.isArray(events)){issues.push('invalid_executionEvents');return {history:'snapshot_only',executionEvents:[],eventHistoryTruncated:false,eventHistoryMissing:true,eventHistoryInvalid:true};}
 const executionEvents=[];let invalid=false;
 for(const event of events.slice(-MAX_EVENTS)){
  if(!plain(event)||!EVENT_KINDS.has(event.kind)){invalid=true;continue}
  const eventIssues=[],timestamp=date(event.timestamp,'eventTimestamp',eventIssues);
  if(timestamp===null){invalid=true;continue}
  const status=event.status===undefined||event.status===null?null:STATUSES.has(event.status)?event.status:null;
  if(event.status!=null&&status===null)eventIssues.push('invalid_eventStatus');
  const costMicros=money(event.costMicros,'eventCostMicros',eventIssues), reservedMicros=money(event.reservedMicros,'eventReservedMicros',eventIssues), billingUncertain=boolean(event.billingUncertain,'eventBillingUncertain',eventIssues);
  if(eventIssues.length)invalid=true;
  executionEvents.push({timestamp,kind:event.kind,status,costMicros,reservedMicros,billingUncertain});
 }
 if(task.executionEventsTruncated!=null&&typeof task.executionEventsTruncated!=='boolean')invalid=true;
 if(invalid)issues.push('invalid_executionEvents');
 return {history:executionEvents.length?'bounded_observed_events':'snapshot_only',executionEvents,eventHistoryTruncated:events.length>MAX_EVENTS||task.executionEventsTruncated===true,eventHistoryMissing:executionEvents.length===0,eventHistoryInvalid:invalid};
}
function projectTask(t){
 if(!plain(t))throw err('Invalid task metadata record');const id=validId(t.id,'task ID'),agentId=validId(t.agentId,'agent ID',true),projectId=validId(t.projectId,'project ID',true),workflowId=validId(t.workflowId,'workflow ID',true);
 if(!STATUSES.has(t.status))throw err('Invalid task status');
 const timestampIssues=[],metadataIssues=[];
 const createdAt=date(t.createdAt,'createdAt',timestampIssues),startedAt=date(t.startedAt,'startedAt',timestampIssues),updatedAt=date(t.updatedAt,'updatedAt',timestampIssues),cancelRequestedAt=date(t.cancelRequestedAt,'cancelRequestedAt',timestampIssues);
 const finishField=t.finishedAt!=null?'finishedAt':t.completedAt!=null?'completedAt':null,finishedAt=finishField?date(t[finishField],finishField,timestampIssues):null;
 const durationsValid=!((createdAt&&startedAt&&startedAt<createdAt)||(createdAt&&finishedAt&&finishedAt<createdAt)||(startedAt&&finishedAt&&finishedAt<startedAt));
 if(!durationsValid)timestampIssues.push('inconsistent_timing');if(createdAt&&updatedAt&&updatedAt<createdAt)timestampIssues.push('updated_before_created');
 const recordedCostMicros=money(t.costMicros,'costMicros',metadataIssues),reservedMicros=aliases(t.reserveMicros,t.reservedMicros,'reservedMicros',metadataIssues,money);
 const uncertaintyA=boolean(t.unknownCharge,'billingUncertain',metadataIssues),uncertaintyB=boolean(t.billingUncertain,'billingUncertain',metadataIssues);
 // A conflicting explicit uncertainty flag must never become a false assurance.
 let billingUncertain=uncertaintyA??uncertaintyB;if(uncertaintyA!==null&&uncertaintyB!==null&&uncertaintyA!==uncertaintyB){metadataIssues.push('conflicting_billingUncertain');billingUncertain=true;}
 const providerGenerationHash=generationHash(t,metadataIssues),receiptHashes=safeHashes(t);
 const eventHistory=projectEvents(t,metadataIssues);
 const missingTimestamps=Object.entries({createdAt,startedAt,finishedAt,updatedAt}).filter(([,v])=>v===null).map(([k])=>k);
 return {id,agentId,projectId,workflowId,...eventHistory,dependsOnIds:dependencies(t),createdAt,startedAt,finishedAt,finishedTimestampSource:finishedAt?finishField:null,updatedAt,cancelRequestedAt,status:t.status,recordedCostMicros,reservedMicros,billingUncertain,workerActive:typeof t.workerActive==='boolean'?t.workerActive:null,providerGenerationHash,receiptHashes,stopReason:stopReason(t,billingUncertain,cancelRequestedAt),elapsedMs:durationsValid&&startedAt&&finishedAt?Date.parse(finishedAt)-Date.parse(startedAt):null,missingTimestamps,timestampIssues:[...new Set(timestampIssues)].sort(cmp),metadataIssues:[...new Set(metadataIssues)].sort(cmp)};
}
function sumKnown(rows,key){let sum=0;for(const row of rows){const n=row[key];if(n===null)continue;if(!Number.isSafeInteger(sum+n))return null;sum+=n}return sum;}
function summarize(rows){const counts=Object.fromEntries([...STATUSES].sort(cmp).map(s=>[s,0]));for(const t of rows)counts[t.status]++;return {scope:'retained_tasks',taskCount:rows.length,statusCounts:counts,recordedCostMicros:sumKnown(rows,'recordedCostMicros'),unknownCostCount:rows.filter(t=>t.recordedCostMicros===null).length,reservedMicros:sumKnown(rows,'reservedMicros'),unknownReservationCount:rows.filter(t=>t.reservedMicros===null).length,billingUncertainCount:rows.filter(t=>t.billingUncertain===true).length,billingUncertaintyUnknownCount:rows.filter(t=>t.billingUncertain===null).length,missingStartCount:rows.filter(t=>t.startedAt===null).length,missingFinishCount:rows.filter(t=>t.finishedAt===null).length,eventHistoryMissingCount:rows.filter(t=>t.eventHistoryMissing).length,eventHistoryTruncatedCount:rows.filter(t=>t.eventHistoryTruncated).length,eventHistoryInvalidCount:rows.filter(t=>t.eventHistoryInvalid).length};}
const chrono=(a,b)=>cmp(a.createdAt??a.updatedAt??'',b.createdAt??b.updatedAt??'')||cmp(a.id,b.id);
function group(rows,key){const m=new Map();for(const row of rows){const id=row[key];if(!m.has(id))m.set(id,[]);m.get(id).push(row)}return [...m].sort((a,b)=>cmp(a[0]??'',b[0]??'')).map(([id,tasks])=>({id,taskIds:tasks.map(t=>t.id),earliestCreatedAt:tasks.map(t=>t.createdAt).filter(Boolean).sort(cmp)[0]??null,latestUpdatedAt:tasks.map(t=>t.updatedAt).filter(Boolean).sort(cmp).at(-1)??null,summary:summarize(tasks)}));}
export function compileSafeTrace(input){
 if(!plain(input)||Object.keys(input).some(k=>!['tasks','limit','workflowId','projectId','agentId'].includes(k)))throw err('Invalid trace input');
 if(!Array.isArray(input.tasks)||input.tasks.length>MAX_INPUT_TASKS)throw err('Trace input task limit exceeded',409);
 const limit=input.limit??MAX_PROJECTED_TASKS;if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_PROJECTED_TASKS)throw err('Invalid trace projection limit');
 const filter={};for(const field of ['workflowId','projectId','agentId'])if(Object.hasOwn(input,field))filter[field]=validId(input[field],field,true);
 const all=[],seen=new Set();for(const task of input.tasks){const row=projectTask(task);if(seen.has(row.id.toLowerCase()))throw err('Duplicate task identity');seen.add(row.id.toLowerCase());if(Object.entries(filter).every(([k,v])=>row[k]===v))all.push(row)}
 // Pick newest observed updates for a bounded projection; show chronological
 // order inside the retained set. Report matched totals and explicit truncation.
 all.sort((a,b)=>cmp(b.updatedAt??b.createdAt??'',a.updatedAt??a.createdAt??'')||cmp(a.id,b.id));
 const tasks=all.slice(0,limit).sort(chrono);
 const result={version:VERSION,kind:'execution_metadata_trace',metadataOnly:true,history:tasks.some(t=>t.history==='bounded_observed_events')?'bounded_observed_events':'snapshot_only',filter,matchedTaskCount:all.length,retainedTaskCount:tasks.length,truncated:all.length>tasks.length,tasks,perWorkflow:group(tasks,'workflowId'),perAgent:group(tasks,'agentId'),summary:summarize(tasks)};
 return {...result,fingerprint:hash(JSON.stringify(result))};
}
export function compareSafeTraces(expectedInput,actualInput){
 const expected=compileSafeTrace(expectedInput),actual=compileSafeTrace(actualInput),x=new Map(expected.tasks.map(t=>[t.id,t])),y=new Map(actual.tasks.map(t=>[t.id,t]));
 const missing=[...x.keys()].filter(k=>!y.has(k)).sort(cmp),unexpected=[...y.keys()].filter(k=>!x.has(k)).sort(cmp),changed=[];
 for(const id of [...x.keys()].filter(k=>y.has(k)).sort(cmp)){const a=x.get(id),b=y.get(id),fields=Object.keys(a).filter(k=>JSON.stringify(a[k])!==JSON.stringify(b[k]));if(fields.length)changed.push({id,fields})}
 const comparisonComplete=!expected.truncated&&!actual.truncated;
 return {metadataOnly:true,replayPerformed:false,comparisonComplete,replayMatches:comparisonComplete?expected.fingerprint===actual.fingerprint:null,taskCorrect:'not_evaluated',expectedFingerprint:expected.fingerprint,actualFingerprint:actual.fingerprint,missing,unexpected,changed};
}
export const SAFE_TRACE_LIMITS=Object.freeze({maxInputTasks:MAX_INPUT_TASKS,maxProjectedTasks:MAX_PROJECTED_TASKS,maxExecutionEventsPerTask:MAX_EVENTS});
