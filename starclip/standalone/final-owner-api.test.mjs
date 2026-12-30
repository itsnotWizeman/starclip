import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from './engine.mjs';
import {createStarclipServer} from './server.mjs';
import {pdfExtractionAvailable} from './document-workbench.mjs';
import {DEMO_BRIEF} from './web-starter.mjs';
const PASSWORD='owner-api-audit-fixture-password';
const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('Fixture did not settle');};
async function fixture(t,options={}){
 const dataDir=await mkdtemp(join(tmpdir(),'sc-owner-api-audit-'));
 const engine=await createEngine({dataDir,env:{STARCLIP_MODE:'mock'},fetchImpl:()=>assert.fail('External calls forbidden'),...options});
 const server=createStarclipServer({engine,password:PASSWORD,dataDir});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await engine.close();await rm(dataDir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const postRaw=(p,body,headers={})=>fetch(base+p,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
 const login=await postRaw('/api/login',{password:PASSWORD});assert.equal(login.status,200);
 const Cookie=login.headers.get('set-cookie').split(';')[0],csrf=(await login.json()).csrf;
 return {engine,dataDir,base,Cookie,csrf,postRaw,get:p=>fetch(base+p,{headers:{Cookie}}),post:(p,b,headers={})=>postRaw(p,b,{Cookie,'X-CSRF-Token':csrf,...headers})};
}
function tinyPDF(){
 let out='%PDF-1.4\n',offsets=[0];const content='BT /F1 12 Tf 10 10 Td (Fixture text) Tj ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 80] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
 for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${obj}\nendobj\n`;}const start=Buffer.byteLength(out);out+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;return Buffer.from(out).toString('base64');
}

test('owner API authorization, exact large document input, bounded concurrent PDF work, research no retrieval and metadata trace',async t=>{
 const x=await fixture(t);
 // All new owner APIs require the authenticated session, not just UI controls.
 for(const p of ['/api/tool-hub','/api/mission-plans','/api/project-intelligence','/api/execution-policy','/api/execution-trace','/api/improvement-lab','/api/council-panels/test'])
  assert.equal((await fetch(x.base+p)).status,401,p);
 for(const p of ['/api/documents/analyze','/api/research/compile','/api/council-panels','/api/improvement-lab/proposal','/api/project-intelligence/memory','/api/mission-plans'])
  assert.equal((await x.postRaw(p,{confirmed:true})).status,401,p);
 for(const p of ['/api/documents/analyze','/api/research/compile','/api/council-panels','/api/improvement-lab/decision'])
  assert.equal((await x.postRaw(p,{confirmed:true},{Cookie:x.Cookie})).status,403,p);
 assert.equal((await x.post('/api/documents/analyze',{confirmed:true,filename:'x.txt',encoding:'utf8',content:'test'},{Origin:'https://evil.test'})).status,403);
 const hub=(await (await x.get('/api/tool-hub')).json());assert(hub.tools.some(y=>y.id==='document_analyze'&&y.providerCallRequired===false));
 const content=Buffer.alloc(1024*1024,0x20).toString('base64');
 const large=await x.post('/api/documents/analyze',{confirmed:true,filename:'large.txt',encoding:'base64',content});
 assert.equal(large.status,200);assert.equal((await large.json()).analysis.source.bytes,1024*1024);
 assert.equal((await x.post('/api/documents/analyze',{confirmed:true,filename:'too-large.txt',encoding:'base64',content:Buffer.alloc(1024*1024+1).toString('base64')})).status,413);
 assert.equal((await x.post('/api/documents/analyze',{confirmed:true,filename:'too-large.txt',encoding:'utf8',content:'x'.repeat(1500*1024)})).status,413);
 assert.equal((await x.post('/api/research/compile',{confirmed:true,nodes:'x'.repeat(65536)})).status,413,'non-document POST remains 64KiB');
 if(pdfExtractionAvailable()){
  const pdf={confirmed:true,filename:'fixture.pdf',encoding:'base64',content:tinyPDF()};
  const results=await Promise.all(Array.from({length:8},()=>x.post('/api/documents/analyze',pdf)));
  const codes=results.map(r=>r.status);assert(codes.includes(200));assert(codes.includes(429),'concurrency cap must deny excess PDF work');
  assert(codes.every(c=>[200,429].includes(c)));await Promise.all(results.map(r=>r.arrayBuffer()));
  assert.equal((await x.post('/api/documents/analyze',pdf)).status,200,'slots released');
 }
 const compile={confirmed:true,nodes:[{id:'node',question:'Question',sources:[{id:'s',url:'https://example.org/a',title:'Exact source'}],claims:[{text:'Owner-supplied claim',sourceIds:['s']}]}]};
 const compiled=await x.post('/api/research/compile',compile);assert.equal(compiled.status,200);const {evidence}=await compiled.json();assert.equal(evidence.sourceAccess,'not_checked');assert.equal(evidence.factualTruth,'not_verified');
 assert.equal((await x.post('/api/research/compile',{...compile,nodes:[{...compile.nodes[0],sources:[{id:'s',url:'http://127.0.0.1/',title:'Private'}]}]})).status,400);
 assert.equal((await x.post('/api/research/compile',{...compile,confirmed:false})).status,400);
 const p=await x.post('/api/council-panels',{title:'Council fixture',description:'PRIVATE_PANEL_BRIEF_FIXTURE',advisorIds:['expert','balanced'],chairId:null,clientId:'audit:panel',evidenceRefs:[],confirmed:true});
 assert.equal(p.status,201);const {workflow}=await p.json(),panel=await (await x.get('/api/council-panels/'+workflow.id)).json();assert.equal(panel.status,'pending');assert.equal(panel.ownerDecisionRequired,true);
 const trace=await (await x.get('/api/execution-trace?workflowId='+workflow.id)).json();assert.equal(trace.metadataOnly,true);assert.equal(trace.retainedTaskCount,2);assert(!JSON.stringify(trace).includes('PRIVATE_PANEL_BRIEF_FIXTURE'));assert.equal(x.engine.getState().budget.spentMicros,0);
});

test('real owner Improvement Lab route verifies source proof and never auto-applies or executes',async t=>{
 const x=await fixture(t),p=x.engine.createProject({name:'Improvement owner route fixture'});
 const built=x.engine.buildLocalWebsite({confirmed:true,brief:{...DEMO_BRIEF,headline:'Verified private fixture'},clientId:'owned-site-fixture',agentId:'boss',projectId:p.id});
 const before=await (await x.get('/api/improvement-lab')).json();
 const source=before.eligibleTasks.find(z=>z.taskId===built.id);assert(source?.sourceEligible);
 const body={confirmed:true,projectId:p.id,targetType:'skill_method',targetId:'public-citation-evidence',baselineSummary:'Existing method',proposedChange:'Review private artifacts first',acceptanceCases:[{id:'a',label:'Case one',expected:'artifact_verified'}],holdoutCases:[{id:'h',label:'Separate case',expected:'artifact_verified'}],source:{taskId:built.id,reference:source.proof.reference,proofDigest:source.proof.proofDigest}};
 const bad=await x.post('/api/improvement-lab/proposal',{...body,source:{...body.source,proofDigest:'a'.repeat(64)}});assert.equal(bad.status,400);const fake=await x.post('/api/improvement-lab/proposal',{...body,source:{...body.source,reference:'artifact:'+'a'.repeat(64),proofDigest:'a'.repeat(64)}});assert.equal(fake.status,409);
 const made=await x.post('/api/improvement-lab/proposal',body);assert.equal(made.status,200);const proposal=(await made.json()).proposal;assert.equal(proposal.status,'draft');
 const decision=await x.post('/api/improvement-lab/decision',{confirmed:true,id:proposal.id,expectedDigest:proposal.digest,status:'accepted',reason:'No verified comparisons yet'});assert.equal(decision.status,409);
 const state=await (await x.get('/api/improvement-lab')).json();const found=state.proposals.find(z=>z.id===proposal.id);assert.equal(found.status,'draft');assert.equal(found.applied,false);assert.equal(x.engine.getState().budget.spentMicros,0);
});

test('actual receipt records provider-reported token counts only; malformed counts omitted and trace contains no prompts or generation IDs',async t=>{
 const model='openai/gpt-4o-mini',pricing={prompt:'0.000001',completion:'0.000002'},fakeKey='fixture-key-not-real';let sent=0;
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',OPENROUTER_API_KEY:fakeKey,STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async url=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:10,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[{id:model,context_length:16384,pricing,architecture:{output_modalities:['text']}}]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:8192,supported_parameters:['max_tokens','tools','tool_choice'],pricing}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');const i=++sent;
  return Response.json({id:'gen-token-fixture-'+i,choices:[{message:{role:'assistant',content:'Fixture output, no real work'},finish_reason:'stop'}],usage:{cost:0.005,prompt_tokens:i===1?27:-1,completion_tokens:i===1?11:'wrong'}});
 };
 const x=await fixture(t,{env,fetchImpl});
 const first=x.engine.createTask({title:'Token receipt fixture',description:'PRIVATE_PROMPT_SENTINEL',agentId:'boss',dispatch:true});
 const second=x.engine.createTask({title:'Malformed token count fixture',description:'PRIVATE_PROMPT_SENTINEL',agentId:'boss',dispatch:true});
 await wait(()=>[first,second].every(y=>x.engine.getTask(y.id).status==='done'&&!x.engine.getTask(y.id).workerActive));
 const raw1=await readFile(join(x.dataDir,'workspaces',first.id,'provider-receipt.json'),'utf8'),raw2=await readFile(join(x.dataDir,'workspaces',second.id,'provider-receipt.json'),'utf8');
 assert.deepEqual(JSON.parse(raw1).providerUsage,{inputTokens:27,outputTokens:11});assert.equal(JSON.parse(raw2).providerUsage,undefined);
 for(const raw of [raw1,raw2]){assert(!raw.includes(fakeKey));assert(!raw.includes('PRIVATE_PROMPT_SENTINEL'));}
 const policy=await (await x.get('/api/execution-policy')).json();assert.equal(policy.summary.global.inputTokens,27);assert.equal(policy.summary.global.outputTokens,11);assert.equal(policy.summary.global.reportedTokenTaskCount,1);assert.equal(policy.summary.global.spentMicros,10000);
 const trace=JSON.stringify(await (await x.get('/api/execution-trace')).json());assert(!trace.includes('PRIVATE_PROMPT_SENTINEL'));assert(!trace.includes('gen-token-fixture'));assert(!trace.includes(fakeKey));assert.equal(sent,2);
});
