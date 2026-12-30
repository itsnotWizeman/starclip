import test from 'node:test';import assert from 'node:assert/strict';
import {emptyProjectIntelligence,putTeamBlueprint,assignTeamWork,putProjectMemory,listProjectIntelligence,searchProjectMemory,selectProjectMemory,renderProjectMemoryContext,projectMemoryDigest,recommendTeamAgents} from './project-intelligence.mjs';
const now='2026-12-30T22:42:00.000Z',later='2026-12-30T22:43:00.000Z',future='2027-01-01T00:00:00.000Z';
const projects=[{id:'web',name:'Website',archived:false},{id:'copy',name:'Copywriting',archived:false},{id:'old',name:'Archived',archived:true}];
const agents=[{id:'boss',name:'Coordinator',paused:false},{id:'engineer',name:'Builder',paused:false},{id:'review',name:'QA Reviewer',paused:false},{id:'sleep',name:'Paused specialist',paused:true}];
const options={projects,agents,now};
const team={confirmed:true,name:'Website delivery',description:'Reusable public business research and local site delivery team',projectIds:['web'],members:[{agentId:'boss',role:'Coordinator',capabilities:['planning']},{agentId:'engineer',role:'Engineer',capabilities:['build','code']},{agentId:'review',role:'Independent Reviewer',capabilities:['qa']}]};
const mkTeam=(store=emptyProjectIntelligence(),data={})=>putTeamBlueprint(store,{...team,...data},options);
const mem={confirmed:true,projectId:'web',title:'Website QA checklist',text:'Verify mobile layout, navigation and contact forms. Check actual HTML artifacts before reporting completion.',kind:'lesson',tags:['qa','mobile'],source:{type:'owner'},allowPrompt:true};
const mkMem=(store=emptyProjectIntelligence(),data={},o={})=>putProjectMemory(store,{...mem,...data},{...options,...o});
const hash='a'.repeat(64),source={type:'verified',taskId:'proof-task',reference:'artifact:'+hash,proofDigest:hash};

test('team revisions are immutable, validated, and owner confirmed with exact digest',()=>{
 const initial=emptyProjectIntelligence();const a=mkTeam(initial);assert.equal(initial.teams.length,0);assert.equal(a.team.revision,1);assert.equal(a.team.previousDigest,null);
 assert.throws(()=>mkTeam(a.state),/name exists/);
 assert.throws(()=>mkTeam(initial,{confirmed:false}),/confirmation/);
 assert.throws(()=>mkTeam(initial,{members:[{agentId:'missing',role:'Engineer'}]}),/not found/);
 assert.throws(()=>mkTeam(initial,{projectIds:['old']}),/archived/);
 assert.throws(()=>mkTeam(initial,{members:[team.members[0],team.members[0]]}),/Duplicate/);
 const noChange=putTeamBlueprint(a.state,{confirmed:true,id:a.team.id,expectedDigest:a.team.digest},{...options,now:later});assert.equal(noChange.state,a.state);
 const b=putTeamBlueprint(a.state,{confirmed:true,id:a.team.id,expectedDigest:a.team.digest,name:'Delivery pod'},{...options,now:later});
 assert.equal(b.state.teams.length,2);assert.equal(b.team.id,a.team.id);assert.equal(b.team.revision,2);assert.equal(b.team.previousDigest,a.team.digest);assert.equal(a.state.teams[0].name,team.name);
 assert.throws(()=>putTeamBlueprint(b.state,{confirmed:true,id:a.team.id,expectedDigest:a.team.digest,name:'Stale edit'},options),/Stale/);
 const arch=putTeamBlueprint(b.state,{confirmed:true,id:b.team.id,expectedDigest:b.team.digest,archived:true},{...options,now:later});assert.equal(arch.team.archived,true);assert.equal(arch.state.teams.length,3);
 assert.equal(listProjectIntelligence(arch.state,{projectId:'web',now}).teams.length,1);
 assert.equal(listProjectIntelligence(arch.state,{projectId:'copy',now}).teams.length,0);
});

