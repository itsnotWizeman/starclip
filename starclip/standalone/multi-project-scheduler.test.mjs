import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
import {createStarclipServer} from './server.mjs';
const wait=async f=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,20))}throw Error('wait timed out')};

test('new StarNet installation defaults to 3; existing explicit 1 is preserved',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'starclip-project-concurrency-'));let e;
 const env={STARCLIP_MODE:'mock',STARCLIP_RUNTIME_BACKEND:'starnet'};
 try{
  e=await createEngine({dataDir,env});assert.equal(e.getState().instance.paidConcurrency,3);
  e.setDispatchHold({held:true});e.setPaidConcurrency({limit:1,confirmed:true});e.setDispatchHold({held:false});
  await e.close();e=await createEngine({dataDir,env});assert.equal(e.getState().instance.paidConcurrency,1);
 }finally{await e?.close();await rm(dataDir,{recursive:true,force:true})}
});

test('authenticated HTTP dispatch: ready independent projects progress despite queued prerequisites; one active task per agent; drafts stay drafts',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'starclip-project-http-'));let e,server;
 const pending=new Map(),started=[];
 const env={STARCLIP_MODE:'mock',STARCLIP_RUNTIME_BACKEND:'starnet'};
 const mockRunner=({task})=>new Promise(r=>{started.push(task.id);pending.set(task.id,()=>r({text:'fixture only',costMicros:0}))});
 const password='test-only-not-actual-password';
 try{
  e=await createEngine({dataDir,env,mockRunner});e.setDispatchHold({held:true});e.setPaidConcurrency({limit:3,confirmed:true});e.setDispatchHold({held:false});
  const projects=['A','B','C','D'].map(name=>e.createProject({name}));
  server=createStarclipServer({engine:e,password,dataDir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json();
  const headers={Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':csrf};
  const get=async p=>{const r=await fetch(base+p,{headers});assert.equal(r.status,200);return r.json()};
  const post=async(p,b,status)=>{const r=await fetch(base+p,{method:'POST',headers,body:JSON.stringify(b)});assert.equal(r.status,status,await r.clone().text());return r.json()};
  const create=async(title,agentId,projectId,dispatch=true,dependsOn=null)=> (await post('/api/tasks',{title,agentId,projectId,dispatch,dependsOn},201)).task;
  const prerequisite=await create('unapproved predecessor','expert',projects[0].id,false);
  const blocked=await create('blocked dependant','minion',projects[0].id,true,prerequisite.id);
  assert.equal(blocked.status,'queued');assert.match(blocked.queueReason,/prerequisite.*backlog/i);
  const a=await create('A1','boss',projects[0].id),b=await create('B1','aura',projects[1].id),c=await create('C1','balanced',projects[2].id);
  await wait(()=>started.length===3);
  const same=await create('A2','boss',projects[0].id);
  const sameProject=await create('A3','minion',projects[0].id);
  await new Promise(r=>setTimeout(r,2));
  const distinct=await create('D1','expert',projects[3].id);
  assert.match((await get('/api/tasks/'+same.id)).task.queueReason,/agent/i);
  assert.match((await get('/api/tasks/'+distinct.id)).task.queueReason,/slot/i);
  // Free C's slot: prefer another client over an equally prioritized active project.
  pending.get(c.id)();await wait(()=>started.length===4);
  assert.equal(started[3],distinct.id);
  assert.equal((await get('/api/tasks/'+prerequisite.id)).task.status,'backlog');
  assert.equal((await get('/api/tasks/'+blocked.id)).task.status,'queued');
  // Release A's worker: same-agent job can now be selected.
  pending.get(a.id)();await wait(()=>started.length===5);assert.equal(started[4],same.id);
  assert.equal((await get('/api/tasks/'+prerequisite.id)).task.status,'backlog');
 }finally{for(const r of pending.values())r();await e?.close();if(server)await new Promise(r=>server.close(r));await rm(dataDir,{recursive:true,force:true})}
});
