import {createHash,randomUUID} from 'node:crypto';
import {INTEGRATION_ROUTES,normalizePublicTarget} from './integration-catalog.mjs';

// Pure validation and transition functions. There is no network, subprocess,
// filesystem access, credential storage, mail send or authorization here.
// Engine must enforce a scoped owner-approved Aura grant and persist the exact
// immutable request atomically in the task. All returned evidence is untrusted.
const VERSION=1;
const SCOPES=Object.freeze({public_research:'public_web',outreach_draft:'draft_only'});
const STATES=new Set(['pending','completed','blocked','cancelled']);
const REQUEST_KEYS=['version','id','taskId','kind','scope','args','digest','status','createdAt','updatedAt','result','resultDigest','resultTrust'];
const SECRET=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-or-v1-|sk-proj-|ghp_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]+|\b(?:sk-|hf_|AIza)[A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:password|passphrase|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|client[ _-]?secret|authorization|credential|cookie|private[ _-]?key)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,})/i;
const PRIVATE_PATH=/(?:^|\s)(?:\/(?:home|Users|root|etc|var\/lib|proc|run\/secrets|workspace\/shared)\/|[A-Z]:\\Users\\|~\/\.ssh\/)/i;
const PRIVATE_HOST=/(?:\blocalhost\b|\b(?:127|10|0)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\b192\.168\.\d{1,3}\.\d{1,3}\b|\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b|\b169\.254\.\d{1,3}\.\d{1,3}\b|\b[a-z0-9-]+\.(?:internal|localhost|local|corp|home)\b|(?:^|[^A-Za-z0-9])(?:\[?::1\]?|(?:fc|fd|fe8)[a-f0-9]{0,2}:[0-9a-f:]+)(?=$|[^A-Za-z0-9]))/i;
const EMAIL=/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE=/(?:\+\d[\d ().-]{8,}\d|\b0\d{2,4}[ ().-]*\d[\d ().-]{5,}\d\b)/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
function fields(value,keys,label){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw fail('Invalid '+label);
}
function text(value,label,max,{optional=false,multiline=false,exact=false}={}){
 if(value===undefined&&optional)return '';
 if(typeof value!=='string'||value.length>max||!optional&&!value.trim())throw fail('Invalid '+label);
 const v=exact?value:value.normalize('NFKC').trim();
 const normalized=v.normalize('NFKC');
 if(v.length>max||SECRET.test(normalized)||PRIVATE_PATH.test(normalized)||(multiline?/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/:/[\x00-\x1f\x7f]/).test(v))throw fail('Invalid or credential-like '+label);
 return v;
}
function publicUrl(value,label,{httpsOnly=false}={}){
 const raw=text(value,label,1500);let u;
 try{u=new URL(raw)}catch{throw fail('Invalid public URL: '+label)}
 const host=u.hostname.toLowerCase().replace(/\.$/,'');
 // No network is performed here. Reject private/local-looking literal paths,
 // non-HTTP schemes, embedded credentials, unreviewed ports and token URLs.
 if(!['https:','http:'].includes(u.protocol)||httpsOnly&&u.protocol!=='https:'||u.username||u.password||u.port||
  !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host)||
  /\.(?:localhost|local|internal|corp|home|test|invalid|example|onion)$/.test(host)||
  [...u.searchParams].some(([k,v])=>/token|secret|passw|signature|session|auth|api[ _-]?key|private[ _-]?key/i.test(k)||SECRET.test(v))||
  SECRET.test(decodeSafe(u.hash))||SECRET.test(decodeSafe(u.pathname))||PRIVATE_PATH.test(decodeSafe(u.pathname)))throw fail('Invalid or private public URL: '+label);
 return u.href;
}
function decodeSafe(value){try{return decodeURIComponent(value)}catch{return value}}
function inspectTextUrls(v,label){
 if(PRIVATE_HOST.test(v))throw fail('Private network reference in '+label);
 for(const match of v.matchAll(/https?:\/\/[^\s<>"'\]]+/gi))publicUrl(match[0].replace(/[),.;]+$/,''),label);
}
function publicQuery(value,label){
 const v=text(value,label,500);
 if(EMAIL.test(v)||PHONE.test(v))throw fail('Public search queries must not include private contact details; use company name and public location');
 inspectTextUrls(v,label);
 return v;
}
function evidenceText(value,label,max,{optional=false,multiline=false}={}){
 const v=text(value,label,max,{optional,multiline});
 // Public business emails in source snippets may be relevant evidence.
 // Secrets, private paths and local network references never belong here.
 inspectTextUrls(v,label);
 return v;
}
function companyNumber(value){
 const v=text(value,'company number',8).toUpperCase();
 if(!/^(?:\d{8}|[A-Z]{2}\d{6})$/.test(v))throw fail('Outreach must identify an exact Companies House company number');
 return v;
}
function companyName(value){
 const v=text(value,'company name',160);
 if(!/\b(?:limited|ltd|cyf|cyfyngedig)\.?$/i.test(v))throw fail('Outreach is restricted to a limited company');
 return v;
}
function businessEmail(value,name){
 const out=text(value,'recipient',254).toLowerCase();
 if(!/^[a-z0-9][a-z0-9.!#$%&'*+/=?^_`{|}~-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(out)||out.includes('..'))throw fail('Invalid business recipient');
 const local=out.split('@')[0].split('+')[0].replace(/[^a-z0-9]/g,'');
 const generic=/^(?:info|hello|contact|office|enquiries|enquiry|sales|support|bookings|booking|team|admin|accounts|reception|shop|business|mail|orders|customer(?:service|services|care)|service|services|estimates|quotes|quote|marketing)$/;
 const stop=new Set(['limited','ltd','cyf','cyfyngedig','the','and','company','holdings','group','services','service','solutions','roofing','trade','trades','business','uk','wales']);
 const names=name.toLowerCase().replace(/[^a-z0-9]+/g,' ').split(' ').filter(w=>w.length>=3&&!stop.has(w));
 if(!generic.test(local)&&!names.some(w=>local.includes(w)))throw fail('Use an owner-verified generic or company-branded public business inbox');
 return out;
}
function normalizeArgs(kind,args){
 if(kind==='public_research'){
  fields(args,['query','goal','integration'],'public research arguments');
  const query=publicQuery(args.query,'research query'),goal=publicQuery(args.goal,'research goal');
  if(args.integration===undefined)return {query,goal};
  const integration=args.integration;if(!Object.values(INTEGRATION_ROUTES).includes(integration))throw fail('Unsupported public integration route');
  if(integration==='business_verification'){if(!/^\d{8} .{1,160}$/.test(query))throw fail('Exact registered business name and number required')}
  else {try{if(normalizePublicTarget(query,integration)!==query)throw Error();publicUrl(query,'exact integration target',{httpsOnly:true})}catch{throw fail('Invalid exact integration target')}}
  return {query,goal,integration};
 }
 if(kind==='outreach_draft'){
  fields(args,['companyNumber','companyName','recipient','contactSource','subject','body'],'outreach draft arguments');
  const name=companyName(args.companyName);
  const subject=text(args.subject,'exact draft subject',180,{exact:true}),body=text(args.body,'exact draft body',6000,{multiline:true,exact:true});
  inspectTextUrls(subject,'draft subject');inspectTextUrls(body,'draft body');
  if(/\r|\n/.test(subject))throw fail('Draft subject must not contain header separators');
  return {companyNumber:companyNumber(args.companyNumber),companyName:name,recipient:businessEmail(args.recipient,name),contactSource:publicUrl(args.contactSource,'contact source',{httpsOnly:true}),subject,body};
 }
 throw fail('Unsupported Aura tool kind');
}
// Pure preflight for provider tool-call validation; no request ID, state or side effect.
export function validateAuraToolArgs(kind,args){return normalizeArgs(kind,args)}
function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
function instant(now){
 if(typeof now!=='function')throw fail('Invalid handoff clock');
 const d=new Date(now());if(!Number.isFinite(+d))throw fail('Invalid handoff clock');
 return d.toISOString();
}
function evidenceDate(value,label,request,at){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw fail('Invalid '+label);
 const d=new Date(value),calendar=new Date(value.slice(0,10)+'T00:00:00Z');
 if(!Number.isFinite(+d)||!Number.isFinite(+calendar)||calendar.toISOString().slice(0,10)!==value.slice(0,10))throw fail('Invalid '+label);
 const stamp=d.toISOString();if(stamp<request.createdAt||stamp>at)throw fail('Evidence time must be after request creation and not in the future');
 return stamp;
}
function digestFor(r){return hash({version:r.version,id:r.id,taskId:r.taskId,kind:r.kind,scope:r.scope,args:r.args,createdAt:r.createdAt})}
function proofFor(r,result,at){
 if(result?.outcome==='blocked'){
  fields(result,['outcome','reason'],'blocked evidence');
  return {outcome:'blocked',reason:evidenceText(result.reason,'blocked reason',1000,{multiline:true})};
 }
 if(r.kind==='public_research'){
  fields(result,['outcome','searchedAt','sources','summary'],'public research evidence');
  if(result.outcome!=='completed'||!Array.isArray(result.sources)||result.sources.length<1||result.sources.length>10)throw fail('Completed public research must have one to ten cited public sources');
  const seen=new Set();
  const sources=result.sources.map(s=>{
   fields(s,['url','title','excerpt'],'public source');
   const url=publicUrl(s.url,'research citation');
   if(seen.has(url))throw fail('Duplicate public source');seen.add(url);
   return {url,title:evidenceText(s.title,'source title',180),excerpt:evidenceText(s.excerpt,'source excerpt',1200,{optional:true,multiline:true})};
  });
  if(r.args.integration){const route=r.args.integration,target=r.args.query;const matches=s=>{try{const u=new URL(s.url);if(route==='business_verification'){const number=target.slice(0,8);return u.protocol==='https:'&&u.hostname==='find-and-update.company-information.service.gov.uk'&&(u.pathname===`/company/${number}`||u.pathname.startsWith(`/company/${number}/`))}const exact=new URL(target);if(route==='github_review'){const base=exact.pathname.replace(/\/$/,'');return u.protocol==='https:'&&u.hostname==='github.com'&&(u.pathname.replace(/\/$/,'')===base||u.pathname.startsWith(base+'/'))}return u.href===exact.href}catch{return false}};if(!sources.some(matches))throw fail('Integration completion requires a cited source matching the exact reviewed target',409)}
  return {outcome:'completed',searchedAt:evidenceDate(result.searchedAt,'search date',r,at),sources,summary:evidenceText(result.summary,'bounded research report',4000,{multiline:true})};
 }
 fields(result,['outcome','draftReference','recipient','draftedAt'],'outreach draft evidence');
 if(result.outcome!=='drafted')throw fail('Outreach completion is draft-only; no sent mail or other action is permitted');
 const draftReference=text(result.draftReference,'draft reference',220);
 if(!/^(?:gmail-draft|private-draft):[A-Za-z0-9][A-Za-z0-9_.:@/+\-=]{0,190}$/.test(draftReference))throw fail('Supply an actual Gmail draft ID or an owner-reviewable private draft record reference');
 const recipient=businessEmail(result.recipient,r.args.companyName);
 if(recipient!==r.args.recipient)throw fail('Draft recipient does not match the exact reviewed business inbox');
 return {outcome:'drafted',draftReference,recipient,draftedAt:evidenceDate(result.draftedAt,'draft date',r,at)};
}
function assertStored(r){
 try{
  fields(r,REQUEST_KEYS,'stored request');
  if(r.version!==VERSION||!UUID.test(r.id)||!UUID.test(r.taskId)||!Object.hasOwn(SCOPES,r.kind)||r.scope!==SCOPES[r.kind]||!STATES.has(r.status)||
   typeof r.createdAt!=='string'||typeof r.updatedAt!=='string'||!Number.isFinite(Date.parse(r.createdAt))||!Number.isFinite(Date.parse(r.updatedAt))||
   new Date(r.createdAt).toISOString()!==r.createdAt||new Date(r.updatedAt).toISOString()!==r.updatedAt||r.updatedAt<r.createdAt||
   !HASH.test(r.digest)||canonical(normalizeArgs(r.kind,r.args))!==canonical(r.args)||digestFor(r)!==r.digest)throw Error('invalid request');
  if(r.status==='pending'||r.status==='cancelled'){
   if(r.result!==null||r.resultDigest!==null||r.resultTrust!==null||r.status==='pending'&&r.updatedAt!==r.createdAt)throw Error('unexpected evidence or modification');
  }else{
   if(!r.result||!HASH.test(r.resultDigest)||hash(r.result)!==r.resultDigest||r.resultTrust!=='untrusted_data'||
    canonical(proofFor(r,r.result,r.updatedAt))!==canonical(r.result)||((r.status==='blocked')!==(r.result.outcome==='blocked')))throw Error('invalid evidence');
  }
 }catch{throw fail('Handoff request or its stored evidence changed; refresh and review before continuing',409)}
}
function exactRequest(r,requestId,digest){
 assertStored(r);
 if(requestId!==r.id||digest!==r.digest)throw fail('Handoff request ID or approval digest is stale; refresh before continuing',409);
}
export function createAuraToolRequest({taskId,kind,args,now=()=>new Date()}={}){
 if(typeof taskId!=='string'||!UUID.test(taskId)||!Object.hasOwn(SCOPES,kind))throw fail('Unsupported task or Aura tool kind');
 const at=instant(now),r={version:VERSION,id:randomUUID(),taskId,kind,scope:SCOPES[kind],args:normalizeArgs(kind,args),status:'pending',createdAt:at,updatedAt:at,result:null,resultDigest:null,resultTrust:null};
 r.digest=digestFor(r);
 return r;
}
export function completeAuraToolRequest(request,{requestId,expectedDigest,result,now=()=>new Date()}={}){
 exactRequest(request,requestId,expectedDigest);
 if(request.status==='cancelled')throw fail('Cancelled handoff cannot be completed',409);
 const at=instant(now);if(at<request.updatedAt)throw fail('Handoff clock predates the recorded request',409);
 const evidence=proofFor(request,result,at),resultDigest=hash(evidence);
 if(request.status!=='pending'){
  if(request.resultDigest===resultDigest)return structuredClone(request);
  throw fail('Handoff already finalized with different evidence; no overwrite or replay',409);
 }
 return {...structuredClone(request),status:evidence.outcome==='blocked'?'blocked':'completed',updatedAt:at,result:evidence,resultDigest,resultTrust:'untrusted_data'};
}
export function cancelAuraToolRequest(request,{requestId,expectedDigest,now=()=>new Date()}={}){
 exactRequest(request,requestId,expectedDigest);
 if(request.status==='cancelled')return structuredClone(request);
 if(request.status!=='pending')throw fail('Finalized handoff cannot be cancelled or reopened',409);
 const at=instant(now);if(at<request.updatedAt)throw fail('Handoff clock predates the recorded request',409);
 return {...structuredClone(request),status:'cancelled',updatedAt:at};
}
