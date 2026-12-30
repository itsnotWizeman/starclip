import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createStarclipServer} from './server.mjs';
const password='starclip-test-password-not-real';
test('private HTTP API: session, CSRF, safe task submission, body limits, no unauthenticated data',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'starclip-http-'));await mkdir(join(dir,'public'));await writeFile(join(dir,'public','index.html'),'<html><script>console.log("test")</script></html>');
 const tasks=[],calls=[];const engine={getState:()=>({agents:[],tasks,budget:{},logs:[],instance:{mode:'disabled'}}),getTask:id=>tasks.find(x=>x.id===id),createTask:data=>{calls.push(data);const task={id:'t1',...data};tasks.push(task);return task;},startTask:id=>({id,status:'queued'}),cancelTask:id=>({id,status:'cancelled'}),createAgent:d=>({id:'a1',...d}),updateAgent:(id,d)=>({id,...d}),pauseAgent:(id,d)=>({id,...d})};
 const srv=createStarclipServer({engine,password,publicDir:join(dir,'public'),dataDir:dir});
 await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));let base='http://127.0.0.1:'+srv.address().port;
 const post=(p,b,extra={})=>fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,...extra},body:JSON.stringify(b)});
 try{
  let r=await fetch(base+'/api/health');assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'ok',version:'1.2.0'});
  r=await fetch(base+'/');assert.equal(r.status,200);const html=await r.text();assert.match(html,/script nonce=/);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  r=await fetch(base+'/api/state');assert.equal(r.status,401);
  r=await post('/api/login',{password},{Origin:'https://evil.example'});assert.equal(r.status,403);
  r=await post('/api/login',{password:'wrong'});assert.equal(r.status,401);
  r=await post('/api/login',{password});assert.equal(r.status,200);let cookie=r.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);cookie=cookie.split(';')[0];let {csrf}=await r.json();assert.ok(csrf);
  r=await fetch(base+'/api/state',{headers:{Cookie:cookie}});assert.equal(r.status,200);assert.equal((await r.json()).csrf,csrf);
  r=await post('/api/tasks',{title:'demo',agentId:'a1'},{Cookie:cookie});assert.equal(r.status,403);
  r=await post('/api/tasks',{title:'demo',agentId:'a1'},{Cookie:cookie,'X-CSRF-Token':'incorrect'});assert.equal(r.status,403);
  r=await post('/api/tasks',{title:'demo',agentId:'a1'},{Cookie:cookie,'X-CSRF-Token':csrf,Origin:'https://evil.example'});assert.equal(r.status,403);
  const headers={Cookie:cookie,'X-CSRF-Token':csrf};
  r=await post('/api/tasks',{title:'demo',description:'bounded',agentId:'a1',clientId:'stable-1',kind:'task',dispatch:false},headers);assert.equal(r.status,201);assert.equal(calls.length,1);
  r=await post('/api/tasks/t1/start',{},headers);assert.equal(r.status,200);
  r=await fetch(base+'/api/tasks/t1',{headers:{Cookie:cookie}});assert.equal(r.status,200);assert.equal((await r.json()).task.id,'t1');
  r=await post('/api/tasks',{title:'x'.repeat(70000)},headers);assert.equal(r.status,413);assert.equal(calls.length,1);
  r=await fetch(base+'/../../etc/passwd',{headers:{Cookie:cookie}});assert.equal(r.status,404);
  r=await post('/api/logout',{},headers);assert.equal(r.status,200);r=await fetch(base+'/api/state',{headers:{Cookie:cookie}});assert.equal(r.status,401);
 }finally{await new Promise(ok=>srv.close(ok));await rm(dir,{recursive:true,force:true})}
});

