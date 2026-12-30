import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
import {runDirectText} from './direct-text-runner.mjs';
import {webTool} from './public-web.mjs';
const model='openai/gpt-4o-mini',pricing={prompt:'0.000001',completion:'0.000002'};
const prefix='[PUBLIC WEB RESEARCH]\n';
const wait=async f=>{for(let i=0;i<180;i++){if(f())return;await new Promise(r=>setTimeout(r,15))}throw Error('timeout')};
async function fixture(t,{searches=2,annotations=[{type:'url_citation',url_citation:{url:'https://example.org/business',title:'Business profile'}}],supportsTools=true}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'starclip-web-'));let requests=[],engine;
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'fixture',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[{id:model,context_length:16384,pricing,architecture:{output_modalities:['text']}}]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:8192,supported_parameters:supportsTools?['max_tokens','tools']:['max_tokens'],pricing}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');const payload=JSON.parse(opts.body);
  requests.push({payload,reserved:engine.getState().budget.reservedMicros});
  return Response.json({id:'gen-fixture-web-'+requests.length,choices:[{message:{role:'assistant',content:'Public research result',annotations},finish_reason:'stop'}],usage:{cost:0.012,server_tool_use_details:{web_search_requests:searches}}});
 };
 engine=await createEngine({dataDir,env,fetchImpl});
 t.after(async()=>{await engine.close();await rm(dataDir,{recursive:true,force:true})});
 return {engine,requests,dataDir};
}
test('explicit public research task uses bounded genuine provider web search and source evidence; excludes private agent memory',async t=>{
 const{engine,requests,dataDir}=await fixture(t);engine.updateAgent('boss',{memory:'private confidential owner memo',systemPrompt:'Private owner notes'});
 const j=engine.createTask({title:'Find Welsh businesses',description:prefix+'Find active Welsh cafes using only publicly published data.',agentId:'boss',dispatch:true});
 await wait(()=>['done','needs_review','failed'].includes(engine.getTask(j.id).status));
 assert.equal(engine.getTask(j.id).status,'done',JSON.stringify(engine.getTask(j.id)));
 const {payload,reserved}=requests[0];assert.equal(requests.length,1);assert.equal(payload.max_tool_calls,2);assert.deepEqual(payload.tools,[{type:'openrouter:web_search',parameters:{engine:'exa',mode:'instant',max_uses:2,max_results:4,max_total_results:8,search_context_size:'low'}}]);
 assert.ok(!JSON.stringify(payload).includes('private confidential'));assert.ok(!JSON.stringify(payload).includes('Private owner notes'));
 assert.ok(reserved>=Math.ceil((3*(16384*0.000001+3072*0.000002)+0.014)*1_000_000*1.1));
 const out=engine.getTask(j.id);assert.equal(out.webEvidence.searches,2);assert.equal(out.webEvidence.sources[0].url,'https://example.org/business');assert.equal(out.costMicros,12000);
 const receipt=JSON.parse(await readFile(join(dataDir,'workspaces',j.id,'provider-receipt.json'),'utf8'));assert.equal(receipt.webSearchRequests,2);assert.equal(receipt.webSourceCount,1);
});
test('ordinary task remains text-only and does not pay for web tools',async t=>{const{engine,requests}=await fixture(t);const j=engine.createTask({title:'Text brief',description:'Ordinary brief',agentId:'boss',dispatch:true});await wait(()=>engine.getTask(j.id).status==='done');assert.equal(requests[0].payload.tools,undefined);assert.equal(engine.getTask(j.id).webEvidence,undefined)});
test('missing real search evidence requires review, cost settles, no retry',async t=>{const{engine,requests}=await fixture(t,{searches:0,annotations:[]});const j=engine.createTask({title:'Find businesses',description:prefix+'Public only',agentId:'boss',dispatch:true});await wait(()=>['done','needs_review','failed'].includes(engine.getTask(j.id).status));const out=engine.getTask(j.id);assert.equal(out.status,'needs_review');assert.equal(out.billingUncertain,false);assert.equal(out.costMicros,12000);assert.match(out.error,/search evidence/i);assert.equal(requests.length,1)});
test('research endpoint must explicitly support tools, no charge on rejection',async t=>{const{engine,requests}=await fixture(t,{supportsTools:false});const j=engine.createTask({title:'Find businesses',description:prefix+'Public only',agentId:'boss',dispatch:true});await wait(()=>['done','needs_review','failed'].includes(engine.getTask(j.id).status));assert.equal(engine.getTask(j.id).status,'failed');assert.match(engine.getTask(j.id).error,/web search|tools/i);assert.equal(requests.length,0)});
test('public research cannot send a private dependency to the search engine',async t=>{const{engine,requests}=await fixture(t);const old=engine.createTask({title:'Private contract',description:'private sensitive note',agentId:'boss',dispatch:true});await wait(()=>engine.getTask(old.id).status==='done');const j=engine.createTask({title:'Web',description:prefix+'Research public businesses',agentId:'minion',dependsOn:old.id,dispatch:true});await wait(()=>['done','needs_review','failed'].includes(engine.getTask(j.id).status));assert.equal(engine.getTask(j.id).status,'failed');assert.equal(requests.length,1)});

test('extra or arbitrary tool is rejected by direct admission before any provider call',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'starclip-web-deny-'));t.after(()=>rm(dir,{recursive:true,force:true}));let calls=0;
 const base={model,messages:[{role:'system',content:'Public'},{role:'user',content:'Public brief'}],stream:false,max_tokens:3072,plugins:[{id:'web',enabled:false}],provider:{only:['openai'],allow_fallbacks:false,require_parameters:true,data_collection:'deny'},max_tool_calls:2};
 for(const tools of [[webTool(),{type:'openrouter:shell'}],[{...webTool(),parameters:{...webTool().parameters,max_uses:99}}]]){
  await assert.rejects(runDirectText({payload:{...base,tools},apiKey:'fixture',workspaceDir:join(dir,'task'),signal:new AbortController().signal,admit:()=>{},fetchImpl:async()=>{calls++;throw Error('must not submit')}}),e=>e.runtimeNoSubmission===true);
 }assert.equal(calls,0);
});
test('provider-reported search usage without citations is review, with actual search count preserved',async t=>{
 const{engine,dataDir,requests}=await fixture(t,{searches:2,annotations:[]});const j=engine.createTask({title:'Public',description:prefix+'Public only',agentId:'boss',dispatch:true});await wait(()=>engine.getTask(j.id).status==='needs_review');
 assert.equal(engine.getTask(j.id).costMicros,12000);assert.equal(requests.length,1);const receipt=JSON.parse(await readFile(join(dataDir,'workspaces',j.id,'provider-receipt.json'),'utf8'));assert.equal(receipt.webSearchRequests,2);assert.equal(receipt.webSourceCount,0);
});
test('provider diagnostics checks metadata only and reports tool support',async t=>{
 const {engine,requests}=await fixture(t);const p=await engine.inspectProvider('boss');assert.equal(p.ready,true);assert.equal(p.publicWebReady,true);assert.equal(p.noInference,true);assert.equal(requests.length,0);assert.equal(engine.getState().budget.spentMicros,0);
});
