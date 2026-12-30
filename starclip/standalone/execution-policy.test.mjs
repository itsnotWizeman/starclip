import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyExecutionPolicy,previewExecutionCap,applyExecutionCap,assertExecutionAdmission,assertUnmeteredExecutionAllowed,executionPolicySummary,normalizeDeadline,deadlineState,recommendModel,evaluateTaskEvidence,evaluateExecutionTrace,LIFETIME_CAP_MICROS} from './execution-policy.mjs';
import {modelProfile} from './model-profiles.mjs';
const task=(id,more={})=>({id,agentId:'agent-1',projectId:'project-1',workflowId:'flow-1',status:'backlog',costMicros:null,reserveMicros:0,unknownCharge:false,...more});
const setCap=(p,tasks,scope,id,capMicros)=>{const change={scope,id,capMicros};const {reviewDigest}=previewExecutionCap(p,tasks,change);return applyExecutionCap(p,tasks,{...change,reviewDigest,confirmed:true})};
const clock=()=>new Date('2026-12-01T10:00:00.000Z');
const sha='a'.repeat(64);

test('caps bind exact owner review and never mutate the previous policy or task ledger',()=>{
 const tasks=[task('old',{status:'done',costMicros:123})];const p=emptyExecutionPolicy();
 const change={scope:'project',id:'project-1',capMicros:200};const review=previewExecutionCap(p,tasks,change);
 assert.equal(review.current.spentMicros,123);assert.equal(review.current.capMicros,null);assert.match(review.reviewDigest,/^[a-f0-9]{64}$/);
 assert.throws(()=>applyExecutionCap(p,tasks,{...change,reviewDigest:review.reviewDigest}),/confirm/);
 assert.throws(()=>applyExecutionCap(p,tasks,{...change,capMicros:201,reviewDigest:review.reviewDigest,confirmed:true}),/expired/);
 const next=applyExecutionCap(p,tasks,{...change,reviewDigest:review.reviewDigest,confirmed:true});
 assert.deepEqual(p,emptyExecutionPolicy());assert.equal(next.revision,1);assert.deepEqual(next.caps,[change]);
 assert.equal(tasks[0].costMicros,123);
 assert.throws(()=>applyExecutionCap(next,tasks,{...change,reviewDigest:review.reviewDigest,confirmed:true}),/expired/);
});

test('all overlapping project/workflow/agent caps apply at exact integer limits',()=>{
 const tasks=[task('old',{status:'done',costMicros:100}),task('next')];
 let p=setCap(emptyExecutionPolicy(),tasks,'project','project-1',500);
 p=setCap(p,tasks,'workflow','flow-1',400);p=setCap(p,tasks,'agent','agent-1',300);
 const a=assertExecutionAdmission(p,tasks,tasks[1],200);assert.equal(a.applied.length,3);assert.equal(a.applied.find(x=>x.scope==='agent').remainingAfterMicros,0);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[1],201),/agent budget/);
 tasks.push(task('different',{agentId:'agent-2',workflowId:'flow-2'}));
 assert.equal(assertExecutionAdmission(p,tasks,tasks[2],400).applied.length,1);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[2],401),/project budget/);
});

test('same event-loop second concurrent reservation sees first persisted commitment; admit recheck not double counted',()=>{
 const tasks=[task('a'),task('b',{agentId:'agent-2'})];const p=setCap(emptyExecutionPolicy(),tasks,'project','project-1',1000);
 assertExecutionAdmission(p,tasks,tasks[0],700);tasks[0].reserveMicros=700;tasks[0].status='running';
 assertExecutionAdmission(p,tasks,tasks[0],0);assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[0],1),/already holds/);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[1],301),/project budget/);
 assertExecutionAdmission(p,tasks,tasks[1],300);tasks[1].reserveMicros=300;
 assert.equal(executionPolicySummary(p,tasks).groups.find(x=>x.scope==='project'&&x.id==='project-1').remainingMicros,0);
});

