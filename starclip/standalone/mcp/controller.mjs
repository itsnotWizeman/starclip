import {modelProfile} from '../model-profiles.mjs';
import {createHash} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x);
const stringOk=(x,max)=>typeof x==='string'&&x.trim().length>0&&x.length<=max;
const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,o[k]??null]));
const scope=(auth,s)=>{if(!auth?.clientId||!auth.scopes?.includes(s))throw fail('Insufficient scope',403)};
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const taskView=t=>({...pick(t,['id','title','agentId','status','kind','priority','projectId','workflowId','dependsOn','dependsOnIds','stepKey','when','join','branchSkipped','deadlineAt','createdAt','updatedAt','costMicros','reservedMicros','billingUncertain','queueReason','workerActive','proposedCouncilId','providerGenerationId','billingVerification','executionKind','webEvidence','websiteBundle','textDelivery','codeBundle','toolReceipt','sourceTaskId','resultDisposition','runtimeRunId','supersededBy','recoveredFrom']),description:String(t.description??'').slice(0,12000),result:t.result===null?null:String(t.result??'').slice(0,12000),error:t.error===null?null:String(t.error??'').slice(0,500)});
// Owner-only workflow extensions (e.g. independent-panel brief/digest) are not
// part of the remote read surface. Keep the previously exposed graph metadata.
const workflowView=w=>({...pick(w,['id','title','projectId','taskIds','createdAt']),...(w.graph===true?{graph:true,graphSteps:(w.graphSteps??[]).map(s=>({key:s.key,taskId:s.taskId,dependsOn:s.dependsOn,when:s.when?pick(s.when,['step','status']):null,join:s.join}))}:{})});
export const SCOPES=['starclip.read','starclip.draft','starclip.start','starclip.agents','starclip.workflows','starclip.sales','starclip.artifacts','starclip.tools'];
export function createRemoteController({engine,salesPipeline=null,now=Date.now,isPaired}){
 if(!engine||!isPaired)throw Error('Engine and pairing verifier required');
 const grants=new Map();
 function review(taskId){
  if(!idOk(taskId))throw fail('Invalid task ID');
  const t=engine.getTask(taskId);
  if(t.stepKey||Array.isArray(t.dependsOnIds)&&t.dependsOnIds.length)throw fail('Graph workflow steps require an exact owner-dashboard graph review.',409);
  if(t.status!=='backlog'||t.kind!=='task'||t.scheduleId||t.councilId||t.recoveredFrom||(!t.workflowId&&(t.projectId||t.dependsOn)))throw fail('Only independent backlog missions or agreed workflow steps are eligible for this remote lane',409);
  const a=engine.getState({forumSummary:true}).agents.find(x=>x.id===t.agentId);
  if(!a||!['openrouter','mock'].includes(a.harness)||a.paused)throw fail('Eligible unpaused text-only agent required',409);
  let prior=null;if(t.dependsOn){const d=engine.getTask(t.dependsOn);if(!t.workflowId||d.workflowId!==t.workflowId||d.status!=='done'||d.projectId!==t.projectId)throw fail('Complete and review the previous workflow step first',409);prior={id:d.id,title:d.title,status:d.status,result:String(d.result??'').slice(0,6000),resultHash:hash(String(d.result??'')),updatedAt:d.updatedAt};}
  // Bind the private review to the engine's exact current execution context.
  // Preserve only an opaque digest: scoped project/mission knowledge must not
  // be disclosed raw to the connector, and a changed approval context must
  // never authorize a newly fingerprinted provider submission.
  let contextDigest=null;
  if(typeof engine.remoteReviewContextDigest==='function'){
   contextDigest=engine.remoteReviewContextDigest(taskId);
   if(typeof contextDigest!=='string'||!/^[a-f0-9]{64}$/.test(contextDigest))throw fail('Exact execution review context unavailable; use the owner dashboard.',409);
  }else if(t.projectId||engine.getFleet()?.instance?.missionControl===true)throw fail('Exact execution review context unavailable; use the owner dashboard.',409);
  const task=pick(t,['id','title','description','agentId','kind','priority','projectId','workflowId','dependsOn','dueDate','deadlineAt','createdAt','updatedAt']);
  const agent=pick(a,['id','name','role','description','model','harness','systemPrompt','memory','division','paused','skillIds']);
  const record={task,agent,prior,contextDigest};
  return {...record,reviewDigest:hash(JSON.stringify(record))};
 }
 function grantReviewedTask({taskId,reviewDigest,clientId}={}){
  // PRIVATE: only call from same-process, authenticated owner dashboard with CSRF and exact review.
  if(!isPaired(clientId,'starclip.start'))throw fail('Selected client not paired for starts',403);
  const checked=review(taskId);
  if(checked.reviewDigest!==reviewDigest)throw fail('Mission or agent changed; review again',409);
  grants.set(taskId,{clientId,reviewDigest,expires:now()+300000});
  return {taskId,expiresAt:new Date(now()+300000).toISOString()};
 }
 function revokeAll(){grants.clear()}
 function checkedScope(auth,s){scope(auth,s);if(!isPaired(auth.clientId,s))throw fail('Pairing revoked or scope changed',403)}
 function fleet(args,auth){
  checkedScope(auth,'starclip.read');
  if(!exact(args,['offset','limit'])||!Number.isSafeInteger(args.offset??0)||(args.offset??0)<0||!Number.isSafeInteger(args.limit??25)||(args.limit??25)<1||(args.limit??25)>50)throw fail('Invalid pagination');
  const f=engine.getFleet(),offset=args.offset??0,limit=args.limit??25;
  return {instance:f.instance,budget:f.budget,totals:f.totals,totalAgents:f.agents.length,offset,agents:f.agents.slice(offset,offset+limit),nextOffset:offset+limit<f.agents.length?offset+limit:null};
 }
 function status(args,auth){
  checkedScope(auth,'starclip.read');
  if(!exact(args,['taskId'])||!idOk(args.taskId))throw fail('Invalid task ID');
  const view=taskView(engine.getTask(args.taskId));let reviewDigest=null;
  try{reviewDigest=review(args.taskId).reviewDigest}catch{}
  return {...view,reviewDigest,startRequiresOwnerReview:true};
 }
 function draft(args,auth){
  checkedScope(auth,'starclip.draft');
  if(!exact(args,['title','description','agentId','requestId'])||!stringOk(args.title,160)||!stringOk(args.description,12000)||!idOk(args.agentId)||!idOk(args.requestId))throw fail('Invalid draft fields');
  const a=engine.getState({forumSummary:true}).agents.find(x=>x.id===args.agentId);
  if(!a||!['openrouter','mock'].includes(a.harness)||a.paused)throw fail('Unpaused text-only agent required',409);
  const title=args.title.trim(),description=args.description.trim(),clientId='mcp:'+hash(auth.clientId+'\0'+args.requestId);
  const t=engine.createTask({title,description,agentId:args.agentId,clientId,dispatch:false,kind:'task',projectId:null});
  // Engine deduplicates by active title/request ID. Never silently reuse a different mission.
  if(t.title!==title||t.description!==description||t.agentId!==args.agentId||t.projectId||t.status!=='backlog')throw fail('Request ID or title refers to a different or already active mission',409);
  return {task:taskView(t),reviewDigest:review(t.id).reviewDigest,startRequiresOwnerReview:true};
 }
 function start(args,auth){
  checkedScope(auth,'starclip.start');
  if(!exact(args,['taskId','reviewDigest'])||!idOk(args.taskId)||typeof args.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(args.reviewDigest))throw fail('Invalid start fields');
  const g=grants.get(args.taskId);
  if(!g||g.expires<=now()||g.clientId!==auth.clientId||g.reviewDigest!==args.reviewDigest)throw fail('Exact owner review required in private dashboard',403);
  grants.delete(args.taskId); // consumed even on guard failure; never auto-retry.
  if(review(args.taskId).reviewDigest!==args.reviewDigest)throw fail('Mission changed; review again',409);
  // Synchronous engine operation checks provider, budget, hold and approval fingerprint. No direct provider path.
  return {task:taskView(engine.startTask(args.taskId)),ownerReviewConsumed:true};
 }
 const agentFields=['name','role','division','model','description','systemPrompt','skillIds'];
 const viewAgent=a=>pick(a,['id','name','role','division','model','harness','paused','status','skillIds']);
 const optionalText=(v,max)=>v===undefined||(typeof v==='string'&&v.length<=max);
 const cleanAgentData=args=>Object.fromEntries(agentFields.filter(k=>args[k]!==undefined).map(k=>[k,k==='skillIds'?args[k]:args[k].trim()]));
 const validateProfile=args=>{
  if(!optionalText(args.name,80)||!optionalText(args.role,100)||!optionalText(args.division,60)||!optionalText(args.description,2000)||!optionalText(args.systemPrompt,4000)||(args.model!==undefined&&!modelProfile(args.model))||(args.skillIds!==undefined&&(!Array.isArray(args.skillIds)||args.skillIds.length>6||args.skillIds.some(x=>!idOk(x)))))throw fail('Invalid agent profile or unsupported model');
 };
 function createAgent(args,auth){
  checkedScope(auth,'starclip.agents');
  if(!exact(args,[...agentFields,'requestId'])||!idOk(args.requestId)||!stringOk(args.name,80)||!stringOk(args.role,100)||!modelProfile(args.model))throw fail('Invalid agent fields');
  validateProfile(args);const cid='mcp-agent:'+hash(auth.clientId+'\0'+args.requestId);
  return {agent:viewAgent(engine.createManagedAgent(cleanAgentData(args),cid)),dispatch:false};
 }
 function idleTextAgent(id){
  if(!idOk(id))throw fail('Invalid agent ID');
  const v=engine.getFleet().agents.find(a=>a.id===id);
  if(!v||v.harness!=='openrouter')throw fail('Only OpenRouter text agents may be managed',409);
  if(engine.managementIndex().tasks.some(t=>t.agentId===id&&['queued','running'].includes(t.status)))throw fail('Wait for queued/running agent missions to settle',409);
  return v;
 }
 function updateAgent(args,auth){
  checkedScope(auth,'starclip.agents');if(!exact(args,['agentId',...agentFields])||!idOk(args.agentId)||Object.keys(args).length<2)throw fail('Invalid agent update');validateProfile(args);idleTextAgent(args.agentId);
  if(args.name!==undefined&&engine.getFleet().agents.some(a=>a.id!==args.agentId&&a.name.normalize('NFKC').trim().toLowerCase()===args.name.normalize('NFKC').trim().toLowerCase()))throw fail('Agent name already exists',409);
  return {agent:viewAgent(engine.updateAgent(args.agentId,cleanAgentData(args))),dispatch:false};
 }
 function pauseAgent(args,auth){
  checkedScope(auth,'starclip.agents');if(!exact(args,['agentId','paused'])||!idOk(args.agentId)||typeof args.paused!=='boolean')throw fail('Invalid pause request');idleTextAgent(args.agentId);
  return {agent:viewAgent(engine.pauseAgent(args.agentId,{paused:args.paused})),dispatch:false};
 }
 function workflowDraft(args,auth){
  checkedScope(auth,'starclip.workflows');
  if(!exact(args,['title','projectId','steps','requestId'])||!stringOk(args.title,160)||!idOk(args.requestId)||args.projectId!=null&&!idOk(args.projectId)||!Array.isArray(args.steps)||args.steps.length<1||args.steps.length>6)throw fail('Invalid workflow draft');
  const fleet=engine.getFleet();const projectId=args.projectId??null;
  if(projectId&&!fleet.projects.some(p=>p.id===projectId&&!p.archived))throw fail('Select an active project',409);
  const steps=args.steps.map(s=>{if(!exact(s,['title','description','agentId','priority'])||!stringOk(s.title,160)||!stringOk(s.description,12000)||!idOk(s.agentId)||!['low','normal','high','urgent'].includes(s.priority??'normal'))throw fail('Invalid workflow step');if(!fleet.agents.some(a=>a.id===s.agentId&&!a.paused&&['openrouter','mock'].includes(a.harness)))throw fail('Workflow requires unpaused text-only agents',409);return {title:s.title.trim(),description:s.description.trim(),agentId:s.agentId,priority:s.priority??'normal'}});
  const clientId='mcp-workflow:'+hash(auth.clientId+'\0'+args.requestId);
  const workflow=engine.createWorkflow({title:args.title.trim(),projectId,steps,clientId,confirmed:true,dispatch:false});
  const tasks=workflow.taskIds.map(id=>engine.getTask(id));
  if(workflow.graph===true||workflow.title!==args.title.trim()||workflow.projectId!==projectId||tasks.length!==steps.length||tasks.some((t,i)=>Object.keys(steps[i]).some(k=>t[k]!==steps[i][k])))throw fail('Request ID already refers to a different workflow',409);
  return {workflow:workflowView(workflow),tasks:tasks.map(taskView),dispatch:false,startRequiresOwnerReview:true};
 }
 function graphWorkflowDraft(args,auth){
  checkedScope(auth,'starclip.workflows');if(!exact(args,['title','projectId','steps','requestId'])||!stringOk(args.title,160)||!idOk(args.requestId)||args.projectId!=null&&!idOk(args.projectId)||!Array.isArray(args.steps)||args.steps.length<1||args.steps.length>12)throw fail('Invalid graph workflow draft');
  const fleet=engine.getFleet();if(fleet.instance?.workflowGraphs!==true)throw fail('Graph workflows unavailable',409);const projectId=args.projectId??null;if(projectId&&!fleet.projects.some(p=>p.id===projectId&&!p.archived))throw fail('Select an active project',409);
  const steps=args.steps.map(s=>{if(!exact(s,['key','title','description','agentId','priority','dependsOn','when','join'])||!idOk(s.key)||!stringOk(s.title,160)||!stringOk(s.description,12000)||!idOk(s.agentId)||!['low','normal','high','urgent'].includes(s.priority??'normal')||!Array.isArray(s.dependsOn)||s.dependsOn.length>11||s.dependsOn.some(x=>!idOk(x))||s.when!=null&&(!exact(s.when,['step','status'])||!idOk(s.when.step)||!['done','failed'].includes(s.when.status))||!['all','selected'].includes(s.join??'all'))throw fail('Invalid graph step');if(!fleet.agents.some(a=>a.id===s.agentId&&!a.paused&&['openrouter','mock'].includes(a.harness)))throw fail('Graph requires unpaused text-only agents',409);return {...s,title:s.title.trim(),description:s.description.trim(),priority:s.priority??'normal',join:s.join??'all'}});
  const clientId='mcp-graph:'+hash(auth.clientId+'\0'+args.requestId),workflow=engine.createWorkflow({title:args.title.trim(),projectId,steps,graph:true,clientId,confirmed:true,dispatch:false});
  const tasks=workflow.taskIds.map(id=>engine.getTask(id)),keys=new Map(tasks.map(t=>[t.stepKey,t.id]));
  if(workflow.graph!==true||workflow.title!==args.title.trim()||workflow.projectId!==projectId||tasks.length!==steps.length||tasks.some((t,i)=>{const s=steps[i];return t.stepKey!==s.key||t.title!==s.title||t.description!==s.description||t.agentId!==s.agentId||t.priority!==s.priority||t.join!==s.join||JSON.stringify(t.dependsOnIds??[])!==JSON.stringify(s.dependsOn.map(x=>keys.get(x)))||JSON.stringify(t.when??null)!==JSON.stringify(s.when?{stepId:keys.get(s.when.step),status:s.when.status}:null)}))throw fail('Request ID already refers to a different graph workflow',409);
  return {workflow:workflowView(workflow),tasks:tasks.map(taskView),dispatch:false,startRequiresOwnerReview:true};
 }
 function operationsOverview(args,auth){checkedScope(auth,'starclip.read');if(!exact(args,[]))throw fail('Invalid operations request');const fleet=engine.getFleet(),idx=engine.managementIndex();return {instance:fleet.instance,totals:fleet.totals,budget:fleet.budget,workflows:idx.workflows.map(w=>({id:w.id,title:w.title,taskIds:w.taskIds,graph:w.graph??false})),attention:idx.tasks.filter(t=>['needs_review','failed'].includes(t.status)||t.queueReason).slice(0,50).map(t=>pick(t,['id','title','status','queueReason','agentId','workflowId','workerActive','billingUncertain','resultDisposition'])),privateRecordsExcluded:true};}
 function listWorkflows(args,auth){
  checkedScope(auth,'starclip.read');if(!exact(args,['offset','limit'])||!Number.isSafeInteger(args.offset??0)||(args.offset??0)<0||!Number.isSafeInteger(args.limit??20)||(args.limit??20)<1||(args.limit??20)>50)throw fail('Invalid pagination');
  const v=engine.managementIndex(),offset=args.offset??0,limit=args.limit??20,byId=new Map(v.tasks.map(t=>[t.id,t]));
  return {workflows:v.workflows.slice(offset,offset+limit).map(w=>({...workflowView(w),tasks:w.taskIds.map(id=>byId.get(id))})),projects:v.projects,nextOffset:offset+limit<v.workflows.length?offset+limit:null};
 }
 const councilFields=['id','title','description','agentAId','agentBId','rounds','summarizerId','projectId','sourceTaskId','taskIds','createdAt','stoppedAt','status'];
 function councilDraft(args,auth){
  checkedScope(auth,'starclip.workflows');
  if(!exact(args,['title','description','agentAId','agentBId','rounds','summarizerId','projectId','requestId'])||!stringOk(args.title,160)||!stringOk(args.description,12000)||!idOk(args.agentAId)||!idOk(args.agentBId)||args.agentAId===args.agentBId||!idOk(args.requestId)||!Number.isSafeInteger(args.rounds??1)||(args.rounds??1)<1||(args.rounds??1)>3||args.summarizerId!=null&&!idOk(args.summarizerId)||args.projectId!=null&&!idOk(args.projectId))throw fail('Invalid council draft');
  const fleet=engine.getFleet();
  const data={title:args.title.trim(),description:args.description.trim(),agentAId:args.agentAId,agentBId:args.agentBId,rounds:args.rounds??1,summarizerId:args.summarizerId??null,projectId:args.projectId??null};
  if(data.projectId&&!fleet.projects.some(p=>p.id===data.projectId&&!p.archived))throw fail('Select an active project',409);
  const agents=[data.agentAId,data.agentBId,...(data.summarizerId?[data.summarizerId]:[])].map(id=>fleet.agents.find(a=>a.id===id));
  if(agents.some(a=>!a||a.paused||!['mock','openrouter'].includes(a.harness)))throw fail('Council requires unpaused text-only agents',409);
  if(new Set(agents.map(a=>a.harness)).size!==1)throw fail('Council agents must share one execution harness',409);
  const clientId='mcp-council:'+hash(auth.clientId+'\0'+args.requestId);
  const council=engine.createCouncil({...data,clientId,confirmed:true,dispatch:false});
  if(Object.keys(data).some(k=>(council[k]??null)!==data[k]))throw fail('Request ID already refers to a different council',409);
  return {council:pick(council,councilFields),dispatch:false,startRequiresOwnerReview:true};
 }
 function listCouncils(args,auth){
  checkedScope(auth,'starclip.read');
  if(!exact(args,['offset','limit'])||!Number.isSafeInteger(args.offset??0)||(args.offset??0)<0||!Number.isSafeInteger(args.limit??20)||(args.limit??20)<1||(args.limit??20)>50)throw fail('Invalid pagination');
  const v=engine.getState({forumSummary:true}),offset=args.offset??0,limit=args.limit??20,byId=new Map(v.tasks.map(t=>[t.id,t]));
  const summaries=v.councils.slice(offset,offset+limit).map(c=>({...pick(c,councilFields),description:String(c.description??'').slice(0,500),tasks:c.taskIds.map(id=>pick(byId.get(id),['id','title','agentId','status','dependsOn','updatedAt']))}));
  return {councils:summaries,total:v.councils.length,nextOffset:offset+limit<v.councils.length?offset+limit:null};
 }
 function listTasks(args,auth){
  checkedScope(auth,'starclip.read');if(!exact(args,['offset','limit','agentId','status'])||!Number.isSafeInteger(args.offset??0)||(args.offset??0)<0||!Number.isSafeInteger(args.limit??25)||(args.limit??25)<1||(args.limit??25)>50||args.agentId!==undefined&&!idOk(args.agentId)||args.status!==undefined&&!['backlog','queued','running','needs_review','done','cancelled','failed'].includes(args.status))throw fail('Invalid pagination/filter');
  const rows=engine.managementIndex().tasks.filter(t=>(!args.agentId||t.agentId===args.agentId)&&(!args.status||t.status===args.status)),offset=args.offset??0,limit=args.limit??25;
  return {tasks:rows.slice(offset,offset+limit),total:rows.length,nextOffset:offset+limit<rows.length?offset+limit:null};
 }

 function salesList(args,auth){
  checkedScope(auth,'starclip.sales');if(!salesPipeline||!exact(args,['offset','limit']))throw fail('Sales pipeline unavailable or invalid query');
  const offset=args.offset??0,limit=args.limit??25;if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>50)throw fail('Invalid sales pagination');
  return salesPipeline.list({offset,limit});
 }
 function salesCreate(args,auth){
  checkedScope(auth,'starclip.sales');if(!salesPipeline||!exact(args,['lead','confirmed'])||args.confirmed!==true)throw fail('Confirm the exact evidence-backed business lead',403);
  return {record:salesPipeline.create(args.lead),externalAction:false};
 }
 function salesTransition(args,auth){
  checkedScope(auth,'starclip.sales');if(!salesPipeline||!exact(args,['leadId','stage','expectedVersion','evidence','confirmed'])||!idOk(args.leadId)||args.confirmed!==true)throw fail('Confirm the exact recorded milestone and evidence',403);
  if(args.stage==='built'&&args.evidence?.reference?.startsWith('artifact:'))engine.verifyBuiltArtifact(args.evidence.reference);
  return {record:salesPipeline.transition(args.leadId,{stage:args.stage,expectedVersion:args.expectedVersion,evidence:args.evidence}),externalAction:false};
 }
 function websiteBuild(args,auth){
  checkedScope(auth,'starclip.artifacts');if(!exact(args,['brief','requestId','agentId','projectId','confirmed'])||!idOk(args.requestId)||args.confirmed!==true||args.agentId!==undefined&&!idOk(args.agentId)||args.projectId!==undefined&&!idOk(args.projectId))throw fail('Confirm the exact private website brief',403);
  const cid='mcp-website:'+hash(auth.clientId+'\0'+args.requestId);
  const t=engine.buildLocalWebsite({confirmed:true,brief:args.brief,clientId:cid,agentId:args.agentId,projectId:args.projectId});
  return {task:taskView(t),externalAction:false,spend:false};
 }
 function textExport(args,auth){
  checkedScope(auth,'starclip.artifacts');if(!exact(args,['taskId','confirmed'])||!idOk(args.taskId)||args.confirmed!==true)throw fail('Confirm the exact private text deliverable',403);
  return {task:taskView(engine.exportTextDelivery(args.taskId,{confirmed:true})),externalAction:false,spend:false};
 }

 function toolRequests(args,auth){
  checkedScope(auth,'starclip.tools');if(!exact(args,[]))throw fail('Invalid tool request query');return engine.listToolRequests();
 }
 function claimTool(args,auth){
  checkedScope(auth,'starclip.tools');if(!exact(args,['requestId','expectedDigest'])||!idOk(args.requestId))throw fail('Invalid exact tool claim');
  return engine.claimToolRequest(args.requestId,{expectedDigest:args.expectedDigest,actor:auth.clientId});
 }
 function completeTool(args,auth){
  checkedScope(auth,'starclip.tools');if(!exact(args,['requestId','expectedDigest','claimId','result'])||!idOk(args.requestId)||!idOk(args.claimId))throw fail('Invalid exact tool completion');
  return {task:taskView(engine.completeToolRequest(args.requestId,{expectedDigest:args.expectedDigest,claimId:args.claimId,result:args.result,actor:auth.clientId})),externalSend:false};
 }
 function skillsList(args,auth){
  checkedScope(auth,'starclip.agents');if(!exact(args,[]))throw fail('Invalid skill list query');return {skills:engine.listSkills({publicOnly:false})};
 }
 return {toolRequests,claimTool,completeTool,skillsList,salesList,salesCreate,salesTransition,websiteBuild,textExport,fleet,status,draft,start,createAgent,updateAgent,pauseAgent,workflowDraft,graphWorkflowDraft,operationsOverview,listWorkflows,councilDraft,listCouncils,listTasks,prepareReview:review,grantReviewedTask,revokeAll};
}
