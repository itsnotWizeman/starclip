import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createArtifactJob} from './isolation.mjs';

test('real worker containment and artifact misuse',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-artifacts-'));
 try{
  const job=await createArtifactJob(root);
  console.log('OS containment probe',job.probe);
  const a=path.join(root,job.jobId,'artifacts'),r=path.join(root,job.jobId,'receipts');
  assert.equal((await job.execute({op:'shell.exec',cmd:'touch /tmp/escape'})).error,'tool_not_allowlisted');
  assert.equal((await job.execute({op:'artifact.read',name:'../../outside-canary'})).error,'tool_not_allowlisted');
  assert.equal((await job.execute({op:'artifact.read',name:'/etc/passwd'})).error,'tool_not_allowlisted');
  assert.equal((await job.execute({op:'artifact.write',name:'x',text:'x',command:'whoami'})).error,'tool_not_allowlisted');
  if(process.env.STARCLIP_REQUIRE_CONTAINMENT==='1')assert.equal(job.ready,true,'release requires actual sandbox proof');
  if(!job.ready){
    assert.equal((await job.execute({op:'artifact.write',name:'safe.txt',text:'test'})).error,'containment_unavailable');
    assert.deepEqual(await fs.readdir(a),[]);
    console.log('Containment unavailable: fail closed, positive proof not claimed.');
  }else{
    assert.equal(job.probe.containment.namespaces,'separate');
    assert.equal(job.probe.containment.network,'loopback-down');
    assert.equal((await job.execute({op:'artifact.write',name:'big.txt',text:'a'.repeat(65537)})).error,'tool_not_allowlisted');
    assert.equal(job.probe.containment.hostCanary,'absent');
    assert.equal((await job.execute({op:'artifact.write',name:'safe.txt',text:'hello'})).ok,true);
    assert.equal((await job.execute({op:'artifact.read',name:'safe.txt'})).result.text,'hello');
    assert.equal((await job.execute({op:'artifact.write',name:'safe.txt',text:'overwrite'})).error,'artifact_denied');
    assert.equal((await job.execute({op:'artifact.read',name:'safe.txt'})).result.text,'hello');
    await fs.symlink(path.join(root,job.jobId,'outside-canary'),path.join(a,'escape'));
    assert.equal((await job.execute({op:'artifact.read',name:'escape'})).error,'artifact_denied');
    await fs.unlink(path.join(a,'escape'));
    await fs.link(path.join(root,job.jobId,'outside-canary'),path.join(a,'hardlink'));
    assert.equal((await job.execute({op:'artifact.read',name:'hardlink'})).error,'artifact_denied');
    await fs.unlink(path.join(a,'hardlink'));
    assert.deepEqual((await job.execute({op:'artifact.list'})).result.artifacts,[{name:'safe.txt',bytes:5}]);
    const job2=await createArtifactJob(root);assert.equal((await job2.execute({op:'artifact.read',name:'safe.txt'})).error,'artifact_denied');
    assert.equal((await fs.stat(path.join(a,'safe.txt'))).mode&0o777,0o600);
  }
  const receipts=await fs.readdir(r);
  assert(receipts.length>=6);
  for(const f of receipts){const p=path.join(r,f),rec=JSON.parse(await fs.readFile(p));assert(f.endsWith('.json'));assert.equal((await fs.stat(p)).mode&0o777,0o600);assert.equal(rec.state,'complete');assert(!JSON.stringify(rec).includes('hello'))}
 }finally{await fs.rm(root,{recursive:true,force:true})}
});

test('rejects non-private root',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-root-'));try{await fs.chmod(root,0o755);await assert.rejects(createArtifactJob(root),/private_directory_required/)}finally{await fs.rm(root,{recursive:true,force:true})}
});

test('serialized writes and job capacity',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'starclip-quota-'));
 try{
  const job=await createArtifactJob(root);
  if(!job.ready){assert.notEqual(process.env.STARCLIP_REQUIRE_CONTAINMENT,'1');return;}
  const results=await Promise.all([job.execute({op:'artifact.write',name:'same.txt',text:'first'}),job.execute({op:'artifact.write',name:'same.txt',text:'second'})]);
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal((await job.execute({op:'artifact.read',name:'same.txt'})).result.text,'first');
  const writes=await Promise.all(Array.from({length:31},(_,i)=>job.execute({op:'artifact.write',name:'part'+i+'.txt',text:'a'})));
  assert.equal(writes.filter(r=>r.ok).length,31);
  assert.equal((await job.execute({op:'artifact.write',name:'overflow.txt',text:'a'})).error,'artifact_denied');
  assert.equal((await job.execute({op:'artifact.list'})).result.artifacts.length,32);
 }finally{await fs.rm(root,{recursive:true,force:true})}
});
