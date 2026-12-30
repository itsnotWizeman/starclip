// Fixed, private website workbench. It never runs supplied code, invokes a model,
// fetches assets, enables forms, sends messages or publishes a site.
import {createHash} from 'node:crypto';
import {closeSync,constants,fsyncSync,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {buildWebsite,validateWebsite} from './web-starter.mjs';

const SOURCE_NAMES=Object.freeze(['README.md','index.html','preview.html','styles.css']);
const ZIP_NAMES=Object.freeze([...SOURCE_NAMES,'QA.json','manifest.json'].sort());
export const WEB_WORKBENCH_FILE_NAMES=Object.freeze([...ZIP_NAMES,'website.zip'].sort());
const MAX_FILE=1_048_576,MAX_ZIP=2_097_152;
const sha=x=>createHash('sha256').update(x).digest('hex');
const pretty=x=>Buffer.from(JSON.stringify(x,null,2)+'\n');
const safeError=(msg)=>Object.assign(new Error(msg),{statusCode:409});
const sameKeys=(record,keys)=>record&&typeof record==='object'&&!Array.isArray(record)&&Object.keys(record).sort().join(',')===[...keys].sort().join(',');
const hashOK=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const pathOK=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);

const tagAttrs=Object.freeze({
 html:['lang'],head:[],meta:['charset','name','content','http-equiv'],title:[],link:['rel','href'],style:[],body:[],
 a:['class','href'],aside:['class','aria-label'],p:['class'],strong:[],header:['class'],div:['class','aria-hidden'],
 span:['class','aria-hidden'],nav:['class','aria-label'],main:['id','class','tabindex'],section:['id','class','aria-labelledby'],
 h1:['id'],h2:[],h3:[],article:['class'],dl:[],dt:[],dd:[],footer:['class'],br:[]
});
const parseTags=html=>{
 const tags=[];
 for(const m of html.matchAll(/<([^<>]+)>/g)){
  const raw=m[1];if(raw==='!doctype html')continue;
  if(/^\/[a-z0-9]+$/.test(raw)){const name=raw.slice(1);if(!Object.hasOwn(tagAttrs,name))return null;tags.push({name,end:true,attrs:{}});continue;}
  const head=/^([a-z0-9]+)(.*)$/.exec(raw);if(!head||!Object.hasOwn(tagAttrs,head[1]))return null;
  const name=head[1],rest=head[2],attrs={};let matched=0;
  for(const a of rest.matchAll(/\s+([a-z0-9-]+)="([^"]*)"/g)){
   if(a.index!==matched||!tagAttrs[name].includes(a[1])||Object.hasOwn(attrs,a[1]))return null;
   attrs[a[1]]=a[2];matched+=a[0].length;
  }
  if(matched!==rest.length)return null;
  if(attrs.href!==undefined&&!/^#[a-z0-9-]+$/.test(attrs.href)&&!(name==='link'&&attrs.href==='styles.css'&&attrs.rel==='stylesheet'))return null;
  if(name==='meta'&&attrs['http-equiv']!==undefined&&attrs['http-equiv']!=='Content-Security-Policy')return null;
  if(name==='meta'&&attrs.name!==undefined&&!['viewport','robots','referrer','description'].includes(attrs.name))return null;
  tags.push({name,end:false,attrs});
 }
 return tags;
};
function markupChecks(html){
 const tags=parseTags(html);if(!tags)return {markup:false,targets:false,landmarks:false};
 const ids=tags.flatMap(t=>t.end||!t.attrs.id?[]:[t.attrs.id]),unique=new Set(ids);
 const references=tags.flatMap(t=>t.end?[]:[t.attrs.href?.startsWith('#')?t.attrs.href.slice(1):null,t.attrs['aria-labelledby']||null].filter(Boolean));
 const anchors=[...html.matchAll(/<a(?:\s+[^>]+)?>((?:(?!<\/a>)[\s\S])*)<\/a>/g)];
 const one=name=>tags.filter(x=>!x.end&&x.name===name).length===1;
 const stack=[];let balanced=true;for(const t of tags){
  if(t.end){if(stack.pop()!==t.name){balanced=false;break}}
  else if(!['meta','link','br'].includes(t.name))stack.push(t.name);
 }
 return {markup:balanced&&stack.length===0&&!/<\s*[!?](?!doctype html>)/i.test(html),
  targets:ids.length===unique.size&&references.every(id=>unique.has(id)),
  landmarks:['header','nav','main','footer','h1','title'].every(one)&&anchors.length===tags.filter(t=>!t.end&&t.name==='a').length&&anchors.every(a=>a[1].replace(/<[^>]*>/g,'').trim().length>0)};
}
function verifySourceBuffers(files){
 const source=Object.fromEntries(SOURCE_NAMES.map(n=>{
  const b=files[n];if(!Buffer.isBuffer(b)||!b.length||b.length>MAX_FILE)throw safeError('Website source artifact is missing or oversized');
  const s=b.toString('utf8');if(!Buffer.from(s).equals(b))throw safeError('Website source artifact is not valid UTF-8');
  return [n,s];
 }));
 const qa=validateWebsite(source);
 const mark=['index.html','preview.html'].map(n=>markupChecks(source[n]));
 const checks=[...qa.checks,
  {id:'bounded-markup',pass:mark.every(x=>x.markup),detail:'Known generated markup and attributes only; balanced permitted HTML elements, no active or remote links'},
  {id:'anchor-targets',pass:mark.every(x=>x.targets),detail:'All generated fragment links and ARIA heading references resolve to unique element IDs'},
  {id:'landmark-and-link-labels',pass:mark.every(x=>x.landmarks),detail:'Expected landmarks and title/H1 present once; each link has visible text'},
  {id:'delivery-scope',pass:true,detail:'No active form, external asset, hosting, browser test, client fact verification or transmission performed'}];
 return {passed:checks.every(x=>x.pass),checks,reviewRequired:[...qa.reviewRequired],
  scope:'Static generated-template source checks; file bytes are independently reopened on export. Browser/layout and manual accessibility reviews remain required.',
  browserVerified:false,liveFormVerified:false,clientFactsVerified:false,clientApprovalVerified:false,liveDeploymentVerified:false};
}
// Deterministic ZIP32 "store" archive. Fixed ASCII allowlisted filenames, no compression,
// no path components, no native utilities or package dependencies.
const CRC_TABLE=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;CRC_TABLE[n]=c>>>0}
function crc32(buf){let c=0xffffffff;for(const b of buf)c=CRC_TABLE[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0}
function makeZip(files){
 const locals=[],centrals=[];let offset=0,centralSize=0;
 for(const name of ZIP_NAMES){
  const filename=Buffer.from(name),body=files[name];
  if(!Buffer.isBuffer(body)||!body.length||body.length>MAX_FILE)throw safeError('Invalid ZIP artifact');
  const crc=crc32(body),local=Buffer.alloc(30),central=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);
  local.writeUInt16LE(33,12);local.writeUInt32LE(crc,14);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(filename.length,26);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(0x0314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x800,8);
  central.writeUInt16LE(33,14);central.writeUInt32LE(crc,16);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(filename.length,28);
  central.writeUInt32LE((0o100600<<16)>>>0,38);central.writeUInt32LE(offset,42);
  locals.push(local,filename,body);centrals.push(central,filename);offset+=local.length+filename.length+body.length;centralSize+=central.length+filename.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(ZIP_NAMES.length,8);end.writeUInt16LE(ZIP_NAMES.length,10);end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);
 const zip=Buffer.concat([...locals,...centrals,end]);if(zip.length>MAX_ZIP)throw safeError('Website bundle exceeds size limit');return zip;
}
function proofFor(files,qa){return {
 version:2,path:'website.zip',publication:'private-review-only',fileCount:ZIP_NAMES.length,checks:qa.checks.length,
 staticQaPassed:true,browserVerified:false,liveFormVerified:false,clientFactsVerified:false,clientApprovalVerified:false,liveDeploymentVerified:false,
 manifestSha256:sha(files['manifest.json']),bundleSha256:sha(files['website.zip']),bundleBytes:files['website.zip'].length,
 scope:'Private static HTML/CSS artifact. Actual bytes read back; no browser, form, client-fact or deployment verification.'
}}
function validatePackage(files,expected){
 if(!sameKeys(files,WEB_WORKBENCH_FILE_NAMES)||WEB_WORKBENCH_FILE_NAMES.some(n=>!Buffer.isBuffer(files[n])||!files[n].length||files[n].length>(n==='website.zip'?MAX_ZIP:MAX_FILE)))throw safeError('Website artifact set is invalid');
 if(!expected||!hashOK(expected.manifestSha256)||!hashOK(expected.bundleSha256)||!Number.isSafeInteger(expected.bundleBytes)||expected.bundleBytes!==files['website.zip'].length||sha(files['manifest.json'])!==expected.manifestSha256||sha(files['website.zip'])!==expected.bundleSha256)throw safeError('Website artifact hashes do not match verified manifest and bundle');
 let manifest;try{manifest=JSON.parse(files['manifest.json'].toString('utf8'))}catch{throw safeError('Website manifest is invalid')}
 if(manifest.version!==2||manifest.kind!=='web-will-work-workbench'||manifest.publication!=='private-review-only'||manifest.modelRequests!==0||manifest.networkRequests!==0||!sameKeys(manifest.sha256,[...SOURCE_NAMES,'QA.json']))throw safeError('Website manifest metadata is invalid');
 for(const name of [...SOURCE_NAMES,'QA.json'])if(!hashOK(manifest.sha256[name])||sha(files[name])!==manifest.sha256[name])throw safeError('Website artifact does not match manifest');
 const qa=verifySourceBuffers(files);
 if(!qa.passed||!files['QA.json'].equals(pretty(qa)))throw safeError('Website verification failed its static source checks');
 if(!files['website.zip'].equals(makeZip(files)))throw safeError('Website bundle verification failed');
 return proofFor(files,qa);
}
/** Prepares immutable-by-digest local files, preserving the old starter request digest.
 * Caller must have obtained explicit owner approval before invoking the write method.
 */
