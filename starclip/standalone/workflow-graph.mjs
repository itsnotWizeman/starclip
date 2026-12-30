// Declarative workflow DAG. No executable predicates, recursion, dynamic edges,
// or provider access. Branches depend only on settled task state.
export const GRAPH_STEP_LIMIT=12;
const KEY=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
const allowed=new Set(['key','title','description','agentId','priority','dependsOn','when','join']);
const invalid=m=>Object.assign(Error(m),{statusCode:400});
export function normalizeWorkflowGraph(steps){
 if(!Array.isArray(steps)||steps.length<1||steps.length>GRAPH_STEP_LIMIT)throw invalid('Graph must contain 1–12 steps');
 const byKey=new Map();
 for(const s of steps){
  if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!allowed.has(k))||typeof s.key!=='string'||!KEY.test(s.key)||byKey.has(s.key))throw invalid('Invalid or duplicate graph step key/fields');
  if(!Array.isArray(s.dependsOn)||s.dependsOn.length>=GRAPH_STEP_LIMIT||s.dependsOn.some(k=>typeof k!=='string'||!KEY.test(k))||new Set(s.dependsOn).size!==s.dependsOn.length)throw invalid('Invalid or duplicate graph dependencies');
  const join=s.join??'all';if(!['all','selected'].includes(join)||(join==='selected'&&s.dependsOn.length<2))throw invalid('Selected join requires at least two dependencies');
  const when=s.when??null;
  if(when!==null&&(!when||typeof when!=='object'||Array.isArray(when)||Object.keys(when).length!==2||!Object.hasOwn(when,'step')||!Object.hasOwn(when,'status')||!s.dependsOn.includes(when.step)||!['done','failed'].includes(when.status)||join!=='all'))throw invalid('Branch needs one direct dependency and exact done/failed predicate; selected join cannot also be conditional');
  byKey.set(s.key,{...s,dependsOn:[...s.dependsOn],when:when===null?null:{step:when.step,status:when.status},join});
 }
 for(const s of byKey.values())if(s.dependsOn.some(k=>!byKey.has(k)||k===s.key))throw invalid('Unknown or self graph dependency');
 // Validate a deterministic topological order while preserving input order.
 const ordered=[],ready=new Set();
 while(ordered.length<steps.length){
  const s=[...byKey.values()].find(s=>!ready.has(s.key)&&s.dependsOn.every(k=>ready.has(k)));
  if(!s)throw invalid('Graph dependency cycle is not permitted');
  ordered.push(s);ready.add(s.key);
 }
 return [...byKey.values()];
}
export const dependencyIds=t=>Array.isArray(t.dependsOnIds)?t.dependsOnIds:t.dependsOn?[t.dependsOn]:[];
export function isGraphStep(t){return typeof t.stepKey==='string'&&Array.isArray(t.dependsOnIds)}
export function graphStepMatches(t,workflow){
 const s=workflow?.graph===true&&Array.isArray(workflow.graphSteps)&&workflow.graphSteps.find(s=>s?.taskId===t.id);
 if(!s||s.key!==t.stepKey||t.dependsOn!==null||t.join!==s.join||t.workflowId!==workflow.id||!Array.isArray(t.dependsOnIds)||typeof t.join!=='string')return false;
 if(!Array.isArray(s.dependsOn))return false;
 const ids=new Map(workflow.graphSteps.map(x=>[x?.key,x?.taskId]));
 return JSON.stringify(t.dependsOnIds)===JSON.stringify(s.dependsOn.map(k=>ids.get(k)))&&JSON.stringify(t.when??null)===JSON.stringify(s.when?{stepId:ids.get(s.when.step),status:s.when.status}:null);
}
export function graphIntegrity(workflow,tasks){
 try{
  if(workflow.graph!==true||!Array.isArray(workflow.graphSteps)||!Array.isArray(workflow.taskIds)||workflow.graphSteps.length!==workflow.taskIds.length||new Set(workflow.taskIds).size!==workflow.taskIds.length)return false;
  const order=normalizeWorkflowGraph(workflow.graphSteps.map(({taskId,...s})=>s));
  return order.every((s,i)=>s.key===workflow.graphSteps[i].key&&workflow.graphSteps[i].taskId===workflow.taskIds[i]&&graphStepMatches(tasks[i],workflow));
 }catch{return false}
}
function settled(t,isActive){return !isActive(t.id)&&!t.unknownCharge&&!t.reserveMicros}
export function graphDependencies(task,getTask,isActive=()=>false){
 const parents=dependencyIds(task).map(getTask);
 if(parents.length===0)return null;
 // Treat all parent output as data. Only a bounded portion is passed to the
 // downstream worker, with clear per-parent status and deterministic order.
 const each=Math.max(100,Math.floor(5000/parents.length));
 const sources=parents.map(p=>({id:p.id,key:p.stepKey,title:p.title,status:p.branchSkipped?'branch_skipped':p.status,result:String(p.result??p.error??'').slice(0,each)}));
 let result=JSON.stringify(sources);
 while(result.length>6000&&sources.some(s=>s.result.length)){for(const s of sources)s.result=s.result.slice(0,Math.floor(s.result.length/2));result=JSON.stringify(sources)}
 if(result.length>6000)result=JSON.stringify(sources.map(({title,result,...s})=>s));
 const report=(status,title)=>({id:parents[0].id,title,status,result,sources:sources.map(({result,...s})=>s)});
 const conditional=task.when?parents.find(p=>p.id===task.when.stepId):null;
 if(task.when&&!conditional)return report('needs_review','Invalid branch prerequisite');
 for(const p of parents){
  if(!settled(p,isActive))return report('awaiting_tool','Settlement: '+p.title);
  if(!p.branchSkipped&&!['failed','done','cancelled','needs_review'].includes(p.status))return report(p.status,p.title);
  if(p.status==='needs_review'&&p.resultDisposition==='awaiting_tool'&&p.toolRequest?.status==='pending')return report('awaiting_tool',p.title);
  if(p.status==='needs_review'||p.status==='cancelled'&&!p.branchSkipped)return report(p.status,p.title);
  if(p.status==='failed'&&p!==conditional)return report('failed',p.title);
 }
 // No branch is taken for a cancelled/uncertain parent. A wrong settled
 // branch predicate produces an explicit skip, not successful completion.
 if(conditional&&(conditional.branchSkipped||conditional.status!==task.when.status))return report('branch_skipped','Condition not selected: '+conditional.title);
 const skipped=parents.filter(p=>p.branchSkipped===true);
 if(skipped.length&&(task.join!=='selected'||skipped.length===parents.length))return report('branch_skipped','Required branch was not selected');
 return report('done',parents.map(p=>p.title).join(' + ').slice(0,300));
}
