import test from 'node:test';import assert from 'node:assert/strict';
import {emptyImprovementLab,putImprovementProposal,recordImprovementEvidence,setImprovementStatus,listImprovementProposals,getImprovementProposalHistory,improvementReceiptContext} from './improvement-lab.mjs';
const now='2026-12-30T22:45:00.000Z',later='2026-12-30T22:46:00.000Z';
const digest=(n)=>n.repeat(64),projects=[{id:'web',archived:false},{id:'copy',archived:false},{id:'old',archived:true}];
const source={taskId:'verified-mission',reference:'artifact:'+digest('a'),proofDigest:digest('a')};
const design={confirmed:true,projectId:'web',targetType:'workflow_template',targetId:'website-delivery',baselineSummary:'Build private site immediately after intake.',proposedChange:'Check mobile layout and verified business facts first, then prepare private build.',acceptanceCases:[{id:'layout',label:'Mobile preview check',expected:'Responsive viewport check passes'}],holdoutCases:[{id:'links',label:'Independent hidden navigation case',expected:'All local navigation targets resolve'}],source};
const verifySource=(s,c)=>s.taskId===source.taskId&&s.reference===source.reference&&s.proofDigest===source.proofDigest&&c.projectId==='web'&&c.designDigest.length===64;
const options={projects,verifySource,now};
const create=(store=emptyImprovementLab(),data={},opts={})=>putImprovementProposal(store,{...design,...data},{...options,...opts});
function references(key){return {baseline:{reference:'receipt:'+key+':baseline',proofDigest:key==='layout'?digest('b'):digest('d')},candidate:{reference:'receipt:'+key+':candidate',proofDigest:key==='layout'?digest('c'):digest('e')}}}
const verifier=(receipt,c)=>{
 const valid=references(c.case.id)[c.variant];assert.deepEqual(receipt,valid);assert.equal(c.projectId,'web');assert.equal(c.designDigest.length,64);assert.equal(c.variantDigest.length,64);assert.equal(c.source.taskId,source.taskId);assert.equal(c.suite,c.case.id==='layout'?'acceptance':'holdout');
 return {passed:c.variant==='candidate'||c.case.id==='links',observed:c.variant==='candidate'?'Verified current artifact check passed':'Baseline check read from proof',costMicros:c.variant==='candidate'?4:6,latencyMs:c.variant==='candidate'?10:12};
};
const evidence=(s,p,key,verifyResult=verifier,over={})=>recordImprovementEvidence(s,{confirmed:true,id:p.id,expectedDigest:p.digest,caseId:key,...references(key),...over},{now:later,verifyResult});
const decide=(s,p,status='accepted',opts={})=>setImprovementStatus(s,{confirmed:true,id:p.id,expectedDigest:p.digest,status,reason:'Owner reviewed independently verified decision'},{now:later,verifySource,verifyResult:verifier,...opts});

test('source verification, bounded exact owner draft, and separate unique holdout',()=>{
 const blank=emptyImprovementLab(),a=create(blank);assert.equal(a.proposal.status,'draft');assert.equal(a.proposal.revision,1);assert.equal(a.proposal.applied,false);assert.equal(blank.proposals.length,0);assert.equal(a.proposal.evidence.length,0);
 assert.throws(()=>create(blank,{confirmed:false}),/confirmation/);
 assert.throws(()=>create(blank,{}, {verifySource:undefined}),/not independently verified/);
 assert.throws(()=>create(blank,{projectId:'old'}),/active project/);assert.throws(()=>create(blank,{projectId:'copy'}),/not independently verified/);
 assert.throws(()=>create(blank,{targetType:'model_config'}),/Only advisory/);
 assert.throws(()=>create(blank,{holdoutCases:design.acceptanceCases}),/distinct/);
 assert.throws(()=>create(blank,{holdoutCases:[{...design.acceptanceCases[0],id:'other'}]}),/distinct/);
 assert.throws(()=>create(blank,{holdoutCases:[]}),/one to eight/);
 assert.throws(()=>create(a.state),/Matching/);
 assert.throws(()=>create(blank,{source:{...source,reference:'artifact:'+digest('f')}}),/digest mismatch/);
});