export function prepareWebsiteWorkbench(brief){
 const generated=buildWebsite(brief);
 const digest=sha(JSON.stringify(generated.manifest.sha256)); // backwards compatible engine idempotency
 const files=Object.fromEntries(SOURCE_NAMES.map(n=>[n,Buffer.from(generated.files[n])]));
 const qa=verifySourceBuffers(files);if(!qa.passed)throw safeError('Generated website failed static verification: '+qa.checks.filter(c=>!c.pass).map(c=>c.id).join(', '));
 files['QA.json']=pretty(qa);
 const manifest={...generated.manifest,version:2,kind:'web-will-work-workbench',sha256:{...generated.manifest.sha256,'QA.json':sha(files['QA.json'])},
  qaScope:'static-source-only',browserVerified:false,clientFactsVerified:false,liveDeploymentVerified:false,bundle:'website.zip'};
 files['manifest.json']=pretty(manifest);files['website.zip']=makeZip(files);
 const expected=proofFor(files,qa);validatePackage(files,expected);
 return {files,qa,manifest,digest,expected};
}
function privateDir(p){
 let st;try{st=lstatSync(p)}catch{throw safeError('Private website workspace is unavailable')}
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(p)!==p)throw safeError('Private website workspace is unavailable or linked');
}
function workspace(dataDir,taskId,{createRoot=false}={}){
 if(typeof dataDir!=='string'||!isAbsolute(dataDir)||resolve(dataDir)!==dataDir||!pathOK(taskId))throw safeError('Invalid website workspace');
 privateDir(dataDir);const root=join(dataDir,'workspaces');
 if(createRoot)try{mkdirSync(root,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 privateDir(root);return {root,folder:join(root,taskId)};
}
function readPrivate(folder,name){
 const file=join(folder,name);let fd;
 try{
  fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const st=fstatSync(fd),limit=name==='website.zip'?MAX_ZIP:MAX_FILE;
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size<1||st.size>limit||realpathSync(file)!==file)throw safeError('Website artifact path or permissions invalid');
  if(process.platform==='linux'&&realpathSync('/proc/self/fd/'+fd)!==file)throw safeError('Website artifact path changed');
  const bytes=readFileSync(fd);if(bytes.length!==st.size)throw safeError('Website artifact changed while reading');return bytes;
 }catch(e){if(e.statusCode===409)throw e;throw safeError('Website artifact verification failed')}
 finally{if(fd!==undefined)closeSync(fd)}
}
function readWorkspace(folder){privateDir(folder);const names=readdirSync(folder).sort();if(names.join(',')!==WEB_WORKBENCH_FILE_NAMES.join(','))throw safeError('Website workspace artifact set differs from approved package');return Object.fromEntries(names.map(n=>[n,readPrivate(folder,n)]))}
function syncDirectory(p){const fd=openSync(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd)}finally{closeSync(fd)}}
function absent(p){try{lstatSync(p);return false}catch(e){if(e.code==='ENOENT')return true;throw e}}
/** Synchronous because the existing engine state commit is synchronous. Uses staging,
 * no-overwrite checks in its private single-worker root, fsync, rename, and readback.
 * Returns a receipt to retain in task state; never a claim of publication or client approval. */
