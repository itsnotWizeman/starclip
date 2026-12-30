// Deterministic adapter for owner-mapped, independently verified settled tasks.
// No dispatch, inference, evaluation by language model or mutation.
import {createHash} from 'node:crypto';
const ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/, SHA=/^[a-f0-9]{64}$/, REF=/^(?:artifact|receipt|evidence):[A-Za-z0-9:_-]{1,200}$/;
const err=(message)=>Object.assign(new Error(message),{statusCode:409});
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const canon=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canon).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
const hash=v=>createHash('sha256').update(canon(v)).digest('hex');
const metric=v=>Number.isSafeInteger(v)&&v>=0&&v<=1e12;
const taskId=v=>typeof v==='string'&&ID.test(v)&&!['constructor','prototype','__proto__'].includes(v);
const checkId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(v)&&!v.includes('..')&&!['constructor','prototype','__proto__'].includes(v);
const validProof=p=>plain(p)&&typeof p.reference==='string'&&REF.test(p.reference)&&typeof p.proofDigest==='string'&&SHA.test(p.proofDigest)&&(!p.reference.startsWith('artifact:')||p.reference==='artifact:'+p.proofDigest);
const supportedFixed=new Set(['artifact_verified','public_evidence_recorded','no_unresolved_charge','deadline_respected']);
export const IMPROVEMENT_CRITERIA=Object.freeze([...supportedFixed,'cost_at_most:<micro>','latency_at_most:<ms>']);
function criterionOf(value){
 if(supportedFixed.has(value))return {key:value};
 const m=typeof value==='string'&&/^(cost_at_most|latency_at_most):(0|[1-9][0-9]{0,12})$/.exec(value);
 if(!m||!metric(Number(m[2])))throw err('Unsupported deterministic improvement criterion');
 return {key:m[1],limit:Number(m[2])}
}
function cleanContext(c){
 if(!plain(c)||!checkId(c.proposalId)||!checkId(c.projectId)||!checkId(c.targetId)||!['workflow_template','skill_method'].includes(c.targetType)||!SHA.test(c.designDigest??'')||!SHA.test(c.variantDigest??'')||!['baseline','candidate'].includes(c.variant)||!['acceptance','holdout'].includes(c.suite)||!plain(c.case)||!checkId(c.case.id)||typeof c.case.label!=='string'||c.case.label.length>160||!c.case.label.trim()||!validProof(c.source)||!taskId(c.source.taskId))throw err('Invalid exact improvement receipt context');
 criterionOf(c.case.expected);
 return {proposalId:c.proposalId,projectId:c.projectId,targetType:c.targetType,targetId:c.targetId,designDigest:c.designDigest,variant:c.variant,variantDigest:c.variantDigest,suite:c.suite,case:{id:c.case.id,label:c.case.label,expected:c.case.expected},source:{taskId:c.source.taskId,reference:c.source.reference,proofDigest:c.source.proofDigest}};
}
function criteriaOutcome(task,evaluation,context){
 const {key,limit}=criterionOf(context.case.expected),{billing,approval,artifact,latency}=evaluation;
 if(!plain(evaluation)||evaluation.taskId!==task.id||evaluation.status!==task.status||!plain(billing)||!plain(approval)||!plain(artifact)||!plain(latency)||!Array.isArray(evaluation.issues))throw err('No deterministic evaluation for the exact task');
 if(!metric(billing.reservedMicros)||billing.reservedMicros!==0||billing.uncertain!==false)throw err('Task has unsettled billing');
 // Paid cost is known only with a reverified provider receipt. Unmetered cost
 // is the recorded provider charge (not account usage or total economic cost).
 const costKnown=metric(billing.spentMicros)&&billing.recordedCharge===true&&
  (billing.receiptVerified===true||approval.requiredForPaid===false&&billing.spentMicros===0);
 const measured=latency.measured===true&&metric(latency.executionMs);
 let passed,observed;
 if(key==='artifact_verified'){if(typeof artifact.verified!=='boolean')throw err('Artifact verification unknown');passed=artifact.verified===true;observed=passed?'Artifact independently verified.':'No independently verified artifact.'}
 else if(key==='public_evidence_recorded'){passed=evaluation.outcome==='public-evidence-recorded';observed=passed?'Scoped public evidence handoff recorded.':'No verified public-evidence handoff recorded.'}
 else if(key==='no_unresolved_charge'){if(!costKnown)throw err('Recorded provider charge cannot be independently verified');passed=true;observed='No outstanding charge or reservation.'}
 else if(key==='deadline_respected'){const deadline=Date.parse(task.deadlineAt??''),finished=Date.parse(task.finishedAt??'');if(!Number.isFinite(deadline)||!Number.isFinite(finished))throw err('Recorded deadline and finish time required');passed=finished<=deadline&&task.stopReason!=='deadline_exceeded';observed=passed?'Recorded finish met deadline.':'Recorded finish exceeded deadline.'}
 else if(key==='cost_at_most'){if(!costKnown)throw err('Recorded provider charge cannot be independently verified');passed=billing.spentMicros<=limit;observed='Verified provider charge '+billing.spentMicros+' microdollars; maximum '+limit+'.'}
 else if(key==='latency_at_most'){if(!measured)throw err('Measured execution latency required');passed=latency.executionMs<=limit;observed='Recorded execution latency '+latency.executionMs+' ms; maximum '+limit+'.'}
 const outcome={passed,observed};if(costKnown)outcome.costMicros=billing.spentMicros;if(measured)outcome.latencyMs=latency.executionMs;return outcome;
}
/** Owner mapping must be reviewed by the caller before this helper is used.
 * A mapping attests the chosen task's evidence, not which textual method was
 * actually followed. Independent holdout ownership remains owner responsibility.
 */
