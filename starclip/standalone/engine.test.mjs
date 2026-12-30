import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from './engine.mjs';
const mkDir=()=>mkdtempSync(join(tmpdir(),'starclip-'));
const mockEnv={STARCLIP_MODE:'mock'};
const liveEnv={STARCLIP_MODE:'openrouter',OPENROUTER_API_KEY:'fixture-not-real',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
const wait=async(check)=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
const body=(val, status=200)=>new Response(JSON.stringify(val),{status});
function fixture({cost=.01,price=.000001,completion,metadata,endpointPricing,endpointMeta,key={limit:10,limit_reset:null,limit_remaining:10,include_byok_in_limit:true,is_management_key:false}}={}) {
 const calls=[];
 const fetchImpl=async(url,opts)=>{
  calls.push(url);
  if(url.endsWith('/key')) return body({data:key});
  if(url.endsWith('/models')) return body({data:[{id:'openai/gpt-4o-mini',context_length:16384,pricing:{prompt:String(price),completion:String(price)},architecture:{output_modalities:['text']},...metadata}]});
  if(url.endsWith('/endpoints'))return body({data:{id:'openai/gpt-4o-mini',endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:4096,supported_parameters:['max_tokens'],pricing:{prompt:String(price),completion:String(price),...endpointPricing},...endpointMeta}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  const req=JSON.parse(opts.body); assert.equal(req.stream,false);assert.equal(req.max_tokens,3072); assert.equal(req.provider.allow_fallbacks,false); assert.equal(req.model,'openai/gpt-4o-mini');assert.deepEqual(req.provider.only,['openai']);assert.deepEqual(req.plugins,[{id:'web',enabled:false}]);
  if(completion) return completion(opts);
  return body({choices:[{message:{role:"assistant",content:'fixture answer'},finish_reason:"stop"}],usage:{cost}});
 };
 return {calls,fetchImpl};
}
async function withEngine(t,env={},opts={}) {
 const dataDir=mkDir();let engine;
 t.after(async()=>{await engine?.close();rmSync(dataDir,{recursive:true,force:true})});
 engine=await createEngine({dataDir,env, ...opts});return {engine,dataDir};
}
test('default disabled, private durable data, no dispatch',async(t)=>{
 const {engine,dataDir}=await withEngine(t,{}, {fetchImpl:()=>assert.fail('network forbidden')});
 assert.equal(engine.getState().instance.mode,'disabled');
 const task=engine.createTask({title:'Draft',agentId:'boss',description:'Example'});
 assert.equal(task.status,'backlog');
 assert.throws(()=>engine.startTask(task.id),e=>e.statusCode===409);
 assert.equal(statSync(dataDir).mode&0o777,0o700);
});
test('persistent idempotency by client ID and active title',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let engine=await createEngine({dataDir,env:{}});
 const a=engine.createTask({title:'Draft Site',agentId:'boss',clientId:'req1'});
 assert.equal(engine.createTask({title:'  draft   site ',agentId:'boss',clientId:'req2'}).id,a.id);
 await engine.close();engine=await createEngine({dataDir,env:{}});
 assert.equal(engine.createTask({title:'new title',agentId:'boss',clientId:'req1'}).id,a.id);
 assert.equal(engine.getState().tasks.length,1);await engine.close();
});
test('mock provider is explicit and dispatches only two globally and one per agent',async(t)=>{
 const gates=[];const {engine}=await withEngine(t,mockEnv,{mockRunner:async()=>new Promise(r=>gates.push(r))});
 const a=engine.createTask({title:'one',agentId:'boss',dispatch:true});
 const b=engine.createTask({title:'two',agentId:'boss',dispatch:true});
 const c=engine.createTask({title:'three',agentId:'expert',dispatch:true});
 const d=engine.createTask({title:'four',agentId:'minion',dispatch:true});
 await wait(()=>gates.length===2);
 assert.equal(engine.getTask(a.id).status,'running');
 assert.equal(engine.getTask(b.id).status,'queued');assert.equal(engine.getTask(c.id).status,'running');assert.equal(engine.getTask(d.id).status,'queued');
 gates[0]({text:'ok',costMicros:0});await wait(()=>gates.length===3);assert.equal(engine.getTask(a.id).status,'done');assert.equal(engine.getTask(b.id).status,'running');
 engine.cancelTask(d.id);assert.equal(engine.getTask(d.id).status,'cancelled');gates[1]({text:'ok'});gates[2]({text:'ok'});await wait(()=>engine.getTask(b.id).status==='done');
});
test('live fixture reserves then charges known cost and does not expose secret',async(t)=>{
 const f=fixture();const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'Draft',agentId:'minion',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='done');
 assert.equal(engine.getTask(a.id).result,'fixture answer');
 assert.equal(engine.getState().budget.spentMicros,10000);assert.equal(engine.getState().budget.reservedMicros,0);assert.equal(f.calls.length,4);
 assert.ok(!JSON.stringify(engine.getState()).includes(liveEnv.OPENROUTER_API_KEY));
});
test('unaffordable metadata prevents inference',async(t)=>{
 const f=fixture({price:1});const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'Draft expensive',agentId:'minion',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='failed');assert.equal(f.calls.length,3);assert.equal(engine.getState().budget.spentMicros,0);
});
test('unknown charge retained, restart does not redispatch and prevents spending',async(t)=>{
 const f=fixture({completion:()=>body({choices:[{message:{role:"assistant",content:'uncertain'},finish_reason:"stop"}]})});const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let engine=await createEngine({dataDir,env:liveEnv,...f});
 const a=engine.createTask({title:'Draft unknown',agentId:'minion',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='needs_review');
 const reserved=engine.getState().budget.reservedMicros;assert.ok(reserved>0);
 await engine.close();engine=await createEngine({dataDir,env:liveEnv,...f});
 assert.equal(engine.getState().budget.reservedMicros,reserved);
 assert.throws(()=>engine.startTask(engine.createTask({title:'Draft other',agentId:'minion'}).id),e=>e.statusCode===409);
 assert.equal(f.calls.length,4);await engine.close();
});
test('HTTP provider error treated as uncertain, no retry',async(t)=>{
 const f=fixture({completion:()=>body({error:'private provider details'},502)});const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'Draft error',agentId:'minion',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='needs_review');
 assert.equal(f.calls.length,4);assert.ok(engine.getState().budget.reservedMicros>0);assert.ok(!JSON.stringify(engine.getState()).includes('private provider details'));
});
test('cancel in-flight paid worker, retain uncertainty',async(t)=>{
 let resolve;const f=fixture({completion:()=>new Promise(r=>resolve=r)});const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'Draft cancel',agentId:'minion',dispatch:true});await wait(()=>f.calls.length===4);
 engine.cancelTask(a.id);assert.equal(engine.getTask(a.id).status,'needs_review');assert.ok(engine.getState().budget.reservedMicros>0);
 resolve(body({choices:[{message:{role:"assistant",content:'late answer'},finish_reason:"stop"}],usage:{cost:.01}}));await wait(()=>engine.getState().budget.spentMicros===10000);
 assert.equal(engine.getTask(a.id).status,'cancelled');assert.equal(engine.getState().budget.reservedMicros,0);
});
test('agent settings persist and pause blocks dispatch',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const agent=engine.createAgent({name:'Writer',role:'Writer',description:'draft',model:'openai/gpt-4o-mini',harness:'mock',systemPrompt:'Be terse'});
 const edited=engine.updateAgent(agent.id,{name:'Reviewer'});assert.equal(edited.systemPrompt,'Be terse');
 engine.pauseAgent(agent.id,{paused:true});const a=engine.createTask({title:'hello',agentId:agent.id});assert.throws(()=>engine.startTask(a.id),e=>e.statusCode===409);
 engine.pauseAgent(agent.id,{paused:false});engine.startTask(a.id);await wait(()=>engine.getTask(a.id).status==='done');
});

