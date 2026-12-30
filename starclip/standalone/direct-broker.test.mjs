import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
import {runDirectText} from './direct-text-runner.mjs';
const model='openai/gpt-4o-mini',meta={id:model,context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}};
const wait=async f=>{for(let i=0;i<160;i++){if(f())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
async function fixture(t,{model:chosen=model,maxOutput=3072,endpointLimit=8192}={}){
 const provider=chosen.startsWith("anthropic/")?"anthropic":"openai";const selectedMeta={...meta,id:chosen};
 const dir=await mkdtemp(join(tmpdir(),'starclip-direct-'));const pending=[],calls=[],providers=[];
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'fixture-provider-key',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[selectedMeta]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:chosen,endpoints:[{tag:provider,context_length:16384,max_completion_tokens:endpointLimit,supported_parameters:['max_tokens','reasoning'],pricing:meta.pricing}]}});
  if(url.includes('/generation?')){providers.push(url);return new Response('{}',{status:404})}
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(opts.method,'POST');const body=JSON.parse(opts.body);assert.equal(body.stream,false);assert.equal(body.model,chosen);assert.deepEqual(body.plugins,[{id:'web',enabled:false}]);assert.equal(body.provider.allow_fallbacks,false);assert.equal(body.provider.only[0],provider);assert.equal(body.max_tokens,maxOutput);assert.equal(body.tools,undefined);
  const id='gen-direct-fixture-'+(calls.length+1);calls.push(body.messages[1].content.split('\n')[0]);
  return new Promise(r=>pending.push(({cost=.001,text='verified provider output',finish='stop',missingCost=false}={})=>r(Response.json({id,choices:[{message:{content:text,role:'assistant'},finish_reason:finish}],...(missingCost?{}:{usage:{cost}})},{headers:{'X-Generation-Id':id}}))));
 };
 const e=await createEngine({dataDir:dir,env,fetchImpl});
 t.after(async()=>{pending.forEach(resolve=>resolve());await e.close();await rm(dir,{recursive:true,force:true})});
 return {e,dir,pending,calls,providers};
}
test('StarNet fleet uses direct text provider concurrently without a sidecar installation',async t=>{
 const{e,dir,pending,calls}=await fixture(t);assert.equal(e.getState().instance.runtimeBackend,'starnet-direct');assert.equal(e.getState().instance.paidConcurrency,3);
 const jobs=['A','B','C','D'].map((title,i)=>e.createTask({title,agentId:e.createAgent({name:'direct '+title,role:'Fixture',model,harness:'openrouter'}).id,dispatch:true}));
 await wait(()=>pending.length===3);assert.equal(e.getState().instance.activePaid,3);assert.equal(jobs.filter(j=>e.getTask(j.id).status==='queued').length,1);assert.equal(new Set(calls).size,3);
 pending[0]();await wait(()=>pending.length===4);pending.slice(1).forEach(r=>r());await wait(()=>jobs.every(j=>e.getTask(j.id).status==='done'));
 assert.equal(e.getState().budget.spentMicros,4000);assert.equal(e.getState().budget.reservedMicros,0);
 for(const j of jobs){const result=e.getTask(j.id);assert.equal(result.result,'verified provider output');assert.equal(result.executionKind,'openrouter-direct');const receipt=JSON.parse(await readFile(join(dir,'workspaces',j.id,'provider-receipt.json'),'utf8'));assert.equal(receipt.generationId,result.providerGenerationId);assert.equal(receipt.reportedUsd,.001);assert.equal(receipt.success,true);}
});
test('truncated or missing-usage provider result is not silently accepted; receipt preserves exact generation; known charge does not freeze other missions',async t=>{
 const{e,dir,pending,calls}=await fixture(t);const a=e.createTask({title:'Truncated',agentId:'boss',dispatch:true});await wait(()=>pending.length===1);pending[0]({finish:'length'});await wait(()=>e.getTask(a.id).status==='needs_review');assert.equal(e.getTask(a.id).costMicros,1000);assert.equal(e.getTask(a.id).billingUncertain,false);assert.match(e.getTask(a.id).error,/output limit/i);
 const b=e.createTask({title:'No usage',agentId:'minion',dispatch:true});await wait(()=>pending.length===2);pending[1]({missingCost:true});await wait(()=>e.getTask(b.id).billingUncertain);const admission=JSON.parse(await readFile(join(dir,'workspaces',b.id,'provider-admission.json'),'utf8'));assert.equal(admission.generationId,'gen-direct-fixture-2');assert.equal(e.getState().budget.uncertain,true);assert.equal(calls.length,2);
});

