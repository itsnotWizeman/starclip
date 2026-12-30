import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
const wait=async f=>{for(let i=0;i<160;i++){if(f())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
async function mockFixture(t){
 const dataDir=await mkdtemp(join(tmpdir(),'sc-v1-batch-'));
 const calls=[],gates=[];
 const e=await createEngine({dataDir,env:{STARCLIP_MODE:'mock',STARCLIP_RUNTIME_BACKEND:'starnet'},mockRunner:({task})=>new Promise(resolve=>{calls.push({id:task.id,agentId:task.agentId});gates.push(()=>resolve({text:'Verified fixture result',costMicros:0}));})});
 t.after(async()=>{gates.forEach(g=>g());await e.close();await rm(dataDir,{recursive:true,force:true})});
 return {e,calls,gates};
}
test('one reviewed batch atomically queues independent missions, runs three at once, never overlaps the same agent',async t=>{
 const{e,calls,gates}=await mockFixture(t);
 const jobs=[['One','aura'],['Two','aura'],['Three','boss'],['Four','minion'],['Five','expert']].map(([title,agentId])=>e.createTask({title,agentId,description:'Evidence only'}));
 const taskIds=jobs.map(x=>x.id),review=e.previewBatchStart(taskIds);
 assert.equal(review.remainingSteps,5);assert.deepEqual(review.taskIds,taskIds);assert.equal(review.steps.length,5);assert.equal(calls.length,0);
 assert.throws(()=>e.startBatch({taskIds,reviewDigest:review.reviewDigest,confirmed:false}),/confirmation/i);
 e.createTask({title:'An unrelated task',agentId:'balanced'});e.updateAgent('balanced',{description:'Unrelated change'});
 const started=e.startBatch({taskIds,reviewDigest:review.reviewDigest,confirmed:true});assert.equal(started.queuedSteps,5);assert.deepEqual(started.taskIds,taskIds);
 await wait(()=>gates.length===3);assert.equal(new Set(calls.map(x=>x.agentId)).size,3);assert.equal(jobs.filter(j=>e.getTask(j.id).status==='running').length,3);
 assert.throws(()=>e.startBatch({taskIds,reviewDigest:review.reviewDigest,confirmed:true}),/backlog|changed|review/i);
 gates.splice(0,3).forEach(g=>g());await wait(()=>calls.length===5);gates.forEach(g=>g());await wait(()=>jobs.every(j=>e.getTask(j.id).status==='done'));
 assert.equal(e.getState().budget.spentMicros,0);
});
test('batch digest rejects selected task, agent and project changes; no partial queue for invalid members',async t=>{
 const{e,calls}=await mockFixture(t),project=e.createProject({name:'Real project',knowledge:'Original'});
 const a=e.createTask({title:'A',agentId:'aura'}),b=e.createTask({title:'B',agentId:'boss',projectId:project.id}),ids=[a.id,b.id];
 const invalid=e.createTask({title:'B dependent',agentId:'minion',projectId:project.id,dependsOn:b.id});
 assert.throws(()=>e.previewBatchStart([a.id,invalid.id]),/independent|dependency/i);
 assert.throws(()=>e.previewBatchStart([a.id,a.id]),/unique|duplicate/i);
 assert.throws(()=>e.previewBatchStart(Array(13).fill(a.id)),/1.12|1–12|limit/i);
 assert.throws(()=>e.previewBatchStart([]),/1.12|1–12|limit/i);
 const chat=e.createTask({title:'Chat',agentId:'minion',kind:'chat'});assert.throws(()=>e.previewBatchStart([chat.id]),/independent|mission/i);
 const w=e.createWorkflow({title:'Chain',clientId:'batch-test',confirmed:true,steps:[{title:'Chain 1',agentId:'aura',description:'Step'}]});assert.throws(()=>e.previewBatchStart(w.taskIds),/independent|workflow/i);
 let r=e.previewBatchStart(ids);e.updateTask(a.id,{description:'Changed brief'});assert.throws(()=>e.startBatch({taskIds:ids,reviewDigest:r.reviewDigest,confirmed:true}),/changed|review/i);
 r=e.previewBatchStart(ids);e.updateAgent('boss',{division:'Different division'});assert.throws(()=>e.startBatch({taskIds:ids,reviewDigest:r.reviewDigest,confirmed:true}),/changed|review/i);
 r=e.previewBatchStart(ids);e.updateProject(project.id,{knowledge:'New context'});assert.throws(()=>e.startBatch({taskIds:ids,reviewDigest:r.reviewDigest,confirmed:true}),/changed|review/i);
 r=e.previewBatchStart(ids);e.setDispatchHold({held:true});assert.throws(()=>e.startBatch({taskIds:ids,reviewDigest:r.reviewDigest,confirmed:true}),/hold/i);
 assert.ok(ids.every(id=>e.getTask(id).status==='backlog'));assert.equal(calls.length,0);
});
test('explicit blocked paid response stays incomplete, retains verified cost, and pauses dependent chain without retry',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'sc-v1-blocked-')),calls=[],model='openai/gpt-4o-mini',pricing={prompt:'0.000001',completion:'0.000001'};
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'fixture-key',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[{id:model,context_length:16384,pricing,architecture:{output_modalities:['text']}}]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:8192,supported_parameters:['max_tokens'],pricing}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');calls.push(JSON.parse(opts.body));
  return Response.json({id:'gen-v1-blocked-fixture',choices:[{message:{role:'assistant',content:'# Security Controls & Test Evidence Review\n\n## Assessment Status\n\n**BLOCKED — Insufficient Evidence to Complete Site-Specific Review**\nMissing site URL.'},finish_reason:'stop'}],usage:{cost:.012}});
 };
 const e=await createEngine({dataDir,env,fetchImpl});t.after(async()=>{await e.close();await rm(dataDir,{recursive:true,force:true})});
 const w=e.createWorkflow({title:'Client handoff',clientId:'blocked',confirmed:true,steps:[{title:'Review real build',agentId:'boss',description:'Verify supplied evidence'},{title:'Deliver handoff',agentId:'minion',description:'Only after approved review'}]});
 const r=e.previewWorkflowStart(w.id);e.startWorkflow(w.id,{confirmed:true,reviewDigest:r.reviewDigest});
 await wait(()=>e.getTask(w.taskIds[0]).status==='needs_review');
 const out=e.getTask(w.taskIds[0]);assert.equal(out.costMicros,12000);assert.equal(out.reservedMicros,0);assert.equal(out.billingUncertain,false);assert.equal(out.providerGenerationId,'gen-v1-blocked-fixture');assert.match(out.result,/BLOCKED.*INCOMPLETE/);assert.match(out.result,/Missing site URL/);assert.match(out.error,/blocked|incomplete/i);
 assert.equal(out.resultDisposition,'blocked');assert.equal(out.billingVerification.source,'completed-provider-response');assert.equal(e.getState().budget.uncertain,false);assert.equal(e.getState().budget.spentMicros,12000);await wait(()=>e.getTask(w.taskIds[1]).status==='backlog');assert.equal(calls.length,1);
 const recover=e.previewWorkflowStepRecovery(w.taskIds[0]);assert.equal(recover.previousCostMicros,12000);
});
test('explicit headings or status statements block; ordinary evidence discussion, quotations and fenced examples do not',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'sc-v1-markers-'));
 const outputs=['# CONTACT VERIFICATION BLOCKED\nMissing source.','Status: insufficient evidence to proceed.','## Status: BLOCKED\nAwait real input.','**Status:** Cannot proceed without verified buyer identity.','A completed review discusses insufficient evidence in another record.','The road is blocked, and our recommendations are complete.','Example:\n```\nStatus: BLOCKED\n```\nCompleted work.', '> Status: BLOCKED\nThis is a quotation from an earlier task.','Status: not blocked. Completed.','No customers qualified; search performed and verified.'];
 const e=await createEngine({dataDir,env:{STARCLIP_MODE:'mock'},mockRunner:async({task})=>({text:outputs[Number(task.title)],costMicros:0})});t.after(async()=>{await e.close();await rm(dataDir,{recursive:true,force:true})});
 for(let i=0;i<outputs.length;i++){const job=e.createTask({title:String(i),agentId:'boss',dispatch:true});await wait(()=>['needs_review','done','failed'].includes(e.getTask(job.id).status));assert.equal(e.getTask(job.id).status,i<4?'needs_review':'done',outputs[i]);}
});
test('public research refuses configured secrets and high-confidence credentials before any provider call',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'sc-v1-credentials-')),calls=[];
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'special-fixture-secret',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const e=await createEngine({dataDir,env,fetchImpl:async(url)=>{calls.push(url);throw Error('No provider call expected')}});
 t.after(async()=>{await e.close();await rm(dataDir,{recursive:true,force:true})});
 for(const [title,description] of [
  ['Configured secret in title special-fixture-secret','[PUBLIC WEB RESEARCH]\nResearch public source'],
  ['Pasted known token','[PUBLIC WEB RESEARCH]\nResearch with sk-or-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
  ['Pasted secret assignment','[PUBLIC WEB RESEARCH]\nResearch with password=MyS3cretValue123'],
  ['Pasted PEM key','[PUBLIC WEB RESEARCH]\n-----BEGIN RSA PRIVATE KEY-----'],
  ['Pasted bearer credential','[PUBLIC WEB RESEARCH]\nAuthorization: Bearer tokenValue12345']
 ]){
  const job=e.createTask({title,description,agentId:'boss',dispatch:true});await wait(()=>['failed','needs_review'].includes(e.getTask(job.id).status));
  const out=e.getTask(job.id);assert.match(out.error,/credential|secret/i);assert.equal(out.billingUncertain,false);assert.equal(out.costMicros,null);
 }
 assert.equal(calls.length,0);
});