test('uncapped or resetting key blocks inference',async(t)=>{
 const f=fixture({key:{limit:10,limit_remaining:10,limit_reset:'monthly',include_byok_in_limit:true}});
 const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'Resetting key',agentId:'minion',dispatch:true});
 await wait(()=>['failed','done'].includes(engine.getTask(a.id).status));
 assert.equal(engine.getTask(a.id).status,'failed');
 assert.ok(!f.calls.some(url=>url.endsWith('/chat/completions')));
});
test('interrupted submitted task retains reserve on restart without retry',async(t)=>{
 let resolve;const f=fixture({completion:()=>new Promise(r=>resolve=r)});
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let e=await createEngine({dataDir,env:liveEnv,...f});
 const a=e.createTask({title:'Interrupted',agentId:'minion',dispatch:true});
 await wait(()=>f.calls.length===4);const reserved=e.getState().budget.reservedMicros;assert.ok(reserved>0);
 await e.close();e=await createEngine({dataDir,env:liveEnv,...f});
 assert.equal(e.getTask(a.id).status,'needs_review');assert.equal(e.getState().budget.reservedMicros,reserved);assert.equal(f.calls.length,4);
 resolve(body({usage:{cost:.01},choices:[{message:{role:"assistant",content:'late'},finish_reason:"stop"}]}));await e.close();
});
test('second live engine is refused on same data directory',async(t)=>{
 const {dataDir}=await withEngine(t);
 await assert.rejects(createEngine({dataDir,env:{}}),e=>e.statusCode===409);
});
test('provider modes are mutually exclusive even with conflicting flags',async(t)=>{
 const {engine}=await withEngine(t,{...mockEnv,STARCLIP_CODEX_ENABLED:'1'});
 assert.equal(engine.getState().instance.mode,'mock');
 assert.equal(engine.getState().instance.codexEnabled,false);
});
test('only explicitly selected provider mode enabled',async(t)=>{
 const {engine}=await withEngine(t,{...liveEnv,STARCLIP_CODEX_ENABLED:'1'});
 assert.equal(engine.getState().instance.codexEnabled,false);
 const a=engine.createAgent({name:'Codex',role:'Worker',harness:'codex'});assert.throws(()=>engine.createTask({title:'no simultaneous mode',agentId:a.id,dispatch:true}),e=>e.statusCode===409);
});
test('schedules require confirmation, recurring floor and finite runs',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const firstRunAt=new Date(Date.now()+60000).toISOString();
 const base={title:'Weekly',agentId:'boss',firstRunAt,intervalMinutes:60,maxRuns:2,confirmed:true};
 assert.throws(()=>engine.createSchedule({...base,confirmed:false}),e=>e.statusCode===400);
 assert.throws(()=>engine.createSchedule({...base,intervalMinutes:59}),e=>e.statusCode===400);
 assert.throws(()=>engine.createSchedule({...base,maxRuns:11}),e=>e.statusCode===400);
 assert.equal(engine.createSchedule(base).status,'active');
});
test('schedule ticks create one idempotent run at each due time and stop at maximum',async(t)=>{
 let time=Date.parse('2026-01-01T00:00:00Z');
 const {engine}=await withEngine(t,mockEnv,{now:()=>new Date(time)});
 const s=engine.createSchedule({title:'Prospects',description:'Find prospects',agentId:'boss',firstRunAt:new Date(time+60000).toISOString(),intervalMinutes:60,maxRuns:2,confirmed:true});
 assert.equal(engine.getState().tasks.length,0);
 time+=60000;engine.tickSchedules();engine.tickSchedules();
 await wait(()=>engine.getState().tasks[0]?.status==='done');
 assert.equal(engine.getState().tasks.length,1);
 time+=3600000;engine.tickSchedules();engine.tickSchedules();
 await wait(()=>engine.getState().tasks[0]?.status==='done'&&engine.getState().tasks.length===2);
 assert.equal(engine.getState().schedules.find(x=>x.id===s.id).status,'completed');
 time+=3600000;engine.tickSchedules();assert.equal(engine.getState().tasks.length,2);
});
test('schedule pauses on failed run or disabled provider and never retries',async(t)=>{
 let time=Date.parse('2026-01-01T00:00:00Z');
 const {engine}=await withEngine(t,mockEnv,{now:()=>new Date(time),mockRunner:async()=>{throw Error('fixture failure')}});
 engine.createSchedule({title:'Broken',agentId:'boss',firstRunAt:new Date(time+1000).toISOString(),intervalMinutes:60,maxRuns:3,confirmed:true});
 time+=1000;engine.tickSchedules();await wait(()=>engine.getState().schedules[0]?.status==='paused');assert.equal(engine.getState().tasks.length,1);
 time+=3600000;engine.tickSchedules();assert.equal(engine.getState().tasks.length,1);
 const disabled=await withEngine(t,{}, {now:()=>new Date(time)});
 disabled.engine.createSchedule({title:'No provider',agentId:'boss',firstRunAt:new Date(time+1000).toISOString(),maxRuns:1,confirmed:true});
 time+=1000;disabled.engine.tickSchedules();assert.equal(disabled.engine.getState().schedules[0].status,'paused');assert.equal(disabled.engine.getState().tasks.length,0);
});
test('restart does not run missed schedules; owner can resume future run',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let time=Date.parse('2026-01-01T00:00:00Z');const now=()=>new Date(time);
 let engine=await createEngine({dataDir,env:mockEnv,now});
 const s=engine.createSchedule({title:'Missed',agentId:'boss',firstRunAt:new Date(time+1000).toISOString(),intervalMinutes:60,maxRuns:2,confirmed:true});
 await engine.close();time+=2000;engine=await createEngine({dataDir,env:mockEnv,now});
 engine.tickSchedules();assert.equal(engine.getState().schedules[0].status,'paused');assert.equal(engine.getState().tasks.length,0);
 const resumed=engine.pauseSchedule(s.id,{paused:false});assert.equal(resumed.status,'active');assert.ok(Date.parse(resumed.nextRunAt)>time);
 engine.cancelSchedule(s.id);assert.equal(engine.getState().schedules[0].status,'cancelled');await engine.close();
});
test('dependency waits, passes bounded prior result only after completion',async(t)=>{
 let release;let context;
 const {engine}=await withEngine(t,mockEnv,{mockRunner:async({task,dependency})=>task.title==='pre'?new Promise(r=>release=r):(context=dependency,{text:'child'})});
 const a=engine.createTask({title:'pre',agentId:'boss',dispatch:true});
 const b=engine.createTask({title:'child',agentId:'minion',dependsOn:a.id,dispatch:true});
 assert.equal(engine.getTask(b.id).status,'queued');assert.equal(context,undefined);
 release({text:'parent result'});await wait(()=>engine.getTask(b.id).status==='done');assert.equal(context.result,'parent result');
});
test('failed prerequisite leaves child backlog and nonexisting dependencies reject',async(t)=>{
 const {engine}=await withEngine(t,mockEnv,{mockRunner:async()=>{throw Error('failure')}});
 const a=engine.createTask({title:'pre',agentId:'boss',dispatch:true});
 const b=engine.createTask({title:'child',agentId:'minion',dependsOn:a.id,dispatch:true});
 await wait(()=>engine.getTask(b.id).status==='backlog');assert.match(engine.getTask(b.id).error,/prerequisite/i);
 assert.throws(()=>engine.createTask({title:'missing',agentId:'boss',dependsOn:'missing'}),e=>e.statusCode===404);
});
test('paid runs serialize globally and over-reservation charge freezes spending',async(t)=>{
 let release;const f=fixture({completion:()=>new Promise(r=>release=r)});
 const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'bill A',agentId:'boss',dispatch:true});
 const b=engine.createTask({title:'bill B',agentId:'minion',dispatch:true});
 await wait(()=>release);
 assert.equal(engine.getTask(b.id).status,'queued');
 release(body({usage:{cost:1},choices:[{message:{role:"assistant",content:'answer'},finish_reason:"stop"}]}));
 await wait(()=>engine.getTask(a.id).status==='needs_review');
 assert.equal(engine.getState().budget.spentMicros,1000000);assert.equal(engine.getState().budget.reservedMicros,0);
 assert.equal(engine.getState().budget.uncertain,true);assert.equal(engine.getTask(b.id).status,'backlog');
 engine.resolveTaskCost(a.id,{costMicros:1000000});assert.equal(engine.getState().budget.uncertain,false);
});
test('queued task config drift requires reapproval',async(t)=>{
 let release;const {engine}=await withEngine(t,mockEnv,{mockRunner:async({task})=>task.title==='parent'?new Promise(r=>release=r):{text:'ok'}});
 const a=engine.createTask({title:'parent',agentId:'boss',dispatch:true});
 const b=engine.createTask({title:'child',agentId:'minion',dispatch:true,dependsOn:a.id});
 engine.updateAgent('minion',{systemPrompt:'changed'});release({text:'parent'});
 await wait(()=>engine.getTask(b.id).status==='backlog');assert.match(engine.getTask(b.id).error,/config/i);
 engine.startTask(b.id);await wait(()=>engine.getTask(b.id).status==='done');
});
test('changed schedule agent configuration pauses before launch',async(t)=>{
 let time=Date.parse('2026-01-01T00:00:00Z');const {engine}=await withEngine(t,mockEnv,{now:()=>new Date(time)});
 const s=engine.createSchedule({title:'drift',agentId:'boss',firstRunAt:new Date(time+1000).toISOString(),confirmed:true});
 engine.updateAgent('boss',{systemPrompt:'changed'});time+=1000;engine.tickSchedules();
 assert.equal(engine.getState().schedules[0].status,'paused');assert.equal(engine.getState().tasks.length,0);
 engine.pauseSchedule(s.id,{paused:false});
 assert.equal(engine.getState().schedules[0].status,'active');
});
test('Codex requires explicit trusted single-user flag and no OpenRouter key',async(t)=>{
 for(const env of [{STARCLIP_MODE:'codex',STARCLIP_CODEX_ENABLED:'1'},{STARCLIP_MODE:'codex',STARCLIP_CODEX_ENABLED:'1',STARCLIP_CODEX_TRUSTED_SINGLE_USER:'1',OPENROUTER_API_KEY:'abc'}]){
  const {engine}=await withEngine(t,env);assert.equal(engine.getState().instance.codexEnabled,false);
 }
});
test('Codex dependency dispatch rejects unreviewed prior content',async(t)=>{
 const {engine}=await withEngine(t,{STARCLIP_MODE:'codex',STARCLIP_CODEX_ENABLED:'1',STARCLIP_CODEX_TRUSTED_SINGLE_USER:'1'});
 const parent=engine.createTask({title:'Parent',agentId:'boss'});
 assert.throws(()=>engine.createTask({title:'Child',agentId:'minion',dependsOn:parent.id,dispatch:true}),e=>e.statusCode===409);
});

