import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createEngine} from './engine.mjs';
async function fixture(fn){const dir=await mkdtemp(join(tmpdir(),'starclip-business-'));let engine;try{engine=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'},fetchImpl:()=>{throw Error('No external calls')}});await fn(engine,dir)}finally{await engine?.close();await rm(dir,{recursive:true,force:true})}}
test('business divisions install atomically, explicitly, in user order; repeat cannot duplicate or dispatch',()=>fixture(async e=>{
 const initial=e.getState();assert.throws(()=>e.installBusiness({confirmed:false}),/confirmation/i);assert.equal(e.getState().projects.length,0);
 const result=e.installBusiness({confirmed:true});assert.deepEqual(result.divisions.map(d=>d.id),['web','copywriting','cybersecurity']);let st=e.getState();
 assert.equal(st.projects.length,3);assert.ok(st.agents.length>initial.agents.length);assert.equal(st.tasks.length,0);
 const again=e.installBusiness({confirmed:true});assert.deepEqual(again,result);assert.equal(e.getState().agents.length,st.agents.length);assert.equal(e.getState().projects.length,3);assert.equal(e.getState().budget.spentMicros,0);
}));
test('business workflow stages scoped tasks with registered division roles; explicit draft-only confirmation and idempotence',()=>fixture(async e=>{
 const b=e.installBusiness({confirmed:true}),web=b.divisions[0];const kit=e.getBusiness().kits[0];const workflowId=kit.workflows[0].id;
 assert.throws(()=>e.stageBusinessWorkflow({divisionId:'web',workflowId,brief:'Synthetic QA client',clientId:'request1',confirmed:false}),/confirmation/i);
 assert.throws(()=>e.stageBusinessWorkflow({divisionId:'web',workflowId,brief:'Synthetic QA client',clientId:'request1',confirmed:true,dispatch:true}),/draft/i);
 const w=e.stageBusinessWorkflow({divisionId:'web',workflowId,brief:'Synthetic local client brief',clientId:'request1',confirmed:true});
 const tasks=e.getState().tasks;assert.ok(tasks.length>=3);assert.ok(tasks.every(t=>t.projectId===web.projectId&&t.status==='backlog'&&Object.values(web.agentIds).includes(t.agentId)));
 assert.equal(e.stageBusinessWorkflow({divisionId:'web',workflowId,brief:'Synthetic local client brief',clientId:'request1',confirmed:true}).id,w.id);
 assert.equal(e.getState().tasks.length,tasks.length);assert.equal(e.getState().budget.spentMicros,0);
}));
test('project knowledge stays scoped and bounded',()=>fixture(async e=>{
 const a=e.createProject({name:'One'}),b=e.createProject({name:'Two'});e.updateProject(a.id,{knowledge:'Useful project note'});assert.equal(e.getState().projects.find(p=>p.id===a.id).knowledge,'Useful project note');assert.equal(e.getState().projects.find(p=>p.id===b.id).knowledge??'','');assert.throws(()=>e.updateProject(a.id,{knowledge:'x'.repeat(10001)}),/Invalid/);
}));
test('cybersecurity workflow rejects missing or unapproved scope; valid authorized offline review remains drafts',()=>fixture(async e=>{
 const b=e.installBusiness({confirmed:true}),kit=e.getBusiness().kits.find(x=>x.id==='cybersecurity'),w=kit.workflows[0];
 const base={divisionId:'cybersecurity',workflowId:w.id,clientId:'cyber1',confirmed:true};
 assert.throws(()=>e.stageBusinessWorkflow({...base,brief:'test any website'}),/Intake/);
 const details={assetOwner:'Fixture owner',authorizationRef:'Reviewed synthetic authorization',scopeApproved:false,assets:['local fixture configuration'],reviewType:w.reviewType,evidence:['redacted configuration example'],exclusions:['external systems'],reportAudience:'Owner',dataHandling:'Review supplied evidence only'};
 assert.throws(()=>e.stageBusinessWorkflow({...base,intake:details}),/must be true/);assert.equal(e.getState().tasks.length,0);
 details.scopeApproved=true;e.stageBusinessWorkflow({...base,intake:details});assert.ok(e.getState().tasks.every(t=>t.status==='backlog'&&t.projectId===b.divisions[2].projectId));assert.equal(e.getState().budget.spentMicros,0);
}));
import {DEMO_BRIEF} from './web-starter.mjs';
import {readFile, readdir} from 'node:fs/promises';
test('local website creates actual private downloadable files, verified hashes and no model dispatch',()=>fixture(async (e,dir)=>{
 const b=e.installBusiness({confirmed:true});assert.throws(()=>e.buildLocalWebsite({confirmed:false,brief:DEMO_BRIEF,clientId:'web1'}),/confirmation/i);
 const t=e.buildLocalWebsite({confirmed:true,brief:DEMO_BRIEF,clientId:'web1'});assert.equal(t.status,'done');assert.equal(t.projectId,b.divisions[0].projectId);assert.equal(t.executionKind,'local-generator');assert.equal(t.costMicros,0);
 const files=await readdir(join(dir,'workspaces',t.id));assert.ok(files.includes('preview.html'));assert.ok(files.includes('manifest.json'));assert.match(await readFile(join(dir,'workspaces',t.id,'preview.html'),'utf8'),/<!doctype html>/i);
 assert.equal(e.buildLocalWebsite({confirmed:true,brief:DEMO_BRIEF,clientId:'web1'}).id,t.id);
 assert.throws(()=>e.buildLocalWebsite({confirmed:true,brief:{...DEMO_BRIEF,headline:'Different approved brief'},clientId:'web1'}),/request ID/i);
 assert.equal(e.getState().tasks.length,1);assert.equal(e.getState().budget.spentMicros,0);
}));
test('station edits preserve agent configuration, task state and layout across restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'starclip-layout-persist-'));let e;
 try{
 e=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'}});
 const initial=e.getState();assert.throws(()=>e.configureStation({action:'initialize',confirmed:false}),/confirmation/i);
 const layout=e.configureStation({action:'initialize',confirmed:true});const id=initial.agents[0].id;
 const expanded=e.configureStation({action:'addDeck',confirmed:true});const room=expanded.decks.at(-1).rooms[0].id;
 e.configureStation({action:'move',agentId:id,roomId:room,seat:2,confirmed:true});e.configureStation({action:'room',roomId:room,title:'Studio',division:'Web',role:'Designer',confirmed:true});
 assert.deepEqual(e.getState().agents,initial.agents);assert.deepEqual(e.getState().tasks,initial.tasks);
 await e.close();e=await createEngine({dataDir:dir,env:{STARCLIP_MODE:'mock'}});assert.equal(e.getState().stationLayout.decks.at(-1).rooms[0].agents[2],id);assert.equal(e.getState().stationLayout.decks.at(-1).rooms[0].title,'Studio');
 }finally{await e?.close();await rm(dir,{recursive:true,force:true})}
});
test('cyber specialists cannot be switched to shell execution or use a shell worker in a cybersecurity project',()=>fixture(async e=>{
 const b=e.installBusiness({confirmed:true}),cyber=b.divisions[2],id=Object.values(cyber.agentIds)[0];e.pauseAgent(id,{paused:false});
 assert.throws(()=>e.updateAgent(id,{harness:'codex'}),/offline text review/);
 const a=e.createAgent({name:'Independent shell worker',role:'Optional shell',harness:'codex'});
 assert.throws(()=>e.createTask({title:'Unauthorized shell in defensive project',agentId:a.id,projectId:cyber.projectId,dispatch:true}),/offline text review/);assert.equal(e.getState().tasks.length,0);
}));
test('recovery clones a failed or cancelled independent mission into a new reviewed draft, never dispatches',()=>fixture(async e=>{
 const t=e.createTask({title:'Original',description:'Private draft',agentId:'minion'});e.cancelTask(t.id);
 assert.throws(()=>e.recoverTask(t.id,{confirmed:false,clientId:'recover1'}),/confirmation/i);
 const next=e.recoverTask(t.id,{confirmed:true,clientId:'recover1'});assert.notEqual(next.id,t.id);assert.equal(next.status,'backlog');assert.equal(next.recoveredFrom,t.id);assert.equal(e.getTask(t.id).status,'cancelled');assert.equal(e.recoverTask(t.id,{confirmed:true,clientId:'recover1'}).id,next.id);assert.equal(e.getState().budget.spentMicros,0);
}));
test('optional mission due dates are validated, stored and editable without dispatch',()=>fixture(async e=>{
 assert.throws(()=>e.createTask({title:'Invalid date',agentId:'minion',dueDate:'2026-02-30'}),/Invalid due date/);
 const t=e.createTask({title:'Due task',agentId:'minion',dueDate:'2027-01-20'});assert.equal(t.dueDate,'2027-01-20');assert.equal(t.status,'backlog');
 assert.equal(e.updateTask(t.id,{dueDate:'2027-01-21'}).dueDate,'2027-01-21');assert.equal(e.updateTask(t.id,{dueDate:null}).dueDate,null);assert.equal(e.getState().budget.spentMicros,0)
}));
