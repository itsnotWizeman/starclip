import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('./public/index.html',import.meta.url),'utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const opsCode=js.slice(js.indexOf('let opsPages='),js.indexOf("$('#ops-tool-queue').onclick"));
const code=js.slice(js.indexOf('const TOOL_MODES='),js.indexOf('function updateControls(){'))+'\n'+js.slice(js.indexOf('function renderToolProof('),js.indexOf('function renderTaskDialog('))+'\n'+js.slice(js.indexOf('function groupFor('),js.indexOf('function renderBoard('))+'\n'+js.slice(js.indexOf('// Evidence-backed sales pipeline'),js.indexOf('const VIEW_LABELS='));
function harn(extra={}){
 class Element{constructor(tag='',cls='',text=''){this.tagName=tag;this.className=cls;this.textContent=String(text);this.children=[];this.dataset={};this.open=false}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=[...x]}get childElementCount(){return this.children.length}setAttribute(k,v){this[k]=String(v)}querySelectorAll(q){const matches=[];const each=x=>{if(q==='details[open]'&&x.tagName==='details'&&x.open||q==='[data-ops-focus]'&&x.dataset?.opsFocus)matches.push(x);for(const c of x.children||[])each(c)};for(const c of this.children)each(c);return matches}querySelector(q){return this.querySelectorAll(q)[0]||null}close(){this.open=false}showModal(){this.open=true}focus(){}}
 const nodes=new Map(),$=s=>{if(!nodes.has(s))nodes.set(s,new Element('div'));return nodes.get(s)},el=(...a)=>new Element(...a);
 const records=[],writes=[],alerts=[],dialog=el('dialog');dialog.open=true;
 const state={instance:{publicWebResearch:true,localTools:true,auraToolRequests:true,paidConcurrency:3},tasks:[],agents:[{id:'a',harness:'openrouter',name:'Lead Scout',division:'Research',status:'idle'}],projects:[{id:'p',name:'Project'},{id:'archived',archived:true}],budget:{remainingMicros:10000000}};
 const ctx={console,URL,state,time:x=>String(x||'—'),textValue:x=>typeof x==='string'?x:JSON.stringify(x),taskDialog:()=>{},startStates:new Set(['backlog']),completed:x=>x.status==='done',salesCache:null,salesError:'',salesFilter:'all',detailSequence:0,authenticated:true,sessionEpoch:1,salesLoading:false,salesLoadedAt:0,document:{createTextNode:s=>el('span','',s)},panelKeys:new Map(),runningStates:new Set(['running']),$,el,agentOf:id=>state.agents.find(a=>a.id===id),agentName:id=>state.agents.find(a=>a.id===id)?.name,projectById:id=>state.projects.find(p=>p.id===id),projectName:id=>state.projects.find(p=>p.id===id)?.name||'Unassigned',getMode:()=> 'openrouter',canRun:()=>true,canWrite:()=>true,changedPanel:()=>true,updateControls:()=>{},inScope:()=>true,dialogBase:(title,copy)=>{dialog.replaceChildren(el('h2','',title),el('p','',copy));return dialog},actions:d=>{const bar=el('div','actions');d.append(bar);return bar},toast:s=>alerts.push(s),write:async(path,body)=>{writes.push({path,body});return{}},api:async path=>{records.push(path);return{}},money:n=>'$'+(n/1e6),selectView:()=>{},render:()=>{},...extra};
 vm.createContext(ctx);vm.runInContext(code,ctx);return {ctx,nodes,writes,records,alerts,dialog};
}
function find(node,pred){if(pred(node))return node;for(const c of node.children||[]){const x=find(c,pred);if(x)return x}return null}
function texts(node){return [node.textContent,...(node.children||[]).flatMap(texts)].join(' ')}
test('inline dashboard script parses; real sales, batch and website review controls are present',()=>{
 assert.doesNotThrow(()=>new Function(js));
 for(const id of ['sales-panel','sales-content','batch-review','public-web-task','business-panel','forum-panel','schedules-panel','station-panel','mission-capability','tool-requests'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(js,/starclip\.sales.*starclip\.artifacts/);
});
test('customer funnel reports actual ledger milestones, never completed model missions',()=>{
 const {ctx,nodes}=harn();ctx.state.tasks=Array.from({length:50},(_,i)=>({id:String(i),status:'done'}));ctx.salesCache={records:[],metrics:{qualified:2,contacted:1,replied:0,meeting:0,approved:0,delivered:0,opted_out:0,bounced:0}};ctx.renderSales();
 const panel=nodes.get('#sales-content');assert.match(texts(panel).replace(/\s+/g," "),/2 Qualified leads 1 Contact recorded 0 Replies recorded 0 Confirmed meetings 0 Client approvals/);assert.doesNotMatch(texts(panel),/50/);
 assert.match(texts(panel),/A draft, finished AI mission or generated site is not a customer/);
});
test('batch selection rejects linked, paused, already charged and private research jobs',()=>{
 const {ctx}=harn();const base={id:'t',status:'backlog',kind:'task',agentId:'a',description:'Public query'};
 assert.equal(ctx.batchEligible(base),true);
 for(const change of [{workflowId:'w'},{dependsOn:'prev'},{scheduleId:'s'},{councilId:'c'},{status:'done'},{projectId:'archived'},{projectId:'missing'},{costMicros:1},{billingUncertain:true},{workerActive:true},{cancelRequestedAt:'now'},{description:'[PUBLIC WEB RESEARCH]\nResearch',projectId:'p'}]){
  assert.equal(ctx.batchEligible({...base,...change}),false,JSON.stringify(change));
 }
 ctx.state.agents[0].paused=true;assert.equal(ctx.batchEligible(base),false);
});
test('batch sends nothing on review; exact digest and IDs only after one explicit confirm',async()=>{
 const {ctx,dialog,writes,records}=harn(),ids=['one','two'],digest='1'.repeat(64);
 ctx.api=async path=>{records.push(path);return {taskIds:ids,steps:ids.map(id=>({id,title:id,agentId:'a',description:'Brief'})),reviewDigest:digest,budget:{remainingMicros:10000000}}};
 await ctx.reviewBatch(ids);assert.equal(writes.length,0);assert.match(records[0],/batch-review\?ids=one%2Ctwo/);
 const b=find(dialog,x=>x.textContent==='Approve & queue 2');assert.ok(b);await b.onclick();
 assert.equal(writes.length,1);assert.equal(writes[0].path,'/api/tasks/batch-start');assert.deepEqual(JSON.parse(JSON.stringify(writes[0].body)),{taskIds:ids,reviewDigest:digest,confirmed:true});
});
test('batch refuses a duplicate or mismatched server review',async()=>{
 const {ctx,dialog,writes}=harn();const ids=['one','two'];
 ctx.api=async()=>({taskIds:['one','one'],steps:[{id:'one'},{id:'one'}],reviewDigest:'1'.repeat(64)});
 await ctx.reviewBatch(ids);assert.match(texts(dialog),/Batch unavailable/);assert.equal(writes.length,0);assert.equal(find(dialog,x=>/Approve & queue/.test(x.textContent)),null);
});
test('website proposal needs a completed actual structured response and explicit confirmation',async()=>{
 const {ctx,dialog,writes}=harn();assert.equal(ctx.looksLikeWebsiteProposal({status:'done',result:'generic model note'}),false);assert.equal(ctx.looksLikeWebsiteProposal({status:'needs_review',result:'{"companyName":"Example","services":[]}'}),false);assert.equal(ctx.looksLikeWebsiteProposal({status:'done',resultHarness:'openrouter',result:'{"companyName":"Example","services":[]}'}),true);
 ctx.api=async()=>({taskId:'t',brief:{companyName:'Example Ltd',services:[]},reviewDigest:'2'.repeat(64),title:'Proposal'});
 await ctx.websiteProposalDialog('t');assert.equal(writes.length,0);const b=find(dialog,x=>x.textContent==='Build verified private bundle');assert.ok(b);await b.onclick();assert.equal(writes.length,1);assert.equal(writes[0].path,'/api/tasks/t/website-proposal');assert.equal(writes[0].body.confirmed,true);
});
test('explicit tool capability keeps exact marker, states real costs and refuses unavailable/private research',()=>{
 const {ctx}=harn();const a=ctx.agentOf('a'),base={kind:'task',description:'[LOCAL TOOL: WEBSITE]\nBuild a private website',projectId:'p'};
 assert.equal(ctx.toolMode(base),'[LOCAL TOOL: WEBSITE]');assert.equal(ctx.taskCapabilityError(base,a),'');
 assert.match(ctx.toolReviewText(base),/one bounded provider call/i);assert.match(ctx.toolReviewText(base),/No arbitrary shell/i);
 for(const marker of ['[AURA TOOL: PUBLIC RESEARCH]','[AURA TOOL: OUTREACH DRAFT]','[PUBLIC WEB RESEARCH]'])assert.match(ctx.taskCapabilityError({...base,description:marker+'\nPublic evidence'},a),/Unassigned/);
 ctx.state.instance.localTools=false;assert.match(ctx.taskCapabilityError(base,a),/not available/);ctx.state.instance.localTools=true;ctx.state.tasks.push({id:'d',status:'queued',projectId:'p'});assert.match(ctx.taskCapabilityError({...base,dependsOn:'d'},a),/completed/);ctx.state.tasks[0].status='done';assert.equal(ctx.taskCapabilityError({...base,dependsOn:'d'},a),'');
});
test('awaiting Aura is distinct from needs attention and completion; queue has no completion action',async()=>{
 const {ctx,dialog,writes}=harn(),t={id:'t',status:'needs_review',resultDisposition:'awaiting_tool',toolRequest:{status:'pending'}};
 assert.equal(ctx.groupFor(t),'Awaiting Aura');assert.equal(ctx.groupFor({...t,resultDisposition:'blocked'}),'Needs attention');
 ctx.state.tasks.push(t);ctx.api=async()=>({requests:[{id:'q',taskId:'t',kind:'research',status:'pending'}]});
 await ctx.toolRequestsDialog();assert.match(texts(dialog),/1 pending request/);assert.match(texts(dialog),/Open mission/);assert.equal(writes.length,0);assert.equal(find(dialog,x=>/Complete request|Run tool/.test(x.textContent)),null);
});
test('verified tool receipt links only a real generated child mission; code bundle proof remains private',()=>{
 const {ctx,dialog}=harn();ctx.state.tasks.push({id:'child',status:'done'});ctx.renderToolProof(dialog,{description:'[LOCAL TOOL: CODE]\nCreate files',toolReceipt:{name:'code',status:'verified',artifactTaskId:'child'},codeBundle:{sha256:'a'.repeat(64)}});
 assert.match(texts(dialog),/Verified tool receipt/);assert.match(texts(dialog),/Open generated artifact mission/);assert.match(texts(dialog),/not a claim of arbitrary code execution/);
 dialog.replaceChildren();ctx.renderToolProof(dialog,{toolReceipt:{name:'website',status:'pending',artifactTaskId:'missing'}});assert.doesNotMatch(texts(dialog),/Verified tool receipt/);assert.doesNotMatch(texts(dialog),/Open generated artifact mission/);
});

test('fleet state counters are real agent-state filters and roster group headings never change stationed seat coordinates',()=>{
 assert.match(html,/id="fleet-summary-strip"/);
 const fleet=js.slice(js.indexOf('function renderFleet(){'),js.indexOf('function renderStationHandoffs('));
 for(const status of ['running','idle','blocked','paused']) assert.ok(fleet.includes("all.filter(a=>visualState(a)==='"+status+"').length"));
 assert.match(fleet,/fleetPage=0;fleetRefresh\(\)/);
 assert.match(fleet,/seatIndex=deck\?positions\.get\(a\.id\):i/);
 assert.match(fleet,/crew-division/);
});

function opsHarness(){
 const h=harn({activeView:'overview',stale:false});vm.runInContext(opsCode,h.ctx);
 h.ctx.$('#ops-queue-filter').value=h.ctx.$('#ops-workflow-filter').value='all';h.ctx.$('#ops-workflow-search').value='';return h
}
test('operations projection shows independent active workflows, verified slot counts and exact server queue reasons',()=>{
 const {ctx}=opsHarness(),s=ctx.state;s.instance={activePaid:2,paidConcurrency:4,modelEnabled:true};s.agents=[{id:'a',name:'Scout',status:'running',harness:'openrouter'},{id:'b',name:'Verifier',status:'running',harness:'openrouter'},{id:'c',name:'Engineer',status:'idle',harness:'openrouter'}];s.budget={enabled:true,remainingMicros:1000000};
 s.tasks=[{id:'first',agentId:'a',status:'running',workerActive:true,title:'Lead search'},{id:'second',agentId:'b',status:'running',workerActive:true,title:'Company verify'},{id:'next',agentId:'a',status:'queued',title:'Later step',dependsOn:'first',queueReason:'Waiting for prerequisite: Lead search (running)'},{id:'aura',agentId:'c',status:'needs_review',title:'Public SEO',resultDisposition:'awaiting_tool',toolRequest:{status:'pending'}},{id:'cancelled',agentId:'c',status:'cancelled',workerActive:true,title:'Stopped worker'}];
 s.workflows=[{id:'wf1',title:'Research workflow',taskIds:['first','next']},{id:'wf2',title:'Verification workflow',taskIds:['second']},{id:'wf3',title:'SEO workflow',taskIds:['aura']}];
 const parsed=ctx.deriveOperationsSnapshot(s);assert.equal(parsed.activePaid,2);assert.equal(parsed.paidSlots,4);assert.equal(parsed.workerCount,2);assert.equal(parsed.active.length,3);
 assert.equal(parsed.chain.filter(x=>x.kind==='running').length,2);assert.equal(parsed.chain.find(x=>x.w.id==='wf3').kind,'waiting');
 assert.equal(parsed.queue.find(x=>x.t.id==='next').reason,'Waiting for prerequisite: Lead search (running)');
 ctx.renderOperations(true);assert.match(texts(ctx.$('#ops-metrics')),/2 \/ 4 Paid worker slots occupied/);assert.match(texts(ctx.$('#ops-active-list')),/Worker settling/);assert.match(texts(ctx.$('#ops-workflow-list')),/Research workflow/);assert.match(texts(ctx.$('#ops-workflow-list')),/Verification workflow/);assert.match(texts(ctx.$('#ops-queue-list')),/Awaiting Aura evidence/);
});
test('operations list filters and pages real workflows, does not count missing task as completed',()=>{
 const {ctx}=opsHarness(),s=ctx.state;s.instance={modelEnabled:true};s.tasks=Array.from({length:11},(_,i)=>({id:'t'+i,title:'Mission '+i,agentId:'a',status:'done'}));
 s.workflows=s.tasks.map((t,i)=>({id:'w'+i,title:'Workflow '+i,taskIds:[t.id]})).concat({id:'missing',title:'Missing mission workflow',taskIds:['missing-task']});
 ctx.renderOperations(true);assert.match(texts(ctx.$('#ops-metrics')),/Unreported Paid worker slots occupied/);assert.match(texts(ctx.$('#ops-workflow-count')),/12 of 12 workflows/);assert.match(texts(ctx.$('#ops-workflow-list')),/mission records unavailable/);
 ctx.$('#ops-workflow-filter').value='done';ctx.renderOperations(true);assert.match(texts(ctx.$('#ops-workflow-count')),/11 of 12 workflows/);assert.match(texts(ctx.$('#ops-workflow-pagination')),/Next/);
 vm.runInContext('opsPages.workflow=1;renderOperations(true)',ctx);assert.match(texts(ctx.$('#ops-workflow-pagination')),/11–11 of 11/);
 ctx.$('#ops-workflow-search').value='Workflow 10';ctx.renderOperations(true);assert.match(texts(ctx.$('#ops-workflow-count')),/1 of 12 workflows/);assert.match(texts(ctx.$('#ops-workflow-list')),/Workflow 10/);
});
test('integration capabilities require exact target, direct support and public scope; catalogue never implies an account is connected',()=>{
 const {ctx}=opsHarness(),a=ctx.agentOf('a'),s=ctx.state;
 const markers=['[AURA TOOL: BUSINESS VERIFY]','[AURA TOOL: SEO AUDIT]','[AURA TOOL: WEBSITE QA]','[AURA TOOL: GITHUB REVIEW]'];
 s.instance.auraIntegrationRequests=true;
 const targets=['12345678 Example Limited','https://example.org','https://example.org/booking','https://github.com/example/demo'];
 markers.forEach((marker,i)=>{
  const t={kind:'task',description:marker+'\nTarget: '+targets[i]+'\nRead only evidence.'};
  assert.equal(ctx.toolMode(t),marker);assert.equal(ctx.taskCapabilityError(t,a),'');
  assert.match(ctx.taskCapabilityError({...t,projectId:'p'},a),/Unassigned/);
  assert.match(ctx.taskCapabilityError({...t,description:marker+'\nRead only evidence.'},a),/Target:/);
  assert.match(ctx.taskCapabilityError({...t,description:t.description+'\nTarget: second'},a),/one Target:/);
  s.instance.auraIntegrationRequests=false;assert.match(ctx.taskCapabilityError(t,a),/not available/);s.instance.auraIntegrationRequests=true;
  assert.match(html,new RegExp('value="'+marker.replace(/[\[\]]/g,'\\$&')+'"'));
 });
 assert.match(ctx.taskCapabilityError({kind:'task',description:markers[1]+'\nTarget: https://example.org'},a),/1–500 characters/);
 assert.match(ctx.taskCapabilityError({kind:'task',description:markers[1]+'\nTarget: https://example.org\nInspect https://other.org too.'},a),/extra URLs/);
 assert.match(ctx.taskCapabilityError({kind:'task',description:markers[3]+'\nTarget: https://github.com/example/demo/issues/1\nInspect.'},a),/exact public repository/);
 assert.match(ctx.taskCapabilityError({kind:'task',description:markers[1]+'\nTarget: https://example.org/?secret=true\nInspect.'},a),/exact public HTTPS/);
 ctx.activeView='integrations';ctx.renderIntegrations();
 const catalogue=texts(ctx.$('#integration-grid'));assert.match(catalogue,/Supported · pairing required/);assert.match(catalogue,/Private workspace accounts Not configured in StarClip/);assert.match(catalogue,/Connection not inferred/);
});
test('operations and integrations have semantic labels, keyboard access and mobile navigation links',()=>{
 assert.match(html,/id="live-ops" aria-labelledby="live-ops-heading"/);assert.match(html,/id="ops-live-note"[^>]*role="status"/);
 for(const label of ['ops-queue-heading','ops-workflows-heading','integrations-heading'])assert.match(html,new RegExp('aria-labelledby="'+label+'"'));
 assert.match(html,/data-view-target="operations">Live operations/);assert.match(html,/data-view-target="integrations">Integrations/);
 assert.match(html,/min-height:44px/);assert.match(html,/\.live-ops :focus-visible/);assert.match(opsCode,/p\.setAttribute\('aria-label',/);
});
