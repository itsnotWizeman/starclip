// One fixed, compute-only pilot. The runtime never receives the real provider key.
// The ephemeral local proxy may send at most ONE inference request, even if upstream retries.
import http from 'node:http';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRuntimeBridge} from './runtime-bridge.mjs';
const live=process.argv[2]==='--live';
if(!live && process.argv[2]!=='--mock')throw Error('Choose --mock or --live explicitly');
const model='openai/gpt-4.1-nano', prompt='Reply with exactly: STARCLIP READY';
let key=live?readFileSync(0,'utf8').trim():'';
const official='https://openrouter.ai/api/v1';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const timeout=ms=>AbortSignal.timeout(ms);
const getKey=async()=>{
 const r=await fetch(official+'/key',{headers:{authorization:'Bearer '+key},redirect:'error',signal:timeout(10000)});
 if(!r.ok)throw Error('OpenRouter key verification failed (HTTP '+r.status+')');
 const {data:d}=await r.json();
 if(!d||typeof d.limit!=='number'||d.limit<=0||d.limit>10||d.limit_reset!==null||(d.include_byok_in_limit!==true&&!(process.env.STARCLIP_NO_BYOK_CONFIRMED==='YES'&&d.byok_usage===0))||d.is_management_key!==false||!Number.isFinite(d.limit_remaining)||d.limit_remaining<0.05)throw Error('Key checks failed: '+JSON.stringify({limit:d?.limit,reset:d?.limit_reset,remaining:d?.limit_remaining,management:d?.is_management_key,includesBYOK:d?.include_byok_in_limit,byokUsage:d?.byok_usage}));
 return {limit:d.limit,remaining:d.limit_remaining,usage:Number.isFinite(d.usage)?d.usage:null};
};
let before=null,after=null,modelRow={id:model,context_length:32768,pricing:{prompt:'0.0000001',completion:'0.0000004',request:'0'},top_provider:{max_completion_tokens:32}};
if(live) {
 if(process.env.STARCLIP_APPROVED_PILOT!=='YES'||!/^sk-or-v1-[A-Za-z0-9_-]{20,200}$/.test(key))throw Error('Private key and explicit pilot attestation required');
 before=await getKey();
 const r=await fetch(official+'/models',{redirect:'error',signal:timeout(10000)});
 if(!r.ok)throw Error('Unable to verify model tariff');
 modelRow=(await r.json()).data?.find(x=>x.id===model);
 const rates=[modelRow?.pricing?.prompt,modelRow?.pricing?.completion,modelRow?.pricing?.request??'0'].map(Number);
 if(!modelRow||rates.some(v=>!Number.isFinite(v)||v<0)||rates[0]*25000+rates[1]*32+rates[2]>0.025)throw Error('Pilot tariff not verified or too expensive');
}
const work=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-one-shot-'));
const receiptPath=path.resolve('pilot-receipt-'+crypto.randomUUID()+'.json');
const token=crypto.randomBytes(32).toString('hex');
const proxyKey='sk-or-v1-'+crypto.randomBytes(32).toString('hex');
let sent=0,providerStatus=null,child,logs='',receipt=null,response;
const boundedRead=async req=>{let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>128000)throw Error('request too large');chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString('utf8'));};
const proxy=http.createServer(async(req,res)=>{
 const url=req.url?.split('?')[0];
 if(req.method==='GET'&&url==='/api/v1/models'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({data:[modelRow]}))}
 if(req.method!=='POST'||url!=='/api/v1/chat/completions'||sent!==0||req.headers.authorization!=='Bearer '+proxyKey){res.writeHead(403);return res.end('One-shot pilot: route denied')}
 try {
  const body=await boundedRead(req);
  if(sent!==0||body.model!==model||!Array.isArray(body.messages)||!body.messages.some(m=>m.role==='user'&&m.content===prompt)){res.writeHead(400);return res.end('Unexpected pilot request')}
  // Deliberately fixed approved input, no tool calls, no hidden context, no fallback.
  sent=1;
  if(!live){
   providerStatus=200;res.writeHead(200,{'content-type':'text/event-stream'});
   res.end('data: '+JSON.stringify({choices:[{delta:{content:'STARCLIP READY'}}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14,cost:0.001}})+'\n\ndata: [DONE]\n\n');return;
  }
  const r=await fetch(official+'/chat/completions',{method:'POST',redirect:'error',signal:timeout(45000),headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content:prompt}],max_tokens:32,temperature:0,stream:true,stream_options:{include_usage:true},provider:{allow_fallbacks:false}})});
  providerStatus=r.status;res.writeHead(r.status,{'content-type':r.ok?'text/event-stream':'application/json'});
  // Never relay upstream error bodies (may contain private account metadata).
  if(!r.ok){await r.body?.cancel();return res.end(JSON.stringify({error:{message:'Provider rejected pilot'}}))}
  let bytes=0;for await(const c of r.body){bytes+=c.length;if(bytes>100000){res.destroy();break}res.write(c)}res.end();
 } catch {if(!res.headersSent)res.writeHead(502);res.end('Pilot provider request failed')}
});
try {
 await new Promise((r,j)=>{proxy.once('error',j);proxy.listen(0,'127.0.0.1',r)});
 const reserve=http.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const proxyBase='http://127.0.0.1:'+proxy.address().port+'/api/v1';
 const env={PATH:process.env.PATH,HOME:work,XDG_DATA_HOME:work,NODE_PATH:process.env.NODE_PATH||'',
  STARCLIP_HEADLESS_MODE:'pilot',STARNET_WORKSPACES:path.join(work,'workspaces'),STARNET_PORT:String(port),STARNET_API_TOKEN:token,
  STARNET_OPENROUTER_BASE:proxyBase,STARNET_CLOUD_URL:'',STARNET_CREDITS_URL:'',
  STARNET_LIVE_PRICES:'0',STARNET_CRON_ENABLED:'0',STARNET_NIGHTSHIFT_ENABLED:'0',STARNET_EDGE_TTS:'0',STARNET_EDGE_TTS_PROBE:'0',
  STARNET_MAX_ITERS:'1',STARNET_MAX_CONCURRENT_AGENTS:'1',STARNET_BUDGET_PER_RUN:'0.05',STARNET_BUDGET_PER_AGENT:'0.05',STARNET_BUDGET_PER_DAY:'0.1',STARNET_BUDGET_GLOBAL:'0.1',
  STARNET_REFLECT:'0',STARNET_SCOUT:'0',STARNET_QUEST_REFRESH:'0',STARNET_THREAD_MINE:'0',STARNET_SKILL_CURATOR:'0'};
 child=spawn(process.execPath,['sidecar/index.js'],{env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',c=>{logs=(logs+c.toString()).slice(-8000)});
 const base='http://127.0.0.1:'+port, headers={'x-starnet-token':token,origin:base};
 let ready=false;
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if(logs.includes('Open in your browser:')&&(await fetch(base+'/api/health',{headers,signal:timeout(500)})).ok){ready=true;break}}catch{}await sleep(100)}
 if(!ready)throw Error('Headless runtime failed to boot');
 const unauth=await fetch(base+'/');if(unauth.status!==403)throw Error('Headless token-vending guard missing');
 const bridge=createRuntimeBridge({port,token});
 const initial=await bridge.snapshot();
 if(!initial.accountingHealthy||initial.caps.perRun!==0.05||initial.caps.global!==0.1||initial.liveRuns!==0)throw Error('Runtime budget or ledger not safe');
 response=await fetch(base+'/api/run',{method:'POST',headers:{...headers,'content-type':'application/json'},redirect:'error',signal:timeout(60000),body:JSON.stringify({provider:'openrouter',model,key:proxyKey,baseUrl:proxyBase,agentId:'agent',messages:[{role:'user',content:prompt}],isTask:false,outputOnly:true,placed:[],stationPlaced:[],fallbackModels:[],fallbackProviders:[]})});
 if(!response.ok)throw Error('Runtime refused pilot (HTTP '+response.status+')');
 const raw=await response.text();
 const events=raw.split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const end=events.filter(e=>e.name==='agent.run.end').at(-1)?.payload;
 const answer=events.filter(e=>e.name==='agent.token').map(e=>e.payload.delta||'').join('').trim();
 const snapshot=await bridge.snapshot();
 if(live)after=await getKey();
 receipt={mode:live?'live':'mock',providerStatus,sent,runId:end?.runId??null,reason:end?.reason??null,outputMatches:answer==='STARCLIP READY',reportedUsd:Number.isFinite(end?.usd)?end.usd:null,ledgerDayUsd:snapshot.dayUsd,keyRemainingBefore:before?.remaining??null,keyRemainingAfter:after?.remaining??null,accountingHealthy:snapshot.accountingHealthy,at:new Date().toISOString()};
 if(sent!==1||providerStatus!==200||end?.reason!=='done'||!receipt.outputMatches||receipt.reportedUsd===null||receipt.reportedUsd>0.05||!receipt.accountingHealthy)throw Error('Pilot did not meet completion checks');
 receipt.pass=true;
} catch(e){receipt={...(receipt||{}),mode:live?'live':'mock',pass:false,sent,providerStatus,at:new Date().toISOString(),error:String(e.message).slice(0,200)};process.exitCode=1;}
finally {
 if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),sleep(3000)]);if(child.exitCode===null)child.kill('SIGKILL')}
 proxy.closeAllConnections();proxy.close();key='';await fs.writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});console.log(JSON.stringify(receipt));console.log('Receipt:',path.basename(receiptPath));
}
