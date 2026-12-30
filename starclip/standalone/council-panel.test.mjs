import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareCouncilPanel,assertCouncilPanelWorkflow,validateCouncilAdvisory,summarizeCouncilPanel} from './council-panel.mjs';
import {normalizeWorkflowGraph,graphDependencies} from './workflow-graph.mjs';
const base={title:'Should we release?',description:'Evaluate this exact change (owner-approved brief).',advisorIds:['architect','reviewer'],chairId:'chair-agent',projectId:'project-1',clientId:'panel:123',evidenceRefs:['receipt:abc','test:123'],confirmed:true};
function advisory(stance='approve',more={}){return JSON.stringify({stance,rationale:'Specific tradeoff.',evidenceRefs:['receipt:abc'],assumptions:[],unknowns:['No live test yet.'],unresolved:[],killCriteria:['Stop if test fails.'],...more});}
function fixture(overrides={}){
 const {panel,workflow:blueprint}=prepareCouncilPanel({...base,...overrides});
 const ids=new Map(blueprint.steps.map((s,i)=>[s.key,'task-'+i]));
 const workflow={id:'workflow-1',title:blueprint.title,projectId:blueprint.projectId,graph:true,taskIds:[...ids.values()],graphSteps:blueprint.steps.map(s=>({key:s.key,taskId:ids.get(s.key),dependsOn:s.dependsOn,when:s.when,join:s.join}))};
 const tasks=blueprint.steps.map(s=>({id:ids.get(s.key),workflowId:workflow.id,stepKey:s.key,dependsOn:null,dependsOnIds:s.dependsOn.map(x=>ids.get(x)),when:null,join:'all',agentId:s.agentId,kind:'task',title:s.title,description:s.description,priority:s.priority,projectId:workflow.projectId,status:'done',result:advisory(),unknownCharge:false,reserveMicros:0}));
 return {panel,workflow,tasks,blueprint};
}
test('two or three distinct independent advisors see identical original brief, optional chair is one all-dependency join',()=>{
 const {panel,workflow}=prepareCouncilPanel({...base,advisorIds:['one','two','three']});
 assert.equal(workflow.graph,true);assert.equal(workflow.dispatch,false);assert.equal(workflow.confirmed,true);
 assert.equal(workflow.steps.length,4);assert.deepEqual(workflow.steps.slice(0,3).map(t=>t.dependsOn),[[],[],[]]);
 assert.equal(workflow.steps[0].description,workflow.steps[1].description);assert.equal(workflow.steps[1].description,workflow.steps[2].description);
 assert.deepEqual(workflow.steps[3].dependsOn,['advisor-1','advisor-2','advisor-3']);
 assert.deepEqual(normalizeWorkflowGraph(workflow.steps),workflow.steps);
 assert.match(panel.digest,/^[a-f0-9]{64}$/);
 assert.equal(prepareCouncilPanel({...base,chairId:null}).workflow.steps.length,2);
 const f=fixture();
 const deps=graphDependencies(f.tasks.at(-1),id=>f.tasks.find(t=>t.id===id));
 assert.equal(deps.status,'done');assert.equal(JSON.parse(deps.result).length,2);
});
test('requires confirmed bounded exact advisor and chair identities, unique refs and client ID; cannot inject graph options',()=>{
 for(const override of [
  {confirmed:false},{advisorIds:['one']},{advisorIds:['one','one']},{advisorIds:['1','2','3','4']},
  {chairId:'architect'},{advisorIds:['bad/id','ok']},{clientId:'../ bad'},{evidenceRefs:['dup','dup']},
  {description:'x'.repeat(8001)},{description:'"'.repeat(8000)},{dispatch:true},{graph:false}
 ])assert.throws(()=>prepareCouncilPanel({...base,...override}),e=>e.statusCode===400);
 assert.notEqual(prepareCouncilPanel(base).panel.digest,prepareCouncilPanel({...base,chairId:null}).panel.digest);
});
test('strict compact advisory schema rejects malformed, unsupported, duplicate, phantom reference and inappropriate stance',()=>{
 assert.equal(validateCouncilAdvisory(advisory(),base.evidenceRefs).stance,'approve');
 const good=advisory();
 for(const x of [
  'prose '+good,'```json\n'+good+'\n```',good.replace('"stance":','"stance":"reject","stance":'),
  good.replace('"stance":','"\\u0073tance":"reject","stance":'),advisory('yes'),advisory('approve',{unexpected:1}),
  advisory('approve',{evidenceRefs:['wrong']}),advisory('approve',{rationale:'x'.repeat(401)}),
  advisory('approve',{assumptions:[1]}),advisory('approve',{unknowns:['a','a']}),
  advisory('approve',{rationale:'a\u202eb'}),advisory('approve',{rationale:'\\'.repeat(400),unknowns:['\\'.repeat(150)]})
 ])assert.throws(()=>validateCouncilAdvisory(x,base.evidenceRefs),e=>e.statusCode===422);
});
test('deterministic dissent, no confidence weighting, chair cannot override tally',()=>{
 const f=fixture();f.tasks[1].result=advisory('reject');f.tasks[2].result=advisory('approve');
 const r=summarizeCouncilPanel(f);assert.equal(r.status,'completed');
 assert.deepEqual(r.voteCounts,{approve:1,revise:0,reject:1,abstain:0});assert.equal(r.split,true);assert.equal(r.agreement,'split');
 assert.deepEqual(r.dissent.map(x=>x.stance),['approve','reject']);assert.equal(r.chair.advisory.stance,'approve');assert(r.ownerDecisionRequired);
 assert.match(r.advisors[0].resultSha256,/^[a-f0-9]{64}$/);
});
test('all agree is advisory only; abstentions never become fictional agreement',()=>{
 const f=fixture({chairId:null});let r=summarizeCouncilPanel(f);
 assert.equal(r.agreement,'unanimous_advisory');assert(r.ownerDecisionRequired);
 f.tasks[1].result=advisory('abstain');r=summarizeCouncilPanel(f);assert.equal(r.agreement,'partial_agreement');assert.equal(r.split,false);
 f.tasks[0].result=advisory('abstain');assert.equal(summarizeCouncilPanel(f).agreement,'no_position');
});
test('malformed or missing output, unresolved billing and running tasks never complete verdict',()=>{
 const f=fixture();
 f.tasks[0].result='bad JSON';let r=summarizeCouncilPanel(f);
 assert.equal(r.status,'needs_review');assert.equal(r.validAdvisors,1);assert.equal(r.agreement,'pending');
 f.tasks[0].result=advisory();f.tasks[0].status='running';r=summarizeCouncilPanel(f);assert.equal(r.status,'pending');
 f.tasks[0].status='done';f.tasks[0].unknownCharge=true;assert.equal(summarizeCouncilPanel(f).status,'needs_review');
 f.tasks[0].unknownCharge=false;f.tasks[0].billingUncertain=true;assert.equal(summarizeCouncilPanel(f).status,'needs_review');
 f.tasks[0].billingUncertain=false;f.tasks[0].status='failed';assert.equal(summarizeCouncilPanel(f).status,'needs_review');
});
test('tampered panel, workflow topology, edited draft brief or unrelated task cannot become verdict',()=>{
 const changes=[
  f=>{f.panel.description='changed';}, f=>{f.workflow.graphSteps[0].dependsOn=['chair'];},
  f=>{f.tasks[1].description+='\nchanged';}, f=>{f.tasks[0].agentId='different';},
  f=>{f.tasks[0].dependsOnIds=['task-1'];}, f=>{f.tasks.push({...f.tasks[0]});},
  f=>{f.tasks[1].projectId='other';}, f=>{f.workflow.graphSteps.reverse();}
 ];
 for(const change of changes){const f=fixture();change(f);assert.throws(()=>assertCouncilPanelWorkflow(f),e=>e.statusCode===409);}
 assert.equal(assertCouncilPanelWorkflow(fixture()).tasks.length,3);
});
