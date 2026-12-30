import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,readdirSync,statSync,symlinkSync,renameSync,linkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {DEMO_BRIEF} from './web-starter.mjs';
import {prepareWebsiteWorkbench,writeWebsiteWorkbench,verifyWebsiteWorkbench,readVerifiedWebsiteArtifact,WEB_WORKBENCH_FILE_NAMES} from './website-workbench.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const brief=()=>structuredClone(DEMO_BRIEF);
function fixture(fn){const dataDir=mkdtempSync(join(tmpdir(),'starclip-webworkbench-'));try{return fn(dataDir)}finally{rmSync(dataDir,{recursive:true,force:true})}}
function zipFiles(buffer){
  assert.equal(buffer.readUInt32LE(buffer.length-22),0x06054b50);
  const count=buffer.readUInt16LE(buffer.length-12),result={};let offset=0;
  for(let i=0;i<count;i++){
    assert.equal(buffer.readUInt32LE(offset),0x04034b50);
    assert.equal(buffer.readUInt16LE(offset+8),0);
    const size=buffer.readUInt32LE(offset+18),nameLen=buffer.readUInt16LE(offset+26);
    const name=buffer.subarray(offset+30,offset+30+nameLen).toString();
    offset+=30+nameLen+buffer.readUInt16LE(offset+28);
    result[name]=buffer.subarray(offset,offset+size);offset+=size;
  }
  assert.equal(buffer.readUInt32LE(offset),0x02014b50);
  return result;
}
test('private deliverable contains reproducible website, readback evidence and downloadable ZIP',()=>fixture(dataDir=>{
  const a=prepareWebsiteWorkbench(brief()),b=prepareWebsiteWorkbench(brief());
  assert.deepEqual(a,b);
  assert.deepEqual(Object.keys(a.files).sort(),[...WEB_WORKBENCH_FILE_NAMES].sort());
  assert.equal(a.qa.passed,true);assert.equal(a.qa.browserVerified,false);assert.equal(a.manifest.publication,'private-review-only');
  assert.ok(a.qa.checks.some(c=>c.id==='anchor-targets'&&c.pass));
  assert.ok(a.qa.checks.some(c=>c.id==='bounded-markup'&&c.pass));
  const id=randomUUID(),proof=writeWebsiteWorkbench({dataDir,taskId:id,prepared:a});
  assert.equal(proof.bundleSha256,sha(a.files['website.zip']));
  assert.equal(proof.manifestSha256,sha(a.files['manifest.json']));
  assert.equal(proof.bundleBytes,a.files['website.zip'].length);
  assert.equal(proof.browserVerified,false);assert.equal(proof.publication,'private-review-only');
  assert.deepEqual(verifyWebsiteWorkbench({dataDir,taskId:id,expected:proof}),proof);
  const root=join(dataDir,'workspaces',id);
  assert.equal(statSync(root).mode&0o777,0o700);
  const zip=zipFiles(readFileSync(join(root,'website.zip')));
  assert.deepEqual(Object.keys(zip).sort(),Object.keys(a.files).filter(n=>n!=='website.zip').sort());
  for(const [name,body] of Object.entries(zip)){assert.deepEqual(body,a.files[name]);assert.equal(statSync(join(root,name)).mode&0o777,0o600)}
  assert.throws(()=>writeWebsiteWorkbench({dataDir,taskId:id,prepared:a}),/already exists|workspace/i);
}));
test('rejects hostile inputs and outputs escaped text rather than executable markup',()=>{
  let raw=brief();raw.headline='"><svg onload=alert(1)>';raw.summary='A & B';
  const a=prepareWebsiteWorkbench(raw);
  assert.match(a.files['index.html'].toString(),/&lt;svg onload=alert\(1\)&gt;/);
  assert.doesNotMatch(a.files['index.html'].toString(),/<svg|<script/i);
  assert.throws(()=>prepareWebsiteWorkbench({...raw,publish:true}),/unknown/i);
  assert.throws(()=>prepareWebsiteWorkbench({...raw,contact:{email:'a@b.com\nCc:c@d.com'}}),/invalid/i);
});
test('tampered files, manifest, bundle and extra paths fail closed before verified download',()=>fixture(dataDir=>{
  for(const file of ['index.html','manifest.json','QA.json','website.zip','extra.txt']){
    const id=randomUUID(),proof=writeWebsiteWorkbench({dataDir,taskId:id,prepared:prepareWebsiteWorkbench(brief())});
    writeFileSync(join(dataDir,'workspaces',id,file),'tampered',{mode:0o600});
    assert.throws(()=>verifyWebsiteWorkbench({dataDir,taskId:id,expected:proof}),/verification|artifact|workspace|manifest/i,file);
  }
}));
test('path traversal, symlink roots, symlink files and hardlinks cannot read or write outside a task',()=>fixture(dataDir=>{
  const a=prepareWebsiteWorkbench(brief());
  assert.throws(()=>writeWebsiteWorkbench({dataDir,taskId:'../escape',prepared:a}),/invalid|workspace/i);
  const id=randomUUID(),proof=writeWebsiteWorkbench({dataDir,taskId:id,prepared:a}),root=join(dataDir,'workspaces',id);
  renameSync(join(root,'index.html'),join(dataDir,'outside'));
  symlinkSync(join(dataDir,'outside'),join(root,'index.html'));
  assert.throws(()=>verifyWebsiteWorkbench({dataDir,taskId:id,expected:proof}),/verification|artifact|workspace/i);
  const another=randomUUID(),proof2=writeWebsiteWorkbench({dataDir,taskId:another,prepared:a}),root2=join(dataDir,'workspaces',another);
  linkSync(join(root2,'preview.html'),join(dataDir,'hardlinked'));
  assert.throws(()=>verifyWebsiteWorkbench({dataDir,taskId:another,expected:proof2}),/verification|artifact|workspace/i);
  renameSync(join(dataDir,'workspaces'),join(dataDir,'relocated'));
  symlinkSync(join(dataDir,'relocated'),join(dataDir,'workspaces'));
  assert.throws(()=>writeWebsiteWorkbench({dataDir,taskId:randomUUID(),prepared:a}),/workspace|private/i);
}));
test('invalid prepared content never creates a complete workspace',()=>fixture(dataDir=>{
  const a=prepareWebsiteWorkbench(brief()),id=randomUUID();
  a.files['index.html']=Buffer.from('<script>invalid</script>');
  assert.throws(()=>writeWebsiteWorkbench({dataDir,taskId:id,prepared:a}),/verification|artifact|manifest/i);
}));