test('failed, cancelled and superseded records retain verified costs and reservations',()=>{
 const tasks=[task('old-failed',{status:'failed',costMicros:140,supersededBy:'current'}),task('old-cancel',{status:'cancelled',costMicros:80,reserveMicros:20}),task('current',{recoveredFrom:'old-failed'})];
 const p=setCap(emptyExecutionPolicy(),tasks,'project','project-1',300),group=executionPolicySummary(p,tasks).groups.find(x=>x.scope==='project'&&x.id==='project-1');
 assert.equal(group.spentMicros,220);assert.equal(group.reservedMicros,20);assert.equal(group.remainingMicros,60);assert.equal(group.statuses.cancelled,1);assert.equal(group.statuses.failed,1);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[2],61),/project budget/);
 assertExecutionAdmission(p,tasks,tasks[2],60);
});

test('scope cap change refuses below committed cost and stale ledger; removal requires exact fresh owner review',()=>{
 const tasks=[task('a',{status:'running',costMicros:100,reserveMicros:100})],p=setCap(emptyExecutionPolicy(),tasks,'agent','agent-1',250);
 assert.throws(()=>previewExecutionCap(p,tasks,{scope:'agent',id:'agent-1',capMicros:199}),/below actual/);
 assert.doesNotThrow(()=>previewExecutionCap(p,tasks,{scope:'agent',id:'agent-1',capMicros:200}));
 const change={scope:'agent',id:'agent-1',capMicros:null},review=previewExecutionCap(p,tasks,change);
 tasks.push(task('other',{projectId:'project-2',agentId:'agent-2',workflowId:null,status:'done',costMicros:1}));
 assert.throws(()=>applyExecutionCap(p,tasks,{...change,confirmed:true,reviewDigest:review.reviewDigest}),/expired/);
 const removed=setCap(p,tasks,change.scope,change.id,null);assert.deepEqual(removed.caps,[]);assert.equal(p.caps.length,1);
});

test('uncertain charge anywhere closes paid admission and cap changes even after cancellation',()=>{
 const tasks=[task('uncertain',{projectId:'other',scope:'private',status:'cancelled',reserveMicros:100,unknownCharge:true}),task('next')];
 const p=emptyExecutionPolicy();assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[1],1),/Unresolved provider charge/);
 assert.throws(()=>previewExecutionCap(p,tasks,{scope:'agent',id:'agent-1',capMicros:1000}),/Unresolved provider charge/);
 assert.equal(executionPolicySummary(p,tasks).global.uncertain,true);
 // Resolve actual original receipt, not reset ledger, then admission may proceed.
 tasks[0].unknownCharge=false;tasks[0].reserveMicros=0;tasks[0].costMicros=11;assertExecutionAdmission(p,tasks,tasks[1],1);
 assert.equal(executionPolicySummary(p,tasks).global.spentMicros,11);
});

test('hard lifetime limit remains applied with no custom caps and after optional cap removal',()=>{
 const tasks=[task('charged',{status:'done',costMicros:LIFETIME_CAP_MICROS-1}),task('next')];
 const p=emptyExecutionPolicy();assertExecutionAdmission(p,tasks,tasks[1],1);assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[1],2),/Lifetime budget/);
 assert.throws(()=>previewExecutionCap(p,tasks,{scope:'agent',id:'next',capMicros:LIFETIME_CAP_MICROS+1}),/lifetime/);
});

test('zero cap disables paid work; no usage reset and pending empty scope is represented',()=>{
 const tasks=[task('a')],p=setCap(emptyExecutionPolicy(),tasks,'agent','agent-1',0);
 assertExecutionAdmission(p,tasks,tasks[0],0);assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[0],1),/agent budget/);
 const summary=executionPolicySummary(setCap(p,tasks,'project','future-project',100),tasks);const empty=summary.groups.find(x=>x.id==='future-project');assert.equal(empty.taskCount,0);assert.equal(empty.remainingMicros,100);
});

