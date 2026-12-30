import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('./public/index.html',import.meta.url),'utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const graphCode=js.slice(js.indexOf('// Graph draft projection.'),js.indexOf('async function diagnosticsDialog()'));
const mcCode=js.slice(js.indexOf('// Mission Control — durable owner records'),js.indexOf('function renderDashboard(){'));
class Node{
 constructor(tag='div',cls='',text=''){this.tagName=tag;this.className=cls;this.textContent=String(text);this.children=[];this.dataset={};this.style={};this.open=true;this.disabled=false;this.value='';this.classList={add(){},remove(){},toggle(){}}}
 append(...x){this.children.push(...x);for(const c of x)c.parentNode=this}
 replaceChildren(...x){this.children=[];this.append(...x)}
 insertBefore(node,ref){this.children.splice(Math.max(0,this.children.indexOf(ref)),0,node);node.parentNode=this}
 get firstChild(){return this.children[0]}
 get lastChild(){return this.children.at(-1)}
 get childElementCount(){return this.children.length}
 setAttribute(k,v){this[k]=String(v)}
 close(){this.open=false}showModal(){this.open=true}
 reportValidity(){return true}requestSubmit(){this.onsubmit?.({preventDefault(){}})}
 remove(){this.parentNode?.children.splice(this.parentNode.children.indexOf(this),1)}
}
const flatten=n=>[n,...(n.children||[]).flatMap(flatten)],texts=n=>flatten(n).map(x=>x.textContent).join(' ');
function harness(extra={}){
 const nodes=new Map(),$=s=>{if(!nodes.has(s))nodes.set(s,new Node());return nodes.get(s)},el=(...a)=>new Node(...a),dialog=el('dialog');
 const writes=[],reviews=[],alerts=[],inputs=new Map(),agents=[{id:'a',name:'Lead',model:'m',role:'Research'},{id:'b',name:'Writer',model:'m',role:'Writing'}];
 const state={agents,tasks:[{id:'t',title:'Proof-producing task',agentId:'a',projectId:'p',status:'done'}],projects:[{id:'p',name:'Active project'}],workflows:[],instance:{workflowGraphs:true},budget:{},logs:[]};
 const ctx={console,URLSearchParams,TextEncoder,activeView:'mission-control',state,stale:false,authenticated:true,sessionEpoch:1,selected:'a',projectFilter:'__all',doneStates:new Set(['done','failed','cancelled']),canWrite:()=>true,changedPanel:()=>true,agentOf:id=>agents.find(a=>a.id===id),agentName:id=>agents.find(a=>a.id===id)?.name||'Unavailable',projectName:id=>state.projects.find(p=>p.id===id)?.name||'Unassigned',projectChoices:()=>[['','Unassigned'],['p','Active project']],projectWritable:()=>true,projectById:id=>state.projects.find(x=>x.id===id),scopedProjectId:()=>null,uncertain:new Set(),requestKeys:new Map(),newClientId:()=>String(inputs.size)+'-fixture-uuid',updateControls(){},document:{querySelectorAll:()=>[]},dialogBase:(title,desc)=>{dialog.replaceChildren(el('h2','',title),el('p','',desc));return dialog},actions:d=>{const row=el('div','actions');d.append(row);return row},field:(parent,label,id,value='',type='text')=>{const n=el(type==='textarea'?'textarea':'input','',label);n.value=value;n.id=id;inputs.set(id,n);parent.append(n);return n},selectField:(parent,label,id,choices,value)=>{const n=el('select','',label);n.value=value??choices[0]?.[0]??'';n.id=id;for(const [v,label] of choices){const opt=el('option','',label);opt.value=v;n.append(opt)}inputs.set(id,n);parent.append(n);return n},toast:s=>alerts.push(s),modalConfirm:(title,desc,label,fn)=>reviews.push({title,desc,label,fn}),write:async(path,body,opts)=>{writes.push({path,body,opts});return{}},api:async()=>({}),deriveOperationsSnapshot:()=>({queue:[]}),opsBadge:(kind,label)=>el('span',kind,label),opsMissionRow:()=>el('div','','Mission row'),time:x=>String(x||''),taskDialog(){},taskStatusLabel:t=>t.status||'Unknown',$,el,...extra};
 vm.createContext(ctx);vm.runInContext(graphCode+'\n'+mcCode,ctx);return {ctx,nodes,dialog,writes,reviews,alerts,inputs};
}
const normalize=x=>JSON.parse(JSON.stringify(x));
test('Mission Control is discoverable, labelled, mobile-friendly and complete inline script compiles',()=>{
 assert.doesNotThrow(()=>new Function(js));
 for(const id of ['mission-control-panel','mc-heading','mc-new-plan','mc-new-team','mc-new-memory','mc-analyze','mc-cap','mc-routing','mc-deadline','new-graph-workflow'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/data-view-target="mission-control">Mission Control/);
 assert.match(html,/nav class="mc-tabs" aria-label="Mission Control sections"/);
 assert.match(html,/\.mc-body :focus-visible/);assert.match(html,/\.graph-builder input.*min-height:44px/);
});
test('DAG projection handles two parallel entries, explicit branch, selected join and rejects bad topology',()=>{
 const {ctx}=harness(),steps=[{key:'a',dependsOn:[],join:'all'},{key:'b',dependsOn:[],join:'all'},{key:'c',dependsOn:['a','b'],join:'all'},{key:'pass',dependsOn:['c'],join:'all',when:{step:'c',status:'done'}},{key:'fail',dependsOn:['c'],join:'all',when:{step:'c',status:'failed'}},{key:'join',dependsOn:['pass','fail'],join:'selected'}];
 const p=normalize(ctx.graphTopology(steps));assert.deepEqual(p.issues,[]);assert.deepEqual(p.layers.map(x=>x.map(y=>y.key)),[['a','b'],['c'],['pass','fail'],['join']]);
 for(const bad of [[{key:'a',dependsOn:['b']},{key:'b',dependsOn:['a']}],[{key:'a',dependsOn:['missing']}],[{key:'a',dependsOn:[]},{key:'b',dependsOn:['a'],join:'selected'}],[{key:'a',dependsOn:[]},{key:'b',dependsOn:['a'],when:{step:'z',status:'failed'}}]])assert.ok(ctx.graphTopology(bad).issues.length);
});
test('graph draft composer requires review, preserves stable key and confirms no dispatch',async()=>{
 const {ctx,dialog,reviews,writes,inputs}=harness();ctx.graphWorkflowDialog();
 inputs.get('agent-graph-title')?.value; // labels are passed to field stub without prefixes
 inputs.get('graph-title').value='Reviewed graph';inputs.get('graph-title-n1').value='Collect';inputs.get('graph-brief-n1').value='Collect verified inputs';
 flatten(dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(writes.length,0);assert.equal(reviews.length,1);assert.match(reviews[0].desc,/No execution|No provider call|No automatic dispatch/i);await reviews[0].fn();
 assert.equal(writes[0].path,'/api/workflows');assert.equal(writes[0].body.graph,true);assert.equal(writes[0].body.confirmed,true);assert.equal(writes[0].body.dispatch,false);assert.deepEqual(normalize(writes[0].body.steps.map(s=>[s.key,s.dependsOn,s.join])),[['n1',[],'all']]);
});
test('acceptance evidence selection trusts only actual listed candidate, preserves exact owner scope and digest',()=>{
 const h=harness(),digest='a'.repeat(64),scope='b'.repeat(64),commit='c'.repeat(64),status={taskId:'t',revision:2,digest:commit,scopeDigest:scope,state:'active',requirements:[{id:'r1',text:'Verified artifact'}],remaining:[{id:'r1'}]};
 h.ctx.mcPlanEvidenceDialog({status,evidenceOptions:[{reference:'artifact:bad',artifactDigest:'bad'},{reference:'artifact:'+digest,artifactDigest:digest,label:'Verified exact bundle'}]});
 assert.equal(h.inputs.get('mc-ev-candidate').children.length,1);
 flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(h.reviews.length,1);assert.equal(h.writes.length,0);assert.match(h.reviews[0].desc,new RegExp(digest));
 h.dialog.replaceChildren();h.ctx.mcPlanEvidenceDialog({status,evidenceOptions:[]});assert.match(texts(h.dialog),/No current verified artifact/);assert.equal(flatten(h.dialog).some(x=>x.textContent==='Review evidence binding'),false);
});
test('requirement parser rejects duplicates and uses stable IDs; scoped cap conversion is precise',()=>{
 const {ctx}=harness();assert.deepEqual(normalize(ctx.mcParseRequirements('a | Check A\nb | Check B')), [{id:'a',text:'Check A'},{id:'b',text:'Check B'}]);assert.throws(()=>ctx.mcParseRequirements('a | One\nA | Two'));
 assert.equal(ctx.mcUsdMicros('0.000001'),1);assert.equal(ctx.mcUsdMicros('0'),0);assert.equal(ctx.mcUsdMicros(''),null);assert.equal(ctx.mcUsdMicros('1.050001'),1050001);assert.throws(()=>ctx.mcUsdMicros('10.000001'));assert.throws(()=>ctx.mcUsdMicros('1e-3'));
});
test('scope cap removal and exact review are never submitted without confirmation',async()=>{
 const h=harness({api:async(path)=>({reviewDigest:'d'.repeat(64),current:{capMicros:123,spentMicros:100,reservedMicros:10}})});
 h.ctx.mcCapDialog('project','p');h.inputs.get('mc-cap-amount').value='';await flatten(h.dialog).find(n=>n.tagName==='form').onsubmit({preventDefault(){}});assert.equal(h.reviews.length,1);assert.equal(h.writes.length,0);assert.match(h.reviews[0].desc,/Remove scope cap only/);
});
test('verified team and memory display does not infer permissions, and new analyzer refuses unsupported tool',()=>{
 const h=harness(),c=h.ctx;
 c.mcAnalyzeDialog();assert.match(h.alerts.at(-1),/not verified available/);
 vm.runInContext("mcCache.intelligence={teams:[{id:'team',name:'Native team',revision:1,projectIds:['p'],members:[{agentId:'a',role:'Scout',capabilities:['research']}]}],memories:[{id:'m',projectId:'p',title:'Source fact',kind:'fact',text:'Owner statement',revision:1,source:{type:'owner'},allowPrompt:false}]};renderMCIntelligence(true)",c);
 assert.match(texts(h.nodes.get('#mc-teams')),/Native team/);assert.match(texts(h.nodes.get('#mc-memories')),/Owner-authored/);assert.match(texts(h.nodes.get('#mc-memories')),/Not included in prompt context/);assert.equal(h.writes.length,0);
});
test('tool hub and economics render only actual server data and mark absent or unconfigured state',()=>{
 const h=harness();vm.runInContext("mcCache.tools={tools:[{id:'a',title:'Local analysis',status:'available',route:'local',category:'analysis',connection:'local',providerCallRequired:false},{id:'b',title:'Aura handoff',status:'pairing_unverified',route:'aura_handoff',connection:'pairing_unverified',providerCallRequired:true}],digest:'abc'};renderMCTools(true);mcCache.economics={summary:{revision:2,global:{spentMicros:123000,reservedMicros:1000,remainingMicros:9876000,capMicros:10000000,tokensReported:false},groups:[]}};renderMCEconomics(true)",h.ctx);
 assert.match(texts(h.nodes.get('#mc-tools')),/No provider call required/);assert.match(texts(h.nodes.get('#mc-tools')),/pairing_unverified/);assert.match(texts(h.nodes.get('#mc-economic-summary')),/Provider token counts not reported/);assert.match(texts(h.nodes.get('#mc-economic-summary')),/\$0\.12/);
});
test('research registry compiles supplied JSON only after explicit review, not by launching agents',async()=>{
 const h=harness();h.ctx.mcCompileResearchDialog();h.inputs.get('mc-research-json').value=JSON.stringify([{id:'n1',question:'Actual question',sources:[{id:'s1',url:'https://example.org/',title:'Source'}],claims:[{text:'Claim',sourceIds:['s1']}]}]);flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(h.writes.length,0);assert.match(h.reviews[0].desc,/No provider call, URL fetch, factual verification/);
 await h.reviews[0].fn();assert.equal(h.writes[0].path,'/api/research/compile');assert.equal(h.writes[0].body.confirmed,true);assert.equal(h.writes[0].body.nodes[0].sources[0].id,'s1');
});
test('council panel enforces independent advisers and drafts only; execution trace read-only',async()=>{
 const h=harness();h.ctx.mcCouncilPanelDialog();h.inputs.get('mc-panel-title').value='Independent advice';h.inputs.get('mc-panel-description').value='Review this design';
 const boxes=flatten(h.dialog).filter(n=>n.tagName==='input'&&n.type==='checkbox');assert.equal(boxes.length,2);for(const box of boxes)box.checked=true;h.inputs.get('mc-panel-chair').value='a';flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(h.reviews.length,0);h.inputs.get('mc-panel-chair').value='';flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(h.reviews.length,1);assert.match(h.reviews[0].desc,/No execution, dispatch or provider spend/);assert.equal(h.writes.length,0);await h.reviews[0].fn();assert.equal(h.writes[0].path,'/api/council-panels');assert.deepEqual(normalize(h.writes[0].body.advisorIds),['a','b']);
 const requests=[];h.ctx.api=async path=>{requests.push(path);return{metadataOnly:true,history:'snapshot_only',tasks:[],summary:{recordedCostMicros:0},matchedTaskCount:0,retainedTaskCount:0}};
 h.ctx.mcTraceDialog();await flatten(h.dialog).find(n=>n.tagName==='form').onsubmit({preventDefault(){}});assert.deepEqual(requests,['/api/execution-trace']);assert.match(texts(h.dialog),/Read-only bounded snapshot/);assert.equal(h.writes.length,1);
});
test('every statically addressed mission-control element exists in actual HTML',()=>{
 const ids=[...new Set([...mcCode.matchAll(/\$\('#(mc-[a-z-]+)'\)/g)].map(x=>x[1]))];for(const id of ids)assert.match(html,new RegExp('id="'+id+'"'),id);
 assert.match(html,/data-mc-panel="improvement"/);assert.match(html,/data-mc-section="improvement"/);
});
test('Improvement Lab shows advisory proof gate, refuses missing eligible source, and maps only distinct actual task IDs',()=>{
 const h=harness();h.ctx.mcImprovementDialog();assert.match(h.alerts.at(-1),/No verified source/);
 const proof='a'.repeat(64),other='b'.repeat(64);
 vm.runInContext("mcCache.lab={eligibleTasks:[{taskId:'base',title:'Verified baseline',projectId:'p',proof:{reference:'artifact:"+proof+"',proofDigest:'"+proof+"'}},{taskId:'candidate',title:'Verified candidate',projectId:'p',proof:{reference:'artifact:"+other+"',proofDigest:'"+other+"'}}],criteria:[{id:'proof-verified',label:'Verified proof'}],proposals:[]}",h.ctx);
 const proposal={id:'imp',digest:'d'.repeat(64),projectId:'p',status:'draft',acceptanceCases:[{id:'a1',label:'Normal case',expected:'proof-verified'}],holdoutCases:[{id:'h1',label:'Holdout case',expected:'proof-verified'}],comparison:{eligible:false}};
 h.ctx.mcImprovementEvidenceDialog(proposal);h.inputs.get('mc-lab-baseline-proof').value='base';h.inputs.get('mc-lab-candidate-proof').value='base';flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.match(h.alerts.at(-1),/distinct actual/);assert.equal(h.reviews.length,0);
 h.inputs.get('mc-lab-candidate-proof').value='candidate';flatten(h.dialog).find(n=>n.tagName==='form').requestSubmit();assert.equal(h.reviews.length,1);assert.match(h.reviews[0].desc,/Verified baseline.*\nCandidate: Verified candidate/);assert.equal(h.writes.length,0);h.ctx.mcImprovementDecisionDialog(proposal,'accepted');assert.equal(h.reviews.length,1);
});
test('four-role workflow preset requires four independently assigned actual agents and saves exact reviewed drafts only',async()=>{
 const h=harness();h.ctx.state.agents.push({id:'c',name:'Verifier',model:'m',role:'QA'},{id:'d',name:'Deliverer',model:'m',role:'Handoff'});
 h.ctx.graphWorkflowDialog();const preset=flatten(h.dialog).find(n=>n.textContent==='Use Plan → Execute → Verify → Deliver');assert.equal(preset.disabled,false);preset.onclick();
 for(const [i,title] of ['Plan','Execute','Verify','Deliver'].entries()){const key='n'+(i+1);assert.equal(h.inputs.get('graph-title-'+key).value,title);assert.equal(h.inputs.get('graph-agent-'+key).value,'')}
 const form=flatten(h.dialog).find(n=>n.tagName==='form');form.requestSubmit();assert.equal(h.reviews.length,0);for(let i=1;i<=4;i++)h.inputs.get('graph-agent-n'+i).value='a';form.requestSubmit();assert.equal(h.reviews.length,0);
 for(const [i,id] of ['a','b','c','d'].entries())h.inputs.get('graph-agent-n'+(i+1)).value=id;form.requestSubmit();assert.equal(h.reviews.length,1);assert.match(h.reviews[0].desc,/Brief: Independently examine/);assert.match(h.reviews[0].desc,/do not send, publish/);assert.equal(h.writes.length,0);await h.reviews[0].fn();assert.equal(h.writes[0].body.dispatch,false);assert.deepEqual(normalize(h.writes[0].body.steps.map(x=>[x.key,x.agentId,x.dependsOn])),[['n1','a',[]],['n2','b',['n1']],['n3','c',['n2']],['n4','d',['n3']]]);
});
test('mission completion explicitly distinguishes owner attestation and artifact integrity from semantic and client verification',()=>{
 const h=harness();vm.runInContext("mcCache.plans={plans:[{status:{taskId:'t',title:'Reviewed plan',revision:1,state:'complete',currentlyVerified:true,requirements:[],remaining:[],nextAction:'Owner review'}}]};renderMCPlans(true)",h.ctx);
 const output=texts(h.nodes.get('#mc-plans'));assert.match(output,/Owner-attested/);assert.match(output,/not factual accuracy, semantic correctness or external client delivery/);
});
test('only explicitly source-eligible verified task proofs can seed improvement proposals; receipts remain comparison candidates',()=>{
 const h=harness();h.ctx.state.workflows.push({id:'w',title:'Existing workflow',projectId:'p'});const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
 vm.runInContext("mcCache.lab={eligibleTasks:[{taskId:'eligible',sourceEligible:true,title:'Project artifact',projectId:'p',proof:{reference:'artifact:"+a+"',proofDigest:'"+a+"'}},{taskId:'receipt',sourceEligible:false,title:'Provider receipt',projectId:'p',proof:{reference:'receipt:"+b+"',proofDigest:'"+b+"'}},{taskId:'unknown',title:'Unreported eligibility',projectId:'p',proof:{reference:'artifact:"+c+"',proofDigest:'"+c+"'}}],criteria:[{id:'proof_verified',label:'Proof verified'},{id:'cost_lower',label:'Cost lower'}],proposals:[]}",h.ctx);
 assert.equal(h.ctx.mcLabTasks('p').length,3);assert.deepEqual(normalize(h.ctx.mcLabTasks('p',true).map(x=>x.taskId)),['eligible']);
 h.ctx.mcImprovementDialog();const project=h.inputs.get('mc-lab-project');project.value='p';project.onchange();const src=h.inputs.get('mc-lab-source');assert.equal(src.children.length,2);assert.match(texts(src),/Project artifact/);assert.doesNotMatch(texts(src),/Provider receipt|Unreported eligibility/);
 const criteria=[...h.inputs.entries()].filter(([id])=>id.startsWith('mc-lab-criterion'));assert.ok(criteria.length>=2);for(const [,node] of criteria)assert.equal(node.children.length,2);assert.equal(h.writes.length,0);
});
test('trace presents only bounded observed events and explicit missing/invalid history, never fabricates old events',async()=>{
 const events=Array.from({length:10},(_,i)=>({kind:'event-'+i,status:'running',timestamp:'2026-12-30T12:00:00Z',costMicros:i,reservedMicros:100,billingUncertain:i===9}));
 const h=harness({api:async()=>({metadataOnly:true,history:'bounded_observed_events',matchedTaskCount:2,retainedTaskCount:2,summary:{eventHistoryMissingCount:1,eventHistoryTruncatedCount:1,eventHistoryInvalidCount:1},tasks:[{id:'t',agentId:'a',status:'running',executionEvents:events,eventHistoryTruncated:true},{id:'old',agentId:'b',status:'done',executionEvents:[],eventHistoryMissing:true,eventHistoryInvalid:true}]})});
 h.ctx.mcTraceDialog();await flatten(h.dialog).find(n=>n.tagName==='form').onsubmit({preventDefault(){}});const output=texts(h.dialog);
 assert.match(output,/Latest 8 of 10 retained observed events/);assert.doesNotMatch(output,/event-0|event-1(?:\s|$)/);assert.match(output,/event-9/);assert.match(output,/charge uncertainty: yes/);assert.match(output,/Snapshot only: no valid observed execution events available/);assert.match(output,/Invalid event history detected/);assert.equal(h.writes.length,0);
});
