import {constants} from 'node:fs';
import {lstat,realpath,open} from 'node:fs/promises';
import {join,resolve} from 'node:path';
const fail=m=>Object.assign(Error(m),{statusCode:409});
const genId=x=>typeof x==='string'&&/^gen-[A-Za-z0-9_.-]{1,155}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const modelMatch=(requested,actual)=>{
 if(requested===actual)return true;
 if(typeof requested!=='string'||typeof actual!=='string')return false;
 if(requested.startsWith('openai/'))return actual.startsWith(requested+'-')&&/^\d{4}-\d{2}-\d{2}$/.test(actual.slice(requested.length+1));
 const m=requested.match(/^anthropic\/claude-(sonnet|haiku)-(\d+\.\d+)$/);
 return !!m&&new RegExp('^anthropic/claude-(?:'+m[1]+'-'+m[2].replace('.','\\.')+'|'+m[2].replace('.','\\.')+'-'+m[1]+')-(?:\\d{8}|\\d{4}-\\d{2}-\\d{2})$').test(actual);
};
async function receiptFile(root,name){
 const p=join(root,name);let h;
 try{
  if(await realpath(p)!==p)throw fail('Receipt path is unsafe');
  h=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await h.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>8192)throw fail('Invalid receipt file');
  const x=JSON.parse((await h.readFile()).toString('utf8'));if(!x||typeof x!=='object'||Array.isArray(x))throw fail('Invalid receipt');return x;
 }catch(e){if(e.code==='ENOENT')return null;throw fail('Receipt unavailable or invalid')}finally{await h?.close()}
}
// No inference. Only the authenticated provider's exact captured generation
// can clear an unresolved charge; missing/mismatched evidence fails closed.
export async function verifyProviderCharge({dataDir,task,apiKey,fetchImpl=globalThis.fetch}){
 if(!task||!/^[a-f0-9-]{36}$/i.test(task.id)||!task.billingUncertain||task.workerActive||!['needs_review','cancelled'].includes(task.status))throw fail('No settled uncertain mission');
 if(task.costMicros!=null&&task.reservedMicros===0)throw fail('An already-recorded reservation breach requires owner review');
 const root=resolve(dataDir,'workspaces',task.id);
 if(await realpath(root).catch(()=>null)!==root||!(await lstat(root)).isDirectory())throw fail('Local provider receipt unavailable');
 const direct=await receiptFile(root,'provider-receipt.json'),legacy=await receiptFile(root,'starnet-receipt.json');if(direct&&legacy)throw fail('Conflicting provider receipt formats');const final=direct??legacy,admission=await receiptFile(root,'provider-admission.json');
 if(final?.submitted===false){
  if(admission?.generationId||final.generationId||task.providerGenerationId||final.reportedUsd>0||task.costMicros>0)throw fail('Receipt conflict; preserve billing hold');
  if(!['starnet-text','openrouter-direct'].includes(final.backend)||!hash(final.requestHash))throw fail('No trusted no-submission proof');
  return {costMicros:0,source:'verified-no-submission',generationId:null};
 }
 if(!admission||!hash(admission.requestHash)||!genId(admission.generationId)||typeof admission.model!=='string'||!apiKey)throw fail('No exact locally captured generation; verify OpenRouter Activity manually');
 if(final&&(!hash(final.requestHash)||final.requestHash!==admission.requestHash||final.generationId&&final.generationId!==admission.generationId||final.submitted===false))throw fail('Receipt generation conflict; preserve billing hold');
 if(task.providerGenerationId&&task.providerGenerationId!==admission.generationId)throw fail('Stored generation mismatch');
 const url='https://openrouter.ai/api/v1/generation?id='+encodeURIComponent(admission.generationId);
 let response;try{response=await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+apiKey,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)})}catch{throw fail('Provider generation metadata unavailable; no charge changed')}
 if(!response.ok)throw fail('Provider generation metadata unavailable; no charge changed');
 let result;try{let bytes=0;const chunks=[];for await(const chunk of response.body){bytes+=chunk.length;if(bytes>250000)throw Error('metadata limit');chunks.push(Buffer.from(chunk))}result=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw fail('Invalid provider generation metadata; no charge changed')}const d=result?.data;
 const created=Date.parse(d?.created_at),recorded=Date.parse(admission.at),started=Date.parse(task.createdAt);
 if(d?.id!==admission.generationId||!modelMatch(admission.model,d?.model)||!Number.isFinite(created)||!Number.isFinite(recorded)||!Number.isFinite(started)||created<started-5000||Math.abs(created-recorded)>300000)throw fail('Provider generation, model or timestamp mismatch');
 const raw=d.total_cost;if(typeof raw!=='number'&&!(typeof raw==='string'&&/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)))throw fail('Provider total cost is unavailable');
 const v=Number(raw),costMicros=Math.ceil(v*1000000);
 if(!Number.isFinite(v)||v<0||!Number.isSafeInteger(costMicros))throw fail('Invalid provider charge');
 if(task.costMicros!=null&&task.costMicros!==costMicros)throw fail('Provider charge conflicts with recorded charge; review manually');
 if(final?.reportedUsd!=null&&Math.abs(Number(final.reportedUsd)-v)>.000002)throw fail('Provider charge conflicts with final receipt; review manually');
 if(task.reservedMicros>0&&costMicros>task.reservedMicros)throw fail('Verified provider charge exceeded reservation; owner review required');
 return {costMicros,source:'authenticated-generation',generationId:d.id,model:d.model,providerCreatedAt:d.created_at};
}
