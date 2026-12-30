// Original StarClip collaboration model. Agent Forum provided the design inspiration
// (persistent discussion and optional synthesis), not source code or dependencies.
import {randomUUID,createHash} from 'node:crypto';
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const bounded=(value,label,max,required=true)=>{
 if(value===undefined&&!required)return '';
 if(typeof value!=='string'||value.length>max||required&&!value.trim())throw fail('Invalid '+label);
 return value.trim();
};
const idField=(value,label)=>bounded(value,label,160);
export function createForum({state,assertOpen,projectBy,taskBy,agentBy,ts,save,log}){
 state.forumThreads??=[];
 const find=(id)=>{const t=state.forumThreads.find(x=>x.id===id);if(!t)throw fail('Thread not found',404);return t};
 const writable=t=>{if(projectBy(t.projectId).archived)throw fail('Project is archived',409);if(t.closed)throw fail('Thread is closed',409)};
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const snapshot=({clientId,...t})=>({...structuredClone(t),entries:t.entries.map(({request,clientId,...e})=>structuredClone(e))});
 const checkCapacity=t=>{if(t.entries.length>=100||state.forumThreads.reduce((n,x)=>n+x.entries.length,0)>=5000)throw fail('Forum entry limit reached',409)};
 const mutation=(thread,clientId,action,payload,mutate)=>{
  assertOpen();clientId=idField(clientId,'request ID');const previous=thread.entries.find(e=>e.clientId===clientId);
  const request=hash([action,payload]);
  if(previous){if(previous.request!==request)throw fail('Request ID already used for different content',409);return snapshot(thread)}
  writable(thread);checkCapacity(thread);
  const entry={id:randomUUID(),at:ts(),clientId,request,...mutate()};
  thread.entries.push(entry);thread.updatedAt=entry.at;log('Forum record saved');save();return snapshot(thread);
 };
 function create({projectId,title,body,clientId}={}){
  assertOpen();projectId=idField(projectId,'project');title=bounded(title,'thread title',160);body=bounded(body,'opening comment',3000);clientId=idField(clientId,'request ID');
  const p=projectBy(projectId),old=state.forumThreads.find(t=>t.projectId===projectId&&t.clientId===clientId);
  if(old){if(old.title!==title||old.opening!==body)throw fail('Request ID already used for a different thread',409);return snapshot(old)}
  if(p.archived)throw fail('Project is archived',409);
  if(state.forumThreads.length>=250||state.forumThreads.filter(t=>t.projectId===projectId).length>=50)throw fail('Forum thread limit reached',409);
  const at=ts(),thread={id:randomUUID(),projectId,title,opening:body,clientId,closed:false,createdAt:at,updatedAt:at,entries:[]};
  state.forumThreads.unshift(thread);log('Owner opened project forum thread');save();return snapshot(thread);
 }
 function add(id,{type,text,mentionAgentId,taskId,clientId,confirmed}={}){
  const thread=find(id);
  if(!['comment','decision','link','response'].includes(type))throw fail('Invalid forum entry type');
  if(type==='comment'||type==='decision'){
   text=bounded(text,'entry text',3000);const mention=mentionAgentId?agentBy(idField(mentionAgentId,'mention')).id:null;
   if(type==='decision'&&confirmed!==true)throw fail('Confirm decision before recording');
   return mutation(thread,clientId,type,[text,mention],()=>({type,text,author:'owner',mentionAgentId:mention}));
  }
  taskId=idField(taskId,'mission ID');const task=taskBy(taskId);
  if(task.projectId!==thread.projectId)throw fail('Mission must belong to the same project',409);
  if(type==='response'&&(task.status!=='done'||!task.result?.trim()||!['openrouter','codex'].includes(task.resultHarness)||task.billingUncertain||task.unknownCharge))throw fail('Only verified completed non-mock responses can be published',409);
  if(type==='response'&&confirmed!==true)throw fail('Confirm publication of the recorded task response');
  return mutation(thread,clientId,type,[taskId],()=>{
   if(thread.entries.some(e=>e.type===type&&e.taskId===taskId))throw fail('Mission already recorded in this thread',409);
   return {type,taskId,author:type==='response'?'agent':'owner',...(type==='response'?{agentId:task.agentId,resultHarness:task.resultHarness,completedAt:task.updatedAt}:{})};
  });
 }
 function handoff(id,{agentId,title,description,clientId,confirmed,dispatch}={}){
  const thread=find(id);
  if(confirmed!==true||dispatch!==undefined&&dispatch!==false)throw fail('Handoff creates drafts only; explicit confirmation required');
  const a=agentBy(idField(agentId,'agent'));title=bounded(title,'mission title',160);description=bounded(description,'reviewed mission brief',8000);
  return mutation(thread,clientId,'handoff',[a.id,title,description],()=>{
   const t={id:randomUUID(),title,description,agentId:a.id,kind:'task',priority:'normal',dependsOn:null,projectId:thread.projectId,forumThreadId:thread.id,approvalFingerprint:null,status:'backlog',createdAt:ts(),updatedAt:ts(),result:null,error:null,costMicros:null,reserveMicros:0,unknownCharge:false};
   state.tasks.unshift(t);
   return {type:'handoff',author:'owner',taskId:t.id,agentId:a.id};
  });
 }
 function setClosed(id,{closed,clientId,confirmed}={}){
  assertOpen();const thread=find(id);clientId=idField(clientId,'request ID');if(typeof closed!=='boolean'||confirmed!==true)throw fail('Confirm thread state change');
  const previous=thread.entries.find(e=>e.clientId===clientId),request=hash(['thread-state',closed]);
  if(previous){if(previous.request!==request)throw fail('Request ID already used for different content',409);return snapshot(thread)}
  if(projectBy(thread.projectId).archived)throw fail('Project is archived',409);
  if(thread.closed===closed)return snapshot(thread);
  checkCapacity(thread);const at=ts();thread.closed=closed;thread.updatedAt=at;thread.entries.push({id:randomUUID(),at,clientId,request,type:'thread-state',author:'owner',closed});log('Owner changed forum thread state');save();return snapshot(thread);
 }
 // Hide internal idempotency records and never duplicate mission response text.
 function list(){return state.forumThreads.map(snapshot)}
 function listSummaries(){return state.forumThreads.map(t=>({id:t.id,projectId:t.projectId,title:t.title,openingPreview:t.opening.slice(0,180),createdAt:t.createdAt,updatedAt:t.updatedAt,closed:t.closed,entryCount:t.entries.length}))}
 function get(id){assertOpen();return snapshot(find(id))}
 function assertTaskMove(task,projectId){if(projectId===task.projectId)return;if(state.forumThreads.some(t=>t.entries.some(e=>e.taskId===task.id)))throw fail('Mission linked to a forum thread must remain in its project',409)}
 return {list,listSummaries,get,create,add,handoff,setClosed,assertTaskMove};
}
