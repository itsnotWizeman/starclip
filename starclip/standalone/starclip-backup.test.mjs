import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {createBackup,verifyBackup,stageRestore,checkInstallLayout} from './starclip-backup.mjs';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-ops-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const data=path.join(root,'data'),out=path.join(root,'backup'),stage=path.join(root,'staging');
 await Promise.all([data,out,stage].map(d=>fs.mkdir(d,{mode:0o700})));
 const db=new DatabaseSync(path.join(data,'engine.sqlite'));
 db.exec('CREATE TABLE engine_state (id INTEGER PRIMARY KEY,value TEXT)');
 db.prepare('INSERT INTO engine_state VALUES(1,?)').run(JSON.stringify({agents:[{name:'Aura'}],tasks:[{title:'Private project'}]}));db.close();
 const add=async(rel,text)=>{const p=path.join(data,rel);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,text)};
 return {root,data,out,stage,add};
}
test('consistent backup, checksums, staging, secret/symlink exclusions, no overwrite',async t=>{
 const {data,out,stage,add}=await fixture(t);
 await add('imported-resources/abc/manifest.json','{"resource":"lore"}');
 await add('workspaces/task/result.md','Draft');
 await add('workspaces/task/.env','NOT COPIED');
 await add('workspaces/task/api-key.txt','NOT COPIED');
 await add('workspaces/task/unsafe.md','OPENAI_API_KEY=sk-proj-123456789012345678901234');
 await add('codex/auth.json','NOT COPIED');
 await add('server.env','NOT COPIED');
 await add('workspaces/task/binary.dat',Buffer.from([0,1,255]));
 await fs.symlink('/etc/passwd',path.join(data,'workspaces/task/link.txt'));
 const b=await createBackup(data,out);
 assert.equal(b.files,3);
 const v=await verifyBackup(b.backup);
 assert.deepEqual(v.manifest.files.map(f=>f.path),['engine.sqlite','imported-resources/abc/manifest.json','workspaces/task/result.md']);
 assert.equal((await fs.stat(b.backup)).mode&0o777,0o700);
 assert.equal((await fs.stat(path.join(b.backup,'manifest.json'))).mode&0o777,0o600);
 const restored=await stageRestore(b.backup,stage);
 assert.equal(await fs.readFile(path.join(restored.stage,'workspaces/task/result.md'),'utf8'),'Draft');
 assert.equal(await fs.readFile(path.join(data,'workspaces/task/result.md'),'utf8'),'Draft');
 await assert.rejects(stageRestore(b.backup,data),/existing engine data/);
 const next=await createBackup(data,out);assert.notEqual(next.backup,b.backup);
 await fs.writeFile(path.join(b.backup,'data/workspaces/task/result.md'),'tampered');
 await assert.rejects(verifyBackup(b.backup),/checksum mismatch/);
});
test('active lock and SQLite sidecars blocked',async t=>{
 const {data,out,add}=await fixture(t);
 await add('.engine.lock','123');await assert.rejects(createBackup(data,out),/Engine lock exists/);
 await fs.unlink(path.join(data,'.engine.lock'));
 await add('engine.sqlite-journal','partial');await assert.rejects(createBackup(data,out),/sidecar/);
 assert.equal((await fs.readdir(out)).length,0);
});
test('old release layout accepted without changing data; unsafe paths refused',async t=>{
 const {root,data,add}=await fixture(t);
 const base=path.join(root,'opt'),conf=path.join(root,'etc'),release=path.join(base,'releases','release-old');
 await fs.mkdir(release,{recursive:true});await fs.mkdir(conf);
 await fs.writeFile(path.join(release,'server.mjs'),'old code');
 await fs.writeFile(path.join(conf,'server.env'),'old config');
 await fs.writeFile(path.join(conf,'admin-password'),'old verifier');
 await fs.symlink(release,path.join(base,'current'));
 await add('workspaces/task.txt','old data');
 assert.equal((await checkInstallLayout(base,data,conf)).layout,'valid');
 assert.equal(await fs.readFile(path.join(conf,'server.env'),'utf8'),'old config');
 assert.equal(await fs.readFile(path.join(data,'workspaces/task.txt'),'utf8'),'old data');
 await fs.symlink(release,path.join(base,'current.next'));
 await assert.rejects(checkInstallLayout(base,data,conf),/Pending upgrade/);
 await fs.unlink(path.join(base,'current.next'));await fs.unlink(path.join(base,'current'));
 await fs.symlink(root,path.join(base,'current'));
 await assert.rejects(checkInstallLayout(base,data,conf),/Invalid release/);
});