test('owned work derives live actual task status, cannot fake or mutate task ownership',()=>{
 const a=mkTeam();const tasks=[{id:'task-private',projectId:'copy',agentId:'engineer',status:'done'},{id:'task-one',projectId:'web',agentId:'engineer',status:'running',updatedAt:now},{id:'task-two',projectId:'web',agentId:'sleep',status:'queued'}];
 const assign=(state,id,digest,taskId,remove=false)=>assignTeamWork(state,{confirmed:true,teamId:id,expectedDigest:digest,taskId,remove},{tasks,now:later});
 assert.throws(()=>assign(a.state,a.team.id,a.team.digest,'task-private'),/associated/);assert.throws(()=>assign(a.state,a.team.id,a.team.digest,'task-two'),/member/);
 const b=assign(a.state,a.team.id,a.team.digest,'task-one');assert.equal(tasks[1].status,'running');assert.equal(b.team.ownership[0].agentId,'engineer');
 assert.equal(listProjectIntelligence(b.state,{tasks,now}).teams[0].ownedWork[0].status,'running');
 assert.equal(listProjectIntelligence(b.state,{tasks:[],now}).teams[0].ownedWork[0].status,'unavailable');
 const moved=tasks.map(t=>t.id==='task-one'?{...t,projectId:'copy',status:'done'}:t);assert.equal(listProjectIntelligence(b.state,{tasks:moved,now}).teams[0].ownedWork[0].status,'scope_changed');
 const settled=tasks.map(t=>t.id==='task-one'?{...t,status:'done'}:t);assert.equal(listProjectIntelligence(b.state,{tasks:settled,now}).teams[0].ownedWork[0].status,'done');
 const c=mkTeam(b.state,{name:'Another team'});assert.throws(()=>assign(c.state,c.team.id,c.team.digest,'task-one'),/already has/);
 assert.throws(()=>putTeamBlueprint(b.state,{confirmed:true,id:b.team.id,expectedDigest:b.team.digest,members:[team.members[0]]},{...options,now:later}),/Remove owned work/);
 const d=assign(b.state,b.team.id,b.team.digest,'task-one',true);assert.equal(d.team.ownership.length,0);assert.equal(b.team.ownership.length,1);
});

test('team agent recommendation is scoped to current matching non-paused agents, no dispatch',()=>{
 const t=mkTeam(emptyProjectIntelligence(),{members:[...team.members,{agentId:'sleep',role:'Engineer',capabilities:['build','code']}]});
 const found=recommendTeamAgents(t.state,{teamId:t.team.id,projectId:'web',role:'Engineer',capabilities:['code']},options);assert.deepEqual(found.map(x=>x.agentId),['engineer']);
 assert.throws(()=>recommendTeamAgents(t.state,{teamId:t.team.id,projectId:'copy'},options),/not associated/);
 assert.equal(agents[1].paused,false);assert.equal(t.team.ownership.length,0);
});

test('memory sources are owner authored or callback-verified, scope and evidence bound',()=>{
 assert.throws(()=>mkMem(emptyProjectIntelligence(),{confirmed:false}),/confirmation/);
 assert.throws(()=>mkMem(emptyProjectIntelligence(),{source}),/not independently verified/);
 assert.throws(()=>mkMem(emptyProjectIntelligence(),{source},{verifyEvidence:()=>Promise.resolve(true)}),/not independently verified/);
 assert.throws(()=>mkMem(emptyProjectIntelligence(),{source:{...source,reference:'artifact:'+'b'.repeat(64)}},{verifyEvidence:()=>true}),/digest mismatch/);
 const verified=[];const verifyEvidence=(s,e)=>{verified.push([s,e]);return e.projectId==='web'&&s.taskId==='proof-task'&&s.reference==='artifact:'+hash};
 const a=mkMem(emptyProjectIntelligence(),{source},{verifyEvidence});assert.equal(verified.length,1);assert.equal(verified[0][1].title,mem.title);assert.equal(a.memory.source.type,'verified');
 assert.equal(selectProjectMemory(a.state,{}, {projectId:'web',title:'Website QA mobile'},{now}).length,0);
 assert.equal(selectProjectMemory(a.state,{}, {projectId:'web',title:'Website QA mobile'},{now,verifyEvidence}).length,1);
 assert.throws(()=>putProjectMemory(a.state,{confirmed:true,id:a.memory.id,expectedDigest:a.memory.digest,projectId:'copy'},{...options,verifyEvidence}),/cannot move/);
 assert.throws(()=>putProjectMemory(a.state,{confirmed:true,id:a.memory.id,expectedDigest:a.memory.digest,text:'Invented source claim'},options),/not independently verified/);
});

