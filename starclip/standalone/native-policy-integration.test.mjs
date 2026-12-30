import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
const model='openai/gpt-4o-mini',meta={id:model,context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}};
const worst=Math.ceil((16384+3072)*1.1),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(predicate,label='condition')=>{for(let i=0;i<300;i++){if(predicate())return;await pause(10)}throw Error('timeout: '+label)};
async function fixture(t,{now,holdKeys=false,respectAbort=true}={}){
 const dir=await mkdtemp(join(tmpdir(),'starclip-native-policy-'));const calls=[],pending=[],keys=[],reconciles=[];
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'fixture-provider-key-not-real',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const key=()=>Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key')){if(holdKeys)return new Promise(resolve=>keys.push(()=>resolve(key())));return key()}
  if(url.endsWith('/models'))return Response.json({data:[meta]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:8192,supported_parameters:['max_tokens','tools','tool_choice'],pricing:meta.pricing}]}});
  if(url.includes('/generation?')){reconciles.push(url);return new Response('{}',{status:404})}
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(opts.method,'POST');const body=JSON.parse(opts.body),id='gen-native-policy-'+(calls.length+1);calls.push({body,id,signal:opts.signal});
  return new Promise((resolve,reject)=>{
   let settled=false,abort=()=>{if(!settled){settled=true;reject(new DOMException('fixture aborted','AbortError'))}};
   const reply=({cost=.001,text='Fixture output, no external action',finish='stop',message}={})=>{if(settled)return;settled=true;opts.signal?.removeEventListener('abort',abort);resolve(Response.json({id,choices:[{message:message??{role:'assistant',content:text},finish_reason:finish}],usage:{cost,prompt_tokens:10,completion_tokens:4}},{headers:{'X-Generation-Id':id}}))};
   pending.push(reply);if(respectAbort){opts.signal?.addEventListener('abort',abort,{once:true});if(opts.signal?.aborted)abort()}
  });
 };
 const e=await createEngine({dataDir:dir,env,fetchImpl,...(now?{now}:{})});
 t.after(async()=>{keys.forEach(reply=>reply());pending.forEach(reply=>reply());await e.close();await rm(dir,{recursive:true,force:true})});
 return {e,dir,calls,pending,keys,reconciles};
}
function scopeCap(e,scope,id,capMicros){const change={scope,id,capMicros};return e.applyExecutionCap({...change,...{reviewDigest:e.previewExecutionCap(change).reviewDigest,confirmed:true}})}
const settled=(e,id)=>['done','failed','cancelled','needs_review','backlog'].includes(e.getTask(id).status)&&!e.getTask(id).workerActive;
const project=(e,name='Fixture project')=>e.createProject({name,description:'Private fixture project',knowledge:''});
function ownerMemory(e,p,text='Mobile quality checklist ALPHA owner memory'){return e.mutateProjectIntelligence('memory',{confirmed:true,projectId:p.id,title:'Website QA mobile',text,kind:'lesson',tags:['qa','mobile'],source:{type:'owner'},allowPrompt:true}).memory;}

test('actual router scoped worst-case guard blocks before any paid submission and persists cap',async t=>{
 const{e,calls}=await fixture(t);const p=project(e);scopeCap(e,'project',p.id,worst-1);
 const a=e.createTask({title:'Explicit paid request below scoped cap',agentId:'boss',projectId:p.id,dispatch:true});await wait(()=>settled(e,a.id),'below cap failure');
 assert.equal(e.getTask(a.id).status,'failed');assert.match(e.getTask(a.id).error,/project budget/);assert.equal(calls.length,0);assert.equal(e.getState().budget.spentMicros,0);assert.equal(e.getState().budget.reservedMicros,0);
 const policy=e.getExecutionPolicy();const row=policy.summary.groups.find(s=>s.scope==='project'&&s.id===p.id);assert.equal(row.capMicros,worst-1);assert.equal(row.statuses.failed,1);
});

