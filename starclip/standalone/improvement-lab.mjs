// Bounded, owner-reviewed improvement proposals. Advisory text only.
// This is not an optimizer, training loop, test runner, or agent-config writer.
// No provider calls, shell execution, hidden prompt updates, or permission changes.
import {createHash,randomUUID} from 'node:crypto';
const VERSION=1,MAX_PROPOSALS=180,MAX_REVISIONS=1500,MAX_STORE=6*1024*1024,MAX_CASES=8;
const TARGETS=new Set(['workflow_template','skill_method']),STATES=new Set(['draft','accepted','rejected','archived']);
const ID=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;const SHA=/^[a-f0-9]{64}$/;
const CONTROL=/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const bad=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const exact=(v,keys)=>{if(!plain(v)||Object.keys(v).some(k=>!keys.includes(k)))throw bad('Unexpected improvement proposal field')};
const clone=structuredClone,own=(v,k)=>Object.hasOwn(v,k);
const canon=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canon).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
const hash=v=>createHash('sha256').update(canon(v)).digest('hex');
const norm=v=>String(v??'').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
function rowDigest(row){const {digest,...rest}=row;return hash(rest)}
function stamp(now=Date.now){const value=typeof now==='function'?now():now;const d=new Date(value);if(!Number.isFinite(+d))throw bad('Invalid improvement clock');return d.toISOString()}
function validStamp(v){return typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v}
function id(v,label){if(typeof v!=='string'||!ID.test(v)||['constructor','prototype','__proto__'].includes(v)||v.includes('..'))throw bad('Invalid '+label);return v}
function digest(v){if(typeof v!=='string'||!SHA.test(v))throw bad('Invalid exact proof digest');return v}
function safeText(v,label,max,{optional=false}={}){
 if(v===undefined&&optional)return '';
 if(typeof v!=='string'||v.length>max||CONTROL.test(v))throw bad('Invalid '+label);
 const s=v.replace(/\r\n?/g,'\n').trim();if(!s&&!optional)throw bad('Missing '+label);
 if(/\b(?:sk-(?:or-v1-|proj-|live-|test-)?[a-z0-9_-]{18,}|(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AIza)[a-z0-9_-]{14,}|AKIA[A-Z0-9]{16}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{8,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9_.+\/=-]{10,}|https?:\/\/[^\s\/@:]+:[^\s\/@]+@/i.test(s)||
 /\b(?:api[ _-]?key|(?:access|refresh|auth|session)[ _-]?token|client[ _-]?secret|password|passwd|secret[ _-]?key|private[ _-]?key|ssh[ _-]?key|connection[ _-]?string)\b\s*(?::|=|is\b)\s*\S+/i.test(s)||
 /(?:^|[\s'"`(=])(?:~[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/]|\\\\[^\s]+|\/(?:home|root|Users|etc|var|srv|opt|proc|tmp|workspace|mnt|run|dev)[\\/])|\bfile:\/\/|\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|ssh):\/\//i.test(s)||
 /\b[A-Za-z0-9._~-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|https?:\/\/[^\s]+[?&](?:token|key|password|auth|secret|signature|sig|session)=/i.test(s))throw bad('Sensitive material is not allowed in '+label);
 return s;
}
function confirmed(data){if(data.confirmed!==true)throw bad('Explicit owner confirmation is required')}
export const emptyImprovementLab=()=>({version:VERSION,proposals:[]});
function readStore(v){
 if(v===undefined||v===null)v=emptyImprovementLab();
 if(!plain(v)||v.version!==VERSION||Object.keys(v).some(k=>!['version','proposals'].includes(k))||!Array.isArray(v.proposals)||v.proposals.length>MAX_REVISIONS)throw bad('Malformed improvement state',409);
 const latest=new Map();for(const r of v.proposals){
  if(!plain(r)||typeof r.id!=='string'||!ID.test(r.id)||!Number.isSafeInteger(r.revision)||r.revision<1||!validStamp(r.createdAt)||!validStamp(r.updatedAt)||r.updatedAt<r.createdAt||!STATES.has(r.status)||!SHA.test(r.digest??'')||rowDigest(r)!==r.digest)throw bad('Corrupt improvement revision',409);
  const prev=latest.get(r.id);if(r.revision!==(prev?.revision??0)+1||r.previousDigest!==(prev?.digest??null)||prev&&(r.createdAt!==prev.createdAt||r.updatedAt<prev.updatedAt))throw bad('Broken improvement revision chain',409);
  latest.set(r.id,r);
 }return {state:v,latest};
}
function previous(ctx,data,{allowCreate=false}={}){
 if(data.id===undefined||data.id===null){if(!allowCreate)throw bad('Improvement proposal ID required');if(data.expectedDigest!==undefined&&data.expectedDigest!==null)throw bad('Creation cannot specify previous digest');return null}
 const p=ctx.latest.get(id(data.id,'proposal ID'));if(!p)throw bad('Improvement proposal not found',404);if(digest(data.expectedDigest)!==p.digest)throw bad('Stale proposal; refresh exact review before recording or changing status',409);return p;
}
function revision(old,fields,now){const at=stamp(now);if(old&&at<old.updatedAt)throw bad('Improvement revision clock moved backwards',409);const row={id:old?.id??randomUUID(),revision:(old?.revision??0)+1,previousDigest:old?.digest??null,createdAt:old?.createdAt??at,updatedAt:at,...fields};return {...row,digest:rowDigest(row)}}
function append(ctx,row){if(ctx.state.proposals.length>=MAX_REVISIONS)throw bad('Improvement revision capacity reached; no existing record was removed',409);const state={version:VERSION,proposals:[...ctx.state.proposals,row]};if(Buffer.byteLength(JSON.stringify(state),'utf8')>MAX_STORE)throw bad('Improvement storage capacity reached; no existing record was removed',409);return {state,proposal:clone(row)}}
function fieldsOf(p){const {id,revision,previousDigest,createdAt,updatedAt,digest,...rest}=p;return rest}
const chosen=(data,old,k,def)=>own(data,k)?data[k]:old?.[k]??def;
function projectAllowed(projects,projectId){id(projectId,'project ID');if(!Array.isArray(projects)||!projects.some(p=>p?.id===projectId&&p.archived!==true))throw bad('Verified active project is required',409)}
function proof(v,{source=false}={}){
 exact(v,source?['taskId','reference','proofDigest']:['reference','proofDigest']);const reference=safeText(v.reference,'proof reference',220),proofDigest=digest(v.proofDigest);
 if(!/^(?:artifact|receipt|evidence):[A-Za-z0-9:_-]{1,200}$/.test(reference))throw bad('Use an exact safe artifact, receipt or evidence reference');
 if(reference.startsWith('artifact:')&&reference!=='artifact:'+proofDigest)throw bad('Artifact reference digest mismatch');
 return source?{taskId:id(v.taskId,'source task ID'),reference,proofDigest}:{reference,proofDigest};
}
function cases(v,label){if(!Array.isArray(v)||v.length<1||v.length>MAX_CASES)throw bad('Provide one to eight '+label+' cases');const ids=new Set();return v.map(c=>{exact(c,['id','label','expected']);const key=id(c.id,'case ID'),title=safeText(c.label,'case label',160),expected=safeText(c.expected,'deterministic expected result',650);if(ids.has(key))throw bad('Duplicate case ID');ids.add(key);return {id:key,label:title,expected}})}
function verifySource(source,design,verify){let ok=false;try{ok=typeof verify==='function'&&verify(clone(source),{projectId:design.projectId,targetType:design.targetType,targetId:design.targetId,designDigest:design.designDigest})===true}catch{}
 if(!ok)throw bad('Source task or mission evidence is not independently verified for this proposal',409)}
function designOf(data,old,options){
 const projectId=chosen(data,old,'projectId'),targetType=chosen(data,old,'targetType'),targetId=id(chosen(data,old,'targetId'),'target ID');projectAllowed(options.projects,projectId);if(!TARGETS.has(targetType))throw bad('Only advisory workflow templates or skill methods may be proposed');
 if(old&&projectId!==old.projectId)throw bad('Proposal cannot move across projects',409);
 if(old&&(targetType!==old.targetType||targetId!==old.targetId))throw bad('Proposal target is immutable; create a new proposal to change it',409);
 const baselineSummary=safeText(chosen(data,old,'baselineSummary'),'baseline summary',1800),proposedChange=safeText(chosen(data,old,'proposedChange'),'proposed advisory change',1800);
 if(norm(baselineSummary)===norm(proposedChange))throw bad('Proposal must describe a substantive candidate change');
 const acceptanceCases=cases(chosen(data,old,'acceptanceCases'),'acceptance'),holdoutCases=cases(chosen(data,old,'holdoutCases'),'separate holdout');
 const all=[...acceptanceCases,...holdoutCases];if(new Set(all.map(c=>c.id)).size!==all.length||new Set(all.map(c=>norm(c.label)+'\n'+norm(c.expected))).size!==all.length)throw bad('Acceptance and holdout cases must use distinct IDs and examples');
 const source=proof(chosen(data,old,'source'),{source:true});
 const design={projectId,targetType,targetId,baselineSummary,proposedChange,acceptanceCases,holdoutCases,source};return {...design,designDigest:hash(design)};
}
const comparisonState=()=>({state:'pending',note:'No improvement verified until current baseline and candidate receipts pass independent validation.'});
const safety={advisoryOnly:true,applied:false,execution:'manual_owner_adoption_only'};
export function putImprovementProposal(store,data={},options={}){
 const ctx=readStore(store);exact(data,['confirmed','id','expectedDigest','projectId','targetType','targetId','baselineSummary','proposedChange','acceptanceCases','holdoutCases','source']);confirmed(data);const old=previous(ctx,data,{allowCreate:true});
 if(old&&old.status!=='draft')throw bad('Only a draft may be edited; accepted, rejected and archived proposals are immutable',409);
 if(!old&&ctx.latest.size>=MAX_PROPOSALS)throw bad('Improvement proposal limit reached',409);
 const design=designOf(data,old,options);verifySource(design.source,design,options.verifySource);
 if(old&&old.designDigest===design.designDigest)return {state:ctx.state,proposal:clone(old)};
 if([...ctx.latest.values()].some(p=>p.id!==old?.id&&p.status!=='archived'&&p.designDigest===design.designDigest))throw bad('Matching improvement proposal already exists',409);
 const row=revision(old,{...design,status:'draft',evidence:[],comparison:comparisonState(),decisionReason:null,decidedAt:null,...safety},options.now);return append(ctx,row);
}
function variantDigest(p,variant){return hash({designDigest:p.designDigest,variant,text:variant==='baseline'?p.baselineSummary:p.proposedChange})}
function findCase(p,caseId){const a=p.acceptanceCases.find(c=>c.id===caseId);if(a)return {suite:'acceptance',case:a};const h=p.holdoutCases.find(c=>c.id===caseId);if(h)return {suite:'holdout',case:h};throw bad('Case not present in the frozen proposal',404)}
export function improvementReceiptContext(p,caseId,variant){
 if(!plain(p)||!SHA.test(p.digest??'')||rowDigest(p)!==p.digest)throw bad('Exact proposal revision required',409);
 if(!['baseline','candidate'].includes(variant))throw bad('Unsupported improvement variant');
 const c=findCase(p,id(caseId,'case ID'));
 return {proposalId:p.id,projectId:p.projectId,targetType:p.targetType,targetId:p.targetId,designDigest:p.designDigest,source:clone(p.source),variant,variantDigest:variantDigest(p,variant),suite:c.suite,case:clone(c.case)};
}
function validateResult(receipt,p,c,variant,verify){
 const context=improvementReceiptContext(p,c.case.id,variant);
 let outcome;try{outcome=typeof verify==='function'?verify(clone(receipt),context):null}catch{outcome=null}
 if(!plain(outcome)||Object.keys(outcome).some(k=>!['passed','observed','costMicros','latencyMs'].includes(k))||typeof outcome.passed!=='boolean')throw bad('No trusted deterministic verifier result for this exact case, variant and receipt',409);
 const observed=safeText(outcome.observed,'verifier observation',600);const clean={passed:outcome.passed,observed};
 for(const k of ['costMicros','latencyMs'])if(own(outcome,k)){const v=outcome[k];if(!Number.isSafeInteger(v)||v<0||v>1000000000000)throw bad('Invalid verified comparison metric',409);clean[k]=v}
 return {...receipt,variantDigest:context.variantDigest,...clean};
}
function compare(p,evidence){
 const total=p.acceptanceCases.length+p.holdoutCases.length,ready=evidence.length===total;
 const baselinePassed=evidence.filter(e=>e.baseline.passed===true).length,candidatePassed=evidence.filter(e=>e.candidate.passed===true).length;
 const regressions=evidence.filter(e=>e.baseline.passed===true&&e.candidate.passed!==true).map(e=>e.caseId);
 const improvements=[];if(evidence.some(e=>!e.baseline.passed&&e.candidate.passed))improvements.push('at_least_one_previously_failing_case_now_passes');
 const measures={};for(const k of ['costMicros','latencyMs'])if(ready&&evidence.every(e=>Number.isSafeInteger(e.baseline[k])&&Number.isSafeInteger(e.candidate[k]))){const baseline=evidence.reduce((n,e)=>n+e.baseline[k],0),candidate=evidence.reduce((n,e)=>n+e.candidate[k],0);measures[k]={baseline,candidate};if(candidate<baseline)improvements.push(k==='costMicros'?'verified_total_cost_lower':'verified_total_latency_lower')}
 const eligible=ready&&candidatePassed===total&&!regressions.length&&improvements.length>0;
 return {state:eligible?'eligible_for_owner_review':ready?'not_improved':'pending',eligible,total,verifiedCases:evidence.length,baselinePassed,candidatePassed,regressions,improvements,measures,holdoutPassed:evidence.filter(e=>e.suite==='holdout'&&e.candidate.passed===true).length,holdoutTotal:p.holdoutCases.length};
}
export function recordImprovementEvidence(store,data={},options={}){
 const ctx=readStore(store);exact(data,['confirmed','id','expectedDigest','caseId','baseline','candidate']);confirmed(data);const p=previous(ctx,data);if(p.status!=='draft')throw bad('Only draft proposals may record evidence',409);
 const c=findCase(p,id(data.caseId,'case ID'));const baseline=proof(data.baseline),candidate=proof(data.candidate);if(baseline.reference===candidate.reference&&baseline.proofDigest===candidate.proofDigest)throw bad('Baseline and candidate require distinct independently verified receipts',409);
 const entry={caseId:c.case.id,suite:c.suite,caseDigest:hash(c.case),baseline:validateResult(baseline,p,c,'baseline',options.verifyResult),candidate:validateResult(candidate,p,c,'candidate',options.verifyResult)};
 const prior=p.evidence.find(e=>e.caseId===entry.caseId);if(prior&&canon(prior)===canon(entry))return {state:ctx.state,proposal:clone(p)};
 const evidence=[...p.evidence.filter(e=>e.caseId!==entry.caseId),entry].sort((a,b)=>a.caseId<b.caseId?-1:a.caseId>b.caseId?1:0);
 return append(ctx,revision(p,{...fieldsOf(p),evidence,comparison:compare(p,evidence)},options.now));
}
function reverifyAll(p,options){
 verifySource(p.source,p,options.verifySource);
 if(p.evidence.length!==p.acceptanceCases.length+p.holdoutCases.length)throw bad('All acceptance and separate holdout cases require verified receipts; proposal remains draft',409);
 const seen=new Set();const verified=[];for(const e of p.evidence){
  if(seen.has(e.caseId))throw bad('Duplicate comparison case evidence',409);seen.add(e.caseId);
  const c=findCase(p,e.caseId);if(c.suite!==e.suite||hash(c.case)!==e.caseDigest)throw bad('Comparison case changed; review the new draft',409);
  const b=proof({reference:e.baseline.reference,proofDigest:e.baseline.proofDigest}),a=proof({reference:e.candidate.reference,proofDigest:e.candidate.proofDigest});
  if(b.reference===a.reference&&b.proofDigest===a.proofDigest)throw bad('Comparison receipts must be distinct',409);
  const baseline=validateResult(b,p,c,'baseline',options.verifyResult),candidate=validateResult(a,p,c,'candidate',options.verifyResult);
  if(canon(baseline)!==canon(e.baseline)||canon(candidate)!==canon(e.candidate))throw bad('Comparison evidence changed; record fresh exact evidence before acceptance',409);
  verified.push({...e,baseline,candidate});
 }return verified;
}
export function setImprovementStatus(store,data={},options={}){
 const ctx=readStore(store);exact(data,['confirmed','id','expectedDigest','status','reason']);confirmed(data);const p=previous(ctx,data),status=data.status;
 if(!['accepted','rejected','archived'].includes(status))throw bad('Unsupported improvement decision');
 if(status===p.status)return {state:ctx.state,proposal:clone(p)};
 if(p.status==='archived'||status!=='archived'&&p.status!=='draft')throw bad('Only a draft may be accepted/rejected; archives remain immutable',409);
 const reason=safeText(data.reason,'owner decision reason',600);let comparison=p.comparison;
 if(status==='accepted'){const evidence=reverifyAll(p,options);comparison=compare(p,evidence);if(!comparison.eligible)throw bad('Candidate must pass every current acceptance/holdout case without regression and demonstrate verified improvement; proposal remains draft',409)}
 const fields={...fieldsOf(p),status,comparison,decisionReason:reason,decidedAt:stamp(options.now),...safety};
 return append(ctx,revision(p,fields,options.now));
}
export function listImprovementProposals(store,{projectId,status}={}){
 const ctx=readStore(store);if(projectId!==undefined&&projectId!==null)id(projectId,'project ID');if(status!==undefined&&!STATES.has(status))throw bad('Invalid proposal status filter');
 return [...ctx.latest.values()].filter(p=>(!projectId||p.projectId===projectId)&&(!status||p.status===status)).sort((a,b)=>a.updatedAt===b.updatedAt?(a.id<b.id?-1:1):a.updatedAt>b.updatedAt?-1:1).map(x=>clone(x));
}
export function getImprovementProposalHistory(store,idValue){const ctx=readStore(store);const key=id(idValue,'proposal ID');if(!ctx.latest.has(key))throw bad('Improvement proposal not found',404);return ctx.state.proposals.filter(p=>p.id===key).map(x=>clone(x))}
export const IMPROVEMENT_LAB_LIMITS=Object.freeze({maxProposals:MAX_PROPOSALS,maxRevisions:MAX_REVISIONS,maxCasesPerSuite:MAX_CASES,maxStoreBytes:MAX_STORE});
