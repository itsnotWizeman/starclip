import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAuraToolRequest,completeAuraToolRequest,cancelAuraToolRequest,validateAuraToolArgs} from './aura-tool-handoff.mjs';
const now=()=>new Date('2026-12-31T09:00:00.000Z');
const after=()=>new Date('2026-12-31T09:10:00.000Z');
const taskId=randomUUID();
const researchArgs={query:'Welsh independent Ltd cafes offering new services',goal:'Identify public business evidence and cite sources.'};
const outreachArgs={companyNumber:'12345678',companyName:'Example Roofing Ltd',recipient:'enquiries@example.co.uk',contactSource:'https://example.co.uk/contact',subject:'Independent website enquiry',body:'Hi Example Roofing team, I would like to discuss an independent website. No obligation. Daniel | Web Will Work'};
const researchResult={outcome:'completed',searchedAt:'2026-12-31T09:04:00Z',sources:[{url:'https://example.co.uk/contact',title:'Business profile',excerpt:'Public company information'}],summary:'One company profile located. This is evidence, not proof of a customer lead.'};
const outreachResult={outcome:'drafted',draftReference:'gmail-draft:draft123',recipient:outreachArgs.recipient,draftedAt:'2026-12-31T09:04:00Z'};
const create=(kind='public_research',args=researchArgs)=>createAuraToolRequest({taskId,kind,args,now});
const complete=(r,result=researchResult,more={})=>completeAuraToolRequest(r,{requestId:r.id,expectedDigest:r.digest,result,now:after,...more});
const cancel=r=>cancelAuraToolRequest(r,{requestId:r.id,expectedDigest:r.digest,now:after});
const throws400=f=>assert.throws(f,e=>e.statusCode===400);
const throws409=f=>assert.throws(f,e=>e.statusCode===409);
test('public research immutable canonical request and bounded evidence result',()=>{
 const r=create();
 assert.equal(r.status,'pending');assert.equal(r.scope,'public_web');assert.match(r.digest,/^[a-f0-9]{64}$/);assert.equal(r.result,null);
 const next=complete(r);
 assert.equal(next.status,'completed');assert.equal(next.result.outcome,'completed');assert.equal(next.resultTrust,'untrusted_data');
 assert.equal(next.result.sources[0].url,'https://example.co.uk/contact');assert.equal(r.status,'pending');
 assert.deepEqual(complete(next),next);
 assert.throws(()=>complete(next,{...researchResult,summary:'Different result'}),e=>e.statusCode===409);
});
test('canonical request digest rejects tampering, swapped id, wrong digest, forged status',()=>{
 const r=create(),forged={...r,args:{...r.args,query:'different'}};
 throws409(()=>complete(forged));
 throws409(()=>complete(r,researchResult,{requestId:randomUUID()}));
 throws409(()=>complete(r,researchResult,{expectedDigest:'0'.repeat(64)}));
 throws409(()=>complete({...r,status:'completed'}));
 const done=complete(r);
 throws409(()=>complete({...done,result:{...done.result,summary:'tampered'}}));
});
test('cancelled requests cannot complete; completed cannot be cancelled; same cancellation idempotent',()=>{
 const r=create(),cancelled=cancel(r);
 assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.result,null);assert.deepEqual(cancel(cancelled),cancelled);
 throws409(()=>complete(cancelled));throws409(()=>cancel(complete(r)));
 throws409(()=>cancelAuraToolRequest(r,{requestId:randomUUID(),expectedDigest:r.digest,now:after}));
});
test('research request rejects private references, unsupported kinds, credentials, oversized or unknown args',()=>{
 for(const args of [
  {...researchArgs,query:'Email jane.personal@gmail.com'},
  {...researchArgs,query:'Find http://127.0.0.1/admin'},
  {...researchArgs,query:'Search https://example.com/?token=secret'},
  {...researchArgs,goal:'password: abc'},
  {...researchArgs,query:'Search /home/paperadmin/private'},
  {...researchArgs,query:'sk-or-v1-fake-not-a-real-secret'},
  {...researchArgs,query:'Search bare fc00::1'},
  {...researchArgs,query:'Search https://example.com/%73k-or-v1-not-a-real-secret'},
  {...researchArgs,goal:'x'.repeat(501)},
  {...researchArgs,query:'Call +44 7700 900123'},
  {...researchArgs,tool:'shell'}
 ])throws400(()=>create('public_research',args));
 throws400(()=>create('shell',{}));
});
test('research evidence must be genuine-shaped public URL sources and post-request date; blocked result is not complete',()=>{
 const r=create();
 for(const source of [
  {url:'https://localhost/admin',title:'Local'},
  {url:'https://169.254.169.254/latest/meta-data',title:'Metadata'},
  {url:'https://u:p@example.com/path',title:'Secret'},
  {url:'javascript:alert(1)',title:'Link'},
  {url:'https://example.com/?api_key=123',title:'Secret'},
  {url:'https://corp.internal/page',title:'Internal'},
  {url:'https://example.com/page',title:'Private data',excerpt:'password: abc'}
 ])throws400(()=>complete(r,{...researchResult,sources:[source]}));
 throws400(()=>complete(r,{...researchResult,sources:[]}));
 throws400(()=>complete(r,{...researchResult,searchedAt:'2026-12-31T08:59:00Z'}));
 throws400(()=>complete(r,{...researchResult,searchedAt:'2026-12-31T09:11:00Z'}));
 throws400(()=>complete(r,{...researchResult,command:'shell'}));
 const blocked=complete(r,{outcome:'blocked',reason:'No reliable public source for the company.'});
 assert.equal(blocked.status,'blocked');assert.equal(blocked.result.outcome,'blocked');
 assert.deepEqual(complete(blocked,blocked.result),blocked);
});
test('outreach is draft-only for exact generic recipient with source; cannot add sent evidence or substitute recipient',()=>{
 const r=create('outreach_draft',outreachArgs);
 assert.equal(r.scope,'draft_only');assert.equal(r.args.recipient,'enquiries@example.co.uk');
 const next=complete(r,outreachResult);assert.equal(next.status,'completed');assert.equal(next.result.outcome,'drafted');assert.equal(next.resultTrust,'untrusted_data');
 assert.deepEqual(complete(next,outreachResult),next);
 throws400(()=>complete(r,{...outreachResult,recipient:'different@example.co.uk'}));
 throws400(()=>complete(r,{...outreachResult,outcome:'sent'}));
 throws400(()=>complete(r,{...outreachResult,sent:true}));
 throws400(()=>complete(r,{...outreachResult,draftReference:'gmail-message:sent123'}));
 throws400(()=>create('outreach_draft',{...outreachArgs,recipient:'jane.personal@gmail.com'}));
 throws400(()=>create('outreach_draft',{...outreachArgs,contactSource:'https://example.com/?secret=x'}));
 throws400(()=>create('outreach_draft',{...outreachArgs,body:'sk-or-v1-fake-not-a-real-secret'}));
 throws400(()=>create('outreach_draft',{...outreachArgs,send:true}));
});

test('provider tool-call preflight validates and returns normalized exact args without state',()=>{
 assert.deepEqual(validateAuraToolArgs('public_research',researchArgs),researchArgs);
 assert.deepEqual(validateAuraToolArgs('outreach_draft',outreachArgs),outreachArgs);
 throws400(()=>validateAuraToolArgs('public_research',{...researchArgs,query:'password: fake'}));
 throws400(()=>validateAuraToolArgs('outreach_draft',{...outreachArgs,body:'x'.repeat(6001)}));
});
