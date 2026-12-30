import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,renameSync,symlinkSync,linkSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {writeTextWorkbench,verifyTextWorkbench,readVerifiedTextArtifact,TEXT_WORKBENCH_FILE_NAMES} from './text-workbench.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(fn){
 const dataDir=mkdtempSync(join(tmpdir(),'starclip-text-workbench-')),task={id:randomUUID(),status:'done',executionKind:'openrouter-direct',resultHarness:'openrouter',result:'Client-ready headline draft\n\nServices — owner review pending.',costMicros:10000,reserveMicros:0,unknownCharge:false,error:null};
 const root=join(dataDir,'workspaces',task.id);mkdirSync(join(dataDir,'workspaces'),{mode:0o700});mkdirSync(root,{mode:0o700});
 writeFileSync(join(root,'provider-receipt.json'),'provider receipt immutable fixture',{mode:0o600});
 try{return fn({dataDir,task,root})}finally{rmSync(dataDir,{recursive:true,force:true})}
}
test('owner approved known provider result creates exact private text plus receipt; rerun is idempotent',()=>fixture(({dataDir,task,root})=>{
 assert.throws(()=>writeTextWorkbench({dataDir,task,confirmed:false}),/confirm/i);
 const proof=writeTextWorkbench({dataDir,task,confirmed:true});
 assert.equal(proof.sha256,hash(Buffer.from(task.result)));assert.equal(proof.bytes,Buffer.byteLength(task.result));
 assert.equal(proof.deliveryVerified,false);assert.equal(proof.clientApprovalVerified,false);assert.equal(proof.publication,'private-review-only');
 assert.equal(readFileSync(join(root,proof.path),'utf8'),task.result);
 assert.equal(readFileSync(join(root,'provider-receipt.json'),'utf8'),'provider receipt immutable fixture');
 assert.deepEqual(verifyTextWorkbench({dataDir,task,expected:proof}),proof);
 const same=writeTextWorkbench({dataDir,task:{...task,textDelivery:proof},confirmed:true});assert.deepEqual(same,proof);
 assert.equal(statSync(join(root,'text-delivery')).mode&0o777,0o700);assert.equal(statSync(join(root,proof.path)).mode&0o777,0o600);
 const file=readVerifiedTextArtifact({dataDir,task,expected:proof,filename:proof.path});assert.equal(file.bytes.toString(),task.result);
 assert.deepEqual(JSON.parse(readVerifiedTextArtifact({dataDir,task,expected:proof,filename:proof.receiptPath}).bytes.toString()),proof);
 assert.deepEqual([...TEXT_WORKBENCH_FILE_NAMES].sort(),[proof.path,proof.receiptPath].sort());
}));
test('requires actual completed provider result, known settled cost, no mock, no oversized or control-laden content',()=>fixture(({dataDir,task})=>{
 for(const patch of [{status:'needs_review'},{status:'running'},{status:'cancelled'},{executionKind:'mock'},{executionKind:'local-generator'},{resultHarness:'mock'},{costMicros:null},{costMicros:-1},{unknownCharge:true},{billingUncertain:true},{reservedMicros:10},{reserveMicros:10},{workerActive:true},{resultDisposition:'blocked'},{result:'**BLOCKED:** missing evidence'},{result:' \, ' ,error:'Provider error'},{result:' '},{result:'a'.repeat(65537)},{result:'hidden\u0000content'}]){
  assert.throws(()=>writeTextWorkbench({dataDir,task:{...task,...patch},confirmed:true}),/completed|provider|text|review|bounded|charge/i,JSON.stringify(patch).slice(0,100))
 }
}));
test('fails closed on changed source result or tampered text and receipt; never overwrite',()=>fixture(({dataDir,task,root})=>{
 const proof=writeTextWorkbench({dataDir,task,confirmed:true});
 assert.throws(()=>writeTextWorkbench({dataDir,task:{...task,result:'different'},confirmed:true}),/verification|proof|hash|export/i);
 assert.throws(()=>verifyTextWorkbench({dataDir,task,expected:{...proof,sha256:'0'.repeat(64)}}),/verification|proof|hash|export/i);
 assert.throws(()=>verifyTextWorkbench({dataDir,task}),/verification|proof|hash|export/i);
 assert.throws(()=>readVerifiedTextArtifact({dataDir,task,expected:proof,filename:'../provider-receipt.json'}),/artifact/i);
 writeFileSync(join(root,proof.path),'tampered');
 assert.throws(()=>writeTextWorkbench({dataDir,task,confirmed:true}),/verification|proof|hash|export/i);
 assert.throws(()=>readVerifiedTextArtifact({dataDir,task,expected:proof,filename:proof.path}),/verification|proof|hash|export/i);
 assert.equal(readFileSync(join(root,proof.path),'utf8'),'tampered');
}));
test('rejects symlinked roots, linked files, non-UUID paths and extra entries',()=>fixture(({dataDir,task,root})=>{
 assert.throws(()=>writeTextWorkbench({dataDir,task:{...task,id:'../escape'},confirmed:true}),/workspace/i);
 const p=writeTextWorkbench({dataDir,task,confirmed:true});
 writeFileSync(join(root,'text-delivery','other.txt'),'extra');
 assert.throws(()=>verifyTextWorkbench({dataDir,task,expected:p}),/artifact|workspace/i);
 rmSync(join(root,'text-delivery','other.txt'));
 linkSync(join(root,p.path),join(dataDir,'hardlink'));
 assert.throws(()=>verifyTextWorkbench({dataDir,task,expected:p}),/artifact|workspace/i);
 rmSync(join(dataDir,'hardlink'));
 renameSync(join(root,p.path),join(dataDir,'outside'));
 symlinkSync(join(dataDir,'outside'),join(root,p.path));
 assert.throws(()=>verifyTextWorkbench({dataDir,task,expected:p}),/artifact|workspace/i);
 renameSync(join(dataDir,'workspaces'),join(dataDir,'relocated'));
 symlinkSync(join(dataDir,'relocated'),join(dataDir,'workspaces'));
 assert.throws(()=>writeTextWorkbench({dataDir,task,confirmed:true}),/workspace/i);
}));
