import test from 'node:test';
import assert from 'node:assert/strict';
import {makeImprovementReceipt,verifyImprovementReceipt,assertDistinctImprovementTasks,improvementTaskId} from './improvement-adapter.mjs';
const sha=c=>c.repeat(64),source={taskId:'task-source',reference:'artifact:'+sha('a'),proofDigest:sha('a')};
const ctx={proposalId:'proposal-1',projectId:'project-1',targetType:'workflow_template',targetId:'wf-1',designDigest:sha('b'),variant:'baseline',variantDigest:sha('c'),suite:'acceptance',case:{id:'case-1',label:'actual artefact',expected:'artifact_verified'},source};
const task={id:'task-1',projectId:'project-1',status:'done',finishedAt:'2026-12-30T10:00:00.000Z',deadlineAt:'2026-12-30T10:05:00.000Z',costMicros:12,resultHarness:'openrouter'};
const evaluateTask=t=>({taskId:t.id,status:t.status,outcome:'artifact-verified',issues:[],billing:{spentMicros:t.costMicros,reservedMicros:0,uncertain:false,recordedCharge:true,receiptVerified:true},approval:{requiredForPaid:true},artifact:{verified:true},latency:{measured:true,executionMs:100}});
const options={verifyTaskProof:()=>({reference:'artifact:'+sha('d'),proofDigest:sha('d')}),evaluateTask,getTask:id=>id===task.id?task:null};
const pair=(t=task,c=ctx,opts=options)=>makeImprovementReceipt(t,c,opts);
const compact=({reference,proofDigest})=>({reference,proofDigest});
test('generates deterministic proof and verifies exact trusted outcome, never user-reported fields',()=>{
 const r=pair();assert.equal(r.passed,true);assert.equal(r.costMicros,12);assert.equal(r.latencyMs,100);assert.equal(improvementTaskId(r),'task-1');assert.deepEqual(pair(),r);
 const v=verifyImprovementReceipt({...r,passed:false,observed:'fake',costMicros:0},ctx,options);assert.deepEqual(v,{passed:true,observed:r.observed,costMicros:12,latencyMs:100});
});
test('stale or changed context/proof/evaluation never verifies',()=>{
 const r=compact(pair());
 for(const c of [{...ctx,variant:'candidate'},{...ctx,variantDigest:sha('e')},{...ctx,suite:'holdout'},{...ctx,case:{...ctx.case,id:'case-2'}},{...ctx,source:{...source,taskId:'other'}},{...ctx,designDigest:sha('e')}])assert.equal(verifyImprovementReceipt(r,c,options),null);
 assert.equal(verifyImprovementReceipt(r,ctx,{...options,verifyTaskProof:()=>({reference:'receipt:x',proofDigest:sha('f')})}),null);
 assert.equal(verifyImprovementReceipt(r,ctx,{...options,getTask:()=>({...task,costMicros:13})}),null);
 assert.equal(verifyImprovementReceipt({...r,proofDigest:sha('f')},ctx,options),null);
 assert.equal(verifyImprovementReceipt(r,ctx,{...options,getTask:()=>({...task,id:'different'})}),null);
});
test('rejects cross-project, active, unsettled, mocks, unverified or unavailable actual proof',()=>{
 for(const t of [{...task,projectId:'other'},{...task,workerActive:true},{...task,status:'running'},{...task,unknownCharge:true},{...task,reserveMicros:1},{...task,resultHarness:'mock'},{...task,finishedAt:null}])assert.throws(()=>pair(t));
 assert.throws(()=>pair(task,ctx,{...options,verifyTaskProof:()=>null}));
 assert.throws(()=>pair(task,ctx,{...options,verifyTaskProof:()=>({reference:'artifact:'+sha('e'),proofDigest:sha('f')})}));
 assert.throws(()=>pair(task,ctx,{...options,evaluateTask:()=>({...evaluateTask(task),taskId:'wrong'})}));
});
test('evaluates exact objective criteria and refuses missing metrics or unsupported criteria',()=>{
 const c=key=>({...ctx,case:{...ctx.case,expected:key}});
 for(const [k,expected] of [['no_unresolved_charge',true],['deadline_respected',true],['cost_at_most:12',true],['cost_at_most:11',false],['latency_at_most:99',false],['latency_at_most:100',true],['public_evidence_recorded',false]])assert.equal(pair(task,c(k)).passed,expected);
 assert.equal(pair(task,c('deadline_respected'),options).passed,true);
 assert.equal(pair({...task,deadlineAt:'2026-12-30T09:59:00.000Z'},c('deadline_respected')).passed,false);
 assert.throws(()=>pair({...task,deadlineAt:null},c('deadline_respected')));
 for(const key of ['anything the owner says','cost_at_most:01','cost_at_most:-1','latency_at_most:1000000000001'])assert.throws(()=>pair(task,c(key)));
 const noCost={...options,evaluateTask:t=>({...evaluateTask(t),billing:{...evaluateTask(t).billing,receiptVerified:false}})};
 assert.throws(()=>pair(task,c('cost_at_most:100'),noCost));assert.equal(pair(task,ctx,noCost).costMicros,undefined);
 const noTime={...options,evaluateTask:t=>({...evaluateTask(t),latency:{measured:false,executionMs:null}})};
 assert.throws(()=>pair(task,c('latency_at_most:100'),noTime));assert.equal(pair(task,ctx,noTime).latencyMs,undefined);
});
test('distinct task mapping prevents reusing the same receipt or task in a separate holdout or variant',()=>{
 const a=pair(),b=pair({...task,id:'task-2'},{...ctx,variant:'candidate',variantDigest:sha('e')});
 assert.equal(assertDistinctImprovementTasks({evidence:[]},'case-1',a,b),true);
 assert.throws(()=>assertDistinctImprovementTasks({evidence:[]},'case-1',a,pair(task,{...ctx,variant:'candidate'})));
 const p={evidence:[{caseId:'case-1',baseline:a,candidate:b}]};
 assert.equal(assertDistinctImprovementTasks(p,'case-1',a,b),true);
 assert.throws(()=>assertDistinctImprovementTasks(p,'holdout',a,b));
 assert.equal(assertDistinctImprovementTasks(p,'holdout',pair({...task,id:'task-3'}),pair({...task,id:'task-4'})),true);
});
