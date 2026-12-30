import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
const MAX_FILE=32*1024*1024, MAX_TOTAL=512*1024*1024, MAX_FILES=10000;
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=m=>{throw Error(m)};
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{15,}|\bgh[pousr]_[A-Za-z0-9]{15,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|(?:api[_ -]?key|password|secret|access[_ -]?token|authorization)\s*[:=]\s*["']?[A-Za-z0-9_+\/=-]{8,}|\bBearer\s+[A-Za-z0-9._-]{12,}|\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/i;
const safeComponent=s=>/^[A-Za-z0-9][A-Za-z0-9._ -]{0,140}$/.test(s)&&!/(^|[._ -])(?:credential[s]?|secrets?|config|env|auth|tokens?|password|api[._ -]?key|codex|node_modules)(?:$|[._ -])/i.test(s)&&!/^id_(?:rsa|ed25519|ecdsa|dsa)/i.test(s)&&!/[.](?:pem|key|p12|pfx|kdbx)$/i.test(s);
const isText=b=>{try{const t=new TextDecoder('utf-8',{fatal:true}).decode(b);return !t.includes('\0')&&!secret.test(t)}catch{return false}};
const allowedRelative=rel=>['engine.sqlite','sales-pipeline.sqlite'].includes(rel)||(['imported-resources','workspaces'].includes(rel.split('/')[0])&&rel.split('/').length>1&&rel.split('/').every(safeComponent));
async function dir(value){
 const r=path.resolve(value);
 if(await fs.realpath(r)!==r||!(await fs.lstat(r)).isDirectory())fail('Expected real directory without symlink components.');
 return r;
}
const distinct=(a,b)=>{if(a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep))fail('Input and destination must be separate directories.')};
async function readSafe(p,max=MAX_FILE){
 const st=await fs.lstat(p);
 if(!st.isFile()||st.nlink!==1||st.size>max)fail('Non-regular, hardlinked or oversized file.');
 const fd=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=await fd.stat();
  if(s.ino!==st.ino||s.dev!==st.dev||s.size!==st.size)fail('File changed during backup.');
  const b=Buffer.alloc(s.size+1),{bytesRead}=await fd.read(b,0,b.length,0);
  if(bytesRead!==s.size||(await fd.stat()).mtimeMs!==s.mtimeMs)fail('File changed during backup.');
  return b.subarray(0,bytesRead);
 }finally{await fd.close()}
}
async function writeExclusive(p,b){
 await fs.mkdir(path.dirname(p),{recursive:true,mode:0o700});
 await fs.writeFile(p,b,{mode:0o600,flag:'wx'});
}
async function checkDb(p,kind='engine'){
 const st=await fs.lstat(p);
 if(!st.isFile()||st.nlink!==1||st.size>MAX_FILE||await fs.realpath(p)!==p)fail('Unsafe database path or size.');
 const db=new DatabaseSync(p,{readOnly:true});
 try{
  const r=db.prepare('PRAGMA integrity_check').all();
  if(r.length!==1||Object.values(r[0])[0]!=='ok')fail('SQLite integrity check failed.');
  if(kind==='sales'){
   const version=Object.values(db.prepare('PRAGMA user_version').get())[0];
   const schema=db.prepare('PRAGMA table_info(sales_leads)').all().map(x=>[x.name,x.type]);
   if(version!==1||JSON.stringify(schema)!==JSON.stringify([['id','TEXT'],['company_number','TEXT'],['contact_key','TEXT'],['version','INTEGER'],['record','TEXT']]))fail('Unrecognized sales pipeline database.');
   const rows=db.prepare('SELECT record FROM sales_leads LIMIT 10001').all();
   if(rows.length>10000)fail('Sales pipeline exceeds backup record limit.');
   for(const row of rows){if(typeof row.record!=='string'||secret.test(row.record))fail('Possible credential in sales database; review privately before backup.');const record=JSON.parse(row.record);if(!record||typeof record!=='object'||Array.isArray(record))fail('Unrecognized sales record.')}
   return;
  }
  const row=db.prepare('SELECT value FROM engine_state WHERE id=1').get();
  if(!row)fail('No StarClip engine state.');
  const s=JSON.parse(row.value);
  if(!Array.isArray(s.agents)||!Array.isArray(s.tasks))fail('Unrecognized StarClip state.');
  if(secret.test(row.value))fail('Possible credential in task/state database; review privately before backup.');
  return s;
 }finally{db.close()}
}
const MAX_SITE_ZIP=2*1024*1024,MAX_SITE_FILE=1024*1024;
const siteSourceNames=['QA.json','README.md','index.html','manifest.json','preview.html','styles.css'];
const isHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const taskIdOk=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
// Accept only the fixed stored ZIP of the six known, verified text source files.
// No decompression, execution, path extraction or arbitrary binary backup.
function checkStoredZip(zip,sources,names=siteSourceNames){
 const end=zip.length-22,ok=(x)=>{if(!x)fail('Artifact ZIP structure/content mismatch.')};
 ok(end>=0&&zip.readUInt32LE(end)===0x06054b50);
 ok(zip.readUInt16LE(end+4)===0&&zip.readUInt16LE(end+6)===0&&zip.readUInt16LE(end+8)===names.length&&zip.readUInt16LE(end+10)===names.length&&zip.readUInt16LE(end+20)===0);
 const cp=zip.readUInt32LE(end+16),cs=zip.readUInt32LE(end+12);
 ok(cp+cs===end&&cp<=end);
 let local=0,central=cp;
 for(const n of names){
  const b=sources[n],name=Buffer.from(n);ok(Buffer.isBuffer(b)&&local+30+name.length+b.length<=cp&&central+46+name.length<=end);
  ok(zip.readUInt32LE(local)===0x04034b50&&zip.readUInt16LE(local+6)===0x800&&zip.readUInt16LE(local+8)===0&&zip.readUInt32LE(local+18)===b.length&&zip.readUInt32LE(local+22)===b.length&&zip.readUInt16LE(local+26)===name.length&&zip.readUInt16LE(local+28)===0);
  ok(zip.subarray(local+30,local+30+name.length).equals(name)&&zip.subarray(local+30+name.length,local+30+name.length+b.length).equals(b));
  ok(zip.readUInt32LE(central)===0x02014b50&&zip.readUInt16LE(central+8)===0x800&&zip.readUInt16LE(central+10)===0&&zip.readUInt32LE(central+16)===zip.readUInt32LE(local+14)&&zip.readUInt32LE(central+20)===b.length&&zip.readUInt32LE(central+24)===b.length&&zip.readUInt16LE(central+28)===name.length&&zip.readUInt16LE(central+30)===0&&zip.readUInt16LE(central+32)===0&&zip.readUInt16LE(central+34)===0&&zip.readUInt32LE(central+38)===((0o100600<<16)>>>0)&&zip.readUInt32LE(central+42)===local);
  ok(zip.subarray(central+46,central+46+name.length).equals(name));
  local+=30+name.length+b.length;central+=46+name.length;
 }
 ok(local===cp&&central===end);
}
async function verifiedArtifactFiles(data,state){
 const out=new Map();
 for(const task of state.tasks){
  const textProof=task?.textDelivery;
  if(textProof&&task.status==='done'){
   if(!taskIdOk(task.id)||textProof.version!==1||textProof.taskId!==task.id||textProof.path!=='text-delivery/deliverable.txt'||textProof.receiptPath!=='text-delivery/receipt.json'||textProof.source!=='completed-provider-result'||textProof.publication!=='private-review-only'||!isHash(textProof.sha256)||!Number.isSafeInteger(textProof.bytes)||textProof.bytes<1||textProof.bytes>65536||typeof task.result!=='string')fail('Invalid text artifact receipt.');
   const folder='workspaces/'+task.id+'/text-delivery',full=path.join(data,folder);
   if(await fs.realpath(full)!==full)fail('Unsafe text delivery workspace.');
   const resultPath=path.join(full,'deliverable.txt'),receiptPath=path.join(full,'receipt.json');
   if(await fs.realpath(resultPath)!==resultPath||await fs.realpath(receiptPath)!==receiptPath)fail('Unsafe text artifact file.');
   const bytes=await readSafe(resultPath,65536),receipt=await readSafe(receiptPath,4096);
   if(!isText(bytes)||!isText(receipt)||bytes.length!==textProof.bytes||sha(bytes)!==textProof.sha256||!bytes.equals(Buffer.from(task.result,'utf8'))||!receipt.equals(Buffer.from(JSON.stringify(textProof,null,2)+'\n')))fail('Text artifact receipt mismatch.');
   out.set(folder+'/deliverable.txt',sha(bytes));out.set(folder+'/receipt.json',sha(receipt));
  }
  const codeProof=task?.codeBundle;
  if(codeProof&&task.status==='done'){
   const names=codeProof.artifactPaths;
   if(!taskIdOk(task.id)||codeProof.version!==1||codeProof.path!=='code-delivery/source.zip'||codeProof.publication!=='private-review-only'||codeProof.syntaxPassed!==true||codeProof.sourceExecuted!==false||codeProof.reviewRequired!==true||!isHash(codeProof.manifestSha256)||!isHash(codeProof.bundleSha256)||!Number.isSafeInteger(codeProof.bundleBytes)||codeProof.bundleBytes<1||codeProof.bundleBytes>524288||!Array.isArray(names)||names.length<4||names.length>11||new Set(names.map(x=>String(x).toLowerCase())).size!==names.length||!['code-delivery/source.zip','code-delivery/manifest.json','code-delivery/QA.json'].every(x=>names.includes(x)))fail('Invalid source artifact receipt.');
   const base='workspaces/'+task.id+'/code-delivery',folder=path.join(data,base);
   if(await fs.realpath(folder)!==folder)fail('Unsafe source workspace.');
   const files={};let sourceBytes=0;
   for(const rel of names){
    if(typeof rel!=='string'||!/^code-delivery\/[A-Za-z0-9][A-Za-z0-9._-]{0,90}\.(?:html|css|js|json|md|txt|zip)$/.test(rel)||rel.includes('..'))fail('Invalid source artifact path.');
    const n=rel.slice('code-delivery/'.length),p=path.join(folder,n);
    if(await fs.realpath(p)!==p)fail('Unsafe source artifact file.');
    if(!['source.zip','manifest.json','QA.json'].includes(n)&&(!safeComponent(n)||/\.zip$/i.test(n)||['qa.json','manifest.json','receipt.json'].includes(n.toLowerCase())))fail('Unsafe source artifact filename.');
    const b=await readSafe(p,n==='source.zip'?524288:['manifest.json','QA.json'].includes(n)?65536:262144);
    if(n!=='source.zip'&&!isText(b))fail('Unsafe source artifact text or possible secret.');
    if(!['source.zip','manifest.json','QA.json'].includes(n))sourceBytes+=b.length;
    files[n]=b;
   }
   if(!sourceBytes||sourceBytes>262144||Object.keys(files).length-3!==codeProof.fileCount)fail('Invalid source artifact size/count.');
   if(sha(files['source.zip'])!==codeProof.bundleSha256||files['source.zip'].length!==codeProof.bundleBytes||sha(files['manifest.json'])!==codeProof.manifestSha256)fail('Source artifact receipt mismatch.');
   const manifest=JSON.parse(files['manifest.json'].toString('utf8')),qa=JSON.parse(files['QA.json'].toString('utf8'));
   const sourceFiles=Object.keys(files).filter(n=>!['source.zip','manifest.json','QA.json'].includes(n)).sort(),expected=sourceFiles.map(n=>({name:n,bytes:files[n].length,sha256:sha(files[n])}));
   if(manifest.version!==1||manifest.kind!=='agent-private-source-bundle'||manifest.publication!=='private-review-only'||manifest.sourceExecuted!==false||manifest.networkRequests!==0||manifest.bundle!=='source.zip'||manifest.qaSha256!==sha(files['QA.json'])||JSON.stringify(expected)!==JSON.stringify(manifest.sourceFiles)||qa.syntaxPassed!==true||qa.sourceExecuted!==false||qa.reviewRequired!==true)fail('Source manifest or QA mismatch.');
   checkStoredZip(files['source.zip'],files,Object.keys(files).filter(n=>n!=='source.zip').sort());
   for(const [n,b] of Object.entries(files))out.set(base+'/'+n,sha(b));
  }
  const proof=task?.websiteBundle;
  if(!proof||task.status!=='done')continue;
  if(!taskIdOk(task.id)||proof.version!==2||proof.path!=='website.zip'||proof.publication!=='private-review-only'||proof.staticQaPassed!==true||proof.fileCount!==siteSourceNames.length||!isHash(proof.manifestSha256)||!isHash(proof.bundleSha256)||!Number.isSafeInteger(proof.bundleBytes)||proof.bundleBytes<1||proof.bundleBytes>MAX_SITE_ZIP)fail('Invalid website artifact receipt.');
  const base='workspaces/'+task.id,folder=path.join(data,base);
  if(await fs.realpath(folder)!==folder)fail('Unsafe website workspace.');
  const buffers={};
  for(const n of [...siteSourceNames,'website.zip']){
   const p=path.join(folder,n);
   if(await fs.realpath(p)!==p)fail('Unsafe website file.');
   const b=await readSafe(p,n==='website.zip'?MAX_SITE_ZIP:MAX_SITE_FILE);
   if(n!=='website.zip'&&!isText(b))fail('Unsafe website source; backup stopped.');
   buffers[n]=b;
  }
  const manifest=buffers['manifest.json'],zip=buffers['website.zip'];
  if(sha(manifest)!==proof.manifestSha256||sha(zip)!==proof.bundleSha256||zip.length!==proof.bundleBytes)fail('Website receipt mismatch.');
  const m=JSON.parse(manifest.toString('utf8')),names=siteSourceNames.filter(n=>n!=='manifest.json');
  if(m.version!==2||m.kind!=='web-will-work-workbench'||m.publication!=='private-review-only'||m.modelRequests!==0||m.networkRequests!==0||!m.sha256||Object.keys(m.sha256).sort().join(',')!==names.sort().join(','))fail('Invalid website manifest.');
  for(const n of names)if(!isHash(m.sha256[n])||sha(buffers[n])!==m.sha256[n])fail('Website source checksum mismatch.');
  checkStoredZip(zip,buffers);
  for(const [n,b] of Object.entries(buffers))out.set(base+'/'+n,sha(b));
 }
 return out;
}
async function lock(data){
 const p=path.join(data,'.engine.lock');let fd;
 try{fd=await fs.open(p,'wx',0o600)}
 catch(e){if(e.code==='EEXIST')fail('Engine lock exists. Stop StarClip and investigate lock; no files removed.');throw e}
 try{await fd.writeFile(String(process.pid));await fd.close()}catch(e){await fd.close().catch(()=>{});await fs.unlink(p).catch(()=>{});throw e}
 const st=await fs.lstat(p);
 return async()=>{const now=await fs.lstat(p);if(now.ino===st.ino&&now.dev===st.dev)await fs.unlink(p)};
}
export async function createBackup(dataDir,destination){
 process.umask(0o077);
 const data=await dir(dataDir),dest=await dir(destination);distinct(data,dest);
 const unlock=await lock(data);let backup;
 try{
  for(const n of ['engine.sqlite-wal','engine.sqlite-shm','engine.sqlite-journal','sales-pipeline.sqlite-wal','sales-pipeline.sqlite-shm','sales-pipeline.sqlite-journal']){
   try{await fs.lstat(path.join(data,n));fail('SQLite sidecar present; clean shutdown required.')}catch(e){if(e.code!=='ENOENT')throw e}
  }
  const db=path.join(data,'engine.sqlite'),state=await checkDb(db),website=await verifiedArtifactFiles(data,state);
  let sales=false;try{await fs.lstat(path.join(data,'sales-pipeline.sqlite'));sales=true}catch(e){if(e.code!=='ENOENT')throw e}
  if(sales)await checkDb(path.join(data,'sales-pipeline.sqlite'),'sales');
  backup=path.join(dest,'starclip-v1-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(4).toString('hex'));
  await fs.mkdir(backup,{mode:0o700});
  let total=0,count=0;
  const files=[],skipped={};
  const skip=reason=>skipped[reason]=(skipped[reason]||0)+1;
  const add=async(rel)=>{
   const p=path.join(data,rel);
   const st=await fs.lstat(p);
   if(!st.isFile()||st.nlink!==1){skip('nonregular, symlink or hardlink');return}
   if(st.size>MAX_FILE){skip('file too large');return}
   if(total+st.size>MAX_TOTAL)fail('Backup exceeds size limit.');
   let b=await readSafe(p);
   if(/\.zip$/i.test(rel)&&!website.has(rel)){skip('unverified ZIP');return}
   if(website.has(rel)&&website.get(rel)!==sha(b))fail('Verified artifact changed during backup.');
   if(!['engine.sqlite','sales-pipeline.sqlite'].includes(rel)&&!isText(b)&&!(rel.endsWith('.zip')&&website.has(rel))){skip('binary or possible secret');return}
   await writeExclusive(path.join(backup,'data',rel),b);
   total+=b.length;files.push({path:rel,bytes:b.length,sha256:sha(b)});
  };
  const walk=async(rel,depth=0)=>{
   if(depth>30)fail('Backup directory too deep.');
   const p=path.join(data,rel);
   let st;try{st=await fs.lstat(p)}catch(e){if(e.code==='ENOENT')return;throw e}
   if(!st.isDirectory()||await fs.realpath(p)!==p){skip('nonregular or symlink directory');return}
   for(const name of (await fs.readdir(p)).sort()){
    if(++count>MAX_FILES)fail('Backup entry limit exceeded.');
    if(!safeComponent(name)){skip('hidden, credential or unsupported path');continue}
    const r=rel+'/'+name,s=await fs.lstat(path.join(data,r));
    if(s.isDirectory())await walk(r,depth+1);else await add(r);
   }
  };
  // Database is mandatory. No configuration, Codex home or arbitrary data root files are copied.
  await add('engine.sqlite');
  if(!files.some(f=>f.path==='engine.sqlite'))fail('Database was not copied.');
  if(sales){await add('sales-pipeline.sqlite');if(!files.some(f=>f.path==='sales-pipeline.sqlite'))fail('Sales database was not copied.');}
  await walk('imported-resources');await walk('workspaces');
  await checkDb(path.join(backup,'data','engine.sqlite'));
  if(sales)await checkDb(path.join(backup,'data','sales-pipeline.sqlite'),'sales');
  for(const rel of website.keys())if(!files.some(f=>f.path===rel))fail('Verified artifact was not fully copied.');
  const manifest={format:sales||website.size?'starclip-backup-v2':'starclip-backup-v1',createdAt:new Date().toISOString(),files,skipped,totalBytes:total};
  const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  await writeExclusive(path.join(backup,'manifest.json'),bytes);
  await writeExclusive(path.join(backup,'manifest.sha256'),Buffer.from(sha(bytes)+'\n'));
  await verifyBackup(backup);
  return {backup,files:files.length,totalBytes:total,skipped};
 }finally{await unlock()}
}
export async function verifyBackup(backupDir){
 const backup=await dir(backupDir);
 const bytes=await readSafe(path.join(backup,'manifest.json'),4*1024*1024);
 const digest=(await readSafe(path.join(backup,'manifest.sha256'),100)).toString('utf8').trim();
 if(!/^[0-9a-f]{64}$/.test(digest)||digest!==sha(bytes))fail('Manifest checksum mismatch.');
 const m=JSON.parse(bytes.toString('utf8'));
 if(!['starclip-backup-v1','starclip-backup-v2'].includes(m.format)||!Array.isArray(m.files)||m.files.length>MAX_FILES)fail('Unsupported manifest.');
 const data=await dir(path.join(backup,'data')), expected=new Set();
 const state=await checkDb(path.join(data,'engine.sqlite')),website=await verifiedArtifactFiles(data,state);
 let total=0;
 for(const f of m.files){
  if(typeof f.path!=='string'||!allowedRelative(f.path)||expected.has(f.path))fail('Invalid or duplicate backup path.');
  if(!Number.isSafeInteger(f.bytes)||f.bytes<0||f.bytes>MAX_FILE||!(/^[0-9a-f]{64}$/.test(f.sha256)))fail('Invalid backup metadata.');
  const p=path.join(data,f.path);
  if(await fs.realpath(p)!==p)fail('Symlink in backup.');
  const b=await readSafe(p);
  if(b.length!==f.bytes||sha(b)!==f.sha256)fail('Backup checksum mismatch.');
  if(/\.zip$/i.test(f.path)&&!website.has(f.path))fail('Unverified ZIP in backup.');
  if(!['engine.sqlite','sales-pipeline.sqlite'].includes(f.path)&&!isText(b)&&!(f.path.endsWith('.zip')&&website.has(f.path)&&website.get(f.path)===sha(b)))fail('Backup contains unsafe text or binary.');
  expected.add(f.path);total+=b.length;if(total>MAX_TOTAL)fail('Backup exceeds size limit.');
 }
 if(!expected.has('engine.sqlite')||total!==m.totalBytes)fail('Missing database or size mismatch.');
 if(m.format==='starclip-backup-v1'&&(expected.has('sales-pipeline.sqlite')||website.size))fail('Extended data requires backup v2.');
 if(expected.has('sales-pipeline.sqlite'))await checkDb(path.join(data,'sales-pipeline.sqlite'),'sales');
 for(const rel of website.keys())if(!expected.has(rel))fail('Incomplete verified artifact backup.');
 let count=0;
 async function walk(rel=''){
  const p=path.join(data,rel);
  for(const n of await fs.readdir(p)){
   if(++count>MAX_FILES)fail('Backup entry limit exceeded.');
   const r=rel?rel+'/'+n:n,st=await fs.lstat(path.join(data,r));
   if(st.isDirectory()){if(!safeComponent(n))fail('Invalid directory.');await walk(r)}
   else if(!st.isFile()||!expected.has(r))fail('Unexpected backup contents.');
  }
 }await walk();
 await checkDb(path.join(data,'engine.sqlite'));
 return {backup,manifest:m,digest};
}
export async function stageRestore(backupDir,stageRoot){
 const result=await verifyBackup(backupDir),dest=await dir(stageRoot);distinct(result.backup,dest);
 if(dest==='/var/lib/starclip'||dest.startsWith('/var/lib/starclip/')||dest==='/var/lib'||dest==='/')fail('Restore staging must be outside the live data area.');
 try{await fs.lstat(path.join(dest,'engine.sqlite'));fail('Staging root is an existing engine data directory.')}catch(e){if(e.code!=='ENOENT')throw e}
 const stage=path.join(dest,'starclip-restore-'+randomBytes(8).toString('hex'));await fs.mkdir(stage,{mode:0o700});
 for(const f of result.manifest.files){
  const b=await readSafe(path.join(result.backup,'data',f.path));
  if(sha(b)!==f.sha256||b.length!==f.bytes)fail('Backup changed during restore.');
  await writeExclusive(path.join(stage,f.path),b);
 }
 await checkDb(path.join(stage,'engine.sqlite'));
 if(result.manifest.files.some(f=>f.path==='sales-pipeline.sqlite'))await checkDb(path.join(stage,'sales-pipeline.sqlite'),'sales');
 return {stage,files:result.manifest.files.length,digest:result.digest,notice:'Staging only. No live file changed.'};
}
export async function checkInstallLayout(baseDir,dataDir,confDir){
 const base=path.resolve(baseDir),data=path.resolve(dataDir),conf=path.resolve(confDir);
 const maybe=async p=>{try{return await fs.lstat(p)}catch(e){if(e.code==='ENOENT')return null;throw e}};
 for(const p of [base,path.join(base,'releases'),data,path.join(data,'workspaces'),path.join(data,'codex'),path.join(data,'imported-resources'),conf]){
  const st=await maybe(p);if(st&&(!st.isDirectory()||await fs.realpath(p)!==p))fail('Unexpected existing install directory.');
 }
 for(const name of ['server.env','admin-password']){
  const st=await maybe(path.join(conf,name));if(st&&(!st.isFile()||st.nlink!==1))fail('Unexpected existing configuration file.');
 }
 const releases=path.join(base,'releases');
 for(const link of ['current','previous']){
  const p=path.join(base,link),st=await maybe(p);
  if(!st)continue;
  if(!st.isSymbolicLink())fail('Expected release symlink.');
  const target=await fs.realpath(p);
  if(path.dirname(target)!==releases||!(await fs.lstat(target)).isDirectory())fail('Invalid release target.');
  const server=await maybe(path.join(target,'server.mjs'));
  if(!server?.isFile()||server.nlink!==1)fail('Invalid release entry point.');
 }
 if(await maybe(path.join(base,'current.next')))fail('Pending upgrade link requires manual review.');
 return {layout:'valid',note:'Read-only layout check; no data or config touched.'};
}
async function main(){
 const [action,a,b,...rest]=process.argv.slice(2);
 if(action==='check-layout'&&a&&b&&rest.length===1){console.log(JSON.stringify(await checkInstallLayout(a,b,rest[0])));return;}
 if(rest.length||!a||!(['backup','verify','stage'].includes(action))||(action==='verify'?!!b:!b))fail('Usage: node starclip-backup.mjs backup DATA DEST | verify BACKUP | stage BACKUP STAGE_ROOT');
 const out=action==='backup'?await createBackup(a,b):action==='verify'?await verifyBackup(a):await stageRestore(a,b);
 // No task content, passwords or credential bytes in CLI output.
 if(action==='verify')console.log(JSON.stringify({backup:out.backup,digest:out.digest,files:out.manifest.files.length,skipped:out.manifest.skipped},null,2));
 else console.log(JSON.stringify(out,null,2));
}
if(import.meta.main)main().catch(e=>{console.error('Operation refused: '+e.message);process.exitCode=1});
