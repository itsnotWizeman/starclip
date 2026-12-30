// Private source-file capability. The only executable operation on supplied code is
// parsing JavaScript syntax; no supplied script is run or linked, no arbitrary
// shell, network, publication, deployment or filesystem path is exposed.
import {createHash} from 'node:crypto';
import {Script} from 'node:vm';
import {spawnSync} from 'node:child_process';
import {closeSync,constants,fsyncSync,fstatSync,lstatSync,mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
const DIR='code-delivery',META=['QA.json','manifest.json'],ZIP='source.zip';
export const CODE_WORKBENCH_FILE_NAMES=Object.freeze([...META,ZIP].map(n=>DIR+'/'+n)); // additional names appear in verified proof.artifactPaths
const MAX_SOURCE=262144,MAX_REPORT=65536,MAX_ARCHIVE=524288;
const err=message=>Object.assign(new Error(message),{statusCode:409});
const sha=b=>createHash('sha256').update(b).digest('hex'),pretty=o=>Buffer.from(JSON.stringify(o,null,2)+'\n','utf8');
const plain=o=>o&&typeof o==='object'&&!Array.isArray(o)&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null);
const exact=(o,k)=>plain(o)&&Object.keys(o).sort().join(',')===[...k].sort().join(',');
const idOK=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const hashOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const forbiddenControls=/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
function nameOK(name){
 return typeof name==='string'&&name.length<=96&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,90}\.(?:html|css|js|json|md|txt)$/.test(name)&&!name.includes('..')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)&&!['qa.json','manifest.json','receipt.json'].includes(name.toLowerCase());
}
function titleOK(t){return typeof t==='string'&&t.length<=160&&t.trim().length>0&&!forbiddenControls.test(t)&&!/[\r\n\t]/.test(t)&&Buffer.from(t).toString()===t}
function validateArgs(args){
 if(!exact(args,['title','files'])||!titleOK(args.title)||!Array.isArray(args.files)||args.files.length<1||args.files.length>8)throw err('Invalid source bundle title or file list (choose 1–8 files)');
 const files={},seen=new Set();let size=0;
 for(const file of args.files){
  if(!exact(file,['name','content'])||!nameOK(file.name))throw err('Invalid or reserved flat source file name');
  const folded=file.name.toLowerCase();if(seen.has(folded))throw err('Duplicate source file name');seen.add(folded);
  if(typeof file.content!=='string'||file.content.length>MAX_SOURCE||forbiddenControls.test(file.content))throw err('Invalid or oversized source file text');
  const bytes=Buffer.from(file.content,'utf8');if(bytes.toString('utf8')!==file.content)throw err('Invalid UTF-8 source file text');
  size+=bytes.length;if(size>MAX_SOURCE)throw err('Source file size exceeds 256 KiB');files[file.name]=bytes;
 }
 if(size===0)throw err('Source file content is empty');
 return {title:args.title,files};
}
function jsSyntax(code,name){
 // The VM constructor parses classic scripts without executing. ES module syntax
 // is checked by the same Node binary's documented --check parser mode with fixed
 // arguments and stdin (no shell, no user-provided process options, no execution).
 try{new Script(code,{filename:name,displayErrors:false});return {pass:true,mode:'classic-script parser'}}
 catch(e){if(!(e instanceof SyntaxError))return {pass:false,mode:'parser error'}}
 const check=spawnSync(process.execPath,['--input-type=module','--check'],{input:Buffer.from(code),encoding:'utf8',timeout:2000,maxBuffer:8192,shell:false,env:{LANG:'C.UTF-8',PATH:'/usr/bin:/bin'},cwd:'/tmp',windowsHide:true});
 return {pass:!check.error&&check.status===0,mode:'module parser (Node --check, not executed)'};
}
function qaFor(files){
 const checks=[],flags=[];
 const flag=(name,id,detail)=>flags.push({file:name,id,detail});
 for(const name of Object.keys(files).sort()){
  const body=files[name].toString('utf8'),ext=name.split('.').at(-1);
  if(ext==='js'){
   const parsed=jsSyntax(body,name);checks.push({file:name,id:'js-syntax',pass:parsed.pass,detail:parsed.mode});
  }else if(ext==='json'){
   let pass=true;try{JSON.parse(body)}catch{pass=false}
   checks.push({file:name,id:'json-syntax',pass,detail:'JSON.parse only; no loaded code or external references'});
  }
  if(ext==='html'){
   for(const [id,pass,detail] of [
    ['html-doctype',/<!doctype\s+html\s*>/i.test(body),'HTML doctype detected'],
    ['html-lang',/<html\b[^>]*\blang\s*=\s*["'][^"']+["']/i.test(body),'Document language attribute detected'],
    ['html-charset',/<meta\b[^>]*\bcharset\s*=\s*["']?utf-8\b/i.test(body),'UTF-8 metadata detected'],
    ['html-viewport',/<meta\b(?=[^>]*\bname\s*=\s*["']viewport["'])(?=[^>]*\bcontent\s*=)[^>]*>/i.test(body),'Viewport metadata detected'],
    ['html-title',/<title\b[^>]*>\s*[^<\s][^<]*<\/title\s*>/i.test(body),'Document title detected']
   ]){checks.push({file:name,id,pass,detail});if(!pass)flag(name,id+'-missing','Suggested metadata not detected; review')}
   if(/<script\b|\son[a-z]+\s*=|javascript\s*:/i.test(body))flag(name,'active-script','HTML contains scripts, event handlers or JavaScript URLs; never open/run automatically');
   if(/<(?:form|iframe|frame|object|embed|base|meta\b[^>]*http-equiv\s*=\s*["']?refresh)\b/i.test(body))flag(name,'active-html','Active form/embed/navigation markup may transmit data or change navigation');
   if(!/<meta\b[^>]*http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(body))flag(name,'csp-not-detected','No meta CSP detected; live security headers and browser policy remain unverified');
  }
  if(/(?:https?:\/\/|wss?:\/\/|(?:href|src|action)\s*=\s*["']?\/\/)/i.test(body))flag(name,'remote-reference','Possible remote URL or protocol-relative reference; no network requests were made');
  if(ext==='js'||ext==='html'){
   if(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\s*\(|\bimport\s*\(/i.test(body))flag(name,'network-api','Possible network/dynamic import API; manual review required');
   if(/\b(?:eval|Function)\s*\(|\b(?:document\.write|insertAdjacentHTML)\s*\(|\b(?:innerHTML|outerHTML)\s*=|\bset(?:Timeout|Interval)\s*\(\s*["']/i.test(body))flag(name,'dynamic-code','Possible dynamic execution or unsafe HTML sink; never executed');
   if(/\b(?:require\s*\(|child_process\b|node:|process\.(?:env|execPath|exit)|filesystem\b)/i.test(body))flag(name,'runtime-capability','Possible runtime or host-specific operation; not executed or granted');
  }
  if(ext==='json'&&name.toLowerCase()==='package.json')flag(name,'package-manifest','Package manifests may define dependency installation and scripts; never install or run automatically');
  if(ext==='css'&&/@import\b|url\s*\(|expression\s*\(|behavior\s*:/i.test(body))flag(name,'css-reference','CSS may load resources or contain nonstandard active declarations; manual review required');
 }
 const syntaxPassed=checks.filter(x=>x.id.endsWith('-syntax')).every(x=>x.pass),htmlMetadataPassed=checks.filter(x=>x.id.startsWith('html-')).every(x=>x.pass);
 return {passed:syntaxPassed&&htmlMetadataPassed,syntaxPassed,htmlMetadataPassed,checks,flags,reviewRequired:true,securityReviewed:false,browserVerified:false,liveTested:false,sourceExecuted:false,clientApprovalVerified:false,liveDeploymentVerified:false,
 scope:'JavaScript/JSON syntax parsing only; HTML metadata and suspicious-pattern heuristics, not a complete HTML/CSS parser or security audit. Source not executed, linked, fetched, rendered, tested live or published. Independent manual security and functional review required.'};
}
const crcTable=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcTable[i]=c>>>0}
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0}
function zipFiles(files){
 const names=Object.keys(files).filter(n=>n!==ZIP).sort(),locals=[],centrals=[];let off=0,size=0;
 for(const name of names){
  const file=Buffer.from(name),body=files[name],crc=crc32(body),local=Buffer.alloc(30),central=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);local.writeUInt16LE(33,12);local.writeUInt32LE(crc,14);local.writeUInt32LE(body.length,18);local.writeUInt32LE(body.length,22);local.writeUInt16LE(file.length,26);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(0x0314,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x800,8);central.writeUInt16LE(33,14);central.writeUInt32LE(crc,16);central.writeUInt32LE(body.length,20);central.writeUInt32LE(body.length,24);central.writeUInt16LE(file.length,28);central.writeUInt32LE((0o100600<<16)>>>0,38);central.writeUInt32LE(off,42);
  locals.push(local,file,body);centrals.push(central,file);off+=local.length+file.length+body.length;size+=central.length+file.length;
 }
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(names.length,8);end.writeUInt16LE(names.length,10);end.writeUInt32LE(size,12);end.writeUInt32LE(off,16);
 const zip=Buffer.concat([...locals,...centrals,end]);if(zip.length>MAX_ARCHIVE)throw err('Source ZIP exceeds bounded archive size');return zip;
}
function manifestFor(title,source,qa){
 const list=Object.keys(source).sort().map(name=>({name,bytes:source[name].length,sha256:sha(source[name])}));
 return {version:1,kind:'agent-private-source-bundle',title,publication:'private-review-only',sourceFiles:list,qaSha256:sha(pretty(qa)),sourceExecuted:false,networkRequests:0,browserVerified:false,securityReviewed:false,liveDeploymentVerified:false,bundle:ZIP};
}
function proofFor(files,manifest,qa){
 return {version:1,path:DIR+'/'+ZIP,publication:'private-review-only',fileCount:manifest.sourceFiles.length,checks:qa.checks.length,warnings:qa.flags.length,staticQaPassed:qa.passed,syntaxPassed:qa.syntaxPassed,htmlMetadataPassed:qa.htmlMetadataPassed,reviewRequired:true,securityReviewed:false,browserVerified:false,liveTested:false,sourceExecuted:false,clientApprovalVerified:false,liveDeploymentVerified:false,
 manifestSha256:sha(files['manifest.json']),bundleSha256:sha(files[ZIP]),bundleBytes:files[ZIP].length,
 artifactPaths:Object.keys(files).sort().map(n=>DIR+'/'+n),scope:'Private source bundle, exact bytes and static syntax/metadata indicators verified; not executed, rendered, security-tested, delivered or deployed.'};
}
const exactProof=(a,b)=>exact(a,Object.keys(b))&&Object.keys(b).every(k=>Array.isArray(b[k])?Array.isArray(a[k])&&JSON.stringify(a[k])===JSON.stringify(b[k]):a[k]===b[k]);
function sourceFiles(files){
 if(!plain(files)||Object.keys(files).length<4||Object.keys(files).length>11||META.some(n=>!Object.hasOwn(files,n))||!Object.hasOwn(files,ZIP))throw err('Source artifact set invalid');
 const out={},cases=new Set();let size=0;
 for(const [name,bytes] of Object.entries(files)){
  if(!Buffer.isBuffer(bytes))throw err('Invalid source artifact bytes');
  if(META.includes(name)){if(!bytes.length||bytes.length>MAX_REPORT)throw err('Invalid source artifact report');continue}
  if(name===ZIP){if(!bytes.length||bytes.length>MAX_ARCHIVE)throw err('Invalid source archive');continue}
  if(!nameOK(name)||cases.has(name.toLowerCase()))throw err('Invalid source artifact name');cases.add(name.toLowerCase());
  const body=bytes.toString('utf8');if(!Buffer.from(body).equals(bytes)||forbiddenControls.test(body))throw err('Invalid source artifact text');
  size+=bytes.length;if(size>MAX_SOURCE)throw err('Source artifact exceeds size limit');out[name]=bytes;
 }
 if(!size||Object.keys(out).length>8)throw err('Source artifact set invalid');return out;
}
function verifyPackage(files,expected,{recheckQa=false}={}){
 const source=sourceFiles(files);
 if(!expected||!hashOK(expected.manifestSha256)||!hashOK(expected.bundleSha256)||sha(files['manifest.json'])!==expected.manifestSha256||sha(files[ZIP])!==expected.bundleSha256||files[ZIP].length!==expected.bundleBytes)throw err('Source artifact hashes do not match verified receipt');
 let manifest,qa;try{manifest=JSON.parse(files['manifest.json'].toString('utf8'));qa=JSON.parse(files['QA.json'].toString('utf8'))}catch{throw err('Source artifact reports invalid')}
 if(!titleOK(manifest.title)||!qa||qa.syntaxPassed!==true||!Array.isArray(qa.checks)||!Array.isArray(qa.flags)||qa.reviewRequired!==true||qa.sourceExecuted!==false)throw err('Source artifact QA or manifest invalid');
 // Trust the recorded exact QA report only if bound to the original trusted
 // manifest and bundle. Avoid re-running parsers on each download; the exact
 // verified input bytes and report are matched, and archive determinism rechecked.
 if(!files['QA.json'].equals(pretty(qa))||!files['manifest.json'].equals(pretty(manifestFor(manifest.title,source,qa)))||!files[ZIP].equals(zipFiles(files)))throw err('Source artifact verification failed');
 if(recheckQa){const actual=qaFor(source);if(!actual.syntaxPassed||!pretty(actual).equals(files['QA.json']))throw err('Source artifact verification failed static syntax or QA readback');}
 const proof=proofFor(files,manifest,qa);
 if(!exactProof(expected,proof))throw err('Source artifact verification proof differs');return proof;
}
export function prepareCodeWorkbench(args){
 const {title,files}=validateArgs(args),qa=qaFor(files);
 if(!qa.syntaxPassed)throw err('Generated source failed JavaScript/JSON syntax checks: '+qa.checks.filter(c=>c.id.endsWith('-syntax')&&!c.pass).map(c=>c.file).join(', '));
 const manifest=manifestFor(title,files,qa),digest=sha(JSON.stringify([title,manifest.sourceFiles]));
 files['QA.json']=pretty(qa);files['manifest.json']=pretty(manifest);files[ZIP]=zipFiles(files);
 const expected=proofFor(files,manifest,qa);verifyPackage(files,expected);return {files,qa,manifest,digest,expected};
}
function privateDir(p){let st;try{st=lstatSync(p)}catch{throw err('Private source workspace unavailable')}
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(p)!==p)throw err('Private source workspace unavailable or linked')}
function workspace(dataDir,taskId){
 if(typeof dataDir!=='string'||!isAbsolute(dataDir)||resolve(dataDir)!==dataDir||!idOK(taskId))throw err('Invalid source workspace');
 privateDir(dataDir);const workspaces=join(dataDir,'workspaces');privateDir(workspaces);const root=join(workspaces,taskId);privateDir(root);return {root,output:join(root,DIR)};
}
function readFile(folder,name){
 const file=join(folder,name),max=name===ZIP?MAX_ARCHIVE:META.includes(name)?MAX_REPORT:MAX_SOURCE;let fd;
 try{fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const st=fstatSync(fd);
  if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size<0||st.size>max||realpathSync(file)!==file)throw err('Private source artifact path or permissions invalid');
  if(process.platform==='linux'&&realpathSync('/proc/self/fd/'+fd)!==file)throw err('Private source artifact path changed');
  const bytes=readFileSync(fd);if(bytes.length!==st.size)throw err('Private source artifact changed while reading');return bytes;
 }catch(e){if(e.statusCode===409)throw e;throw err('Private source artifact verification failed')}finally{if(fd!==undefined)closeSync(fd)}
}
function readWorkspace(folder){
 privateDir(folder);const names=readdirSync(folder);if(names.length<4||names.length>11||names.some(n=>!nameOK(n)&&!META.includes(n)&&n!==ZIP))throw err('Private source workspace artifact set invalid');
 return Object.fromEntries(names.map(n=>[n,readFile(folder,n)]));
}
function syncDir(p){const fd=openSync(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd)}finally{closeSync(fd)}}
function absent(p){try{lstatSync(p);return false}catch(e){if(e.code==='ENOENT')return true;throw e}}
export function writeCodeWorkbench({dataDir,taskId,prepared,confirmed}={}){
 if(confirmed!==true)throw err('Confirm private source artifact write');if(!prepared||!prepared.files)throw err('Source artifact preparation missing');
 verifyPackage(prepared.files,prepared.expected,{recheckQa:true});const {root,output}=workspace(dataDir,taskId);
 if(!absent(output))return verifyPackage(readWorkspace(output),prepared.expected);
 const staging=mkdtempSync(join(root,'.code-delivery-'));let moved=false;
 try{privateDir(staging);for(const name of Object.keys(prepared.files).sort()){const fd=openSync(join(staging,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{writeFileSync(fd,prepared.files[name]);fsyncSync(fd)}finally{closeSync(fd)}}
  verifyPackage(readWorkspace(staging),prepared.expected);syncDir(staging);privateDir(root);
  if(!absent(output))throw err('Private source artifact already exists; verify instead');renameSync(staging,output);moved=true;syncDir(root);
  return verifyPackage(readWorkspace(output),prepared.expected);
 }finally{if(!moved)rmSync(staging,{recursive:true,force:true})}
}
export function verifyCodeWorkbench({dataDir,taskId,expected}={}){
 const {output}=workspace(dataDir,taskId);return verifyPackage(readWorkspace(output),expected);
}
export function readVerifiedCodeArtifact({dataDir,taskId,expected,filename}={}){
 if(typeof filename!=='string'||!filename.startsWith(DIR+'/')||filename.slice(DIR.length+1).includes('/'))throw err('Source artifact path not approved');
 const {output}=workspace(dataDir,taskId),files=readWorkspace(output),proof=verifyPackage(files,expected),name=filename.slice(DIR.length+1);
 if(!proof.artifactPaths.includes(filename)||!Object.hasOwn(files,name))throw err('Source artifact path not approved');
 return {name,bytes:files[name],proof};
}
