import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createEngine} from './engine.mjs';
const wait=async f=>{for(let i=0;i<300;i++){if(f())return;await new Promise(r=>setTimeout(r,30))}throw Error('wait timed out')};
// Protocol fixture for runtime startup, guard and proxy admission. It makes no
// external calls; the real StarClip runner and engine process all reservations,
// provider admissions, cost receipts, and completion states.
const sidecar=String.raw`const http=require('node:http');
const s=http.createServer(async(req,res)=>{
 if(req.url==='/'){res.writeHead(403);return res.end()}
 if(req.headers['x-starnet-token']!==process.env.STARNET_API_TOKEN){res.writeHead(403);return res.end()}
 if(req.url==='/api/health'){return res.end('ok')}
 if(req.url!=='/api/run'){res.writeHead(404);return res.end()}
 try{
  let chunks=[];for await(const c of req)chunks.push(c);const b=JSON.parse(Buffer.concat(chunks).toString());
  const r=await fetch(b.baseUrl+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+b.key,'Content-Type':'application/json'},body:JSON.stringify({model:b.model,messages:b.messages})});
  if(!r.ok){res.writeHead(502);return res.end()}
  let text='',cost=null;for(const line of (await r.text()).split('\n'))if(line.startsWith('data: ')&&line.trim()!=='data: [DONE]'){
   const x=JSON.parse(line.slice(6));text+=x.choices?.[0]?.delta?.content??'';if(x.usage)cost=x.usage.cost;
  }
  res.end(JSON.stringify({name:'agent.token',payload:{delta:text}})+'\n'+JSON.stringify({name:'agent.run.end',payload:{reason:'done',usd:cost,runId:'fixture-run'}})+'\n');
 }catch{res.writeHead(502);res.end()}
});s.listen(Number(process.env.STARNET_PORT),'127.0.0.1',()=>console.log('Open in your browser: fixture only'));`;

const model='openai/gpt-4o-mini',meta={id:model,context_length:16384,pricing:{prompt:'0.000001',completion:'0.000001'},architecture:{output_modalities:['text']}};
const response=cost=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'fixture only'}}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],usage:{cost}})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
async function setup(limitRemaining=10){
 const root=await mkdtemp(join(tmpdir(),'starclip-multi-paid-'));await mkdir(join(root,'runtime','sidecar'),{recursive:true});await writeFile(join(root,'runtime','sidecar','index.js'),sidecar);
 const pending=[],calls=[];
 const env={STARCLIP_MODE:'openrouter',STARCLIP_RUNTIME_BACKEND:'starnet',STARCLIP_TEXT_BACKEND:'starnet-sidecar',STARCLIP_STARNET_ROOT:join(root,'runtime'),OPENROUTER_API_KEY:'not-a-real-key',STARCLIP_OPENROUTER_KEY_CAP_CONFIRMED:'1',STARCLIP_OPENROUTER_PLUGINS_DISABLED_CONFIRMED:'1'};
 const fetchImpl=async(url,opts)=>{
  if(url.endsWith('/key'))return Response.json({data:{limit:10,limit_remaining:limitRemaining,limit_reset:null,include_byok_in_limit:true,is_management_key:false}});
  if(url.endsWith('/models'))return Response.json({data:[meta]});
  if(url.endsWith('/endpoints'))return Response.json({data:{id:model,endpoints:[{tag:'openai',context_length:16384,max_completion_tokens:4096,supported_parameters:['max_tokens'],pricing:meta.pricing}]}});
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  const b=JSON.parse(opts.body);calls.push(b.messages[1].content.split('\n')[0]);return new Promise(r=>pending.push(cost=>r(response(cost))));
 };
 const e=await createEngine({dataDir:join(root,'data'),env,fetchImpl});
 const jobs=['A','B','C','D'].map((name,i)=>{const p=e.createProject({name});const a=e.createAgent({name:'fixture '+name,role:'QA',harness:'openrouter',model});return e.createTask({title:name,agentId:a.id,projectId:p.id,dispatch:true})});
 const close=async()=>{for(const r of pending)r(.001);await e.close();await rm(root,{recursive:true,force:true})};
 return {e,jobs,calls,pending,close};
}
test('three independent paid slots through actual adapter; fourth is blocked; uncertain charge freezes further submission',async()=>{
 const {e,jobs,calls,pending,close}=await setup();
 try{
  await wait(()=>pending.length===3);assert.equal(new Set(calls).size,3);
  assert.equal(e.getState().instance.activePaid,3);
  assert.equal(e.getTask(jobs[3].id).status,'queued');
  assert.ok(e.getState().budget.reservedMicros>0);assert.equal(e.getState().budget.spentMicros,0);
  const breach=calls.indexOf('A');assert.ok(breach>=0);pending[breach](1);
  await wait(()=>e.getTask(jobs[0].id).status==='needs_review'&&e.getTask(jobs[3].id).status==='backlog');
  assert.equal(e.getState().budget.uncertain,true);assert.equal(calls.length,3);
  pending.forEach((r,i)=>{if(i!==breach)r(.001)});await wait(()=>e.getState().instance.activePaid===0);
  assert.equal(calls.length,3);assert.equal(e.getState().budget.spentMicros,1_002_000);assert.equal(e.getState().budget.reservedMicros,0);
  assert.throws(()=>e.startTask(jobs[3].id),/Unresolved provider charge/);
 }finally{await close()}
});
test('concurrent workers cannot over-reserve against verified remaining provider budget',async()=>{
 const {e,jobs,calls,pending,close}=await setup(.04);
 try{
  await wait(()=>pending.length===1&&jobs.filter(t=>e.getTask(t.id).status==='failed').length===3);
  assert.equal(calls.length,1);assert.ok(e.getState().budget.reservedMicros>0&&e.getState().budget.reservedMicros<=40_000);
  pending[0](.001);await wait(()=>e.getState().instance.activePaid===0);
  assert.equal(e.getState().budget.spentMicros,1000);assert.equal(e.getState().budget.reservedMicros,0);
  assert.equal(e.getState().budget.uncertain,false);
 }finally{await close()}
});