test('deterministic evidence cannot be self-reported; requests bind the exact variant and source',()=>{
 const a=create();assert.throws(()=>evidence(a.state,a.proposal,'layout',undefined,{baseline:{...references('layout').baseline,passed:true}}),/Unexpected/);
 assert.throws(()=>recordImprovementEvidence(a.state,{confirmed:true,id:a.proposal.id,expectedDigest:a.proposal.digest,caseId:'layout',...references('layout')},{now:later}),/No trusted/);
 assert.throws(()=>evidence(a.state,a.proposal,'layout',()=>Promise.resolve({passed:true,observed:'Not trusted'})),/No trusted/);
 assert.throws(()=>evidence(a.state,a.proposal,'layout',verifier,{candidate:references('layout').baseline}),/distinct/);
 assert.throws(()=>evidence(a.state,a.proposal,'outside'),/not present/);
 const b=evidence(a.state,a.proposal,'layout');assert.equal(b.proposal.status,'draft');assert.equal(b.proposal.comparison.state,'pending');assert.equal(b.proposal.evidence[0].suite,'acceptance');assert.equal(a.proposal.evidence.length,0);
 const e=b.proposal.evidence[0];assert.notEqual(e.baseline.variantDigest,e.candidate.variantDigest);assert.equal(e.baseline.passed,false);assert.equal(e.candidate.passed,true);
 assert.throws(()=>decide(b.state,b.proposal),/All acceptance/);
 assert.throws(()=>evidence(b.state,a.proposal,'links'),/Stale/);
});

test('accepted only after fresh proof-backed baseline and holdout improvement; not automatically applied',()=>{
 const a=create(),b=evidence(a.state,a.proposal,'layout'),c=evidence(b.state,b.proposal,'links');
 assert.equal(c.proposal.comparison.eligible,true);assert.equal(c.proposal.comparison.holdoutPassed,1);assert.equal(c.proposal.comparison.measures.costMicros.candidate,8);
 assert.throws(()=>decide(c.state,c.proposal,'accepted',{verifyResult:undefined}),/No trusted/);
 assert.throws(()=>decide(c.state,c.proposal,'accepted',{verifySource:()=>false}),/not independently verified/);
 assert.throws(()=>decide(c.state,c.proposal,'accepted',{verifyResult:(r,x)=>({...verifier(r,x),observed:'Changed observation'})}),/changed/);
 const d=decide(c.state,c.proposal);assert.equal(d.proposal.status,'accepted');assert.equal(d.proposal.applied,false);assert.equal(d.proposal.execution,'manual_owner_adoption_only');
 assert.equal(listImprovementProposals(d.state,{projectId:'web',status:'accepted'}).length,1);assert.equal(listImprovementProposals(d.state,{projectId:'copy'}).length,0);assert.equal(getImprovementProposalHistory(d.state,d.proposal.id).length,4);
 assert.throws(()=>putImprovementProposal(d.state,{confirmed:true,id:d.proposal.id,expectedDigest:d.proposal.digest,proposedChange:'A second candidate'},options),/draft/);
 assert.throws(()=>decide(d.state,d.proposal,'rejected'),/draft/);
 const archived=decide(d.state,d.proposal,'archived',{verifySource:undefined,verifyResult:undefined});assert.equal(archived.proposal.status,'archived');assert.equal(getImprovementProposalHistory(archived.state,d.proposal.id).at(-2).status,'accepted');
});