test('download returns exact bytes bound to receipt and denies unknown artifact path or altered proof',()=>fixture(dataDir=>{
  const id=randomUUID(),prepared=prepareWebsiteWorkbench(brief()),proof=writeWebsiteWorkbench({dataDir,taskId:id,prepared});
  const item=readVerifiedWebsiteArtifact({dataDir,taskId:id,expected:proof,filename:'website.zip'});
  assert.deepEqual(item.bytes,prepared.files['website.zip']);assert.deepEqual(item.proof,proof);
  for(const filename of ['../engine.sqlite','./preview.html','nested/index.html','not-present.zip'])assert.throws(()=>readVerifiedWebsiteArtifact({dataDir,taskId:id,expected:proof,filename}),/artifact name/i);
  assert.throws(()=>verifyWebsiteWorkbench({dataDir,taskId:id,expected:{...proof,manifestSha256:'0'.repeat(64)}}),/hashes/i);
  assert.throws(()=>verifyWebsiteWorkbench({dataDir,taskId:id}),/hashes/i);
}));
test('all supported themes and optional about/contact combinations retain static evidence',()=>{
  for(const theme of ['ink','coast','sage']){
    const raw=brief();raw.theme=theme;raw.about='';raw.contact={phone:'029 2000 1234'};
    const p=prepareWebsiteWorkbench(raw);
    assert.equal(p.qa.passed,true);assert.doesNotMatch(p.files['index.html'].toString(),/href="#about"/);
    assert.match(p.files['index.html'].toString(),/029 2000 1234/);
  }
});
