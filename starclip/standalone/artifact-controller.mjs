// Owner-facing result delivery through fixed Linux artifact capabilities, never arbitrary code.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createArtifactJob} from './isolation.mjs';
const error=(message,statusCode=409)=>Object.assign(new Error(message),{statusCode});
export function createArtifactController({dataDir,state,assertOpen,taskBy,projectAllowed,ts,save,log,isClosed}){
 let ready=false,proof=null,probing=false;const active=new Set();
 // At restart, don't repeat an interrupted write; it may already exist.
 for(const task of state.tasks)if(task.artifactDelivery?.status==='pending')task.artifactDelivery={...task.artifactDelivery,status:'uncertain',error:'Interrupted artifact write. Review retained receipts before any recovery.'};
 async function privateChild(parent,child){
  if(await fs.realpath(parent)!==parent)throw error('Linked artifact root denied');
  const dir=path.join(parent,child);await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e});
  const st=await fs.lstat(dir);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0||await fs.realpath(dir)!==dir)throw error('Private artifact root unavailable');
  return dir;
 }
 function snapshot(){return{ready,checking:probing,proof,active:active.size}}
 async function probe({confirmed}={}){
  assertOpen();if(confirmed!==true)throw error('Confirm an isolated tool probe',400);if(ready)return snapshot();if(probing)throw error('Probe underway');
  probing=true;
  try{
   const root=await privateChild(dataDir,'artifact-probes'),job=await createArtifactJob(root);ready=job.ready;
   proof=ready?job.probe.containment:null;
   if(!isClosed()){log(ready?'Actual artifact containment probe passed':'Artifact containment unavailable; tools locked','warning');save()}
   return snapshot();
  }catch{ready=false;proof=null;if(!isClosed()){log('Artifact containment failed; tools locked','warning');save()}return snapshot()}
  finally{probing=false;}
 }
 async function deliver(id,{confirmed}={}){
  assertOpen();if(confirmed!==true)throw error('Confirm private result export',400);
  const task=taskBy(id);projectAllowed(task.projectId);
  if(task.status!=='done'||!['starnet-text','openrouter-direct'].includes(task.executionKind)||task.unknownCharge||typeof task.result!=='string'||!task.result.trim()||Buffer.byteLength(task.result)>65536)throw error('Only a verified completed provider text result can be exported');
  if(task.artifactDelivery?.status==='verified')return structuredClone(task.artifactDelivery);
  if(['pending','uncertain'].includes(task.artifactDelivery?.status)||active.has(id))throw error('Artifact outcome requires review; no automatic retry');
  if(!ready)throw error('Verify isolated artifact tools before export');
  active.add(id);task.artifactDelivery={status:'pending',at:ts()};save();
  let job,written=false,attempted=false;
  try{
   const workspaces=await privateChild(dataDir,'workspaces'),taskDir=await privateChild(workspaces,id),root=await privateChild(taskDir,'isolated-artifacts');
   job=await createArtifactJob(root);if(!job.ready){ready=false;proof=null;throw error('Job containment verification failed')}
   attempted=true;
   const write=await job.execute({op:'artifact.write',name:'mission-result.md',text:task.result});
   written=write.ok===true;
   if(!written)throw error('Artifact write not verified');
   const read=await job.execute({op:'artifact.read',name:'mission-result.md'});
   const hash=createHash('sha256').update(task.result).digest('hex');
   if(!read.ok||read.result.text!==task.result||read.result.sha256!==hash||write.result.sha256!==hash)throw error('Artifact read-back mismatch');
   const result={status:'verified',at:ts(),path:'isolated-artifacts/'+job.jobId+'/artifacts/mission-result.md',sha256:hash,bytes:write.result.bytes,receipts:[write.receiptId,read.receiptId],proof:write.containment};
   if(isClosed())throw error('Engine stopped; review artifact receipt');
   task.artifactDelivery=result;log('Isolated mission artifact written and read back');save();return structuredClone(result);
  }catch{
   if(!isClosed()){task.artifactDelivery={status:attempted?'uncertain':'blocked',at:ts(),jobId:job?.jobId??null,error:written?'Read-back uncertain; review retained artifact.':attempted?'Write outcome not verified; inspect retained receipts.':'Artifact containment failed; tools locked.'};log('Isolated artifact needs attention','warning');save()}
   throw error('Isolated result not delivered; inspect mission artifact status');
  }finally{active.delete(id)}
 }
 return{snapshot,probe,deliver};
}