test('draft amendment resets evidence and changes exact design digest; immutable project and target',()=>{
 const a=create(),b=evidence(a.state,a.proposal,'layout');
 const c=putImprovementProposal(b.state,{confirmed:true,id:b.proposal.id,expectedDigest:b.proposal.digest,proposedChange:'New candidate: require artifact verification before local export.'},{...options,now:later});
 assert.notEqual(c.proposal.designDigest,b.proposal.designDigest);assert.equal(c.proposal.evidence.length,0);assert.equal(c.proposal.previousDigest,b.proposal.digest);assert.equal(b.proposal.evidence.length,1);
 assert.throws(()=>putImprovementProposal(c.state,{confirmed:true,id:c.proposal.id,expectedDigest:c.proposal.digest,projectId:'copy'},options),/cannot move/);
 assert.throws(()=>putImprovementProposal(c.state,{confirmed:true,id:c.proposal.id,expectedDigest:c.proposal.digest,targetId:'other'},options),/immutable/);
 assert.throws(()=>decide(c.state,c.proposal),/All acceptance/);
 const rejected=decide(c.state,c.proposal,'rejected',{verifySource:undefined,verifyResult:undefined});assert.equal(rejected.proposal.status,'rejected');assert.equal(rejected.proposal.applied,false);
});

test('all-passing but unchanged candidates do not qualify; objective cost can independently improve',()=>{
 const allPass=(r,c)=>({passed:true,observed:'Actual check passed'});
 const a=create(),b=evidence(a.state,a.proposal,'layout',allPass),c=evidence(b.state,b.proposal,'links',allPass);assert.equal(c.proposal.comparison.state,'not_improved');
 assert.throws(()=>decide(c.state,c.proposal,'accepted',{verifyResult:allPass}),/demonstrate/);
 const cheaper=(r,c)=>({passed:true,observed:'Actual check passed',costMicros:c.variant==='candidate'?3:5});
 const d=evidence(a.state,a.proposal,'layout',cheaper),e=evidence(d.state,d.proposal,'links',cheaper);assert.equal(e.proposal.comparison.eligible,true);assert.equal(e.proposal.comparison.measures.costMicros.baseline,10);assert.equal(decide(e.state,e.proposal,'accepted',{verifyResult:cheaper}).proposal.status,'accepted');
});

test('failed holdout rejects adoption even with cheaper candidate; no stale/tampered proposal reuse',()=>{
 const regression=(r,c)=>({passed:!(c.variant==='candidate'&&c.suite==='holdout'),observed:'Independent verifier',costMicros:c.variant==='candidate'?1:10});
 const a=create(),b=evidence(a.state,a.proposal,'layout',regression),c=evidence(b.state,b.proposal,'links',regression);assert.deepEqual(c.proposal.comparison.regressions,['links']);assert.equal(c.proposal.comparison.eligible,false);
 assert.throws(()=>decide(c.state,c.proposal,'accepted',{verifyResult:regression}),/every current/);
 const tampered=structuredClone(c.state);tampered.proposals[1].evidence[0].candidate.passed=false;assert.throws(()=>listImprovementProposals(tampered),/Corrupt/);
 assert.throws(()=>create(emptyImprovementLab(),{proposedChange:'api_key=sk-or-v1-123456789012345678901234567890'}),/Sensitive/);
 assert.throws(()=>create(emptyImprovementLab(),{proposedChange:'Read /home/user/.ssh/key'}),/Sensitive/);
});

test('receipt context is exact current design, shared with verifier, and cannot be forged from changed proposal',()=>{
 const a=create();const c=improvementReceiptContext(a.proposal,'layout','baseline');
 assert.equal(c.suite,'acceptance');assert.equal(c.variant,'baseline');assert.equal(c.case.id,'layout');assert.deepEqual(c.source,source);
 const h=improvementReceiptContext(a.proposal,'links','candidate');assert.equal(h.suite,'holdout');assert.notEqual(c.variantDigest,h.variantDigest);
 const b=evidence(a.state,a.proposal,'layout',(receipt,actual)=>{assert.deepEqual(actual,improvementReceiptContext(a.proposal,'layout',actual.variant));return verifier(receipt,actual)});
 assert.equal(improvementReceiptContext(b.proposal,'layout','baseline').variantDigest,c.variantDigest);
 assert.throws(()=>improvementReceiptContext({...a.proposal,baselineSummary:'Clobbered'},'layout','baseline'),/Exact proposal/);
 assert.throws(()=>improvementReceiptContext(a.proposal,'layout','other'),/Unsupported/);
});