test('hashed verifier, resource and artifact restrictions, schedules and Council API',async()=>{
 const {randomUUID,randomBytes,scryptSync}=await import('node:crypto');
 const {symlink}=await import('node:fs/promises');
 const dir=await mkdtemp(join(tmpdir(),'starclip-http2-')),id=randomUUID(),work=join(dir,'workspaces',id),resroot=join(dir,'imported-resources','a'.repeat(64));await mkdir(work,{recursive:true});await mkdir(resroot,{recursive:true});await mkdir(join(dir,'public'));await writeFile(join(dir,'public','index.html'),'<html>StarClip</html>');
 await writeFile(join(work,'result.txt'),'artifact');await writeFile(join(dir,'private.txt'),'must not download');await symlink(dir,join(work,'escape'),'dir');await writeFile(join(resroot,'b'.repeat(64)+'.md'),'# Skill');await writeFile(join(resroot,'manifest.json'),JSON.stringify({files:[{name:'b'.repeat(64)+'.md',originalPath:'skills/quality/SKILL.md'}]}));
 const task={id,status:'done'},calls=[];const engine={getState:()=>({instance:{mode:'disabled'},agents:[],tasks:[task],budget:{},logs:[],schedules:[],councils:[]}),getTask:i=>i===id?task:null,createSchedule:d=>{calls.push(d);return{id:'s1',...d}},pauseSchedule:(i,d)=>({id:i,...d}),cancelSchedule:i=>({id:i,status:'cancelled'}),createCouncil:d=>{calls.push(d);return{id:'c1',...d}},stopCouncil:i=>({id:i,status:'cancelled'})};
 const salt=randomBytes(16),passwordRecord={version:1,salt:salt.toString('hex'),digest:scryptSync(password,salt,32).toString('hex')};
 const srv=createStarclipServer({engine,passwordRecord,publicDir:join(dir,'public'),dataDir:dir});await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+srv.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
  const get=p=>fetch(base+p,{headers:{Cookie:cookie}});
  const post=(p,b)=>fetch(base+p,{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(b)});
  let r=await get('/api/tasks/'+id+'/artifacts');assert.equal(r.status,200);assert.deepEqual((await r.json()).files.map(x=>x.path),['result.txt']);
  r=await get('/api/tasks/'+id+'/download?path=result.txt');assert.equal(r.status,200);assert.equal(await r.text(),'artifact');
  r=await get('/api/tasks/'+id+'/download?path=escape/private.txt');assert.equal(r.status,404);
  task.status='running';r=await get('/api/tasks/'+id+'/download?path=result.txt');assert.equal(r.status,409);task.status='done';
  r=await get('/api/resources');assert.equal(r.status,200);const file=(await r.json()).files[0];assert.equal(file.label,'skills/quality/SKILL.md');
  r=await get('/api/resources/read?path='+encodeURIComponent(file.path));assert.equal((await r.json()).text,'# Skill');
  r=await get('/api/resources/read?path=../private.txt');assert.equal(r.status,400);
  r=await post('/api/schedules',{title:'test',firstRunAt:new Date().toISOString(),intervalMinutes:null,maxRuns:1,confirmed:true});assert.equal(r.status,201);
  r=await post('/api/schedules/s1/cancel',{});assert.equal((await r.json()).schedule.status,'cancelled');
  r=await post('/api/councils',{title:'council',agentAId:'a',agentBId:'b',rounds:1,clientId:'c1',confirmed:true,dispatch:true});assert.equal(r.status,201);
  r=await post('/api/councils/c1/stop',{});assert.equal((await r.json()).council.status,'cancelled');
  assert.equal(calls.length,2);
 }finally{await new Promise(ok=>srv.close(ok));await rm(dir,{recursive:true,force:true})}
});

test('owner cancellation review is scoped to affected tasks, stale reviewed dependency changes rejected',async()=>{
 const {createEngine}=await import('./engine.mjs'),dir=await mkdtemp(join(tmpdir(),'starclip-cancel-http-'));
 const engine=await createEngine({dataDir:dir,env:{},fetchImpl:()=>assert.fail('no provider calls')});
 const srv=createStarclipServer({engine,password,publicDir:dir,dataDir:dir});await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+srv.address().port;
 try{
  const a=engine.createTask({title:'cancel root',agentId:'boss'}),b=engine.createTask({title:'cancel child',agentId:'minion',dependsOn:a.id});
  const reviewPath='/api/tasks/'+a.id+'/cancel-review',cancelPath='/api/tasks/'+a.id+'/cancel';
  assert.equal((await fetch(base+reviewPath)).status,401);
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});
  const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
  const get=path=>fetch(base+path,{headers:{Cookie:cookie}});
  const post=(body,extra={})=>fetch(base+cancelPath,{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':csrf,...extra},body:JSON.stringify(body)});
  const before=(await(await get('/api/state')).json()).revision;
  const first=await(await get(reviewPath)).json();assert.deepEqual(first.tasks.map(x=>x.id),[a.id,b.id]);
  engine.createTask({title:'new dependent',agentId:'expert',dependsOn:b.id});
  const stale=await post({reviewDigest:first.reviewDigest});assert.equal(stale.status,409);
  assert.equal(engine.getTask(a.id).status,'backlog');
  const reviewed=await(await get(reviewPath)).json();
  const u=engine.createTask({title:'unrelated',agentId:'expert'});
  assert.equal((await post({reviewDigest:reviewed.reviewDigest},{'X-StarClip-Revision':before,'X-CSRF-Token':'wrong'})).status,403);
  const r=await post({reviewDigest:reviewed.reviewDigest},{'X-StarClip-Revision':before});
  assert.equal(r.status,200);assert.equal((await r.json()).task.status,'cancelled');
  assert.equal(engine.getTask(b.id).status,'cancelled');assert.equal(engine.getTask(u.id).status,'backlog');
  assert.equal((await post({reviewDigest:reviewed.reviewDigest})).status,200);
 }finally{await new Promise(ok=>srv.close(ok));await engine.close();await rm(dir,{recursive:true,force:true})}
});