test('two simultaneous actual router admissions share a project cap; second cannot double reserve',async t=>{
 const{e,calls,pending}=await fixture(t);const p=project(e);scopeCap(e,'project',p.id,2*worst-1);
 const a=e.createTask({title:'One reservation',agentId:'boss',projectId:p.id,dispatch:true}),b=e.createTask({title:'Second competing reservation',agentId:'minion',projectId:p.id,dispatch:true});
 await wait(()=>calls.length===1&&[a,b].some(x=>e.getTask(x.id).status==='failed'),'one admission and competing cap rejection');
 assert.equal(calls.length,1);assert.equal(e.getState().budget.reservedMicros,worst);const blocked=[a,b].find(x=>e.getTask(x.id).status==='failed');assert.match(e.getTask(blocked.id).error,/project budget/);
 assert.equal(e.getExecutionPolicy().summary.groups.find(s=>s.scope==='project'&&s.id===p.id).reservedMicros,worst);
 pending[0]();await wait(()=>[a,b].every(x=>settled(e,x.id)),'both settled');
 assert.equal(e.getState().budget.spentMicros,1000);assert.equal(e.getState().budget.reservedMicros,0);assert.equal(calls.length,1);
});

test('confirmed cap review is stale after a live reservation; settled charge floor and original recovery scope retained',async t=>{
 const{e,calls,pending}=await fixture(t);const p=project(e),other=project(e,'Another fixture project');scopeCap(e,'project',p.id,worst+2000);
 const change={scope:'project',id:p.id,capMicros:worst+1000};const review=e.previewExecutionCap(change);
 const a=e.createTask({title:'Known truncated fixture',projectId:p.id,agentId:'boss',dispatch:true});await wait(()=>calls.length===1,'provider submission');
 assert.throws(()=>e.applyExecutionCap({...change,confirmed:true,reviewDigest:review.reviewDigest}),/expired/);
 pending[0]({finish:'length'});await wait(()=>settled(e,a.id),'truncated settlement');assert.equal(e.getTask(a.id).status,'needs_review');assert.equal(e.getTask(a.id).costMicros,1000);
 assert.throws(()=>e.previewExecutionCap({scope:'project',id:p.id,capMicros:999}),/below actual/);
 assert.throws(()=>e.updateTask(a.id,{projectId:other.id,agentId:'minion'}),/backlog|immutable/);
 const recovered=e.recoverTask(a.id,{confirmed:true,clientId:'fixture-replacement-1'});e.updateTask(recovered.id,{projectId:other.id,agentId:'minion'});
 const row=e.getExecutionPolicy().summary.groups.find(s=>s.scope==='project'&&s.id===p.id);assert.equal(row.spentMicros,1000);assert.equal(e.getTask(a.id).projectId,p.id);assert.equal(e.getTask(recovered.id).projectId,other.id);assert.equal(calls.length,1);
});

test('queued task deadline expires without provider submission while same-agent active worker settles',async t=>{
 let current=Date.now();const now=()=>new Date(current);const{e,calls,pending}=await fixture(t,{now});
 const a=e.createTask({title:'Active worker',agentId:'boss',dispatch:true});await wait(()=>calls.length===1,'active provider');
 const b=e.createTask({title:'Queued deadline',agentId:'boss'});e.setTaskDeadline(b.id,{confirmed:true,deadlineAt:new Date(current+1000).toISOString()});e.startTask(b.id);assert.equal(e.getTask(b.id).status,'queued');
 current+=1500;pending[0]();await wait(()=>settled(e,b.id),'queued deadline failure');
 assert.equal(e.getTask(b.id).status,'failed');assert.equal(e.getTask(b.id).stopReason,'deadline_exceeded');assert.equal(e.getTask(b.id).reservedMicros,0);assert.equal(e.getTask(b.id).billingUncertain,false);assert.equal(calls.length,1);assert.equal(e.getState().budget.spentMicros,1000);
});

test('real running deadline aborts a submitted request, keeps unknown charges reserved and never executes a side effect',async t=>{
 const{e,dir,calls,pending}=await fixture(t);const a=e.createTask({title:'Deadline tool request',description:'[LOCAL TOOL: COPY] Produce a concise private text draft.',agentId:'boss'});
 e.setTaskDeadline(a.id,{confirmed:true,deadlineAt:new Date(Date.now()+550).toISOString()});e.startTask(a.id);await wait(()=>calls.length===1,'provider submission before deadline');
 await wait(()=>calls[0].signal.aborted&&settled(e,a.id),'deadline abort');
 const row=e.getTask(a.id);assert.equal(row.status,'needs_review');assert.equal(row.stopReason,'deadline_exceeded');assert.equal(row.billingUncertain,true);assert.ok(row.reservedMicros>0);assert.equal(row.toolReceipt,undefined);assert.equal(row.textDelivery,undefined);
 assert.equal(e.getState().budget.uncertain,true);const receipt=JSON.parse(await readFile(join(dir,'workspaces',a.id,'provider-receipt.json'),'utf8'));assert.equal(receipt.submitted,true);assert.equal(receipt.success,false);assert.equal(receipt.providerCompleted,false);
 pending[0]();await pause(30);assert.equal(calls.length,1);assert.equal(e.getTask(a.id).status,'needs_review');assert.throws(()=>e.createTask({title:'Blocked by uncertain charge',agentId:'minion',dispatch:true}),/Unresolved provider charge/);
});

