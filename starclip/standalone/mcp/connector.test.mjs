import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from '../engine.mjs';
import {createStarclipServer} from '../server.mjs';
import {createStarClipConnector} from './connector.mjs';
const origin='https://starclip.example.test',resource=origin+'/starclip-mcp',issuer=origin+'/starclip-oauth',callback='https://chatgpt.com/connector_platform_oauth_redirect';
const scopes=['starclip.read','starclip.draft','starclip.start'];
const authHeaders={accept:'application/json, text/event-stream','Content-Type':'application/json','MCP-Protocol-Version':'2025-06-18'};
const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
async function setup(t,opts={}){
 const dir=await mkdtemp(join(tmpdir(),'starclip-mcp-'));
 const engine=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'},mockRunner:async()=>({text:'fixture only',costMicros:0}),fetchImpl:()=>assert.fail('No network provider'),...opts});
 const conn=createStarClipConnector({engine,publicOrigin:origin,redirectUris:[callback],now:opts.nowMs??Date.now});
 const server=await new Promise(r=>{const s=conn.app.listen(0,'127.0.0.1',()=>r(s))});
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await engine.close();await rm(dir,{recursive:true,force:true})});
 const api=(p,o={})=>new Promise((resolve,reject)=>{
  const body=o.body?.toString();const req=http.request({host:'127.0.0.1',port:server.address().port,path:p,method:o.method??'GET',headers:{host:new URL(origin).host,...(body?{'content-length':Buffer.byteLength(body)}:{}),...o.headers}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve(new Response([204,205,304].includes(res.statusCode)?null:Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));
  });req.on('error',reject);req.end(body);
 });
 const post=(p,data,headers={})=>api(p,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
 const form=(p,data,headers={})=>api(p,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(data)});
 const register=(redirect=callback)=>post('/starclip-oauth/register',{redirect_uris:[redirect],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});
 const authorize=(client,requested=scopes,override={})=>api('/starclip-oauth/authorize?'+new URLSearchParams({client_id:client,redirect_uri:callback,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',scope:requested.join(' '),state:'state-exact-1',resource,...override}));
 const token=(client,code,override={})=>form('/starclip-oauth/token',{grant_type:'authorization_code',client_id:client,code,code_verifier:verifier,redirect_uri:callback,resource,...override});
 const rpc=(method,params,access,override={})=>post('/starclip-mcp',{jsonrpc:'2.0',id:1,method,params},{...authHeaders,...(access?{authorization:'Bearer '+access}:{}),...override});
 let ownerApi=null;
 if(opts.ownerApi){
  const owner=createStarclipServer({engine,password:'private-integration-fixture',dataDir:dir,connectorLocal:{...conn.local,endpoint:resource}});
  await new Promise(r=>owner.listen(0,'127.0.0.1',r));t.after(async()=>{owner.closeAllConnections();await new Promise(r=>owner.close(r))});
  const base='http://127.0.0.1:'+owner.address().port;
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password:'private-integration-fixture'})});
  const cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
  ownerApi=(path,body)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json','X-CSRF-Token':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});
 }
 async function pair(requested=scopes){
  const privateCode=ownerApi?await (await ownerApi('/api/connector/pair',{scopes:requested})).json():conn.local.issuePairing({scopes:requested});
  const reg=await register();assert.equal(reg.status,201);const client=(await reg.json()).client_id;
  const invalid=await authorize(client,requested,{resource:'https://wrong.example/mcp'});assert.equal(invalid.status,302);const errRedirect=new URL(invalid.headers.get('location'));assert.equal(errRedirect.searchParams.get('iss'),issuer);assert.equal(errRedirect.searchParams.get('state'),'state-exact-1');assert(errRedirect.searchParams.has('error'));
  const page=await authorize(client,requested);assert.equal(page.status,200);
  const request=(await page.text()).match(/name="request" value="([^"]+)"/)[1];
  assert.equal((await form('/starclip-oauth/consent',{request,code:privateCode.code},{origin:'https://evil.example'})).status,403);
  const consent=await form('/starclip-oauth/consent',{request,code:privateCode.code},{origin});assert.equal(consent.status,303);
  const redirect=new URL(consent.headers.get('location'));assert.equal(redirect.origin+redirect.pathname,callback);assert.equal(redirect.searchParams.get('state'),'state-exact-1');assert.equal(redirect.searchParams.get('iss'),issuer);
  assert.equal((await form('/starclip-oauth/consent',{request,code:privateCode.code},{origin})).status,400);
  const code=redirect.searchParams.get('code');
  assert.equal((await token(client,code,{code_verifier:'a'.repeat(43)})).status,400);
  assert.equal((await token(client,code,{resource:'https://wrong.example/mcp'})).status,400);
  assert.equal((await token(client,code,{redirect_uri:'https://evil.example/callback'})).status,400);
  const exchanged=await token(client,code);assert.equal(exchanged.status,200);const credentials=await exchanged.json();
  assert.equal((await token(client,code)).status,400);
  return {client,...credentials};
 }
 async function call(name,args,access){
  const res=await rpc('tools/call',{name,arguments:args},access);
  assert.equal(res.status,200);const body=await res.json();return body.result;
 }
 return {engine,conn,api,post,form,register,authorize,token,rpc,pair,call,port:server.address().port,ownerApi};
}
test('SDK discovery, private pairing, PKCE, resource, scopes and real engine lifecycle',async t=>{
 const x=await setup(t);
 let a=await x.rpc('tools/list',{},null);assert.equal(a.status,401);assert.match(a.headers.get('www-authenticate'),/resource_metadata/);
 assert.equal((await x.register()).status,400);
 const prm=await (await x.api('/.well-known/oauth-protected-resource/starclip-mcp')).json();assert.equal(prm.resource,resource);assert.deepEqual(prm.authorization_servers,[issuer]);
 const meta=await (await x.api('/.well-known/oauth-authorization-server/starclip-oauth')).json();assert.equal(meta.issuer,issuer);assert.equal(meta.authorization_response_iss_parameter_supported,true);assert.deepEqual(meta.code_challenge_methods_supported,['S256']);
 assert.equal((await x.api('/api/state')).status,404);
 x.conn.local.issuePairing();assert.equal((await x.register('https://evil.example/callback')).status,400);
 const credentials=await x.pair(),key=credentials.access_token;
 assert.equal((await x.rpc('tools/list',{},key,{origin:'https://evil.example'})).status,403);
 assert.equal((await x.rpc('tools/list',{},key,{host:'evil.example'})).status,421);
 const init=await x.rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}},key);assert.equal(init.status,200);assert.equal((await init.json()).result.serverInfo.name,'starclip-private');
 const list=(await (await x.rpc('tools/list',{},key)).json()).result.tools;assert.deepEqual(list.map(y=>y.name).sort(),['agent_create','agent_pause','agent_update','council_create_draft','council_list','fleet_list','task_create_draft','task_list','task_start_reviewed','task_status','workflow_create_draft','workflow_list']);
 const f=await x.call('fleet_list',{},key);assert(f.structuredContent.agents.length);
 const args={title:'MCP fixture task',description:'Fixture only; no external side effects',agentId:'minion',requestId:'one'};
 const draft=await x.call('task_create_draft',args,key);assert.equal(draft.structuredContent.task.status,'backlog');
 const id=draft.structuredContent.task.id,digest=draft.structuredContent.reviewDigest;
 const replay=await x.call('task_create_draft',args,key);assert.equal(replay.structuredContent.task.id,id);
 const changed=await x.call('task_create_draft',{...args,description:'Changed'},key);assert.equal(changed.isError,true);
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},key)).isError,true);
 assert.equal(x.engine.getTask(id).status,'backlog');
 const r=x.conn.local.prepareReview(id);assert.equal(r.reviewDigest,digest);
 x.conn.local.grantReviewedTask({taskId:id,reviewDigest:digest,clientId:credentials.client});
 x.engine.setDispatchHold({held:true});assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},key)).isError,true);
 x.engine.setDispatchHold({held:false});
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},key)).isError,true);
 x.conn.local.grantReviewedTask({taskId:id,reviewDigest:digest,clientId:credentials.client});
 const started=await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},key);assert.equal(started.structuredContent.ownerReviewConsumed,true);
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},key)).isError,true);
 for(let i=0;i<50&&x.engine.getTask(id).status!=='done';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(x.engine.getTask(id).status,'done');assert.equal((await x.call('task_status',{taskId:id},key)).structuredContent.result,'fixture only');
 assert.equal(x.engine.getState().budget.spentMicros,0);
 const refresh=await x.form('/starclip-oauth/token',{grant_type:'refresh_token',client_id:credentials.client,refresh_token:credentials.refresh_token,resource});assert.equal(refresh.status,200);
 const renewed=await refresh.json();assert.equal((await x.rpc('tools/list',{},key)).status,401);
 assert.equal((await x.form('/starclip-oauth/token',{grant_type:'refresh_token',client_id:credentials.client,refresh_token:credentials.refresh_token,resource})).status,400);
 assert.equal((await x.rpc('tools/list',{},renewed.access_token)).status,401);
});
test('read-only scope, oversized body, changed review, private owner revoke',async t=>{
 const x=await setup(t),read=await x.pair(['starclip.read']);
 assert.equal((await x.call('task_create_draft',{title:'Denied',description:'Denied',agentId:'minion',requestId:'denied'},read.access_token)).isError,true);
 assert.equal((await x.rpc('tools/list',{},read.access_token)).status,200);
 assert.equal((await x.post('/starclip-mcp',{x:'z'.repeat(33000)},{...authHeaders,authorization:'Bearer '+read.access_token})).status,413);
 const all=await x.pair();
 const d=await x.call('task_create_draft',{title:'Approve then edit',description:'Original',agentId:'minion',requestId:'edit'},all.access_token);
 const {id}=d.structuredContent.task,digest=d.structuredContent.reviewDigest;
 x.conn.local.grantReviewedTask({taskId:id,reviewDigest:digest,clientId:all.client});
 x.engine.updateTask(id,{description:'Changed after review'});
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},all.access_token)).isError,true);
 assert.equal(x.engine.getTask(id).status,'backlog');
 assert.equal((await x.call('task_create_draft',{title:'Bad',description:'No',agentId:'minion',requestId:'bad',dispatch:true},all.access_token)).isError,true);
 x.conn.local.revokePairing();
 assert.equal((await x.rpc('tools/list',{},all.access_token)).status,401);
});
test('pairing, one-time mission grant and token expiry',async t=>{
 let time=Date.now();const x=await setup(t,{nowMs:()=>time});
 x.conn.local.issuePairing();time+=301000;assert.equal((await x.register()).status,400);
 const credentials=await x.pair();
 const d=await x.call('task_create_draft',{title:'Expires',description:'No dispatch',agentId:'minion',requestId:'expires'},credentials.access_token);
 const {id}=d.structuredContent.task,digest=d.structuredContent.reviewDigest;
 x.conn.local.grantReviewedTask({taskId:id,reviewDigest:digest,clientId:credentials.client});
 time+=301000;
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},credentials.access_token)).isError,true);
 assert.equal(x.engine.getTask(id).status,'backlog');
 time+=901000;assert.equal((await x.rpc('tools/list',{},credentials.access_token)).status,401);
 const refreshed=await x.form('/starclip-oauth/token',{grant_type:'refresh_token',client_id:credentials.client,refresh_token:credentials.refresh_token,resource});assert.equal(refreshed.status,200);
 const token=(await refreshed.json()).access_token;
 assert.equal((await x.rpc('tools/list',{},token)).status,200);
 time+=7*86400000;
 assert.equal((await x.rpc('tools/list',{},token)).status,401);
 assert.equal(x.conn.local.pairedClient(),null);
});
test('stale bearer held request cannot draft or consume reviewed start after token rotation',async t=>{
 const x=await setup(t),first=await x.pair();
 const d=await x.call('task_create_draft',{title:'Reviewed but stale token',description:'Do not run',agentId:'minion',requestId:'stale-start'},first.access_token);
 const {id}=d.structuredContent.task,digest=d.structuredContent.reviewDigest;
 x.conn.local.grantReviewedTask({taskId:id,reviewDigest:digest,clientId:first.client});
 async function held(name,args,old){
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
  let req;const done=new Promise((resolve,reject)=>{
   req=http.request({host:'127.0.0.1',port:x.port,path:'/starclip-mcp',method:'POST',headers:{host:new URL(origin).host,...authHeaders,authorization:'Bearer '+old.access_token,'content-length':Buffer.byteLength(body)}},res=>{
    const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));
   });req.on('error',reject);req.write(body.slice(0,1));
  });
  await new Promise(r=>setTimeout(r,150));
  const refresh=await x.form('/starclip-oauth/token',{grant_type:'refresh_token',client_id:first.client,refresh_token:old.refresh_token,resource});
  assert.equal(refresh.status,200);assert.equal((await x.rpc('tools/list',{},old.access_token)).status,401);
  req.end(body.slice(1));const result=await done;
  assert(result.status===401||JSON.parse(result.body).result?.isError===true);
  return refresh.json();
 }
 const second=await held('task_create_draft',{title:'Old token draft',description:'Denied',agentId:'minion',requestId:'old-access-race'},first);
 assert.equal(x.engine.getState().tasks.length,1);
 const third=await held('task_start_reviewed',{taskId:id,reviewDigest:digest},second);
 assert.equal(x.engine.getTask(id).status,'backlog');
 // Held stale request cannot consume the exact private grant either.
 assert.equal((await x.call('task_start_reviewed',{taskId:id,reviewDigest:digest},third.access_token)).structuredContent.ownerReviewConsumed,true);
});