test('explicit reapproval may archive a durable no-submission proof; prior submitted receipt blocks retries',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'sc-direct-held-'));t.after(()=>rm(dir,{recursive:true,force:true}));const workspaceDir=join(dir,'task');let calls=0;
 const payload={model,messages:[{role:'system',content:'Text only'},{role:'user',content:'Fixture'}],stream:false,max_tokens:2048,plugins:[{id:'web',enabled:false}],provider:{only:['openai'],allow_fallbacks:false,require_parameters:true,data_collection:'deny'}};
 const fetchImpl=async()=>{calls++;return Response.json({id:'gen-fixture-held',choices:[{message:{role:'assistant',content:'answer'},finish_reason:'stop'}],usage:{cost:.001}})};
 const base={payload,apiKey:'fixture',workspaceDir,signal:new AbortController().signal,fetchImpl};
 await assert.rejects(runDirectText({...base,admit:()=>{throw Error('hold')}}),e=>e.runtimeNoSubmission===true);assert.equal(calls,0);
 const good=await runDirectText({...base,admit:()=>{}});assert.equal(good.text,'answer');assert.equal(calls,1);
 await assert.rejects(runDirectText({...base,admit:()=>{}}),e=>!e.runtimeNoSubmission&&/receipt/.test(e.message));assert.equal(calls,1);
});

test('missing finish reason is a known-charge review; existing submitted receipt retains uncertainty without inference',async t=>{
 const{e,dir,pending,calls}=await fixture(t);const a=e.createTask({title:'Missing stop reason',agentId:'boss',dispatch:true});await wait(()=>pending.length===1);pending[0]({finish:null});await wait(()=>e.getTask(a.id).status==='needs_review');assert.equal(e.getTask(a.id).costMicros,1000);assert.equal(e.getTask(a.id).billingUncertain,false);assert.equal(e.getTask(a.id).result,null);
 const b=e.createTask({title:'Restored draft with prior receipt',agentId:'minion'});const fs=await import('node:fs/promises');const root=join(dir,'workspaces',b.id);await fs.mkdir(root,{recursive:true});await fs.writeFile(join(root,'provider-receipt.json'),JSON.stringify({backend:'openrouter-direct',submitted:true,success:false,generationId:'gen-old-run',requestHash:'a'.repeat(64)}));e.startTask(b.id);await wait(()=>e.getTask(b.id).billingUncertain);assert.equal(calls.length,1);assert.equal(e.getTask(b.id).costMicros,null);assert.ok(e.getTask(b.id).reservedMicros>0);
});

test('Advanced Sonnet receives a bounded 6144-token direct request and reserves its full verified cost',async t=>{
 const sonnet='anthropic/claude-sonnet-4.6';
 const{e,pending,calls}=await fixture(t,{model:sonnet,maxOutput:6144});
 const agent=e.createAgent({name:'Advanced QA',role:'Security review',model:sonnet,harness:'openrouter'});
 const mission=e.createTask({title:'Security review',description:'Review supplied evidence, report concise findings.',agentId:agent.id,dispatch:true});
 await wait(()=>pending.length===1);assert.equal(e.getState().budget.reservedMicros,Math.ceil((16384+6144)*1.1));
 pending[0]({text:'Completed evidence review',finish:'stop'});await wait(()=>e.getTask(mission.id).status==='done');
 assert.equal(calls.length,1);assert.equal(e.getState().budget.spentMicros,1000);assert.equal(e.getState().budget.reservedMicros,0);
});
test('Advanced output allowance must be supported by the live selected endpoint before submission',async t=>{
 const sonnet='anthropic/claude-sonnet-4.6';
 const{e,calls}=await fixture(t,{model:sonnet,maxOutput:6144,endpointLimit:2048});
 const agent=e.createAgent({name:'Advanced QA',role:'Security review',model:sonnet,harness:'openrouter'});
 const mission=e.createTask({title:'Security review',agentId:agent.id,dispatch:true});
 await wait(()=>e.getTask(mission.id).status==='failed');assert.match(e.getTask(mission.id).error,/output limit/i);
 assert.equal(calls.length,0);assert.equal(e.getState().budget.spentMicros,0);assert.equal(e.getState().budget.reservedMicros,0);
});

test('Balanced model requests 4096 tokens and a shorter economy response retains 3072',async t=>{
 const chosen='openai/gpt-4.1-mini';
 const{e,pending,calls}=await fixture(t,{model:chosen,maxOutput:4096});
 const agent=e.createAgent({name:'Balanced Draft',role:'Draft',model:chosen,harness:'openrouter'});
 const mission=e.createTask({title:'Draft',agentId:agent.id,dispatch:true});
 await wait(()=>pending.length===1);pending[0]();await wait(()=>e.getTask(mission.id).status==='done');
 assert.equal(calls.length,1);
});