export function makeImprovementReceipt(task,context,{verifyTaskProof,evaluateTask}={}){
 const c=cleanContext(context);
 if(!plain(task)||!taskId(task.id)||task.projectId!==c.projectId||!['done','failed','cancelled','needs_review'].includes(task.status)||task.workerActive===true||task.unknownCharge||task.reserveMicros||!Number.isFinite(Date.parse(task.finishedAt??'')))throw err('Owner must map an actual settled same-project task');
 if(task.resultHarness==='mock'||task.executionKind==='mock')throw err('Mock fixtures cannot attest real improvement');
 if(typeof verifyTaskProof!=='function'||typeof evaluateTask!=='function')throw err('Trusted task proof and evaluation callbacks required');
 const sourceProof=verifyTaskProof(task);if(!validProof(sourceProof))throw err('Current task proof could not be independently verified');
 const evaluation=evaluateTask(task);if(!plain(evaluation))throw err('Current task evaluation unavailable');
 const outcome=criteriaOutcome(task,evaluation,c);
 const proofDigest=hash({version:1,context:c,task:{id:task.id,projectId:task.projectId,status:task.status,finishedAt:task.finishedAt,proof:{reference:sourceProof.reference,proofDigest:sourceProof.proofDigest}},outcome});
 return {reference:'evidence:'+task.id+':'+proofDigest,proofDigest,...outcome};
}
export function improvementTaskId(receipt){
 if(!receipt||typeof receipt.reference!=='string'||typeof receipt.proofDigest!=='string'||!SHA.test(receipt.proofDigest))return null;
 const match=/^evidence:([A-Za-z0-9][A-Za-z0-9_-]{0,99}):([a-f0-9]{64})$/.exec(receipt.reference);
 return match&&taskId(match[1])&&match[2]===receipt.proofDigest?match[1]:null;
}
export function verifyImprovementReceipt(receipt,context,{getTask,verifyTaskProof,evaluateTask}={}){
 try{const id=improvementTaskId(receipt);if(!id||typeof getTask!=='function')return null;
  const task=getTask(id);if(task?.id!==id)return null;
  const current=makeImprovementReceipt(task,context,{verifyTaskProof,evaluateTask});
  if(current.reference!==receipt.reference||current.proofDigest!==receipt.proofDigest)return null;
  const {reference,proofDigest,...outcome}=current;return outcome;
 }catch{return null}
}
/** Enforce distinct actual tasks across all recorded case variants. In the
 * owner endpoint use before recording and again at acceptance/reverification.
 */
export function assertDistinctImprovementTasks(proposal,caseId,baseline,candidate){
 const seen=new Set(),add=r=>{const id=improvementTaskId(r);if(!id||seen.has(id))throw err('Every baseline, candidate and separate holdout requires a distinct verified task');seen.add(id)};
 for(const e of proposal?.evidence??[]){if(e.caseId===caseId)continue;add(e.baseline);add(e.candidate)}
 add(baseline);add(candidate);return true;
}