test('absolute execution deadline checked at settlement even before timer callback runs',async t=>{
 let current=Date.now();const now=()=>new Date(current);const{e,calls,pending}=await fixture(t,{now});const a=e.createTask({title:'Deadline race with late reply',agentId:'boss'});
 e.setTaskDeadline(a.id,{confirmed:true,deadlineAt:new Date(current+60_000).toISOString()});e.startTask(a.id);await wait(()=>calls.length===1,'started before absolute deadline');
 // Absolute clock jumps past the deadline, but the real 60s timer is still pending.
 current+=60_001;pending[0]();await wait(()=>settled(e,a.id),'late response settled');const row=e.getTask(a.id);
 assert.equal(row.status,'needs_review');assert.equal(row.stopReason,'deadline_exceeded');assert.equal(row.costMicros,1000);assert.equal(row.reservedMicros,0);assert.equal(row.billingUncertain,false);assert.equal(calls.length,1);
});

test('actual execution trace measures settled duration and receipt/approval; text is not delivery',async t=>{
 let current=Date.now();const now=()=>new Date(current);const{e,calls,pending}=await fixture(t,{now});const a=e.createTask({title:'Trace actual provider result',agentId:'boss',dispatch:true});await wait(()=>calls.length===1,'submitted');current+=1234;pending[0]();await wait(()=>settled(e,a.id),'trace settlement');
 const row=e.getTask(a.id);assert.equal(row.status,'done');assert.equal(Date.parse(row.finishedAt)-Date.parse(row.startedAt),1234);assert.match(row.dispatchApprovalDigest??'',/^[a-f0-9]{64}$/);
 const evaluated=e.taskRecommendation(a.id,{complexity:'complex'});assert.equal(evaluated.evaluation.outcome,'text-only');assert.equal(evaluated.evaluation.billing.receiptVerified,true);assert.equal(evaluated.evaluation.approval.recorded,true);assert.equal(evaluated.evaluation.latency.executionMs,1234);assert.equal(evaluated.evaluation.externalDeliveryVerified,false);assert.equal(evaluated.recommendation.automaticSwitch,false);
 const trace=e.executionTrace({agentId:'boss'});assert.equal(trace.tasks.find(x=>x.id===a.id).elapsedMs,1234);assert.equal(trace.summary.recordedCostMicros,1000);assert.equal(trace.metadataOnly,true);const observed=trace.tasks.find(x=>x.id===a.id);assert.equal(observed.history,'bounded_observed_events');assert.deepEqual(observed.executionEvents.map(x=>x.kind),['status','status','reservation','provider_submission','status','settlement']);assert.equal(observed.executionEvents.at(-1).costMicros,1000);assert.deepEqual(row.providerUsage,{inputTokens:10,outputTokens:4});
});

test('real private project prompt receives only its approved project memory; unassigned public research receives neither',async t=>{
 const{e,calls,pending}=await fixture(t);const p=project(e),q=project(e,'Another project');ownerMemory(e,p,'Mobile QA checklist ALPHA owner memory');ownerMemory(e,q,'Mobile QA checklist BRAVO other project');
 const a=e.createTask({title:'Website QA mobile',description:'Check the mobile QA layout',projectId:p.id,agentId:'boss',dispatch:true});await wait(()=>calls.length===1,'project prompt');
 assert.match(calls[0].body.messages[1].content,/ALPHA owner memory/);assert.doesNotMatch(calls[0].body.messages[1].content,/BRAVO other project/);pending[0]();await wait(()=>settled(e,a.id),'project result');
 const b=e.createTask({title:'Public Website QA mobile',description:'[PUBLIC WEB RESEARCH] Research public QA examples.',agentId:'boss',dispatch:true});await wait(()=>calls.length===2,'public prompt');
 assert.doesNotMatch(calls[1].body.messages.map(x=>x.content).join('\n'),/ALPHA owner memory|BRAVO other project/);pending[1]();await wait(()=>settled(e,b.id),'public result');
});

