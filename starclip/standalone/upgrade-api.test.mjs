import test from 'node:test';
import assert from 'node:assert/strict';
import {createStarclipServer} from './server.mjs';
const password='not-real-starclip-password-123';
async function withServer(callback){
 const calls=[], state={instance:{mode:'disabled',modelEnabled:false},agents:[{id:'a'}],tasks:[{id:'t',status:'backlog',result:'x'.repeat(60000)}],projects:[],workflows:[],budget:{remainingMicros:10000000,uncertain:false},logs:[]};
 const engine={getState:()=>structuredClone(state),createProject:b=>{calls.push(b);return {id:'p',...b}},updateProject:(id,b)=>{calls.push(b);return{id,...b}},createTask:b=>({id:'t',...b}),updateTask:(id,b)=>{calls.push(b);return{id,...b}},createWorkflow:b=>{calls.push(b);return{id:'w',title:b.title,taskIds:['t']}},setDispatchHold:({held})=>{state.instance.dispatchHeld=held;return {held}}};
 const srv=createStarclipServer({engine,password});await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+srv.address().port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
 const get=(p,auth=true)=>fetch(base+p,{headers:auth?{Cookie:cookie}:{}});
 const post=(p,b,valid=true,revision)=>fetch(base+p,{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':valid?csrf:'invalid',...(revision?{'X-StarClip-Revision':revision}:{})},body:JSON.stringify(b)});
 try{await callback({get,post,state,calls})}finally{await new Promise(ok=>srv.close(ok))}
}
test('unchanged polling returns only revision and session, changed state remains full',async()=>withServer(async({get,state})=>{
 const first=await get('/api/state');const raw=await first.text(),s=JSON.parse(raw);assert.match(s.revision,/^[a-f0-9]{64}$/);
 const same=await get('/api/state?since='+s.revision);const small=await same.text();const unchanged=JSON.parse(small);assert.equal(unchanged.unchanged,true);assert.equal(unchanged.revision,s.revision);assert.equal(unchanged.csrf,s.csrf);assert.ok(small.length<raw.length/100);
 state.tasks[0].status='done';const changed=await (await get('/api/state?since='+s.revision)).json();assert.notEqual(changed.revision,s.revision);assert.equal(changed.tasks[0].status,'done');assert.equal((await get('/api/state?since='+s.revision,false)).status,401);
}));
test('authenticated project and draft workflow endpoints enforce CSRF and allowlisted inputs',async()=>withServer(async({get,post,calls})=>{
 let r=await post('/api/projects',{name:'Website client',description:'brief',secret:'ignored'},false);assert.equal(r.status,403);
 r=await post('/api/projects',{name:'Website client',description:'brief',secret:'ignored'});assert.equal(r.status,201);assert.deepEqual(calls[0],{name:'Website client',description:'brief'});
 r=await post('/api/projects/p',{archived:true});assert.equal(r.status,200);assert.deepEqual((await r.json()).project,{id:'p',archived:true});
 r=await post('/api/tasks',{title:'Draft',projectId:'p'});assert.equal(r.status,201);assert.equal((await r.json()).task.projectId,'p');
 r=await post('/api/tasks/t/edit',{title:'Edited',projectId:'p',status:'done',costMicros:0});assert.equal(r.status,200);assert.deepEqual(calls[2],{title:'Edited',projectId:'p'});
 const workflow={title:'Website',projectId:'p',clientId:'workflow-1',confirmed:true,steps:[{title:'Plan',description:'brief',agentId:'a',priority:'normal',dispatch:true}]};
 r=await post('/api/workflows',{...workflow,dispatch:true});assert.equal(r.status,400);
 r=await post('/api/workflows',workflow);assert.equal(r.status,201);assert.deepEqual(calls[3].steps,[{title:'Plan',description:'brief',agentId:'a',priority:'normal'}]);assert.equal((await r.json()).workflow.id,'w');
 assert.equal((await get('/api/diagnostics',false)).status,401);
 r=await get('/api/diagnostics');assert.equal(r.status,200);const d=await r.json();assert.equal(d.version,'1.3.0');assert.equal(d.mode,'disabled');assert.equal(d.counts.tasks,1);assert.ok(d.checks.some(x=>x.status==='attention'));assert.ok(!JSON.stringify(d).includes('result'));
}));

test('global dispatch hold is authenticated and explicitly boolean',async()=>withServer(async({get,post})=>{
 assert.equal((await post('/api/dispatch-hold',{held:true},false)).status,403);
 assert.equal((await post('/api/dispatch-hold',{held:'true'})).status,400);
 let r=await post('/api/dispatch-hold',{held:true});assert.equal(r.status,200);assert.deepEqual(await r.json(),{held:true});
 const s=await (await get('/api/state')).json();assert.equal(s.instance.dispatchHeld,true);
 r=await post('/api/dispatch-hold',{held:false});assert.equal(r.status,200);assert.deepEqual(await r.json(),{held:false});
}));

test('stale reviewed mutation fails before side effects; exact revision succeeds',async()=>withServer(async({get,post,calls,state})=>{
 const initial=await (await get('/api/state')).json();
 state.tasks[0].status='done';
 let r=await post('/api/projects',{name:'Do not apply stale approval'},true,initial.revision);assert.equal(r.status,409);assert.equal(calls.length,0);
 const refreshed=await (await get('/api/state')).json();
 r=await post('/api/projects',{name:'Reviewed'},true,refreshed.revision);assert.equal(r.status,201);assert.equal(calls.length,1);
 r=await post('/api/projects',{name:'Bad revision'},true,'abc');assert.equal(r.status,400);assert.equal(calls.length,1);
}));
