// One execution adapter, no independent scheduler. The original engine reserves spending first.
// Text-only until a separate containment boundary for arbitrary tools is proven.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {modelProfile} from './model-profiles.mjs';
const maxBody=256_000, maxStream=2_000_000;
const notSubmitted=message=>Object.assign(Error(message),{runtimeNoSubmission:true});
const origin='https://openrouter.ai/api/v1/chat/completions';
const listen=s=>new Promise((ok,no)=>{s.once('error',no);s.listen(0,'127.0.0.1',ok)});
async function readBody(req){let n=0;const chunks=[];for await(const c of req){n+=c.length;if(n>maxBody)throw Error('body limit');chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
export async function runStarNetText({payload,modelMetadata,apiKey,runtimeRoot,workspaceDir,signal,fetchImpl=globalThis.fetch,admit}){
 const profile=modelProfile(payload?.model);
 if(!profile||!Array.isArray(payload.messages)||payload.messages.length!==2||payload.messages.some(m=>typeof m.content!=='string')||!Number.isInteger(payload.max_tokens)||payload.max_tokens<1||payload.max_tokens>2048||payload?.provider?.allow_fallbacks!==false||!Array.isArray(payload.provider.only)||payload.provider.only.join(',')!==profile.provider||profile.disableReasoning&&payload.reasoning?.enabled!==false)throw notSubmitted('Unsupported approved payload');
 if(!path.isAbsolute(runtimeRoot||'')||!path.isAbsolute(workspaceDir||'')||!(await fs.stat(path.join(runtimeRoot,'sidecar/index.js')).catch(()=>null))?.isFile())throw notSubmitted('StarNet runtime unavailable');
 if(typeof admit!=='function'||!apiKey||!modelMetadata||modelMetadata.id!==payload.model||signal.aborted)throw notSubmitted('Missing provider readiness');
 await fs.mkdir(workspaceDir,{recursive:true,mode:0o700});
 const work=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-runtime-'));
 const token=randomBytes(32).toString('hex'),proxyKey='sk-or-v1-'+randomBytes(32).toString('hex');
 let accepting=true,sent=false,providerStatus=null,providerText='',providerCost=null,child,log='',runEnd=null,success=false,generationId=null,phase='runtime-start',providerCompleted=false,sawDone=false;
 const requestHash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
 async function persistAdmission(){const dest=path.join(workspaceDir,'provider-admission.json'),tmp=dest+'.next';const h=await fs.open(tmp,'wx',0o600);try{await h.writeFile(JSON.stringify({model:payload.model,requestHash,generationId,at:new Date().toISOString()}));await h.sync()}finally{await h.close()}await fs.rename(tmp,dest);const dir=await fs.open(workspaceDir,'r');try{await dir.sync()}finally{await dir.close()}}
 const proxy=http.createServer(async(req,res)=>{
  const u=req.url?.split('?')[0];
  if(req.method==='GET'&&u==='/api/v1/models'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[modelMetadata]}))}
  if(req.method!=='POST'||u!=='/api/v1/chat/completions'||!accepting||sent||req.headers.authorization!=='Bearer '+proxyKey){res.writeHead(403);return res.end('Denied')}
  try{
   const body=await readBody(req);
   const approvedText=m=>typeof m.content==='string'?m.content:Array.isArray(m.content)&&m.content.length<=8&&m.content.every(x=>x&&x.type==='text'&&typeof x.text==='string')?m.content.map(x=>x.text).join(''):null;
   if(!accepting||sent||signal.aborted||body.model!==payload.model||!Array.isArray(body.messages)||!body.messages.some(m=>m.role==='user'&&approvedText(m)===payload.messages[1].content)){res.writeHead(400);return res.end('Invalid runtime submission')}
   phase='provider-admission';await persistAdmission();if(!accepting||sent||signal.aborted)throw notSubmitted('Provider request no longer admissible');admit();sent=true;phase='provider-stream';
   // Only the already approved owner payload can cross the provider boundary. No runtime-added tools, fallback or context.
   const approved={...payload,stream:true,stream_options:{include_usage:true}};
   const response=await fetchImpl(origin,{method:'POST',headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:JSON.stringify(approved),redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])});
   providerStatus=response.status;
   const headerId=response.headers.get('x-generation-id');if(typeof headerId==='string'&&/^gen-[A-Za-z0-9_.-]{1,155}$/.test(headerId)){generationId=headerId;await persistAdmission();}
   if(!response.ok){await response.body?.cancel();res.writeHead(response.status,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{message:'Provider rejected request'}}))}
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   let n=0,lineBuffer='';const decoder=new TextDecoder();
   async function parseLine(line){
    if(line.trim()==='data: [DONE]'){sawDone=true;return}if(!line.startsWith('data: '))return;
    const event=JSON.parse(line.slice(6));const text=event.choices?.[0]?.delta?.content;if(typeof text==='string')providerText+=text;
    if(typeof event.id==='string'&&/^[A-Za-z0-9_.-]{1,160}$/.test(event.id)){if(generationId&&generationId!==event.id)throw Error('Generation identifier changed');if(!generationId){generationId=event.id;await persistAdmission()}}
    if(event.usage&&Number.isFinite(event.usage.cost)&&event.usage.cost>=0)providerCost=event.usage.cost;
   }
   for await(const c of response.body){n+=c.length;if(n>maxStream)throw Error('stream limit');lineBuffer+=decoder.decode(c,{stream:true});const lines=lineBuffer.split('\n');lineBuffer=lines.pop();for(const line of lines)await parseLine(line.trimEnd());res.write(c)}
   lineBuffer+=decoder.decode();if(lineBuffer.trim())await parseLine(lineBuffer.trimEnd());providerCompleted=sawDone&&Number.isFinite(providerCost)&&providerCost>=0;res.end();phase='runtime-result';
  }catch {if(!res.headersSent)res.writeHead(sent?502:403);res.end('Runtime provider failed or was withheld')}
 });
 const cleanup=()=>{accepting=false;if(child&&child.exitCode===null)child.kill('SIGTERM');proxy.closeAllConnections()};
 signal.addEventListener('abort',cleanup,{once:true});
 try{
  await listen(proxy);const reserve=http.createServer();await listen(reserve);const port=reserve.address().port;await new Promise(r=>reserve.close(r));
  if(signal.aborted)throw notSubmitted('Cancelled before runtime startup');
  const proxyBase='http://127.0.0.1:'+proxy.address().port+'/api/v1';
  const env={PATH:process.env.PATH,HOME:work,XDG_DATA_HOME:work,STARCLIP_HEADLESS_MODE:'pilot',STARNET_PARENT_PID:String(process.pid),STARNET_WORKSPACES:path.join(work,'workspace'),
   STARNET_PORT:String(port),STARNET_API_TOKEN:token,STARNET_OPENROUTER_BASE:proxyBase,STARNET_CLOUD_URL:'',STARNET_CREDITS_URL:'',
   STARNET_LIVE_PRICES:'0',STARNET_CRON_ENABLED:'0',STARNET_NIGHTSHIFT_ENABLED:'0',STARNET_EDGE_TTS:'0',STARNET_EDGE_TTS_PROBE:'0',
   STARNET_MAX_ITERS:'1',STARNET_MAX_CONCURRENT_AGENTS:'1',STARNET_BUDGET_PER_RUN:'10',STARNET_BUDGET_PER_AGENT:'10',STARNET_BUDGET_PER_DAY:'10',STARNET_BUDGET_GLOBAL:'10',
   STARNET_REFLECT:'0',STARNET_SCOUT:'0',STARNET_QUEST_REFRESH:'0',STARNET_THREAD_MINE:'0',STARNET_SKILL_CURATOR:'0'};
  child=spawn(process.execPath,['sidecar/index.js'],{cwd:runtimeRoot,env,stdio:['ignore','pipe','pipe']});
  child.on('error',()=>{});for(const s of [child.stdout,child.stderr])s.on('data',c=>{log=(log+c.toString()).slice(-4000)});
  const base='http://127.0.0.1:'+port,headers={'x-starnet-token':token,origin:base};
  let ready=false;
  for(let i=0;i<100&&!signal.aborted&&child.exitCode===null;i++){try{if(log.includes('Open in your browser:')&&(await fetch(base+'/api/health',{headers,signal:AbortSignal.timeout(500)})).ok){ready=true;break}}catch{}await delay(100)}
  phase='runtime-guard';if(!ready||signal.aborted||(await fetch(base+'/',{signal:AbortSignal.timeout(1000)})).status!==403)throw Error('Headless runtime guard not ready');
  phase='runtime-dispatch';const response=await fetch(base+'/api/run',{method:'POST',headers:{...headers,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(100000)]),body:JSON.stringify({provider:'openrouter',model:payload.model,key:proxyKey,baseUrl:proxyBase,agentId:'agent',system:payload.messages[0].content,messages:[payload.messages[1]],isTask:false,outputOnly:true,placed:[],stationPlaced:[],fallbackModels:[],fallbackProviders:[]})});
  if(!response.ok)throw Error('Runtime rejected request');
  const chunks=[];let n=0;for await(const c of response.body){n+=c.length;if(n>maxStream)throw Error('run output limit');chunks.push(Buffer.from(c))}
  const events=Buffer.concat(chunks).toString('utf8').split('\n').filter(Boolean).map(JSON.parse);
  runEnd=events.filter(e=>e.name==='agent.run.end').at(-1)?.payload;
  const text=events.filter(e=>e.name==='agent.token').map(e=>e.payload.delta||'').join('');
  // An exact output match and an actual charge are required; otherwise existing engine marks reconciliation.
  if(signal.aborted||!sent||providerStatus!==200||runEnd?.reason!=='done'||text.trim()!==providerText.trim()||!text.trim()||!Number.isFinite(providerCost)||providerCost<0||!Number.isFinite(runEnd.usd)||Math.abs(runEnd.usd-providerCost)>0.000002)throw Error('Runtime receipt or charge unknown');
  success=true;phase='complete';
  return{text,costMicros:Math.ceil(providerCost*1_000_000),runtimeRunId:runEnd.runId,providerGenerationId:generationId};
 }catch(e){accepting=false;if(!sent)throw notSubmitted('Runtime did not submit a provider request');
  // The trusted upstream completed stream carries the actual charge, even if
  // the local sidecar lost or disagreed with the text result. Don't claim the
  // mission succeeded or freeze unrelated paid work for a *known* charge.
  if(providerStatus===200&&providerCompleted&&Number.isFinite(providerCost)&&providerCost>=0&&Number.isSafeInteger(Math.ceil(providerCost*1_000_000))){
   phase='provider-billing-known-runtime-review';return {text:'',costMicros:Math.ceil(providerCost*1_000_000),runtimeRunId:runEnd?.runId??null,providerGenerationId:generationId,billingKnownReview:true};
  }
  throw e}

 finally{
  accepting=false;signal.removeEventListener('abort',cleanup);cleanup();if(child&&child.exitCode===null){await Promise.race([once(child,'exit'),delay(3000)]);if(child.exitCode===null){child.kill('SIGKILL');await Promise.race([once(child,'exit'),delay(1000)])}}
  proxy.close();
  // Do not retain upstream raw state: it can include temporary runtime credentials and bulky logs.
  await fs.rm(work,{recursive:true,force:true});
  const receipt={backend:'starnet-text',model:payload.model,success,submitted:sent,providerCompleted,providerStatus,runId:runEnd?.runId??null,reason:runEnd?.reason??null,reportedUsd:providerCost,generationId,requestHash,phase,childExitCode:child?.exitCode??null,at:new Date().toISOString()};
  const fd=await fs.open(path.join(workspaceDir,'starnet-receipt.json'),'wx',0o600);try{await fd.writeFile(JSON.stringify(receipt,null,2)+'\n');await fd.sync()}finally{await fd.close()}
  const dirFd=await fs.open(workspaceDir,'r');try{await dirFd.sync()}finally{await dirFd.close()}
 }
}