test('admission verifies actual recorded immutable scope and rejects invalid/malformed/overflowed ledger',()=>{
 const tasks=[task('a')],p=emptyExecutionPolicy();
 assert.throws(()=>assertExecutionAdmission(p,tasks,{...tasks[0],projectId:'elsewhere'},1),/scope changed/);
 assert.throws(()=>assertExecutionAdmission(p,tasks,task('absent'),1),/not in actual/);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[0],-1),/non-negative/);
 assert.throws(()=>assertExecutionAdmission(p,tasks,tasks[0],0.5),/integer/);
 assert.throws(()=>executionPolicySummary(p,[task('a'),task('a')]),/Duplicate task/);
 assert.throws(()=>executionPolicySummary(p,[task('bad',{costMicros:-1})]),/non-negative/);
 assert.throws(()=>executionPolicySummary(p,[task('bad',{unknownCharge:'false'})]),/uncertainty/);
 assert.throws(()=>executionPolicySummary(p,[task('bad',{reserveMicros:1,reservedMicros:2})]),/Conflicting reservation/);
 assert.throws(()=>executionPolicySummary(p,[task('a',{costMicros:Number.MAX_SAFE_INTEGER}),task('b',{costMicros:1})]),/safe integer range/);
 for(const change of [{scope:'root',id:'a',capMicros:1},{scope:'project',id:'../../vault',capMicros:1},{scope:'project',id:'a',capMicros:'100'},{scope:'agent',id:'a',capMicros:-1}])assert.throws(()=>previewExecutionCap(p,tasks,change));
 assert.throws(()=>executionPolicySummary({version:1,revision:0,caps:[{scope:'project',id:'a',capMicros:1},{scope:'project',id:'a',capMicros:2}]},tasks),/duplicate/);
});

test('public task ledger projection aliases supported; tokens are actual reported counts only',()=>{
 const tasks=[{id:'a',agentId:'agent-1',status:'done',costMicros:5,reservedMicros:0,billingUncertain:false,providerUsage:{inputTokens:33,outputTokens:8}},task('b',{status:'done',costMicros:6,result:'do not estimate token counts from text'}),task('c',{projectId:null,workflowId:null,usage:{prompt_tokens:2,completion_tokens:1}})];
 const summary=executionPolicySummary(emptyExecutionPolicy(),tasks);assert.equal(summary.global.spentMicros,11);assert.equal(summary.global.inputTokens,35);assert.equal(summary.global.outputTokens,9);assert.equal(summary.global.unreportedTokenTaskCount,1);assert.equal(summary.global.reportedTokenTaskCount,2);
 assert.equal(summary.groups.find(x=>x.scope==='project'&&x.id===null).taskCount,2);
});

test('execution deadline requires future absolute timestamp; separate dueDate is not deadline',()=>{
 assert.equal(normalizeDeadline('2026-12-01T11:00:00+01:00',{now:()=>new Date('2026-12-01T09:00:00Z')}),'2026-12-01T10:00:00.000Z');
 for(const invalid of ['2026-12-01T10:00:00','2026-12-01T10:00:00Z','2026-02-30T10:00:00Z','2027-02-29T10:00:00Z','2027-12-01T24:00:00Z','bad'])assert.throws(()=>normalizeDeadline(invalid,{now:clock}));
 assert.equal(normalizeDeadline(null,{now:clock}),null);
 assert.deepEqual(deadlineState(task('a',{dueDate:'2026-01-01'}),{now:clock}),{deadlineAt:null,remainingMs:null,expired:false,stopReason:null});
 assert.equal(deadlineState(task('a',{deadlineAt:'2026-12-01T10:00:00.100Z',status:'queued'}),{now:clock}).remainingMs,100);
 const expired=deadlineState(task('b',{deadlineAt:'2026-12-01T10:00:00.000Z',status:'running',reserveMicros:500}),{now:clock});assert.equal(expired.expired,true);assert.equal(expired.stopReason,'deadline_exceeded');assert.equal(expired.remainingMs,0);
 assert.throws(()=>deadlineState(task('a',{deadlineAt:'invalid'}),{now:clock}),/absolute ISO/);
});

test('routing quality tiers are advisory; keep appropriate current profiles, no mutation or verified availability claim',()=>{
 const a={model:'openai/gpt-4.1',harness:'openrouter'};const original=structuredClone(a);
 const r=recommendModel({complexity:'routine',agent:a});assert.equal(modelProfile(r.model).tier,'Economy');assert.equal(r.automaticSwitch,false);assert.equal(r.requiresOwnerReview,true);assert.equal(r.pricesVerified,false);
 assert.equal(recommendModel({agent:a,task:{title:'Independent security audit'}}).keepCurrent,true);assert.equal(recommendModel({agent:a,task:{title:'Independent security audit'}}).tier,'Advanced');
 assert.equal(recommendModel({complexity:'standard',agent:a}).tier,'Balanced');assert.deepEqual(a,original);
 assert.throws(()=>recommendModel({complexity:'system override',agent:a}),/Invalid task complexity/);
});

