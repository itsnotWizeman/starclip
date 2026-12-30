import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {createEngine} from './engine.mjs';
const runtime=process.env.STARCLIP_TEST_RUNTIME_ROOT;
const wait=async f=>{for(let i=0;i<250;i++){if(f())return;await new Promise(r=>setTimeout(r,40))}throw Error('wait timed out')};
test('owner holds, confirms and persists paid slots; direct harness cannot raise concurrency',async()=>{
 for(const backend of ['direct','starnet']){
  const dataDir=await mkdtemp(join(tmpdir(),'starclip-slots-'));let e;
  const env={STARCLIP_MODE:'disabled',STARCLIP_RUNTIME_BACKEND:backend};
  try{e=await createEngine({dataDir,env});assert.equal(e.getState().instance.paidConcurrency,backend==='starnet'?3:1);assert.throws(()=>e.setPaidConcurrency({limit:2,confirmed:true}));e.setDispatchHold({held:true});
   if(backend==='direct')assert.throws(()=>e.setPaidConcurrency({limit:2,confirmed:true}));
   else{for(const invalid of [0,5,1.5,'2'])assert.throws(()=>e.setPaidConcurrency({limit:invalid,confirmed:true}));assert.throws(()=>e.setPaidConcurrency({limit:2}));e.setPaidConcurrency({limit:2,confirmed:true});assert.equal(e.getState().instance.dispatchHeld,true);await e.close();e=await createEngine({dataDir,env});assert.equal(e.getState().instance.paidConcurrency,2);assert.equal(e.getState().instance.dispatchHeld,true)}
  }finally{await e?.close();await rm(dataDir,{recursive:true,force:true})}
 }
});
test('two actual StarNet run slots reserve independently; third waits and uncertain charge freezes new work',{skip:!runtime},async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'starclip-slots-runtime-'));let e;
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',STARCLIP_STARNET_ROOT:resolve(runtime),OPENROUTER_API_KEY:'fixture-not-real',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1',STARCLIP_NO_BYOK_CONFIRMED:'1'};
 const calls=[],pending=[];const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_reset:null,limit_remaining:10,include_byok_in_limit:false,byok_usage:0,is_management_key:false}});
  const models=['openai/gpt-4o-mini','openai/gpt-4.1-mini','openai/gpt-4.1-nano'];
  const metadata=id=>({id,context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}});
  if(url.endsWith('/models'))return Response.json({data:models.map(metadata)});
  if(url.endsWith('/endpoints')){const model=models.find(m=>url.endsWith(m+'/endpoints'));return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:4096,supported_parameters:['max_tokens'],pricing:metadata(model).pricing}]}})}
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');const body=JSON.parse(opts.body);calls.push(body);
  return new Promise(r=>pending.push((cost)=>r(new Response('data: '+JSON.stringify({choices:[{delta:{content:'fixture answer'}}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14,cost}})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}}))));
 };
 try{
  e=await createEngine({dataDir,env,fetchImpl});e.setDispatchHold({held:true});e.setPaidConcurrency({limit:2,confirmed:true});e.setDispatchHold({held:false});
  const a=e.createTask({title:'first slot',agentId:'boss',dispatch:true}),b=e.createTask({title:'second slot',agentId:'minion',dispatch:true}),c=e.createTask({title:'third slot',agentId:'expert',dispatch:true});
  await wait(()=>pending.length===2);assert.equal(calls.length,2);assert.equal(e.getTask(c.id).status,'queued');assert.ok(e.getState().budget.reservedMicros>0);assert.equal(e.getState().instance.activePaid,2);
  pending[0](0.001);await wait(()=>pending.length===3);assert.equal(calls.length,3);assert.equal(e.getState().instance.activePaid,2);
  pending[1](0.001);pending[2](0.001);await wait(()=>[a,b,c].every(t=>e.getTask(t.id).status==='done'));
  assert.equal(e.getState().budget.spentMicros,3000);assert.equal(e.getState().budget.reservedMicros,0);assert.equal(e.getState().instance.activePaid,0);
  const d=e.createTask({title:'charge breach',agentId:'boss',dispatch:true}),f=e.createTask({title:'already submitted',agentId:'minion',dispatch:true}),g=e.createTask({title:'must not submit',agentId:'expert',dispatch:true});
  await wait(()=>pending.length===5);
  const breachIndex=calls.findIndex(p=>p.messages[1].content.startsWith('charge breach'));assert.ok(breachIndex>=3);pending[breachIndex](1);await wait(()=>e.getTask(d.id).status==='needs_review'&&e.getTask(g.id).status==='backlog');
  assert.equal(calls.length,5);assert.equal(e.getState().budget.uncertain,true);pending[breachIndex===3?4:3](0.001);
  await wait(()=>e.getTask(f.id).status==='done');assert.equal(calls.length,5);assert.equal(e.getState().instance.activePaid,0);

 }finally{for(const r of pending)try{r(0.001)}catch{}await e?.close();await rm(dataDir,{recursive:true,force:true})}
});

test('owner hold after reservation but before actual StarNet POST prevents billed submission',{skip:!runtime},async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'starclip-hold-regression-'));let e,calls=0;
 const model='openai/gpt-4o-mini',meta={id:model,context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}};
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',STARCLIP_STARNET_ROOT:resolve(runtime),OPENROUTER_API_KEY:'fixture-not-real',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url)=>{if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false,limit_remaining:10}});if(url.endsWith('/models'))return Response.json({data:[meta]});if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:4096,supported_parameters:['max_tokens'],pricing:meta.pricing}]}});calls++;throw Error('Must not submit')};
 try{e=await createEngine({dataDir,env,fetchImpl});const t=e.createTask({title:'hold-after-reserve',agentId:'boss',dispatch:true});await wait(()=>e.getTask(t.id).reservedMicros>0);assert.equal(calls,0);e.setDispatchHold({held:true});await wait(()=>e.getTask(t.id).status==='backlog');assert.equal(calls,0);assert.equal(e.getTask(t.id).reservedMicros,0);assert.equal(e.getState().budget.uncertain,false)}finally{await e?.close();await rm(dataDir,{recursive:true,force:true})}
});