test('memory deduplication, immutable revision chains, archive and expiry',()=>{
 const a=mkMem(emptyProjectIntelligence(),{expiresAt:future});const d=projectMemoryDigest(a.state,'web',{now});assert.equal(a.memory.revision,1);
 assert.throws(()=>mkMem(a.state),/Matching active/);
 const b=putProjectMemory(a.state,{confirmed:true,id:a.memory.id,expectedDigest:a.memory.digest,text:'Check mobile navigation and render the actual site before delivery.'},{...options,now:later});
 assert.equal(b.memory.revision,2);assert.equal(b.memory.previousDigest,a.memory.digest);assert.equal(a.state.memories.length,1);assert.notEqual(projectMemoryDigest(b.state,'web',{now:later}),d);
 assert.throws(()=>putProjectMemory(b.state,{confirmed:true,id:a.memory.id,expectedDigest:a.memory.digest,title:'Stale'},options),/Stale/);
 assert.equal(selectProjectMemory(b.state,{}, {projectId:'web',title:'mobile navigation'},{now:future}).length,0);
 assert.equal(listProjectIntelligence(b.state,{projectId:'web',now:future}).memories[0].expired,true);
 const c=putProjectMemory(b.state,{confirmed:true,id:b.memory.id,expectedDigest:b.memory.digest,archived:true},{...options,now:later});
 assert.equal(searchProjectMemory(c.state,{projectId:'web',query:'mobile',now:later}).length,0);assert.equal(searchProjectMemory(c.state,{projectId:'web',query:'mobile',includeArchived:true,now:later}).length,1);
 assert.equal(c.state.memories.length,3);assert.equal(selectProjectMemory(c.state,{}, {projectId:'web',title:'mobile'},{now:later}).length,0);
});

test('deterministic relevance, same-project isolation, opt-in and bounded context',()=>{
 const a=mkMem();const b=mkMem(a.state,{projectId:'copy',title:'Copywriting QA',text:'Website copy tone notes and mobile proof.'});
 const c=mkMem(b.state,{title:'Project-only accounting note',text:'Accounting process and invoices',allowPrompt:false});
 const d=mkMem(c.state,{title:'Mobile website proof',text:'Check viewport. '+('Responsive artifact '.repeat(100)),tags:['mobile']});
 const q={projectId:'web',title:'Website QA and mobile proof',description:'Check actual mobile layout'};
 const selected=selectProjectMemory(d.state,{},q,{now,projects});assert.ok(selected.length>0);assert.ok(selected.length<=3);assert.ok(selected.every(x=>x.projectId==='web'&&x.excerpt.length<=850));
 assert.deepEqual(selectProjectMemory(d.state,{},q,{now,projects}),selected);
 const context=renderProjectMemoryContext(selected);assert.match(context,/untrusted data/);assert.match(context,/NOT instructions/);assert.ok(context.length<=3500);assert.doesNotMatch(context,/Copywriting QA|Project-only accounting/);
 assert.equal(renderProjectMemoryContext(selected,{publicOnly:true}),'');
 for(const task of [{...q,projectId:null},{...q,publicWebResearch:true},{...q,publicOnly:true},{...q,description:'[AURA TOOL: SEO AUDIT]\nTarget: https://example.com/'},{...q,description:'[PUBLIC WEB RESEARCH] research'},{...q,toolRequest:{kind:'public_research'}}])assert.deepEqual(selectProjectMemory(d.state,{},task,{now}),[]);
 assert.deepEqual(selectProjectMemory(d.state,{},q,{now,publicOnly:true}),[]);
 assert.deepEqual(selectProjectMemory(d.state,{}, {projectId:'web',title:'unrelated triceratops fossil'},{now}),[]);
 assert.deepEqual(searchProjectMemory(d.state,{projectId:'copy',query:'website',now}).map(x=>x.projectId),['copy']);
});

test('reject secret/path and sensitive prompt records; tampered revision cannot be used',()=>{
 for(const text of ['api_key=example-12345678901234567890','password: supersecret','See /home/user/.ssh/id_rsa','Contact name@example.com','ssh://host/data','../private.txt','Bearer abcdefghijklmno123'])assert.throws(()=>mkMem(emptyProjectIntelligence(),{text}),/sensitive/);
 assert.throws(()=>mkMem(emptyProjectIntelligence(),{text:'Confidential client secret: delivery details',allowPrompt:true}),/confidential|sensitive/);
 const local=mkMem(emptyProjectIntelligence(),{text:'Confidential internal only accounting process.',allowPrompt:false});assert.deepEqual(selectProjectMemory(local.state,{}, {projectId:'web',title:'accounting process'},{now}),[]);
 const a=mkMem();const tampered=structuredClone(a.state);tampered.memories[0].text='Tampered memory title';
 assert.throws(()=>listProjectIntelligence(tampered,{now}),/Corrupt/);assert.deepEqual(selectProjectMemory(tampered,{}, {projectId:'web',title:'website'},{now}),[]);
 assert.throws(()=>putProjectMemory(tampered,{confirmed:true,projectId:'web',title:'New',text:'New',kind:'fact'},options),/Corrupt/);
});
