// Fixed capability broker. Never send model/provider credentials or arbitrary commands here.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';

const worker=fileURLToPath(new URL('./artifact-worker.py',import.meta.url));
const maxOutput=400000;
const ops=new Set(['artifact.read','artifact.write','artifact.list']);
const namespaces=['user','mnt','pid','net','ipc','uts'];
const digest=x=>createHash('sha256').update(x).digest('hex');
const nameOK=n=>typeof n==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(n)&&!n.includes('..');

async function privateDir(dir){
  const s=await fs.lstat(dir);
  if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0||await fs.realpath(dir)!==dir)throw Error('private_directory_required');
}
async function syncDir(dir){const fd=await fs.open(dir,'r');try{await fd.sync()}finally{await fd.close()}}
async function durableReceipt(dir,rec){
  const target=path.join(dir,rec.id+'.json'), temp=target+'.tmp';
  const fd=await fs.open(temp,'wx',0o600);
  try{await fd.writeFile(JSON.stringify(rec,null,2)+'\n');await fd.sync()}finally{await fd.close()}
  await fs.rename(temp,target);await syncDir(dir);
}
function validate(req){
  if(!req||typeof req!=='object'||Array.isArray(req)||!ops.has(req.op))return false;
  const fields=Object.keys(req).sort().join(',');
  if(req.op==='artifact.list')return fields==='op';
  if(!nameOK(req.name))return false;
  if(req.op==='artifact.read')return fields==='name,op';
  return fields==='name,op,text'&&typeof req.text==='string'&&Buffer.byteLength(req.text)<=65536;
}
async function launch(artifacts,canary,req){
  if(process.platform!=='linux'||!process.getuid||process.getuid()===0)return {ok:false,error:'containment_unavailable'};
  const parent={};try{for(const n of namespaces)parent[n]=await fs.readlink('/proc/self/ns/'+n)}catch{return {ok:false,error:'containment_unavailable'}}
  // unshare creates a private, unconfigured network namespace (no host route); bwrap
  // creates mount, user, pid, ipc and uts namespaces without enabling loopback.
  const args=['--user','--map-root-user','--net','/usr/bin/bwrap','--unshare-user','--uid','1000','--gid','1000','--unshare-pid','--unshare-ipc','--unshare-uts',
    '--die-with-parent','--cap-drop','ALL','--clearenv','--setenv','PATH','/usr/bin','--setenv','LANG','C.UTF-8',
    '--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--ro-bind',worker,'/worker.py','--bind',artifacts,'/job','--chdir','/job',
    '/usr/bin/python3','-I','-S','/worker.py',JSON.stringify(parent),canary];
  return await new Promise(resolve=>{
    let child,n=0,output=[],finished=false,timeout;
    const finish=result=>{if(finished)return;finished=true;clearTimeout(timeout);resolve(result)};
    const fail=()=>finish({ok:false,error:'containment_unavailable'});
    try{child=spawn('/usr/bin/unshare',args,{env:{PATH:'/usr/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore'],detached:true})}catch{return fail()}
    const stop=()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}};
    timeout=setTimeout(()=>{stop();fail()},10000);
    child.on('error',fail);child.stdin.on('error',()=>{});child.stdout.on('data',buf=>{n+=buf.length;if(n>maxOutput){stop();fail()}else output.push(buf)});
    child.on('close',code=>{if(code!==0)return fail();try{const doc=JSON.parse(Buffer.concat(output).toString('utf8'));
      if(doc.ok===false&&doc.error==='containment_unverified')return fail();
      if(!doc.containment||doc.containment.uid===0||doc.containment.namespaces!=='separate'||doc.containment.capabilities!=='none'||doc.containment.hostCanary!=='absent'||doc.containment.network!=='loopback-down')return fail();
      finish(doc)}catch{fail()}});
    child.stdin.end(JSON.stringify(req));
  });
}
// stateRoot is owner-controlled and inaccessible to any agent; never take it from a model.
export async function createArtifactJob(stateRoot){
  if(typeof stateRoot!=='string'||!path.isAbsolute(stateRoot))throw Error('private_directory_required');
  await fs.mkdir(stateRoot,{mode:0o700,recursive:true});await privateDir(stateRoot);
  const dir=await fs.mkdtemp(path.join(stateRoot,'job-'));await privateDir(dir);
  const artifacts=path.join(dir,'artifacts'), receipts=path.join(dir,'receipts'), canary=path.join(dir,'outside-canary');
  await fs.mkdir(artifacts,{mode:0o700});await fs.mkdir(receipts,{mode:0o700});await fs.writeFile(canary,randomUUID(),{flag:'wx',mode:0o600});
  await syncDir(dir);await syncDir(stateRoot);
  let chain=Promise.resolve(),ready=false;
  const serialize=(req,internal=false)=>{
    const task=chain.then(async()=>{
      const id=randomUUID(),at=new Date().toISOString(), permitted=internal||validate(req);
      const initial={version:1,id,at,op:permitted?req.op:'denied',state:'pending',ok:null,error:null,
        requestDigest:permitted?digest(JSON.stringify(req)):null,resultDigest:null,containment:null};
      await durableReceipt(receipts,initial);
      let result={ok:false,error:'tool_not_allowlisted'},attempted=false;
      if(permitted){if(!internal&&!ready)result={ok:false,error:'containment_unavailable'};
        else {await privateDir(artifacts);attempted=true;result=await launch(artifacts,canary,req)}}
      const uncertain=attempted&&req.op==='artifact.write'&&['containment_unavailable','artifact_write_uncertain'].includes(result.error);
      if(uncertain)ready=false;
      const rec={...initial,state:uncertain?'uncertain':'complete',ok:result.ok===true,error:result.error??null,
        resultDigest:result.ok===true?digest(JSON.stringify(result.result)):null,containment:result.containment??null};
      await durableReceipt(receipts,rec);
      return {...result,receiptId:id};
    });
    chain=task.catch(()=>{});return task;
  };
  const probe=await serialize({op:'probe'},true);ready=probe.ok===true;
  return {jobId:path.basename(dir),get ready(){return ready},probe,execute:req=>serialize(req)};
}