test('authenticated owner HTTP pairing and grant drives actual connector mock mission',async t=>{
 const x=await setup(t,{ownerApi:true}),linked=await x.pair(),access=linked.access_token;
 const info=await (await x.ownerApi('/api/connector')).json();assert.equal(info.paired.clientId,linked.client);
 const d=await x.call('task_create_draft',{title:'Integrated owner review',description:'Synthetic mission',agentId:'minion',requestId:'owner-http'},access);
 const id=d.structuredContent.task.id;
 const review=await (await x.ownerApi('/api/connector/review?taskId='+id)).json();
 assert.equal(review.reviewDigest,d.structuredContent.reviewDigest);
 const granted=await x.ownerApi('/api/connector/grant',{taskId:id,reviewDigest:review.reviewDigest,clientId:linked.client,confirmed:true});
 assert.equal(granted.status,200);assert.equal(x.engine.getTask(id).status,'backlog');
 const result=await x.call('task_start_reviewed',{taskId:id,reviewDigest:review.reviewDigest},access);
 assert.equal(result.structuredContent.ownerReviewConsumed,true);
 for(let i=0;i<50&&x.engine.getTask(id).status!=='done';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(x.engine.getTask(id).status,'done');assert.equal(x.engine.getState().budget.spentMicros,0);
 const revoke=await x.ownerApi('/api/connector/revoke',{confirmed:true});assert.equal(revoke.status,200);assert.equal((await x.rpc('tools/list',{},access)).status,401);
});

test('owner-scoped fleet management and agreed workflow drafts, with independent reviewed starts',async t=>{
 const x=await setup(t,{ownerApi:true});
 const canRead=await x.pair(['starclip.read']);
 const newAgent={name:'Web QA',role:'Reviewer',division:'Web Will Work',model:'openai/gpt-4.1-mini',systemPrompt:'Check provided evidence. Do not pretend to browse.',requestId:'agent-one'};
 const no=await x.call('agent_create',newAgent,canRead.access_token);assert.equal(no.isError,true);
 assert.equal((await x.call('workflow_create_draft',{title:'Forbidden',requestId:'denied',steps:[{title:'Bad',description:'No',agentId:'minion'}]},canRead.access_token)).isError,true);
 const mgr=await x.pair([...scopes,'starclip.agents','starclip.workflows']);
 const key=mgr.access_token;
 const made=await x.call('agent_create',newAgent,key);assert.equal(made.isError,undefined);const id=made.structuredContent.agent.id;
 assert.equal((await x.call('agent_create',newAgent,key)).structuredContent.agent.id,id);
 assert.equal((await x.call('agent_create',{...newAgent,name:'Different name'},key)).isError,true);
 assert.equal((await x.call('agent_create',{...newAgent,requestId:'invalid',name:'Another',model:'openrouter/auto'},key)).isError,true);
 const edited=await x.call('agent_update',{agentId:id,role:'Quality Reviewer'},key);assert.equal(edited.structuredContent.agent.role,'Quality Reviewer');
 const wargs={title:'Approved business workflow',requestId:'flow-one',steps:[{title:'Build brief',description:'Create requirements from supplied facts',agentId:'minion'},{title:'Independent review',description:'Review the prior output and list unknowns',agentId:id}]};
 const flow=await x.call('workflow_create_draft',wargs,key);assert.equal(flow.isError,undefined);
 const ids=flow.structuredContent.tasks.map(t=>t.id);assert.equal(ids.length,2);assert.equal(x.engine.getTask(ids[1]).dependsOn,ids[0]);assert.equal(x.engine.getTask(ids[0]).status,'backlog');
 assert.deepEqual((await x.call('workflow_create_draft',wargs,key)).structuredContent.tasks.map(t=>t.id),ids);
 assert.equal((await x.call('workflow_create_draft',{...wargs,title:'Changed'},key)).isError,true);
 assert.equal((await x.call('task_status',{taskId:ids[1]},key)).structuredContent.reviewDigest,null);
 assert.equal((await x.call('workflow_list',{},key)).structuredContent.workflows.length,1);
 const first=(await x.call('task_status',{taskId:ids[0]},key)).structuredContent.reviewDigest;
 assert.equal((await x.call('task_start_reviewed',{taskId:ids[0],reviewDigest:first},key)).isError,true);
 x.conn.local.grantReviewedTask({taskId:ids[0],reviewDigest:first,clientId:mgr.client});
 assert.equal((await x.call('task_start_reviewed',{taskId:ids[0],reviewDigest:first},key)).structuredContent.ownerReviewConsumed,true);
 for(let i=0;i<50&&x.engine.getTask(ids[0]).status!=='done';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(x.engine.getTask(ids[0]).status,'done');assert.equal(x.engine.getTask(ids[1]).status,'backlog');
 const second=(await x.call('task_status',{taskId:ids[1]},key)).structuredContent.reviewDigest;assert(second);
 const p=await x.call('agent_pause',{agentId:id,paused:true},key);assert.equal(p.structuredContent.agent.paused,true);
 assert.equal((await x.call('task_status',{taskId:ids[1]},key)).structuredContent.reviewDigest,null);
 await x.call('agent_pause',{agentId:id,paused:false},key);
 const review=x.conn.local.prepareReview(ids[1]);assert.equal(review.prior.id,ids[0]);assert(review.prior.result);
 // A created OpenRouter agent is intentionally not executable by the mock test engine.
 const fixture=await x.call('workflow_create_draft',{title:'Mock two-step chain',requestId:'mockchain',steps:[{title:'Fixture first',description:'Fixture only',agentId:'minion'},{title:'Fixture second',description:'Fixture only',agentId:'boss'}]},key);
 for(const step of fixture.structuredContent.tasks){
  const check=x.conn.local.prepareReview(step.id);
  x.conn.local.grantReviewedTask({taskId:step.id,reviewDigest:check.reviewDigest,clientId:mgr.client});
  const started=await x.call('task_start_reviewed',{taskId:step.id,reviewDigest:check.reviewDigest},key);assert.equal(started.structuredContent?.ownerReviewConsumed,true);
  for(let i=0;i<50&&x.engine.getTask(step.id).status!=='done';i++)await new Promise(r=>setTimeout(r,10));assert.equal(x.engine.getTask(step.id).status,'done');
 }
});
 
test('durable scoped OAuth session across restart; refresh rotation and revoke persist',async t=>{
 const {createPairingProvider}=await import('./oauth.mjs');
 const dir=await mkdtemp(join(tmpdir(),'starclip-pair-durable-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const storageFile=join(dir,'oauth-private.json'),opts={resource:new URL(resource),issuer:new URL(issuer),redirectUris:[callback],storageFile};
 let p=createPairingProvider(opts);
 const pairing=p.issuePairing({scopes:[...scopes,'starclip.agents','starclip.workflows']});
 const client=p.provider.clientsStore.registerClient({client_id:'fixture-client',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});
 let html='';await p.provider.authorize(client,{scopes:[...scopes,'starclip.agents','starclip.workflows'],resource:new URL(resource),redirectUri:callback,state:'fixture',codeChallenge:challenge},{status(){return this},type(){return this},send(s){html=s}});
 const request=html.match(/name="request" value="([^"]+)"/)[1],u=new URL(p.consent({request,code:pairing.code}));
 const first=await p.provider.exchangeAuthorizationCode(client,u.searchParams.get('code'),verifier,callback,new URL(resource));
 p=createPairingProvider(opts);
 assert.equal(p.current().clientId,client.client_id);assert.equal(p.authenticateNow(first.access_token).clientId,client.client_id);
 const c=p.provider.clientsStore.getClient(client.client_id);assert(c);
 const second=await p.provider.exchangeRefreshToken(c,first.refresh_token,undefined,new URL(resource));
 p=createPairingProvider(opts);
 assert.throws(()=>p.authenticateNow(first.access_token));assert(p.authenticateNow(second.access_token));
 await assert.rejects(p.provider.exchangeRefreshToken(p.provider.clientsStore.getClient(client.client_id),first.refresh_token,undefined,new URL(resource)));
 p=createPairingProvider(opts);assert.equal(p.current(),null);assert.throws(()=>p.authenticateNow(second.access_token));
 const fs=await import('node:fs/promises');assert.equal((await fs.stat(storageFile)).mode&0o077,0);
 const stored=await fs.readFile(storageFile,'utf8');assert(!stored.includes(first.access_token)&&!stored.includes(first.refresh_token)&&!stored.includes(second.access_token)&&!stored.includes(pairing.code));
});

test('remote council drafts are paginated, validated, idempotent, and never dispatch',async t=>{
 let runs=0;
 const x=await setup(t,{mockRunner:async()=>{runs++;return {text:'fixture',costMicros:0}}});
 const reader=await x.pair(['starclip.read']);
 const args={title:'Council fixture',description:'Consider the alternatives',agentAId:'boss',agentBId:'minion',rounds:2,summarizerId:'expert',requestId:'council-one'};
 assert.equal((await x.call('council_create_draft',args,reader.access_token)).isError,true);
 assert.equal((await x.call('council_list',{},reader.access_token)).structuredContent.councils.length,0);
 const mgr=await x.pair([...scopes,'starclip.workflows']),key=mgr.access_token;
 for(const bad of [{...args,rounds:4},{...args,agentBId:'boss'},{...args,agentAId:'missing'},{...args,dispatch:true},{...args,confirmed:true},{...args,title:' '}]){
  const result=await x.call('council_create_draft',bad,key);
  assert.equal(result.isError,true);
 }
 x.engine.updateAgent('expert',{harness:'codex'});
 assert.equal((await x.call('council_create_draft',args,key)).isError,true);
 x.engine.updateAgent('expert',{harness:'mock'});
 x.engine.pauseAgent('expert',{paused:true});
 assert.equal((await x.call('council_create_draft',args,key)).isError,true);
 x.engine.pauseAgent('expert',{paused:false});
 const result=await x.call('council_create_draft',args,key);
 assert.equal(result.isError,undefined);
 const draft=result.structuredContent;
 assert.equal(draft.startRequiresOwnerReview,true);
 assert.equal(draft.dispatch,false);
 const id=draft.council.id,ids=draft.council.taskIds;
 assert.equal(ids.length,5);
 assert.equal(draft.council.status,'backlog');
 assert.deepEqual((await x.call('council_create_draft',args,key)).structuredContent.council.taskIds,ids);
 assert.equal((await x.call('council_create_draft',{...args,description:'Changed'},key)).isError,true);
 const project=x.engine.createProject({name:'Council client project'});
 assert.equal((await x.call('council_create_draft',{...args,title:'Invalid project',requestId:'invalid',projectId:'missing'},key)).isError,true);
 const other=await x.call('council_create_draft',{...args,title:'Council two',requestId:'two',rounds:1,projectId:project.id},key);
 assert.equal(other.structuredContent.council.taskIds.length,3);assert.equal(other.structuredContent.council.projectId,project.id);assert(other.structuredContent.council.taskIds.every(tid=>x.engine.getTask(tid).projectId===project.id));
 const first=(await x.call('council_list',{limit:1},key)).structuredContent;
 assert.equal(first.councils.length,1);assert.equal(first.nextOffset,1);
 const second=(await x.call('council_list',{offset:1,limit:1},key)).structuredContent;
 assert.equal(second.councils[0].id,id);assert.equal(second.nextOffset,null);
 assert.equal((await x.call('council_list',{limit:51},key)).isError,true);
 for(const tid of ids){
  const task=x.engine.getTask(tid);assert.equal(task.status,'backlog');
  assert.equal((await x.call('task_status',{taskId:tid},key)).structuredContent.reviewDigest,null);
  assert.equal((await x.call('task_start_reviewed',{taskId:tid,reviewDigest:'a'.repeat(64)},key)).isError,true);
 }
 assert.equal(runs,0);assert.equal(x.engine.getState().budget.spentMicros,0);
});
