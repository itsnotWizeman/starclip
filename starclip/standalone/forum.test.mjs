import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from './engine.mjs';
import {createStarclipServer} from './server.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await delay(10)}throw Error('Timed out')}
const open=(dir,opts={})=>createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'},fetchImpl:()=>assert.fail('No network'),...opts});
const create=(engine,projectId)=>engine.createForumThread({projectId,title:'Design review',body:'Initial scope',clientId:'first'});
const response=(type,taskId,clientId='entry')=>({type,taskId,clientId,confirmed:true});
test('persistent thread lifecycle, idempotency, literal dangerous text, owner-only handoff stays draft',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'forum-'));let calls=0,engine=await open(dir,{mockRunner:async()=>{calls++;return {text:'MOCK fixture'}}});
 try{
  const p=engine.createProject({name:'Project one'}),thread=create(engine,p.id);
  assert.equal(create(engine,p.id).id,thread.id);
  assert.throws(()=>engine.createForumThread({projectId:p.id,title:'Other',body:'different',clientId:'first'}),/Request ID/);
  const comment={type:'comment',text:'<img src=x onerror=alert(1)>',mentionAgentId:'expert',clientId:'comment'};
  engine.addForumEntry(thread.id,comment);engine.addForumEntry(thread.id,comment);
  assert.equal(engine.getState().forumThreads[0].entries.length,1);
  assert.throws(()=>engine.addForumEntry(thread.id,{...comment,text:'changed'}),/Request ID/);
  assert.throws(()=>engine.addForumEntry(thread.id,{...comment,mentionAgentId:'absent',clientId:'missing'}),/Agent not found/);
  assert.throws(()=>engine.addForumEntry(thread.id,{type:'decision',text:'Approve',clientId:'decision'}),/Confirm decision/);
  engine.addForumEntry(thread.id,{type:'decision',text:'Approve design draft',clientId:'decision',confirmed:true});
  const handoff={agentId:'expert',title:'Review',description:'Review specified design',clientId:'handoff',confirmed:true,dispatch:false};
  assert.throws(()=>engine.createForumHandoff(thread.id,{...handoff,dispatch:true}),/drafts only/);
  const record=engine.createForumHandoff(thread.id,handoff);engine.createForumHandoff(thread.id,handoff);
  const taskId=record.entries.at(-1).taskId;assert.equal(engine.getTask(taskId).status,'backlog');assert.equal(engine.getState().tasks.length,1);
  assert.equal(calls,0);assert.equal(engine.getState().budget.spentMicros,0);
  engine.setForumClosed(thread.id,{closed:true,clientId:'close',confirmed:true});
  assert.throws(()=>engine.addForumEntry(thread.id,{...comment,clientId:'after-close'}),/closed/);
  engine.setForumClosed(thread.id,{closed:false,clientId:'reopen',confirmed:true});
  await engine.close();engine=await open(dir);
  const saved=engine.getState().forumThreads[0];assert.equal(saved.id,thread.id);assert.equal(saved.entries[0].text,comment.text);assert.equal(saved.closed,false);assert.equal(saved.entries.length,5);assert.equal(saved.entries[1].type,'decision');assert.equal(engine.getTask(taskId).status,'backlog');assert.ok(!JSON.stringify(saved).includes('clientId'));assert.equal(calls,0);
 }finally{await engine.close();rmSync(dir,{recursive:true,force:true})}
});
test('project boundary, archived and closed restrictions, mock and unfinished tasks cannot be agent responses',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'forum-boundary-'));const engine=await open(dir);
 try{
  const a=engine.createProject({name:'Alpha'}),b=engine.createProject({name:'Beta'}),thread=create(engine,a.id);
  const own=engine.createTask({title:'Owned',agentId:'expert',projectId:a.id}),other=engine.createTask({title:'Foreign',agentId:'expert',projectId:b.id});
  assert.throws(()=>engine.addForumEntry(thread.id,response('link',other.id)),/same project/);
  assert.throws(()=>engine.addForumEntry(thread.id,response('response',own.id)),/verified completed/);
  engine.addForumEntry(thread.id,response('link',own.id));
  assert.throws(()=>engine.updateTask(own.id,{projectId:b.id}),/forum thread/);
  engine.startTask(own.id);await until(()=>engine.getTask(own.id).status==='done');assert.equal(engine.getTask(own.id).resultHarness,'mock');
  assert.throws(()=>engine.addForumEntry(thread.id,response('response',own.id,'published')),/verified completed/);
  assert.throws(()=>engine.addForumEntry(thread.id,{type:'response',text:'fake',agentId:'expert',clientId:'impersonate'}),/Invalid mission ID/);
  assert.throws(()=>engine.addForumEntry(thread.id,{type:'agent',text:'fake',clientId:'impersonate'}),/Invalid forum entry/);
  assert.throws(()=>engine.addForumEntry(thread.id,{type:'comment',text:'x'.repeat(3001),clientId:'long'}),/Invalid entry text/);
  engine.updateProject(a.id,{archived:true});
  assert.throws(()=>engine.createForumThread({projectId:a.id,title:'New',body:'New',clientId:'new'}),/archived/);
  assert.throws(()=>engine.addForumEntry(thread.id,{type:'comment',text:'Archived write',clientId:'new'}),/archived/);
  assert.equal(engine.getState().forumThreads[0].entries.length,1);
 }finally{await engine.close();rmSync(dir,{recursive:true,force:true})}
});
test('real provider completion path with entirely stubbed HTTP records exact response provenance and no additional requests',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'forum-provider-'));const calls=[];const content='<script>alert("xss")</script> provider reply';
 const engine=await open(dir,{env:{STARCLIP_MODE:'openrouter',OPENROUTER_API_KEY:'fixture-not-real',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'},fetchImpl:async(url)=>{
  calls.push(url);let data;
  if(url.endsWith('/key'))data={data:{limit:10,limit_reset:null,limit_remaining:10,include_byok_in_limit:true,is_management_key:false}};
  else if(url.endsWith('/models'))data={data:[{id:'openai/gpt-4o-mini',context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}}]};
  else if(url.endsWith('/endpoints'))data={data:{id:'openai/gpt-4o-mini',endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:4096,supported_parameters:['max_tokens'],pricing:{prompt:'0.000001',completion:'0.000001'}}]}};
  else data={choices:[{message:{role:"assistant",content},finish_reason:"stop"}],usage:{cost:.01}};
  return new Response(JSON.stringify(data));
 }});
 try{
  const p=engine.createProject({name:'Provider fixture'}),t=create(engine,p.id);
  const task=engine.createTask({title:'Verified review',agentId:'expert',projectId:p.id});
  // expert defaults to a different model; use minion for the fixed fixture.
  engine.updateTask(task.id,{agentId:'minion'});engine.startTask(task.id);
  await until(()=>engine.getTask(task.id).status==='done');assert.equal(engine.getTask(task.id).resultHarness,'openrouter');assert.equal(engine.getTask(task.id).result,content);assert.equal(calls.length,4);
  assert.throws(()=>engine.addForumEntry(t.id,{type:'response',taskId:task.id,clientId:'no'}),/Confirm publication/);
  const entry=engine.addForumEntry(t.id,response('response',task.id)).entries[0];assert.equal(entry.author,'agent');assert.equal(entry.agentId,'minion');assert.equal(entry.resultHarness,'openrouter');assert.equal(entry.taskId,task.id);assert.equal(calls.length,4);
  assert.equal(engine.getState().budget.spentMicros,10000);assert.throws(()=>engine.addForumEntry(t.id,response('response',task.id,'retry')),/already recorded/);
 }finally{await engine.close();rmSync(dir,{recursive:true,force:true})}
});
test('forum API uses session, CSRF, same-origin, revision guard and no client-supplied agent authorship',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'forum-http-'));const engine=await open(dir);const p=engine.createProject({name:'HTTP fixture'}),password='forum-fixture-password';
 const srv=createStarclipServer({engine,password,dataDir:dir});await new Promise(r=>srv.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+srv.address().port;
 const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  const payload={projectId:p.id,title:'API',body:'<script>alert(1)</script>',clientId:'first'};
  assert.equal((await post('/api/forum/threads',payload)).status,401);
  const login=await post('/api/login',{password});const Cookie=login.headers.get('set-cookie').split(';')[0],{'csrf':csrf}=await login.json();
  assert.equal((await post('/api/forum/threads',payload,{Cookie})).status,403);
  const headers={Cookie,'X-CSRF-Token':csrf};assert.equal((await post('/api/forum/threads',payload,{...headers,Origin:'https://evil.test'})).status,403);
  let r=await post('/api/forum/threads',payload,{...headers,'X-StarClip-Revision':'0'.repeat(64)});assert.equal(r.status,409);
  r=await post('/api/forum/threads',payload,headers);assert.equal(r.status,201);const thread=(await r.json()).thread;
  r=await post('/api/forum/threads/'+thread.id+'/entries',{type:'comment',text:'literal <svg onload=alert(1)>',author:'agent',agentId:'boss',clientId:'c'},headers);assert.equal(r.status,201);
  assert.equal((await r.json()).thread.entries[0].author,'owner');
  r=await post('/api/forum/threads/'+thread.id+'/handoff',{title:'Review',description:'Review',agentId:'expert',confirmed:true,dispatch:true,clientId:'h'},headers);assert.equal(r.status,400);assert.equal(engine.getState().tasks.length,0);
  assert.equal((await fetch(base+'/api/state')).status,401);r=await fetch(base+'/api/state',{headers:{Cookie}});assert.equal((await r.json()).forumThreads[0].opening,payload.body);
 }finally{await new Promise(r=>srv.close(r));await engine.close();rmSync(dir,{recursive:true,force:true})}
});
