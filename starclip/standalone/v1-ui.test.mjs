import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('./public/index.html',import.meta.url),'utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const code=js.slice(js.indexOf('// Evidence-backed sales pipeline'),js.indexOf('const VIEW_LABELS='));
function harn(extra={}){
 class Element{constructor(tag='',cls='',text=''){this.tagName=tag;this.className=cls;this.textContent=String(text);this.children=[];this.dataset={};this.open=false}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=[...x]}get childElementCount(){return this.children.length}close(){this.open=false}showModal(){this.open=true}focus(){}}
 const nodes=new Map(),$=s=>{if(!nodes.has(s))nodes.set(s,new Element('div'));return nodes.get(s)},el=(...a)=>new Element(...a);
 const records=[],writes=[],alerts=[],dialog=el('dialog');dialog.open=true;
 const state={instance:{publicWebResearch:true,paidConcurrency:3},tasks:[],agents:[{id:'a',harness:'openrouter',name:'Lead Scout',division:'Research',status:'idle'}],projects:[{id:'p',name:'Project'},{id:'archived',archived:true}],budget:{remainingMicros:10000000}};
 const ctx={console,URL,state,salesCache:null,salesError:'',salesFilter:'all',detailSequence:0,authenticated:true,sessionEpoch:1,salesLoading:false,salesLoadedAt:0,document:{createTextNode:s=>el('span','',s)},panelKeys:new Map(),runningStates:new Set(['running']),$,el,agentOf:id=>state.agents.find(a=>a.id===id),agentName:id=>state.agents.find(a=>a.id===id)?.name,projectById:id=>state.projects.find(p=>p.id===id),projectName:id=>state.projects.find(p=>p.id===id)?.name||'Unassigned',getMode:()=> 'openrouter',canRun:()=>true,canWrite:()=>true,changedPanel:()=>true,updateControls:()=>{},inScope:()=>true,dialogBase:(title,copy)=>{dialog.replaceChildren(el('h2','',title),el('p','',copy));return dialog},actions:d=>{const bar=el('div','actions');d.append(bar);return bar},toast:s=>alerts.push(s),write:async(path,body)=>{writes.push({path,body});return{}},api:async path=>{records.push(path);return{}},money:n=>'$'+(n/1e6),selectView:()=>{},render:()=>{},...extra};
 vm.createContext(ctx);vm.runInContext(code,ctx);return {ctx,nodes,writes,records,alerts,dialog};
}
function find(node,pred){if(pred(node))return node;for(const c of node.children||[]){const x=find(c,pred);if(x)return x}return null}
function texts(node){return [node.textContent,...(node.children||[]).flatMap(texts)].join(' ')}
test('inline dashboard script parses; real sales, batch and website review controls are present',()=>{
 assert.doesNotThrow(()=>new Function(js));
 for(const id of ['sales-panel','sales-content','batch-review','public-web-task','business-panel','forum-panel','schedules-panel','station-panel'])assert.match(html,new RegExp('id="'+id+'"'));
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
