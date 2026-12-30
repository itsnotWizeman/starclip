import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalizeWorkflowGraph,graphDependencies} from './workflow-graph.mjs';
import {createEngine} from './engine.mjs';
const wait=async f=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
const step=(key,agentId='boss',dependsOn=[],extra={})=>({key,title:'Graph '+key,description:'Owner reviewed private fixture only',agentId,dependsOn,...extra});
const create=(e,steps,clientId='g')=>e.createWorkflow({title:'Graph fixture',clientId,graph:true,confirmed:true,steps});
const ids=w=>Object.fromEntries(w.graphSteps.map(x=>[x.key,x.taskId]));
const approve=(e,w)=>e.startWorkflow(w.id,{confirmed:true,reviewDigest:e.previewWorkflowStart(w.id).reviewDigest});
async function fixture(t,runner){
 const dir=await mkdtemp(join(tmpdir(),'sc-graph-'));let e=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'},mockRunner:runner});
 t.after(async()=>{await e.close();await rm(dir,{recursive:true,force:true})});
 return {get e(){return e},async restart(){await e.close();e=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'},mockRunner:runner})}};
}
test('graph validates exact topology, rejects cycles, missing dependencies, duplicate keys, ambiguous branches and 13 nodes',()=>{
 const a=step('a'),b=step('b','minion',['a']);
 assert.deepEqual(normalizeWorkflowGraph([b,a]).map(s=>s.key),['b','a']);
 for(const bad of [[step('a','boss',['b']),step('b','minion',['a'])],[step('a','boss',['missing'])],[a,a],[step('a','boss',['a'])],[a,step('b','boss',['a','a'])],[a,step('b','boss',['a'],{when:{step:'q',status:'done'}})],[a,step('b','boss',['a'],{when:{step:'a',status:'needs_review'}})],[a,step('b','boss',['a'],{join:'selected'})],[a,step('b','minion',['a'],{eval:'true'})],Array.from({length:13},(_,i)=>step('n'+i))])assert.throws(()=>normalizeWorkflowGraph(bad));
});
test('graph draft preserves input key order and does not run; fan-out/fan-in waits for both workers',async t=>{
 const gates=new Map(),calls=[];
 const {e}=await fixture(t,({task,dependency})=>new Promise(resolve=>{calls.push({key:task.stepKey,dependency});gates.set(task.stepKey,()=>resolve({text:'evidence '+task.stepKey,costMicros:0}))}));
 t.after(()=>{for(const gate of gates.values())gate()});
 const w=create(e,[step('join','expert',['left','right']),step('left','boss'),step('right','minion')]),id=ids(w);
 assert.deepEqual(w.taskIds,[id.join,id.left,id.right]);assert.equal(calls.length,0);assert.equal(e.getState().instance.workflowGraphs,true);
 assert.deepEqual(e.getTask(id.join).dependsOnIds,[id.left,id.right]);assert.equal(e.getTask(id.join).dependsOn,null);
 const r=e.previewWorkflowStart(w.id);assert.equal(r.graph,true);assert.deepEqual(r.graphSteps,w.graphSteps);assert.equal(r.remainingSteps,3);
 e.startWorkflow(w.id,{confirmed:true,reviewDigest:r.reviewDigest});
 await wait(()=>calls.length===2);assert.deepEqual(new Set(calls.map(c=>c.key)),new Set(['left','right']));assert.equal(e.getTask(id.join).status,'queued');
 gates.get('left')();await wait(()=>e.getTask(id.left).status==='done');assert.equal(calls.length,2);
 gates.get('right')();await wait(()=>calls.length===3);assert.equal(calls[2].key,'join');assert.equal(calls[2].dependency.status,'done');assert.deepEqual(JSON.parse(calls[2].dependency.result).map(c=>[c.key,c.result]),[['left','evidence left'],['right','evidence right']]);
 gates.get('join')();await wait(()=>e.getTask(id.join).status==='done');assert.equal(e.getState().budget.spentMicros,0);
});
for(const failed of [false,true])test('exact '+(failed?'failure':'success')+' branch selected, other branch skipped, selected join runs only once',async t=>{
 const calls=[];const {e}=await fixture(t,async({task,dependency})=>{calls.push({key:task.stepKey,dependency});if(task.stepKey==='root'&&failed)throw Error('fixture failure');return{text:'evidence '+task.stepKey,costMicros:0}});
 const w=create(e,[step('root','boss'),step('success','minion',['root'],{when:{step:'root',status:'done'}}),step('failure','expert',['root'],{when:{step:'root',status:'failed'}}),step('join','balanced',['success','failure'],{join:'selected'})]),id=ids(w);
 const skipped=failed?'success':'failure',selected=failed?'failure':'success';
 approve(e,w);await wait(()=>e.getTask(id.join).status==='done');
 assert.deepEqual(calls.map(c=>c.key),['root',selected,'join']);assert.equal(e.getTask(id[skipped]).status,'cancelled');assert.equal(e.getTask(id[skipped]).branchSkipped,true);assert.equal(e.getTask(id[skipped]).costMicros,0);
 assert.equal(e.getTask(id[skipped]).cancelRequestedAt,undefined);assert.equal(calls[2].dependency.sources.find(x=>x.key===skipped).status,'branch_skipped');
 assert.equal(e.getTask(id.root).status,failed?'failed':'done');assert.equal(e.getState().budget.spentMicros,0);
});
test('unapproved conditional drafts never automatically skip or start; all join cannot treat skipped dependency as done',async t=>{
 const calls=[];const {e}=await fixture(t,async({task})=>{calls.push(task.stepKey);return{text:'evidence',costMicros:0}});
 const w=create(e,[step('root','boss'),step('failure','minion',['root'],{when:{step:'root',status:'failed'}}),step('join','expert',['failure'])]),id=ids(w);
 e.startTask(id.root);await wait(()=>e.getTask(id.root).status==='done');
 assert.equal(e.getTask(id.failure).status,'backlog');assert.equal(e.getTask(id.join).status,'backlog');assert.deepEqual(calls,['root']);
 approve(e,w);await wait(()=>e.getTask(id.join).branchSkipped===true);
 assert.equal(e.getTask(id.failure).branchSkipped,true);assert.deepEqual(calls,['root']);
});
test('user cancellation walks true DAG descendants only; no collateral cancellation or provider replay',async t=>{
 const calls=[],gates=new Map();const {e}=await fixture(t,({task})=>new Promise(resolve=>{calls.push(task.stepKey);gates.set(task.stepKey,()=>resolve({text:'evidence',costMicros:0}))}));
 t.after(()=>{for(const gate of gates.values())gate()});
 const w=create(e,[step('a','boss'),step('b','minion'),step('join','expert',['a','b']),step('after','balanced',['join'])]),id=ids(w);
 approve(e,w);await wait(()=>calls.length===2);
 const review=e.reviewCancellation(id.a);assert.deepEqual(new Set(review.tasks.map(x=>x.id)),new Set([id.a,id.join,id.after]));
 e.cancelTask(id.a,{reviewDigest:review.reviewDigest});assert.equal(e.getTask(id.join).status,'cancelled');assert.equal(e.getTask(id.after).status,'cancelled');assert.equal(e.getTask(id.b).status,'running');
 gates.get('a')();gates.get('b')();await wait(()=>e.getTask(id.a).status==='cancelled'&&e.getTask(id.b).status==='done');
 assert.deepEqual(new Set(calls),new Set(['a','b']));assert.equal(e.getTask(id.join).branchSkipped,undefined);
});
test('graph topology cannot change, edited brief invalidates digest, dispatch hold and restart never launch drafts',async t=>{
 const calls=[],gates=new Map();const f=await fixture(t,({task})=>new Promise(resolve=>{calls.push(task.stepKey);gates.set(task.stepKey,()=>resolve({text:'evidence',costMicros:0}))}));
 t.after(()=>{for(const gate of gates.values())gate()});
 let e=f.e;const w=create(e,[step('root'),step('next','minion',['root'])]),id=ids(w);
 assert.throws(()=>e.updateTask(id.next,{dependsOnIds:[]}),/immutable/);
 let r=e.previewWorkflowStart(w.id);e.updateTask(id.next,{description:'changed brief'});assert.throws(()=>e.startWorkflow(w.id,{confirmed:true,reviewDigest:r.reviewDigest}),/changed|review/);
 approve(e,w);await wait(()=>calls.length===1);e.setDispatchHold({held:true});assert.equal(e.getTask(id.next).status,'backlog');gates.get('root')();await wait(()=>e.getTask(id.root).status==='done');
 e.setDispatchHold({held:false});assert.equal(calls.length,1);await f.restart();e=f.e;assert.equal(e.getTask(id.next).status,'backlog');assert.equal(calls.length,1);approve(e,w);await wait(()=>calls.length===2);gates.get('next')();await wait(()=>e.getTask(id.next).status==='done');
});
test('unsettled or review-required condition cannot select failure branch, even with failed-looking text',async t=>{
 const calls=[];const {e}=await fixture(t,async({task})=>{calls.push(task.stepKey);return{text:'BLOCKED: Missing evidence',costMicros:0}});
 const w=create(e,[step('root'),step('failure','minion',['root'],{when:{step:'root',status:'failed'}})]),id=ids(w);
 approve(e,w);await wait(()=>e.getTask(id.root).status==='needs_review'&&e.getTask(id.failure).status==='backlog');
 assert.deepEqual(calls,['root']);assert.equal(e.getTask(id.failure).branchSkipped,undefined);
 assert.throws(()=>e.previewWorkflowStart(w.id),/unresolved/);
});
test('graph dependency summaries stay valid bounded JSON and uncertain charge is never selected',()=>{
 const parents=new Map([['a',{id:'a',title:'a',status:'failed',unknownCharge:true}],['b',{id:'b',title:'b',status:'done',result:'"'.repeat(30000)}]]);
 const task={dependsOnIds:['a','b'],when:{stepId:'a',status:'failed'},join:'all'};
 assert.notEqual(graphDependencies(task,id=>parents.get(id)).status,'done');
 parents.get('a').unknownCharge=false;const d=graphDependencies(task,id=>parents.get(id));assert.equal(d.status,'done');assert.ok(d.result.length<=6000);assert.equal(JSON.parse(d.result).length,2);
});
test('four actual direct paid-fixture slots, fifth independent task waits, join follows full results; exact costs and receipts',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'sc-dag-paid-')),model='openai/gpt-4o-mini',pricing={prompt:'0.000001',completion:'0.000001'},calls=[],gates=[];
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:'fixture-key-only',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[{id:model,context_length:16384,pricing,architecture:{output_modalities:['text']}}]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:8192,supported_parameters:['max_tokens'],pricing}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');const body=JSON.parse(opts.body);const title=body.messages[1].content.split('\n')[0];calls.push(title);const id='gen-graph-fixture-'+calls.length;
  return new Promise(resolve=>gates.push(()=>resolve(Response.json({id,choices:[{message:{role:'assistant',content:'evidence '+title},finish_reason:'stop'}],usage:{cost:.001}}))));
 };
 const e=await createEngine({dataDir,env,fetchImpl});t.after(async()=>{gates.forEach(g=>g());await e.close();await rm(dataDir,{recursive:true,force:true})});
 e.setDispatchHold({held:true});e.setPaidConcurrency({limit:4,confirmed:true});e.setDispatchHold({held:false});
 const workers=Array.from({length:6},(_,i)=>e.createAgent({name:'Graph fixture '+i,role:'Fixture',model,harness:'openrouter'}).id);
 const keys=['a','b','c','d','e'];const w=create(e,[...keys.map((k,i)=>step(k,workers[i])),step('join',workers[5],keys)]),id=ids(w);
 approve(e,w);await wait(()=>gates.length===4);assert.equal(e.getState().instance.activePaid,4);assert.equal(e.getTask(id.join).status,'queued');assert.equal(keys.filter(k=>e.getTask(id[k]).status==='queued').length,1);assert.ok(e.getState().budget.reservedMicros>0);
 gates[0]();await wait(()=>gates.length===5);assert.equal(e.getState().instance.activePaid,4);gates.slice(1,5).forEach(g=>g());await wait(()=>gates.length===6);assert.equal(calls[5],'Graph join');
 gates[5]();await wait(()=>e.getTask(id.join).status==='done'&&!e.getTask(id.join).workerActive);
 assert.equal(e.getState().budget.spentMicros,6000);assert.equal(e.getState().budget.reservedMicros,0);assert.equal(e.getState().budget.uncertain,false);
 for(const taskId of w.taskIds){const task=e.getTask(taskId),receipt=JSON.parse(await readFile(join(dataDir,'workspaces',taskId,'provider-receipt.json'),'utf8'));assert.equal(receipt.generationId,task.providerGenerationId);assert.equal(receipt.reportedUsd,.001);assert.equal(receipt.success,true)}
});
