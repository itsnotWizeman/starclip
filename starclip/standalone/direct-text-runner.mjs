import {isExactWebPayload,webProof} from './public-web.mjs';
import {isExactLocalToolPayload,validateToolInvocation,toolInvocationDigest} from './local-tool-profile.mjs';
// A single non-streaming provider call; only one reviewed local tool proposal
// or bounded public research. No sidecar, model fallback, second call or retry.
// The engine owns admission, spend and actual durable action execution.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {modelProfile,directOutputLimit} from './model-profiles.mjs';
const origin='https://openrouter.ai/api/v1/chat/completions',limit=512_000;
const genId=x=>typeof x==='string'&&/^gen-[A-Za-z0-9_.-]{1,155}$/.test(x);
const noSubmission=message=>Object.assign(Error(message),{runtimeNoSubmission:true});
export async function runDirectText({payload,apiKey,workspaceDir,signal,fetchImpl=globalThis.fetch,admit}){
 const profile=modelProfile(payload?.model),publicWeb=isExactWebPayload(payload),localTool=isExactLocalToolPayload(payload);
 if(!profile||payload.stream!==false||payload?.provider?.allow_fallbacks!==false||payload.provider.only?.join(',')!==profile.provider||payload.provider.require_parameters!==true||payload.provider.data_collection!=='deny'||(payload.tools!==undefined&&!publicWeb&&!localTool)||(payload.tool_choice&&!localTool)||payload.stop_server_tools_when!==undefined||(payload.max_tool_calls!==undefined&&!publicWeb)||payload.plugins?.length!==1||payload.plugins[0]?.id!=='web'||payload.plugins[0]?.enabled!==false||profile.disableReasoning&&payload.reasoning?.enabled!==false||!Array.isArray(payload.messages)||payload.messages.length!==2||payload.messages[0].role!=='system'||payload.messages[1].role!=='user'||payload.messages.some(m=>typeof m.content!=='string')||!Number.isInteger(payload.max_tokens)||payload.max_tokens<1||payload.max_tokens>(localTool?.name==='build_code'?Math.max(6144,directOutputLimit(profile)):directOutputLimit(profile))||!apiKey||typeof admit!=='function'||signal.aborted)throw noSubmission('Direct provider request not approved or already cancelled');
 if(!path.isAbsolute(workspaceDir||''))throw noSubmission('Invalid mission receipt workspace');
 try{await fs.mkdir(workspaceDir,{recursive:true,mode:0o700});if(await fs.realpath(workspaceDir)!==workspaceDir)throw Error('unsafe workspace')}catch{throw noSubmission('Mission receipt workspace unavailable before submission')}
 const requestHash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
 const admissionPath=path.join(workspaceDir,'provider-admission.json'),finalPath=path.join(workspaceDir,'provider-receipt.json');
 // A held task may be explicitly reapproved only if a durable prior receipt
 // proves the provider was never called. Archive that proof before the new
 // attempt; missing, inconsistent or previously submitted records fail closed.
 try{
  async function prior(p){const stat=await fs.lstat(p).catch(e=>e.code==='ENOENT'?null:Promise.reject(e));if(!stat)return null;if(!stat.isFile()||stat.nlink!==1||stat.size>8192)throw Error('unsafe receipt');return JSON.parse(await fs.readFile(p,'utf8'));}
  if(await fs.lstat(path.join(workspaceDir,'starnet-receipt.json')).catch(e=>e.code==='ENOENT'?null:Promise.reject(e)))throw Error('legacy receipt exists');
  const oldAdmission=await prior(admissionPath),oldFinal=await prior(finalPath);
  if(oldAdmission||oldFinal){
   if(!oldAdmission||!oldFinal||oldAdmission.backend!=='openrouter-direct'||oldFinal.backend!=='openrouter-direct'||oldAdmission.generationId!=null||oldFinal.generationId!=null||oldFinal.success!==false||oldFinal.submitted!==false||oldFinal.providerStatus!=null||oldFinal.reportedUsd!=null||oldAdmission.requestHash!==oldFinal.requestHash||! /^[a-f0-9]{64}$/.test(oldFinal.requestHash))throw Error('prior provider attempt not proven unsubmitted');
   const archive=path.join(workspaceDir,'pre-submit-'+randomUUID());await fs.mkdir(archive,{mode:0o700});await fs.rename(admissionPath,path.join(archive,'provider-admission.json'));await fs.rename(finalPath,path.join(archive,'provider-receipt.json'));const dir=await fs.open(workspaceDir,'r');try{await dir.sync()}finally{await dir.close()}
  }
 }catch{throw Error('Prior provider receipt exists or cannot be verified; preserve unresolved billing and never resubmit this mission')}

 let sent=false,providerStatus=null,generationId=null,reportedUsd=null,success=false,reason=null,providerCompleted=false,receiptStarted=false,webEvidence=null,webSearchRequests=null,toolProof=null,providerUsage=null;
 async function durableWrite(dest,record,exclusive=false){const tmp=dest+'.'+randomUUID()+'.next';let fd;try{fd=await fs.open(tmp,'wx',0o600);await fd.writeFile(JSON.stringify(record,null,2)+'\n');await fd.sync();await fd.close();fd=null;if(exclusive){await fs.link(tmp,dest);await fs.unlink(tmp)}else await fs.rename(tmp,dest);const root=await fs.open(workspaceDir,'r');try{await root.sync()}finally{await root.close()}}finally{await fd?.close();await fs.unlink(tmp).catch(()=>{})}}
 const admission=()=>({backend:'openrouter-direct',model:payload.model,requestHash,generationId,at:new Date().toISOString()});
 try{
  await durableWrite(admissionPath,admission(),true);receiptStarted=true;
  if(signal.aborted)throw noSubmission('Cancelled before submission');
  admit();sent=true;
  const response=await fetchImpl(origin,{method:'POST',headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(Math.min(300000,Math.max(150000,payload.max_tokens*50)))])});
  providerStatus=response.status;
  const headerId=response.headers.get('x-generation-id');if(genId(headerId)){generationId=headerId;await durableWrite(admissionPath,admission())}
  if(!response.ok)throw Error('Provider rejected request');
  let n=0;const chunks=[];for await(const chunk of response.body){n+=chunk.length;if(n>limit)throw Error('Provider response too large');chunks.push(Buffer.from(chunk))}
  const json=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(genId(json?.id)){if(generationId&&generationId!==json.id)throw Error('Provider generation conflict');if(!generationId){generationId=json.id;await durableWrite(admissionPath,admission())}}
  const cost=json?.usage?.cost;
  if(typeof cost!=='number'||!Number.isFinite(cost)||cost<0||!Number.isSafeInteger(Math.ceil(cost*1_000_000)))throw Error('Provider charge missing');
  reportedUsd=cost;providerCompleted=true;const input=json?.usage?.prompt_tokens,output=json?.usage?.completion_tokens;if(Number.isSafeInteger(input)&&input>=0&&input<=10000000&&Number.isSafeInteger(output)&&output>=0&&output<=10000000)providerUsage={inputTokens:input,outputTokens:output};
  const choice=json?.choices?.[0],text=choice?.message?.content;
  reason=typeof choice?.finish_reason==='string'?choice.finish_reason.slice(0,80):null;
  if(publicWeb){const count=json?.usage?.server_tool_use_details?.web_search_requests;webSearchRequests=Number.isSafeInteger(count)&&count>=0?count:null;webEvidence=webProof(json);}
  // A reviewed local mission must produce exactly one validated function
  // proposal with an authenticated generation. Only the engine may execute it.
  if(localTool){
   const invocation=!json?.error&&Array.isArray(json?.choices)&&json.choices.length===1&&genId(generationId)&&!signal.aborted?validateToolInvocation(choice,localTool,{apiKey}):null;
   if(!invocation)return {text:'',costMicros:Math.ceil(cost*1_000_000),providerGenerationId:generationId,...(providerUsage?{providerUsage}:{}),executionKind:'openrouter-direct',billingKnownReview:true,reviewReason:'local-tool-invalid'};
   toolProof={name:invocation.name,digest:toolInvocationDigest(invocation)};
   success=true;return {toolInvocation:invocation,toolInvocationDigest:toolProof.digest,costMicros:Math.ceil(cost*1_000_000),providerGenerationId:generationId,...(providerUsage?{providerUsage}:{}),executionKind:'openrouter-direct'};
  }
  // Empty content, tool request or truncated/filtered result is not a successful
  // mission. The cost is known regardless; return review with no invented text.
  if(json?.error||choice?.error||!Array.isArray(json?.choices)||json.choices.length!==1||typeof text!=='string'||!text.trim()||choice.message?.role!=='assistant'||choice.message?.tool_calls?.length||choice.message?.function_call||choice.message?.refusal||reason!=='stop'||signal.aborted)return {text:'',costMicros:Math.ceil(cost*1_000_000),providerGenerationId:generationId,...(providerUsage?{providerUsage}:{}),executionKind:'openrouter-direct',billingKnownReview:true,reviewReason:reason};
  if(publicWeb&&!webEvidence)return {text:'',costMicros:Math.ceil(cost*1_000_000),providerGenerationId:generationId,...(providerUsage?{providerUsage}:{}),executionKind:'openrouter-direct',billingKnownReview:true,reviewReason:'web-proof-missing'};
  success=true;return {text,...(webEvidence?{webEvidence}:{}),costMicros:Math.ceil(cost*1_000_000),providerGenerationId:generationId,...(providerUsage?{providerUsage}:{}),executionKind:'openrouter-direct'};
 }catch(e){
  if(!sent)throw noSubmission('Direct runtime did not submit a provider request');
  throw Error('Direct provider result or usage uncertain; never automatically retry');
 }finally{
  if(receiptStarted)try{await durableWrite(finalPath,{backend:'openrouter-direct',model:payload.model,success,submitted:sent,providerCompleted,providerStatus,reason,reportedUsd,generationId,requestHash,...(providerUsage?{providerUsage}:{}),...(publicWeb?{webSearchRequests,webSourceCount:webEvidence?.sources.length??0}:{}),...(localTool?{toolActionExecuted:false,...(toolProof?{toolInvocation:toolProof}:{})}:{}),at:new Date().toISOString()},true)}catch(e){if(!sent)throw noSubmission('No provider request submitted; final receipt storage unavailable');throw e}
 }
}