export function writeWebsiteWorkbench({dataDir,taskId,prepared}={}){
 if(!prepared||!prepared.files)throw safeError('Website artifact preparation missing');
 validatePackage(prepared.files,prepared.expected);
 const {root,folder}=workspace(dataDir,taskId,{createRoot:true});if(!absent(folder))throw safeError('Website workspace already exists');
 const staging=mkdtempSync(join(root,'.website-'));let moved=false;
 try{
  privateDir(staging);
  for(const name of WEB_WORKBENCH_FILE_NAMES){
   const fd=openSync(join(staging,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
   try{writeFileSync(fd,prepared.files[name]);fsyncSync(fd)}finally{closeSync(fd)}
  }
  validatePackage(readWorkspace(staging),prepared.expected);syncDirectory(staging);
  privateDir(root);if(!absent(folder))throw safeError('Website workspace already exists');
  renameSync(staging,folder);moved=true;syncDirectory(root);
  return validatePackage(readWorkspace(folder),prepared.expected);
 }finally{if(!moved)rmSync(staging,{recursive:true,force:true})}
}
/** Reverification binds disk contents to the expected owner-task receipt. */
export function verifyWebsiteWorkbench({dataDir,taskId,expected}={}){
 const {folder}=workspace(dataDir,taskId);
 return validatePackage(readWorkspace(folder),expected);
}
/** Serve only an exact verified bundle artifact. Rereads once into memory and
 * verifies the exact returned bytes to avoid a check/use gap across the HTTP layer. */
export function readVerifiedWebsiteArtifact({dataDir,taskId,expected,filename}={}){
 if(!WEB_WORKBENCH_FILE_NAMES.includes(filename))throw safeError('Website artifact name is not in the verified package');
 const {folder}=workspace(dataDir,taskId),files=readWorkspace(folder),proof=validatePackage(files,expected);
 return {name:filename,bytes:files[filename],proof};
}
