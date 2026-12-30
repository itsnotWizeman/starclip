import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {localToolProfile,localToolFields,isExactLocalToolPayload,validateToolInvocation,toolInvocationDigest} from './local-tool-profile.mjs';
import {runDirectText} from './direct-text-runner.mjs';
const choices={
 '[LOCAL TOOL: WEBSITE]':['build_website',{companyName:'Welsh Widget Ltd',companyNumber:'12345678',area:'Cardiff',headline:'Widget repairs',summary:'Private site draft',services:[{name:'Repair',description:'Widget repairs'}],contact:{phone:'',email:'info@welshwidget.co.uk'},about:'Family firm',theme:'ink'}],
 '[LOCAL TOOL: CODE]':['build_code',{title:'Static draft',files:[{name:'index.html',content:'<h1>Draft</h1>'},{name:'styles.css',content:'h1 { color: navy; }'}]}],
 '[LOCAL TOOL: COPY]':['write_copy',{title:'Website introduction',content:'A concise draft.\nMore copy.'}],
 '[AURA TOOL: PUBLIC RESEARCH]':['request_public_research',{query:'Cardiff public business listings',goal:'Verify public contact details'}],
 '[AURA TOOL: OUTREACH DRAFT]':['request_outreach_draft',{companyName:'Welsh Widget Ltd',companyNumber:'12345678',recipient:'info@welshwidget.co.uk',contactSource:'https://example.org/contact',subject:'Website enquiry',body:'Hello, I have a draft for review.'}]
};
const completion=(name,args,extras={})=>({finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'call_fixture',type:'function',function:{name,arguments:typeof args==='string'?args:JSON.stringify(args)}}]},...extras});
const base=(marker)=>({model:'openai/gpt-4o-mini',messages:[{role:'system',content:'Only the selected tool.'},{role:'user',content:'Mission title\n'+marker+'\nApproved brief'}],stream:false,max_tokens:3072,plugins:[{id:'web',enabled:false}],provider:{only:['openai'],allow_fallbacks:false,require_parameters:true,data_collection:'deny'},...localToolFields(localToolProfile(marker+'\nApproved brief'))});
async function workspace(t){const dir=await mkdtemp(join(tmpdir(),'starclip-local-tool-'));t.after(()=>rm(dir,{recursive:true,force:true}));return join(dir,'mission')}
test('all exact mission markers have a strict single forced function schema, accepted args and stable digest',()=>{
 for(const [marker,[name,args]] of Object.entries(choices)){
  const profile=localToolProfile({description:marker+'\nApproved scope'});
  assert.equal(profile.name,name);assert.equal(profile.marker,marker);
  const p=base(marker);assert.equal(p.tools.length,1);assert.equal(p.tools[0].type,'function');assert.equal(p.tools[0].function.strict,true);assert.equal(p.tools[0].function.parameters.additionalProperties,false);assert.deepEqual(p.tool_choice,{type:'function',function:{name}});assert.equal(p.parallel_tool_calls,false);assert.equal(isExactLocalToolPayload(p).name,name);
  const parsed=validateToolInvocation(completion(name,args),profile,{apiKey:'secret-fixture-provider-key'});assert.deepEqual(parsed,{name,args});
  assert.equal(toolInvocationDigest(parsed),toolInvocationDigest({name,args:Object.fromEntries(Object.entries(args).reverse())}));assert.match(toolInvocationDigest(parsed),/^[a-f0-9]{64}$/);
 }
 assert.equal(localToolProfile({description:'Not a tool [LOCAL TOOL: COPY]'}),null);
 assert.equal(localToolProfile({description:'[LOCAL TOOL: COPYCAT]'}),null);
 assert.equal(localToolProfile('[LOCAL TOOL: COPY]\n[LOCAL TOOL: CODE]\nTwo scopes'),null);
});
test('local tool parser rejects wrong calls, arbitrary fields, duplicate keys, credentials, and unsafe files',()=>{
 const marker='[LOCAL TOOL: CODE]',p=localToolProfile(marker+'\nApproved'),args=choices[marker][1];
 const bad=[completion('unknown_tool',args),completion(p.name,{...args,command:'rm -rf /'}),completion(p.name,'{"title":"first","title":"second","files":[{"name":"index.html","content":"fixture"}]}'),completion(p.name,{...args,files:[{name:'../../escape.html',content:'bad'}]}),completion(p.name,{...args,files:[{name:'index.html',content:'one'},{name:'INDEX.HTML',content:'two'}]}),completion(p.name,{...args,files:[{name:'run.sh',content:'shell'}]}),completion(p.name,{...args,files:[{name:'manifest.json',content:'{}'}]}),completion(p.name,{...args,files:[{name:'con.txt',content:'reserved'}]}),completion(p.name,{...args,files:[{name:'index.html',content:'password=MyS3cretValue123'}]}),completion(p.name,{...args,files:[{name:'index.js',content:'const key="sk-or-v1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'}]}),completion(p.name,{...args,files:[{name:'index.txt',content:'secret-fixture-provider-key'}]}),completion(p.name,{...args,files:[{name:'index.txt',content:'x'.repeat(256*1024+1)}]}),completion(p.name,args,{finish_reason:'stop'}),completion(p.name,args,{error:{message:'failed'}})];
 const multi=completion(p.name,args);multi.message.tool_calls.push(structuredClone(multi.message.tool_calls[0]));bad.push(multi);
 for(const c of bad)assert.equal(validateToolInvocation(c,p,{apiKey:'secret-fixture-provider-key'}),null);
 const modified=base(marker);modified.parallel_tool_calls=true;assert.equal(isExactLocalToolPayload(modified),null);
 const mismatch=base(marker);mismatch.messages[1].content='Mission\n[LOCAL TOOL: COPY]\nOther';assert.equal(isExactLocalToolPayload(mismatch),null);
 const ambiguous=base(marker);ambiguous.messages[1].content='[LOCAL TOOL: COPY]\n[LOCAL TOOL: CODE]\nTwo scopes';assert.equal(isExactLocalToolPayload(ambiguous),null);
 const ap=localToolProfile('[AURA TOOL: PUBLIC RESEARCH]');assert.equal(validateToolInvocation(completion(ap.name,{query:'Search private email person@example.org',goal:'Public facts'}),ap),null);
 assert.equal(validateToolInvocation(completion(ap.name,{query:'Inspect http://172.16.2.3/',goal:'Public facts'}),ap),null);
 const outreach=localToolProfile('[AURA TOOL: OUTREACH DRAFT]'),outreachArgs=choices[outreach.marker][1];
 assert.equal(validateToolInvocation(completion(outreach.name,{...outreachArgs,recipient:'personal.name@example.org'}),outreach),null);
 const extra=base(marker);extra.tools.push({type:'openrouter:web_search'});assert.equal(isExactLocalToolPayload(extra),null);
});
test('runner returns one validated invocation, writes durable generation+digest but no sensitive args, never resubmits',async t=>{
 const workspaceDir=await workspace(t),marker='[LOCAL TOOL: COPY]',[name,args]=choices[marker];
 let calls=0,admissions=0;const fetchImpl=async()=>{calls++;return Response.json({id:'gen-local-tool-fixture',choices:[completion(name,args)],usage:{cost:.012}})};
 const cfg={payload:base(marker),apiKey:'secret-fixture-provider-key',workspaceDir,signal:new AbortController().signal,fetchImpl,admit:()=>{admissions++}};
 const out=await runDirectText(cfg);assert.deepEqual(out.toolInvocation,{name,args});assert.equal(out.providerGenerationId,'gen-local-tool-fixture');assert.equal(out.costMicros,12000);assert.equal(out.executionKind,'openrouter-direct');assert.equal(out.toolInvocationDigest,toolInvocationDigest(out.toolInvocation));assert.equal(calls,1);assert.equal(admissions,1);
 const receiptText=await readFile(join(workspaceDir,'provider-receipt.json'),'utf8'),receipt=JSON.parse(receiptText);
 assert.equal(receipt.success,true);assert.equal(receipt.providerCompleted,true);assert.equal(receipt.generationId,'gen-local-tool-fixture');assert.deepEqual(receipt.toolInvocation,{name,digest:out.toolInvocationDigest});assert.equal(receipt.toolActionExecuted,false);assert.ok(!receiptText.includes(args.content));assert.ok(!receiptText.includes(args.title));assert.ok(!receiptText.includes('secret-fixture-provider-key'));
 await assert.rejects(runDirectText(cfg),/receipt exists|cannot be verified/);assert.equal(calls,1);
});
test('runner rejects non-call, wrong function, missing generation and malformed argument at known cost, no action',async t=>{
 const marker='[AURA TOOL: PUBLIC RESEARCH]',[name,args]=choices[marker];let calls=0;
 const responses=[
  {id:'gen-local-text',choices:[{finish_reason:'stop',message:{role:'assistant',content:'No tool.'}}]},
  {id:'gen-local-wrong',choices:[completion('send_email',args)]},
  {id:'gen-local-args',choices:[completion(name,'{"query":')]},
  {choices:[completion(name,args)]},
  {id:'gen-local-duplicate',choices:[completion(name,args),completion(name,args)]}
 ];
 for(const response of responses){
  const workspaceDir=await workspace(t);
  const out=await runDirectText({payload:base(marker),apiKey:'secret-fixture-provider-key',workspaceDir,signal:new AbortController().signal,fetchImpl:async()=>{calls++;return Response.json({...response,usage:{cost:.001}})},admit:()=>{}});
  assert.equal(out.billingKnownReview,true);assert.equal(out.reviewReason,'local-tool-invalid');assert.equal(out.costMicros,1000);assert.equal(out.toolInvocation,undefined);
  const r=JSON.parse(await readFile(join(workspaceDir,'provider-receipt.json'),'utf8'));assert.equal(r.success,false);assert.equal(r.providerCompleted,true);assert.equal(r.toolInvocation,undefined);
 }
 assert.equal(calls,responses.length);
});
test('runner rejects changed tool definition before provider call',async t=>{
 const payload=base('[LOCAL TOOL: WEBSITE]');payload.tools[0].function.parameters.additionalProperties=true;let calls=0;
 await assert.rejects(runDirectText({payload,apiKey:'secret-fixture-provider-key',workspaceDir:await workspace(t),signal:new AbortController().signal,fetchImpl:async()=>{calls++;throw Error('unexpected network')},admit:()=>{}}),e=>e.runtimeNoSubmission===true);assert.equal(calls,0);
});