test('v2 portable backup and staged restore include exact CRM database and verified bounded website ZIP',async t=>{
 const {data,out,stage,add}=await fixture(t);
 const {randomUUID}=await import('node:crypto'),{DEMO_BRIEF}=await import('./web-starter.mjs');
 const {prepareWebsiteWorkbench,writeWebsiteWorkbench}=await import('./website-workbench.mjs');
 const {createSalesPipeline}=await import('./sales-pipeline.mjs');
 const crm=createSalesPipeline({dataDir:data,now:()=>new Date('2026-12-30T21:00:00Z')});
 crm.create({companyNumber:'12345678',companyName:'Example Roofing Limited',location:'Cardiff, Wales',category:'Roofing',
  contactEmail:'hello@example.co.uk',companySource:'https://find-and-update.company-information.service.gov.uk/company/12345678',
  contactSource:'https://example.co.uk/contact',websiteStatus:'no_standalone_found',websiteSource:'https://example.co.uk/profile',
  qualifiedAt:'2026-12-30T19:00:00Z',notes:'Public business inbox confirmed on cited page.'});crm.close();
 const id=randomUUID(),proof=writeWebsiteWorkbench({dataDir:data,taskId:id,prepared:prepareWebsiteWorkbench(structuredClone(DEMO_BRIEF))});
 const db=new DatabaseSync(path.join(data,'engine.sqlite'));db.prepare('UPDATE engine_state SET value=? WHERE id=1').run(JSON.stringify({agents:[],tasks:[{id,status:'done',websiteBundle:proof}]}));db.close();
 await add('workspaces/task/unverified.zip',Buffer.from([0x50,0x4b,1,2,3]));
 const result=await createBackup(data,out),v=await verifyBackup(result.backup);
 assert.equal(v.manifest.format,'starclip-backup-v2');
 assert.ok(v.manifest.files.some(x=>x.path==='sales-pipeline.sqlite'));
 assert.ok(v.manifest.files.some(x=>x.path==='workspaces/'+id+'/website.zip'));
 assert.ok(!v.manifest.files.some(x=>x.path==='workspaces/task/unverified.zip'));
 const restored=await stageRestore(result.backup,stage);
 const restoredCrm=createSalesPipeline({dataDir:restored.stage,now:()=>new Date('2026-12-30T21:00:00Z')});
 try{assert.equal(restoredCrm.list().records[0].companyNumber,'12345678');}finally{restoredCrm.close()}
 assert.deepEqual(await fs.readFile(path.join(restored.stage,'workspaces',id,'website.zip')),await fs.readFile(path.join(data,'workspaces',id,'website.zip')));
 await fs.writeFile(path.join(data,'workspaces',id,'website.zip'),Buffer.from('tampered'));
 await assert.rejects(createBackup(data,out),/Website receipt mismatch/);
});
test('CRM sidecars and invalid optional database prevent inconsistent backups',async t=>{
 const {data,out,add}=await fixture(t);
 await add('sales-pipeline.sqlite-wal','active');
 await assert.rejects(createBackup(data,out),/sidecar/);
 await fs.unlink(path.join(data,'sales-pipeline.sqlite-wal'));
 const db=new DatabaseSync(path.join(data,'sales-pipeline.sqlite'));db.exec('CREATE TABLE wrong(x TEXT)');db.close();
 await assert.rejects(createBackup(data,out),/Unrecognized sales/);
});
test('private completed text delivery remains verified across portable backup and staging',async t=>{
 const {data,out,stage}=await fixture(t),{randomUUID}=await import('node:crypto');
 const {writeTextWorkbench}=await import('./text-workbench.mjs');
 const id=randomUUID(),task={id,status:'done',executionKind:'openrouter-direct',resultHarness:'openrouter',result:'Owner-reviewed public research brief.',costMicros:42,reserveMicros:0,unknownCharge:false,error:null};
 await fs.mkdir(path.join(data,'workspaces'),{mode:0o700});await fs.mkdir(path.join(data,'workspaces',id),{mode:0o700});
 task.textDelivery=writeTextWorkbench({dataDir:data,task,confirmed:true});
 const db=new DatabaseSync(path.join(data,'engine.sqlite'));db.prepare('UPDATE engine_state SET value=? WHERE id=1').run(JSON.stringify({agents:[],tasks:[task]}));db.close();
 const b=await createBackup(data,out),v=await verifyBackup(b.backup);
 assert.equal(v.manifest.format,'starclip-backup-v2');
 assert.ok(v.manifest.files.some(f=>f.path==='workspaces/'+id+'/text-delivery/deliverable.txt'));
 const restored=await stageRestore(b.backup,stage);assert.equal(await fs.readFile(path.join(restored.stage,'workspaces',id,'text-delivery','deliverable.txt'),'utf8'),task.result);
 await fs.writeFile(path.join(data,'workspaces',id,'text-delivery','receipt.json'),'tampered');
 await assert.rejects(createBackup(data,out),/Text artifact receipt mismatch/);
});
test('private source code archive and tool request state backed up, tamper rejected',async t=>{
 const {data,out,stage}=await fixture(t),{randomUUID}=await import('node:crypto');
 const {prepareCodeWorkbench,writeCodeWorkbench,verifyCodeWorkbench}=await import('./code-workbench.mjs');
 const id=randomUUID();await fs.mkdir(path.join(data,'workspaces'),{mode:0o700});await fs.mkdir(path.join(data,'workspaces',id),{mode:0o700});
 const prepared=prepareCodeWorkbench({title:'Private demonstration',files:[{name:'app.js',content:'const value = 42;\n'},{name:'readme.md',content:'Private review only.'}]});
 const proof=writeCodeWorkbench({dataDir:data,taskId:id,prepared,confirmed:true});
 const tasks=[{id,status:'done',codeBundle:proof},{id:randomUUID(),status:'needs_review',toolRequest:{id:randomUUID(),status:'pending',kind:'public-research'}}];
 const db=new DatabaseSync(path.join(data,'engine.sqlite'));db.prepare('UPDATE engine_state SET value=? WHERE id=1').run(JSON.stringify({agents:[],tasks}));db.close();
 const b=await createBackup(data,out),v=await verifyBackup(b.backup);
 assert.ok(v.manifest.files.some(f=>f.path==='workspaces/'+id+'/code-delivery/source.zip'));
 const restored=await stageRestore(b.backup,stage);assert.deepEqual(verifyCodeWorkbench({dataDir:restored.stage,taskId:id,expected:proof}),proof);
 const read=new DatabaseSync(path.join(restored.stage,'engine.sqlite'),{readOnly:true});
 assert.deepEqual(JSON.parse(read.prepare('SELECT value FROM engine_state WHERE id=1').get().value).tasks,tasks);read.close();
 await fs.writeFile(path.join(data,'workspaces',id,'code-delivery','source.zip'),'tamper');
 await assert.rejects(createBackup(data,out),/Source artifact receipt mismatch/);
});