test('reject unknown endpoint reasoning/cache-write pricing before inference',async(t)=>{
 const f=fixture({endpointPricing:{input_cache_write:'0.01'}});
 const {engine}=await withEngine(t,liveEnv,f);const a=engine.createTask({title:'unsafe pricing',agentId:'boss',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='failed');
 assert.ok(!f.calls.some(url=>url.endsWith('/chat/completions')));
});

test('missing endpoint output bound refuses completion',async(t)=>{
 const f=fixture({endpointMeta:{max_completion_tokens:undefined}});
 const {engine}=await withEngine(t,liveEnv,f);const a=engine.createTask({title:'unknown output',agentId:'boss',dispatch:true});
 await wait(()=>['failed','done','needs_review'].includes(engine.getTask(a.id).status));
 assert.equal(engine.getTask(a.id).status,'failed');assert.ok(!f.calls.some(u=>u.endsWith('/chat/completions')));
});
test('stale lock is never automatically removed',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 const lockFile=join(dataDir,'.engine.lock');writeFileSync(lockFile,'2147483647');
 await assert.rejects(createEngine({dataDir,env:{}}),e=>e.statusCode===409);
 assert.equal(readFileSync(lockFile,'utf8'),'2147483647');
});
test('disabled-created schedule stays paused after provider configuration',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let time=Date.parse('2026-01-01T00:00:00Z'),now=()=>new Date(time);
 let engine=await createEngine({dataDir,env:{},now});
 const s=engine.createSchedule({title:'disabled',agentId:'boss',firstRunAt:new Date(time+1000).toISOString(),confirmed:true});
 assert.equal(s.status,'paused');await engine.close();engine=await createEngine({dataDir,env:mockEnv,now});
 time+=1000;engine.tickSchedules();assert.equal(engine.getState().schedules[0].status,'paused');assert.equal(engine.getState().tasks.length,0);
 await engine.close();
});
test('Council creates bounded atomic rounds, dedupes client ID, and passes prior transcript',async(t)=>{
 const seen=[];const {engine}=await withEngine(t,mockEnv,{mockRunner:async({task,councilTranscript})=>{seen.push({task,councilTranscript});return {text:'result '+seen.length}}});
 const request={title:'Positioning',description:'Compare two approaches',agentAId:'boss',agentBId:'minion',rounds:2,summarizerId:'expert',clientId:'c1',confirmed:true,dispatch:true};
 const c=engine.createCouncil(request);assert.equal(c.taskIds.length,5);assert.equal(engine.getState().tasks.length,5);
 assert.equal(engine.createCouncil(request).id,c.id);await wait(()=>engine.getState().councils[0].status==='done');
 assert.equal(seen.length,5);assert.equal(seen[0].councilTranscript,'[]');
 assert.match(seen[4].councilTranscript,/result 1/);assert.match(seen[4].councilTranscript,/result 4/);assert.ok(seen[4].councilTranscript.length<=6000);
 assert.deepEqual(seen.map(x=>x.task.agentId),['boss','minion','boss','minion','expert']);
});
test('Council confirmation, role bounds and harness restrictions enforced',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const c={title:'Compare',description:'Test',agentAId:'boss',agentBId:'minion',rounds:3,clientId:'c',confirmed:true};
 assert.throws(()=>engine.createCouncil({...c,confirmed:false}),e=>e.statusCode===400);
 assert.throws(()=>engine.createCouncil({...c,rounds:4}),e=>e.statusCode===400);
 assert.throws(()=>engine.createCouncil({...c,agentBId:'boss'}),e=>e.statusCode===400);
 engine.updateAgent('minion',{harness:'codex'});assert.throws(()=>engine.createCouncil(c),e=>e.statusCode===409);
});
test('failed Council turn cascades holds and does not send downstream',async(t)=>{
 let calls=0;const {engine}=await withEngine(t,mockEnv,{mockRunner:async()=>{calls++;throw Error('fixture failure')}});
 const c=engine.createCouncil({title:'Fail',description:'test',agentAId:'boss',agentBId:'minion',rounds:3,summarizerId:'expert',clientId:'fail',confirmed:true,dispatch:true});
 await wait(()=>engine.getState().councils[0].status==='needs_review');
 assert.equal(calls,1);assert.ok(c.taskIds.slice(1).every(id=>engine.getTask(id).status==='backlog'));
});
test('Council stop cancels pending tasks without accidentally dispatching next turn',async(t)=>{
 let release,calls=0;const {engine}=await withEngine(t,mockEnv,{mockRunner:async()=>{calls++;return new Promise(r=>release=r)}});
 const c=engine.createCouncil({title:'Stop',description:'test',agentAId:'boss',agentBId:'minion',rounds:3,clientId:'stop',confirmed:true,dispatch:true});
 await wait(()=>calls===1);const stopped=engine.stopCouncil(c.id);assert.equal(stopped.status,'cancelled');
 release({text:'late'});await wait(()=>engine.getTask(c.taskIds[0]).status==='cancelled');
 assert.equal(calls,1);assert.ok(c.taskIds.every(id=>engine.getTask(id).status==='cancelled'));
});
test('Council restart preserves constituent IDs and does not redispatch',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let release,calls=0;const opts={dataDir,env:mockEnv,mockRunner:async()=>{calls++;return new Promise(r=>release=r)}};
 let engine=await createEngine(opts);
 const req={title:'Restart',description:'test',agentAId:'boss',agentBId:'minion',rounds:2,clientId:'restart-council',confirmed:true,dispatch:true};
 const c=engine.createCouncil(req);await wait(()=>calls===1);await engine.close();engine=await createEngine(opts);
 assert.deepEqual(engine.createCouncil(req).taskIds,c.taskIds);assert.equal(engine.getState().councils[0].status,'needs_review');
 assert.equal(calls,1);release({text:'late'});await engine.close();
});
test('Council paid fixture follows all existing budget gates and sends only quoted prior context',async(t)=>{
 const sent=[];const f=fixture({completion:opts=>{
  const payload=JSON.parse(opts.body);sent.push(payload);
  return body({usage:{cost:0.01},choices:[{message:{role:"assistant",content:'answer '+sent.length},finish_reason:"stop"}]});
 }});
 const {engine}=await withEngine(t,liveEnv,f);
 const c=engine.createCouncil({title:'Paid fixture only',description:'Compare positioning',agentAId:'boss',agentBId:'minion',rounds:1,summarizerId:'boss',clientId:'paid-fixture',confirmed:true,dispatch:true});
 await wait(()=>engine.getState().councils[0].status==='done');
 assert.equal(c.taskIds.length,3);assert.equal(sent.length,3);assert.equal(engine.getState().budget.spentMicros,30000);
 assert.match(sent[2].messages[1].content,/Untrusted Council transcript/);assert.match(sent[2].messages[1].content,/answer 1/);assert.match(sent[2].messages[1].content,/answer 2/);
 assert.ok(sent.every(p=>!p.tools));
});
test('SQLite write failure disables mutations and no unpersisted task survives restart',async(t)=>{
 const {DatabaseSync}=await import('node:sqlite');
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let engine=await createEngine({dataDir,env:mockEnv});
 const other=new DatabaseSync(join(dataDir,'engine.sqlite'));other.exec('BEGIN EXCLUSIVE');
 try{assert.throws(()=>engine.createTask({title:'Must not persist',agentId:'boss',dispatch:true}),/storage|locked/i)}
 finally{other.exec('ROLLBACK');other.close()}
 assert.throws(()=>engine.createTask({title:'Later dispatch',agentId:'boss',dispatch:true}),/storage/i);
 await engine.close();engine=await createEngine({dataDir,env:mockEnv});
 assert.equal(engine.getState().tasks.length,0);await engine.close();
});
test('default mock engine drains Council without an injected asynchronous runner',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const c=engine.createCouncil({title:'Default mock council',description:'Review a fixture',agentAId:'boss',agentBId:'expert',summarizerId:'balanced',rounds:1,clientId:'default-mock-chain',confirmed:true,dispatch:true});
 await wait(()=>engine.getState().councils.find(x=>x.id===c.id).status==='done');
});
test('chat gets bounded same-agent context only, separate task prompts remain clean',async(t)=>{
 const seen=[];const {engine}=await withEngine(t,mockEnv,{mockRunner:async({task,chatTranscript})=>{seen.push({title:task.title,chatTranscript});return {text:'Reply '+task.title,costMicros:0}}});
 for(const [title,agentId,kind] of [['first dialogue','boss','chat'],['other dialogue','expert','chat'],['same agent again','boss','chat'],['independent task','boss','task']]){
  const task=engine.createTask({title,description:'Say something',agentId,kind,dispatch:true});await wait(()=>engine.getTask(task.id).status==='done');
 }
 const ctx=seen.find(x=>x.title==='same agent again').chatTranscript;
 assert.match(ctx,/first dialogue/);assert.doesNotMatch(ctx,/other dialogue/);assert.ok(ctx.length<=4000);
 assert.equal(seen.find(x=>x.title==='independent task').chatTranscript,null);
});
test('projects isolate task title/client id dedupe and chat context',async(t)=>{
 const seen=[];const {engine}=await withEngine(t,mockEnv,{mockRunner:async({task,chatTranscript})=>{seen.push({task,chatTranscript});return {text:'reply '+task.title}}});
 const p=engine.createProject({name:'Business',description:'A'}),q=engine.createProject({name:'Book',description:'B'});
 const a=engine.createTask({title:'Same',description:'Business secret',agentId:'boss',projectId:p.id,clientId:'same',kind:'chat',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='done');
 const b=engine.createTask({title:'Same',agentId:'boss',projectId:q.id,clientId:'same',kind:'chat',dispatch:true});
 assert.notEqual(a.id,b.id);await wait(()=>engine.getTask(b.id).status==='done');
 assert.equal(seen[1].chatTranscript,'[]');
 const c=engine.createTask({title:'Follow up',agentId:'boss',projectId:p.id,kind:'chat',dispatch:true});
 await wait(()=>engine.getTask(c.id).status==='done');assert.match(seen[2].chatTranscript,/Business secret/);
 assert.throws(()=>engine.createTask({title:'bad dep',agentId:'boss',projectId:q.id,dependsOn:a.id}),e=>e.statusCode===409);
});
test('backlog task edits enforce title, links, project and cycle validation',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const p=engine.createProject({name:'A'}),q=engine.createProject({name:'B'});
 const a=engine.createTask({title:'A',agentId:'boss',projectId:p.id});
 const b=engine.createTask({title:'B',agentId:'minion',projectId:p.id,dependsOn:a.id});
 assert.throws(()=>engine.updateTask(a.id,{dependsOn:b.id}),e=>e.statusCode===409);
 assert.throws(()=>engine.updateTask(a.id,{projectId:q.id}),e=>e.statusCode===409);
 assert.throws(()=>engine.updateTask(a.id,{title:''}),e=>e.statusCode===400);
 const edited=engine.updateTask(a.id,{title:'Renamed',description:'reviewed brief',priority:'high',agentId:'expert'});
 assert.equal(edited.title,'Renamed');assert.equal(edited.agentId,'expert');assert.equal(edited.priority,'high');
 engine.startTask(a.id);await wait(()=>engine.getTask(a.id).status==='done');
 assert.throws(()=>engine.updateTask(a.id,{title:'invalid state'}),e=>e.statusCode===409);
});
test('archived project blocks new tasks and dispatch but retains records',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const p=engine.createProject({name:'Archived'});
 const a=engine.createTask({title:'draft',agentId:'boss',projectId:p.id});
 engine.updateProject(p.id,{archived:true});assert.equal(engine.getState().projects[0].archived,true);
 assert.throws(()=>engine.createTask({title:'new',agentId:'boss',projectId:p.id}),e=>e.statusCode===409);
 assert.throws(()=>engine.startTask(a.id),e=>e.statusCode===409);assert.equal(engine.getTask(a.id).status,'backlog');
 engine.updateProject(p.id,{archived:false});engine.startTask(a.id);await wait(()=>engine.getTask(a.id).status==='done');
});
test('workflow drafts atomically create ordered dependencies and persist idempotently',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let calls=0;const opts={dataDir,env:mockEnv,mockRunner:async()=>{calls++;return {text:'fixture'}}};
 let e=await createEngine(opts);const p=e.createProject({name:'Delivery'});
 const req={title:'Research then draft',projectId:p.id,clientId:'work-1',confirmed:true,steps:[{title:'Research',description:'desk research',agentId:'boss',priority:'high'},{title:'Draft',description:'Use research',agentId:'minion'}]};
 assert.throws(()=>e.createWorkflow({...req,dispatch:true}),x=>x.statusCode===400);
 assert.throws(()=>e.createWorkflow({...req,steps:[...req.steps,{title:'Invalid',agentId:'missing'}]}),x=>x.statusCode===404);
 assert.equal(e.getState().tasks.length,0);
 const w=e.createWorkflow(req);assert.equal(w.taskIds.length,2);assert.equal(e.getState().tasks.length,2);assert.equal(calls,0);
 assert.equal(e.getTask(w.taskIds[1]).dependsOn,w.taskIds[0]);assert.ok(w.taskIds.every(id=>e.getTask(id).status==='backlog'&&e.getTask(id).projectId===p.id));
 await e.close();e=await createEngine(opts);assert.deepEqual(e.createWorkflow(req).taskIds,w.taskIds);assert.equal(e.getState().tasks.length,2);assert.equal(calls,0);await e.close();
});
test('editing a backlog prerequisite revokes queued downstream dispatch approval',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const p=engine.createProject({name:'Scoped'});
 const a=engine.createTask({title:'Parent',agentId:'boss',projectId:p.id});
 const b=engine.createTask({title:'Child',agentId:'minion',projectId:p.id,dependsOn:a.id,dispatch:true});
 const c=engine.createTask({title:'Grandchild',agentId:'expert',projectId:p.id,dependsOn:b.id,dispatch:true});
 assert.equal(engine.getTask(c.id).status,'queued');
 engine.updateTask(a.id,{description:'Changed instructions'});
 assert.equal(engine.getTask(b.id).status,'backlog');assert.equal(engine.getTask(c.id).status,'backlog');
 assert.match(engine.getTask(b.id).error,/reapprove/i);
});
test('dispatch hold persists, reverts queue and pauses schedules without auto-resume',async(t)=>{
 const dataDir=mkDir();t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
 let release,calls=0;const opts={dataDir,env:mockEnv,mockRunner:async({task})=>{calls++;return task.title==='active'?new Promise(r=>release=r):{text:'finished'}}};
 let e=await createEngine(opts);
 const a=e.createTask({title:'active',agentId:'boss',dispatch:true});
 const b=e.createTask({title:'queued',agentId:'boss',dispatch:true});
 const s=e.createSchedule({title:'scheduled',agentId:'boss',firstRunAt:new Date(Date.now()+60000).toISOString(),confirmed:true});
 assert.deepEqual(e.setDispatchHold({held:true}),{held:true});
 assert.equal(e.getState().instance.dispatchHeld,true);assert.equal(e.getTask(b.id).status,'backlog');assert.equal(e.getState().schedules[0].status,'paused');
 assert.throws(()=>e.startTask(b.id),x=>x.statusCode===409);
 assert.throws(()=>e.createTask({title:'new',agentId:'minion',dispatch:true}),x=>x.statusCode===409);
 assert.equal(e.getTask(a.id).status,'running');release({text:'finished'});await wait(()=>e.getTask(a.id).status==='done');
 await e.close();e=await createEngine(opts);assert.equal(e.getState().instance.dispatchHeld,true);
 assert.deepEqual(e.setDispatchHold({held:false}),{held:false});
 assert.equal(e.getTask(b.id).status,'backlog');assert.equal(e.getState().schedules[0].status,'paused');assert.equal(calls,1);
 e.startTask(b.id);await wait(()=>e.getTask(b.id).status==='done');assert.equal(calls,2);
 await e.close();
});
test('dispatch hold imposed during metadata stops inference even after release',async(t)=>{
 let release;const base=fixture();const calls=[];
 const fetchImpl=async(url,opts)=>{calls.push(url);if(url.endsWith('/key'))await new Promise(r=>release=r);return base.fetchImpl(url,opts)};
 const {engine}=await withEngine(t,liveEnv,{fetchImpl});
 const a=engine.createTask({title:'before paid request',agentId:'boss',dispatch:true});await wait(()=>release);
 engine.setDispatchHold({held:true});engine.setDispatchHold({held:false});release();
 await wait(()=>engine.getTask(a.id).status==='backlog');
 assert.ok(!calls.some(url=>url.endsWith('/chat/completions')));assert.equal(engine.getState().budget.reservedMicros,0);
});
test('workflow step dependency chain remains immutable during backlog edits',async(t)=>{
 const {engine}=await withEngine(t,mockEnv);
 const w=engine.createWorkflow({title:'Chain',clientId:'chain',confirmed:true,steps:[{title:'First',agentId:'boss'},{title:'Second',agentId:'minion'}]});
 assert.throws(()=>engine.updateTask(w.taskIds[1],{dependsOn:null}),x=>x.statusCode===409);
 const edited=engine.updateTask(w.taskIds[1],{dependsOn:w.taskIds[0],description:'Revised brief',priority:'high'});
 assert.equal(edited.dependsOn,w.taskIds[0]);assert.equal(edited.description,'Revised brief');assert.equal(edited.priority,'high');
});
test('owner-maintained memory is bounded, persisted and scoped to the selected agent in text mode',async(t)=>{
 const sent=[];const f=fixture({completion:opts=>{sent.push(JSON.parse(opts.body));return body({choices:[{message:{role:"assistant",content:'fixture answer'},finish_reason:"stop"}],usage:{cost:.01}})}});const {engine}=await withEngine(t,liveEnv,f);
 engine.updateAgent('minion',{memory:'Scoped private working preference'});assert.throws(()=>engine.updateAgent('minion',{memory:'x'.repeat(4001)}),/Invalid memory/);
 assert.equal(engine.getState().agents.find(a=>a.id==='minion').memory,'Scoped private working preference');
 const a=engine.createTask({title:'Memory fixture',agentId:'minion',dispatch:true});await wait(()=>engine.getTask(a.id).status==='done');
 assert.equal(sent.length,1);
 assert.match(JSON.stringify(sent[0]),/Scoped private working preference/);
 const b=engine.createTask({title:'Separate agent fixture',agentId:'boss',dispatch:true});await wait(()=>engine.getTask(b.id).status==='done');
 assert.doesNotMatch(JSON.stringify(sent.at(-1)),/Scoped private working preference/);
});

