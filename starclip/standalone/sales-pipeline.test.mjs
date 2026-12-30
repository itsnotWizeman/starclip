import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,lstatSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSalesPipeline} from './sales-pipeline.mjs';

const now=()=>new Date('2026-12-30T21:00:00Z');
const at='2026-12-30T19:00:00Z';
function fixture(t){
 const dataDir=mkdtempSync(join(tmpdir(),'starclip-sales-'));
 const p=createSalesPipeline({dataDir,now});
 t.after(()=>{p.close();rmSync(dataDir,{recursive:true,force:true})});
 return {p,dataDir};
}
const company=(n='12345678',email='hello@example.co.uk')=>({
 companyNumber:n,companyName:'Example Roofing Limited',location:'Cardiff, Wales',category:'Roofing',
 contactEmail:email,companySource:'https://find-and-update.company-information.service.gov.uk/company/'+n,
 contactSource:'https://example.co.uk/contact',websiteStatus:'no_standalone_found',
 websiteSource:'https://example.co.uk/profile',qualifiedAt:at,notes:'Public business inbox confirmed on the cited page.'
});
function to(p,r,stage,type,reference,date='2026-12-30T20:00:00Z',note='Evidence recorded by owner'){
 return p.transition(r.id,{stage,expectedVersion:r.version,evidence:{type,reference,occurredAt:date,note}});
}
test('qualified lead is durable, private, with source evidence and no unearned funnel metrics',t=>{
 const {p,dataDir}=fixture(t);
 const r=p.create(company());
 assert.equal(r.stage,'qualified');assert.equal(r.version,1);assert.equal(r.history.length,1);
 assert.equal(r.companyNumber,'12345678');assert.equal(p.list().metrics.qualified,1);
 assert.equal(p.list().metrics.contacted,0);assert.equal(p.list().metrics.delivered,0);
 const copy=createSalesPipeline({dataDir,now});
 try{assert.deepEqual(copy.get(r.id),r);assert.equal(lstatSync(join(dataDir,'sales-pipeline.sqlite')).mode&0o777,0o600);}
 finally{copy.close()}
});
test('duplicate company/inbox and equivalent Gmail aliases cannot produce two outreach records',t=>{
 const {p}=fixture(t);
 const r=p.create(company('12345678','exampleroofing@gmail.com'));
 assert.deepEqual(p.create(company('12345678','exampleroofing@gmail.com')),r);
 assert.throws(()=>p.create(company('12345678','contact@example.co.uk')),e=>e.statusCode===409);
 assert.throws(()=>p.create(company('12345679','example.roofing+team@googlemail.com')),e=>e.statusCode===409);
 assert.equal(p.list().metrics.total,1);
});
test('stage gates, optimistic version, chronology and exact evidence are fail-closed',t=>{
 const {p}=fixture(t);let r=p.create(company());
 assert.throws(()=>to(p,r,'contacted','sent_email','gmail:m1'),e=>e.statusCode===409);
 assert.throws(()=>to(p,r,'drafted','sent_email','gmail:m1'),e=>e.statusCode===400);
 assert.throws(()=>to(p,r,'drafted','draft','not evidence'),e=>e.statusCode===400);
 assert.throws(()=>to(p,r,'drafted','draft','owner:offline','2026-12-30T19:00:00Z',''),e=>e.statusCode===400);
 assert.throws(()=>to(p,r,'drafted','draft','draft:d1','2026-12-31T18:00:00Z'),e=>e.statusCode===400);
 assert.throws(()=>to(p,r,'drafted','draft','draft:d1','2026-12-30T18:00:00Z'),e=>e.statusCode===400);
 const stale=r;
 r=to(p,r,'drafted','draft','draft:d1');
 assert.throws(()=>to(p,stale,'drafted','draft','draft:d1'),e=>e.statusCode===409);
 r=to(p,r,'contacted','sent_email','gmail:sent1');
 r=to(p,r,'replied','reply','gmail:reply1');
 r=to(p,r,'approved','client_approval','gmail:approval1');
 assert.throws(()=>to(p,r,'delivered','delivery','artifact:manifest1'),e=>e.statusCode===409);
 r=to(p,r,'built','build_artifact','artifact:manifest1');
 assert.throws(()=>to(p,r,'qa_verified','qa_verification','doc:qa1','2026-12-30T20:00:00Z',''),e=>e.statusCode===400);
 r=to(p,r,'qa_verified','qa_verification','doc:qa1');r=to(p,r,'security_verified','security_verification','owner:security1');r=to(p,r,'release_approved','release_signoff','owner:release1');
 assert.throws(()=>to(p,r,'delivered','delivery','artifact:manifest1'),e=>e.statusCode===400);
 r=to(p,r,'delivered','delivery','gmail:handover1');
 assert.equal(r.stage,'delivered');assert.equal(r.history.length,10);assert.equal(r.version,10);
 const m=p.list().metrics;
 assert.equal(m.contacted,1);assert.equal(m.replied,1);assert.equal(m.meeting,0);assert.equal(m.approved,1);assert.equal(m.delivered,1);assert.equal(m.replyRate,1);
});
test('terminal bounce, decline and opt-out suppress contact even after completed outreach; history remains accurate',t=>{
 const {p}=fixture(t);let r=p.create(company());
 r=to(p,r,'drafted','draft','draft:d1');r=to(p,r,'contacted','sent_email','gmail:sent1');r=to(p,r,'opted_out','opt_out','gmail:opt1');
 assert.equal(r.suppressed,true);
 assert.throws(()=>to(p,r,'replied','reply','gmail:reply1'),e=>e.statusCode===409);
 assert.equal(p.list().metrics.contacted,1);assert.equal(p.list().metrics.opted_out,1);
 assert.throws(()=>p.create(company('12345679')),e=>e.statusCode===409);
 const b=p.create(company('12345679','sales@example.co.uk'));
 let x=to(p,b,'drafted','draft','draft:d2');x=to(p,x,'contacted','sent_email','gmail:sent2');x=to(p,x,'bounced','bounce','gmail:bounce2');
 assert.equal(x.suppressed,true);assert.equal(p.list().metrics.bounced,1);
 assert.throws(()=>to(p,x,'drafted','draft','draft:retry'),e=>e.statusCode===409);
});
test('source and business contact validation reject personal inboxes, credential URLs, wrong company number, unknown website status and future evidence',t=>{
 const {p}=fixture(t);
 for(const bad of [
  {...company(),companySource:'https://find-and-update.company-information.service.gov.uk/company/99887766'},
  {...company(),contactEmail:'firstname.lastname@gmail.com'},
  {...company(),contactSource:'https://user:pass@example.com/profile'},
  {...company(),websiteSource:'https://localhost/profile'},
  {...company(),websiteStatus:'unknown'},
  {...company(),qualifiedAt:'2027-01-01T00:00:00Z'},
  {...company(),qualifiedAt:'2026-99-30T00:00:00Z'},
  {...company(),qualifiedAt:'2026-02-30T00:00:00Z'},
  {...company(),notes:'password: not-a-real-secret'},
  {...company(),personName:'Private contact'}
 ])assert.throws(()=>p.create(bad),e=>e.statusCode===400);
 assert.equal(p.list().metrics.total,0);
});
test('pagination and concurrent handles preserve stale-version checks and actual qualified totals',t=>{
 const {p,dataDir}=fixture(t);const other=createSalesPipeline({dataDir,now});
 try{
  const r=p.create(company());p.create(company('12345679','sales@example.co.uk'));
  const first=p.list({limit:1,offset:0});
  assert.equal(first.records.length,1);assert.equal(first.total,2);assert.equal(first.hasMore,true);assert.equal(first.metrics.qualified,2);
  assert.equal(p.list({limit:1,offset:1}).hasMore,false);
  to(other,r,'drafted','draft','draft:external');
  assert.throws(()=>to(p,r,'drafted','draft','draft:stale'),e=>e.statusCode===409);
 }finally{other.close()}
});
test('unsafe storage symlink is rejected before opening SQLite',t=>{
 const root=mkdtempSync(join(tmpdir(),'starclip-sales-unsafe-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const target=join(root,'outside.sqlite');writeFileSync(target,'preserve');
 symlinkSync(target,join(root,'sales-pipeline.sqlite'));
 assert.throws(()=>createSalesPipeline({dataDir:root,now}),/unsafe|invalid/i);
});