test('queued approval becomes stale when relevant project memory changes; no paid second request',async t=>{
 const{e,calls,pending}=await fixture(t);const p=project(e),m=ownerMemory(e,p,'Mobile QA checklist initial owner memory');
 const a=e.createTask({title:'Hold same agent',agentId:'boss',projectId:p.id,dispatch:true});await wait(()=>calls.length===1,'holding worker');const b=e.createTask({title:'Website QA mobile queued',agentId:'boss',projectId:p.id,dispatch:true});assert.equal(e.getTask(b.id).status,'queued');
 e.mutateProjectIntelligence('memory',{confirmed:true,id:m.id,expectedDigest:m.digest,text:'Mobile QA checklist changed owner memory'});pending[0]();await wait(()=>settled(e,b.id),'stale queued approval');assert.equal(e.getTask(b.id).status,'backlog');assert.match(e.getTask(b.id).error,/reapprove|reapproval/);assert.equal(calls.length,1);
});

test('approval must be rechecked across asynchronous provider metadata before sending changed private memory',async t=>{
 const{e,calls,keys,pending}=await fixture(t,{holdKeys:true});const p=project(e),m=ownerMemory(e,p,'Mobile QA checklist originally reviewed');
 const a=e.createTask({title:'Website QA mobile admission race',agentId:'boss',projectId:p.id,dispatch:true});await wait(()=>keys.length===1,'metadata underway');
 e.mutateProjectIntelligence('memory',{confirmed:true,id:m.id,expectedDigest:m.digest,text:'Mobile QA checklist not reviewed for this run'});keys[0]();
 await wait(()=>calls.length>0||settled(e,a.id),'stale in-flight approval outcome');if(calls.length>0)pending[0]();
 assert.equal(calls.length,0,'No paid request may submit under stale private-memory approval');assert.equal(e.getState().budget.spentMicros,0);assert.equal(e.getState().budget.reservedMicros,0);
});

test('reviewed DAG fan-out honors workflow cap and an independent agent cap simultaneously; unrelated lane still operates',async t=>{
 const{e,calls,pending}=await fixture(t);const p=project(e);
 const w=e.createWorkflow({title:'Bounded parallel workflow',projectId:p.id,clientId:'scoped-graph-fixture',confirmed:true,graph:true,steps:[{key:'left',agentId:'boss',title:'Graph left',description:'Fixture',dependsOn:[]},{key:'right',agentId:'minion',title:'Graph right',description:'Fixture',dependsOn:[]}]});
 scopeCap(e,'workflow',w.id,2*worst-1);scopeCap(e,'agent','aura',worst-1);
 const review=e.previewWorkflowStart(w.id);e.startWorkflow(w.id,{confirmed:true,reviewDigest:review.reviewDigest});
 await wait(()=>calls.length===1&&w.taskIds.some(id=>e.getTask(id).status==='failed'),'graph scope cap');
 assert.equal(w.taskIds.filter(id=>e.getTask(id).status==='failed').length,1);assert.match(e.getTask(w.taskIds.find(id=>e.getTask(id).status==='failed')).error,/workflow budget/);
 const capped=e.createTask({title:'Agent scoped cap',agentId:'aura',dispatch:true});await wait(()=>settled(e,capped.id),'agent cap failure');assert.match(e.getTask(capped.id).error,/agent budget/);assert.equal(calls.length,1);
 const uncapped=e.createTask({title:'Independent uncapped agent',agentId:'balanced',dispatch:true});await wait(()=>calls.length===2,'independent admission');pending.forEach(reply=>reply());await wait(()=>[...w.taskIds,uncapped.id].every(id=>settled(e,id)),'all settled');
 const summary=e.getExecutionPolicy().summary;assert.equal(summary.groups.find(x=>x.scope==='workflow'&&x.id===w.id).spentMicros,1000);assert.equal(summary.groups.find(x=>x.scope==='agent'&&x.id==='aura').spentMicros,0);assert.equal(summary.global.spentMicros,2000);
});