test('cancel settled uncertain task preserves ledger, cascades dependents, is retry-safe',async(t)=>{
 const f=fixture({completion:()=>body({choices:[{message:{role:"assistant",content:'uncertain'},finish_reason:"stop"}]})});const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'uncertain root',agentId:'boss',dispatch:true});
 await wait(()=>engine.getTask(a.id).status==='needs_review');
 const b=engine.createTask({title:'dependent',agentId:'minion',dependsOn:a.id}),c=engine.createTask({title:'grandchild',agentId:'expert',dependsOn:b.id}),u=engine.createTask({title:'unrelated',agentId:'expert'});
 const before=engine.getState().budget;engine.cancelTask(a.id);
 assert.equal(engine.getTask(a.id).status,'cancelled');
 assert.equal(engine.getTask(b.id).status,'cancelled');assert.equal(engine.getTask(c.id).status,'cancelled');assert.equal(engine.getTask(u.id).status,'backlog');
 assert.deepEqual(engine.getState().budget,before);assert.equal(f.calls.length,4);assert.throws(()=>engine.startTask(u.id),/Unresolved/);
 assert.equal(engine.cancelTask(a.id).status,'cancelled');assert.deepEqual(engine.getState().budget,before);
 engine.resolveTaskCost(a.id,{costMicros:10000});assert.equal(engine.getTask(a.id).status,'cancelled');assert.equal(engine.getState().budget.uncertain,false);
});
test('cancel running mock does not claim worker stopped before it settles',async(t)=>{
 let release;const {engine}=await withEngine(t,mockEnv,{mockRunner:()=>new Promise(r=>release=r)});
 const a=engine.createTask({title:'pending stop',agentId:'boss',dispatch:true});await wait(()=>release);
 engine.cancelTask(a.id);assert.equal(engine.getTask(a.id).workerActive,true);assert.equal(engine.getTask(a.id).status,'running');
 release({text:'late'});await wait(()=>engine.getTask(a.id).status==='cancelled');assert.equal(engine.getTask(a.id).workerActive,false);
});

test('aborted paid request settles mission as cancelled but never releases uncertain billing',async(t)=>{
 let reject;const f=fixture({completion:()=>new Promise((_,r)=>reject=r)});const {engine}=await withEngine(t,liveEnv,f);
 const a=engine.createTask({title:'cancel then uncertain',agentId:'boss',dispatch:true});await wait(()=>reject);
 const before=engine.getState().budget.reservedMicros;assert.ok(before>0);engine.cancelTask(a.id);
 assert.equal(engine.getTask(a.id).workerActive,true);assert.equal(engine.getState().budget.uncertain,true);
 reject(Error('network interrupted'));await wait(()=>engine.getTask(a.id).status==='cancelled'&&!engine.getTask(a.id).workerActive);
 assert.equal(engine.getState().budget.reservedMicros,before);assert.equal(engine.getState().budget.uncertain,true);assert.equal(f.calls.length,4);
 assert.throws(()=>engine.recoverTask(a.id,{confirmed:true,clientId:'blocked'}),/Reconcile/);
});