test('trace evaluator never equates model text or mock with verified action; artifacts require trusted re-read',()=>{
 const text=task('text',{status:'done',result:'I deployed a website and emailed people.',resultHarness:'openrouter',costMicros:12,providerGenerationId:'gen-123',approvalFingerprint:sha,createdAt:'2026-12-01T10:00:00.000Z',startedAt:'2026-12-01T10:00:01.000Z',finishedAt:'2026-12-01T10:00:03.000Z'});
 const a=evaluateTaskEvidence(text);assert.equal(a.outcome,'text-only');assert.equal(a.externalDeliveryVerified,false);assert.equal(a.latency.executionMs,2000);assert.equal(a.latency.queueMs,1000);assert.equal(a.billing.receiptVerified,false);assert.equal(a.approval.recorded,true);
 assert.equal(evaluateTaskEvidence(task('mock',{status:'done',result:'fixture only',resultHarness:'mock',costMicros:0})).outcome,'mock-fixture-only');
 const artifact=task('artifact',{status:'done',costMicros:0,websiteBundle:{bundleSha256:sha},result:'created preview',executionKind:'local-generator'});
 assert.equal(evaluateTaskEvidence(artifact).outcome,'artifact-unverified');assert.equal(evaluateTaskEvidence(artifact,{verifyArtifact:()=>false}).artifact.verified,false);
 assert.equal(evaluateTaskEvidence(artifact,{verifyArtifact:()=>{throw Error('changed')}}).artifact.verified,false);
 assert.equal(evaluateTaskEvidence(artifact,{verifyArtifact:(_t,ref)=>ref==='artifact:'+sha}).outcome,'artifact-verified');
 assert.equal(evaluateTaskEvidence(artifact,{verifyArtifact:async()=>true}).artifact.verified,false);
 assert.equal(evaluateTaskEvidence(text,{verifyReceipt:(_t,gen)=>gen==='gen-123'}).billing.receiptVerified,true);
});

test('trace evaluator reports duplicate receipts and unresolved billing without deduping recorded spend',()=>{
 const a=task('a',{status:'done',costMicros:25,providerGenerationId:'gen-double',approvalFingerprint:sha,result:'draft'}),b=task('b',{status:'cancelled',costMicros:25,reserveMicros:9,unknownCharge:true,providerGenerationId:'gen-double'}),c=task('public',{status:'done',costMicros:2,webEvidence:{searches:1,sources:[{url:'https://example.org/source'}]},result:'evidence'});
 const trace=evaluateExecutionTrace([a,b,c]);assert.equal(trace.ledger.spentMicros,52);assert.equal(trace.ledger.reservedMicros,9);assert.equal(trace.ledger.uncertain,true);assert.deepEqual(trace.duplicates,[{firstTaskId:'a',duplicateTaskId:'b'}]);assert.equal(trace.outcomes['provider-citations-recorded'],1);assert.equal(trace.latency.measuredTaskCount,0);
 assert.equal(trace.rows[1].outcome,'not-complete');assert.equal(trace.rows[1].billing.uncertain,true);
 const malicious=task('forged',{status:'done',result:'done',webEvidence:{searches:1,sources:[{url:'file:///etc/passwd'}]}});assert.equal(evaluateTaskEvidence(malicious).outcome,'text-only');
});


test('unmetered Codex cannot bypass a covered USD cap; uncapped legacy choice remains intact',()=>{
 const tasks=[task('a'),task('b',{projectId:'uncapped',workflowId:null,agentId:'other',status:'done',executionHarness:'codex'})];
 const p=setCap(emptyExecutionPolicy(),tasks,'project','project-1',50000);
 assert.throws(()=>assertUnmeteredExecutionAllowed(p,tasks[0],'codex'),/unmetered/);
 assert.equal(assertUnmeteredExecutionAllowed(p,tasks[1],'codex').unmetered,true);
 assert.equal(assertUnmeteredExecutionAllowed(p,tasks[0],'mock').unmetered,false);
 assert.equal(executionPolicySummary(p,tasks).global.unmeteredTaskCount,1);
 assert.equal(recommendModel({complexity:'standard',agent:{model:'openai/gpt-4.1',harness:'codex'}}).appliesToOpenRouter,false);
});
