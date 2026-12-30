// Explicit owner export of an already completed, engine-recorded provider result.
// This is a fixed server operation, not an agent-controlled filesystem/command capability.
// No model invocation, shell, arbitrary path, publication, external contact, or client delivery.
import {createHash} from 'node:crypto';
import {constants,closeSync,fsyncSync,fstatSync,lstatSync,mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';

const DIRECTORY='text-delivery',CONTENT='deliverable.txt',RECEIPT='receipt.json',MAX_TEXT=65_536,MAX_RECEIPT=4_096;
export const TEXT_WORKBENCH_FILE_NAMES=Object.freeze([DIRECTORY+'/'+CONTENT,DIRECTORY+'/'+RECEIPT]);
const err=(message)=>Object.assign(Error(message),{statusCode:409});
const sha=b=>createHash('sha256').update(b).digest('hex');
const idOK=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const pretty=o=>Buffer.from(JSON.stringify(o,null,2)+'\n','utf8');
function approvedContent(task){
 if(!task||typeof task!=='object'||task.status!=='done'||!['openrouter-direct','starnet-text'].includes(task.executionKind)||(task.resultHarness!==undefined&&task.resultHarness!=='openrouter')||task.workerActive||task.unknownCharge||task.billingUncertain||task.reserveMicros||task.reservedMicros||!Number.isSafeInteger(task.costMicros)||task.costMicros<0||task.error||task.resultDisposition==='blocked')throw err('Only a completed, settled provider text result is eligible for private export');
 if(typeof task.result!=='string'||!task.result.trim()||/^\s*(?:[#>*_\-]\s*)*(?:blocked|incomplete|needs[ -]review)\b/i.test(task.result)||/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f]/u.test(task.result))throw err('Result is blocked, empty, incomplete or contains invalid text; review required');
 const bytes=Buffer.from(task.result,'utf8');
 if(bytes.length<1||bytes.length>MAX_TEXT||bytes.toString('utf8')!==task.result)throw err('Result exceeds bounded valid UTF-8 text export size');
 return bytes;
}
function proofFor(task,bytes){
 return {version:1,taskId:task.id,executionKind:task.executionKind,source:'completed-provider-result',path:TEXT_WORKBENCH_FILE_NAMES[0],receiptPath:TEXT_WORKBENCH_FILE_NAMES[1],contentType:'text/plain; charset=utf-8',publication:'private-review-only',sha256:sha(bytes),bytes:bytes.length,
  clientApprovalVerified:false,deliveryVerified:false,scope:'Exact engine-recorded completed text exported privately and read back; no client approval, sending or publication verified.'};
}
function privateDir(p){
 let st;try{st=lstatSync(p)}catch{throw err('Private text workspace is unavailable')}
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(p)!==p)throw err('Private text workspace is unavailable or linked');
}
function workspace(dataDir,task){
 if(typeof dataDir!=='string'||!isAbsolute(dataDir)||resolve(dataDir)!==dataDir||!idOK(task?.id))throw err('Invalid text workspace');
 privateDir(dataDir);const root=join(dataDir,'workspaces');privateDir(root);const folder=join(root,task.id);privateDir(folder);
 return {folder,output:join(folder,DIRECTORY)};
}
function readPrivate(folder,name,max){
 const file=join(folder,name);let fd;
 try{
  fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const st=fstatSync(fd);
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size<1||st.size>max||realpathSync(file)!==file)throw err('Private text artifact path or permissions invalid');
  if(process.platform==='linux'&&realpathSync('/proc/self/fd/'+fd)!==file)throw err('Private text artifact path changed');
  const bytes=readFileSync(fd);if(bytes.length!==st.size)throw err('Private text artifact changed while reading');return bytes;
 }catch(e){if(e.statusCode===409)throw e;throw err('Private text artifact verification failed')}
 finally{if(fd!==undefined)closeSync(fd)}
}
function expectedMatches(expected,proof){
 if(!expected||typeof expected!=='object'||Array.isArray(expected)||Object.keys(expected).sort().join(',')!==Object.keys(proof).sort().join(',')||Object.keys(proof).some(k=>expected[k]!==proof[k]))throw err('Private text export verification proof does not match completed result');
}
function verified(folder,task,expected){
 const text=approvedContent(task),proof=proofFor(task,text);expectedMatches(expected,proof);
 privateDir(folder);if(readdirSync(folder).sort().join(',')!==[CONTENT,RECEIPT].sort().join(','))throw err('Private text workspace artifact set differs from export');
 const content=readPrivate(folder,CONTENT,MAX_TEXT),receipt=readPrivate(folder,RECEIPT,MAX_RECEIPT);
 if(!content.equals(text)||!receipt.equals(pretty(proof)))throw err('Private text export verification failed: file or receipt differs from completed result');
 return {proof,content,receipt};
}
function durableFile(folder,name,bytes){
 const fd=openSync(join(folder,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,bytes);fsyncSync(fd)}finally{closeSync(fd)}
}
function syncDirectory(p){const fd=openSync(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd)}finally{closeSync(fd)}}
function absent(p){try{lstatSync(p);return false}catch(e){if(e.code==='ENOENT')return true;throw e}}
/** Explicit owner approval required. Existing output is idempotent only when the
 * exact completed result and deterministic receipt match; never overwrite. The
 * provider's original workspace/receipts are not rewritten. */
export function writeTextWorkbench({dataDir,task,confirmed}={}){
 if(confirmed!==true)throw err('Confirm private completed-text export');
 const text=approvedContent(task),proof=proofFor(task,text),{folder,output}=workspace(dataDir,task);
 if(task.textDelivery)expectedMatches(task.textDelivery,proof);
 if(!absent(output))return verified(output,task,proof).proof;
 // An engine receipt cannot silently recreate missing prior files.
 if(task.textDelivery)throw err('Previously exported private text is missing; verification required');
 const staging=mkdtempSync(join(folder,'.text-delivery-'));let moved=false;
 try{
  privateDir(staging);durableFile(staging,CONTENT,text);durableFile(staging,RECEIPT,pretty(proof));
  verified(staging,task,proof);syncDirectory(staging);privateDir(folder);
  if(!absent(output))throw err('Private text export already exists; verify instead');
  renameSync(staging,output);moved=true;syncDirectory(folder);
  return verified(output,task,proof).proof;
 }finally{if(!moved)rmSync(staging,{recursive:true,force:true})}
}
export function verifyTextWorkbench({dataDir,task,expected}={}){
 const {output}=workspace(dataDir,task);return verified(output,task,expected).proof;
}
/** Read exact checked bytes and return them for authenticated attachment download;
 * no unverified check-then-stream path or rendered Markdown/HTML. */
export function readVerifiedTextArtifact({dataDir,task,expected,filename}={}){
 if(!TEXT_WORKBENCH_FILE_NAMES.includes(filename))throw err('Text artifact is not an approved export path');
 const {output}=workspace(dataDir,task),{proof,content,receipt}=verified(output,task,expected);
 return {name:filename===proof.path?CONTENT:RECEIPT,bytes:filename===proof.path?content:receipt,proof};
}
