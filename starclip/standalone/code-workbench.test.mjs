import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,renameSync,symlinkSync,linkSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {prepareCodeWorkbench,writeCodeWorkbench,verifyCodeWorkbench,readVerifiedCodeArtifact} from './code-workbench.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const example=()=>({title:'Owner-approved prototype',files:[
 {name:'index.html',content:'<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Example</title></head><body><h1>Example</h1><script src="app.js"></script></body></html>'},
 {name:'app.js',content:'const visible = true;'},
 {name:'data.json',content:'{"enabled":true}'}
]});
function fixture(fn){const dataDir=mkdtempSync(join(tmpdir(),'starclip-code-')),taskId=randomUUID();mkdirSync(join(dataDir,'workspaces'),{mode:0o700});const root=join(dataDir,'workspaces',taskId);mkdirSync(root,{mode:0o700});writeFileSync(join(root,'provider-receipt.json'),'immutable fixture',{mode:0o600});try{return fn({dataDir,taskId,root})}finally{rmSync(dataDir,{recursive:true,force:true})}}
function unzipStored(bytes){
 assert.equal(bytes.readUInt32LE(bytes.length-22),0x06054b50);const count=bytes.readUInt16LE(bytes.length-12),out={};let offset=0;
 for(let i=0;i<count;i++){assert.equal(bytes.readUInt32LE(offset),0x04034b50);assert.equal(bytes.readUInt16LE(offset+8),0);const len=bytes.readUInt32LE(offset+18),n=bytes.readUInt16LE(offset+26),x=bytes.readUInt16LE(offset+28),name=bytes.subarray(offset+30,offset+30+n).toString();offset+=30+n+x;out[name]=bytes.subarray(offset,offset+len);offset+=len}
 assert.equal(bytes.readUInt32LE(offset),0x02014b50);return out;
}
test('valid exact source bundle, deterministic ZIP, static syntax and private receipt',()=>fixture(({dataDir,taskId,root})=>{
 const a=prepareCodeWorkbench(example()),b=prepareCodeWorkbench(example());assert.deepEqual(a,b);assert.equal(a.qa.syntaxPassed,true);assert.equal(a.qa.browserVerified,false);assert.equal(a.qa.sourceExecuted,false);
 assert.throws(()=>writeCodeWorkbench({dataDir,taskId,prepared:a,confirmed:false}),/confirm/i);
 const proof=writeCodeWorkbench({dataDir,taskId,prepared:a,confirmed:true});
 assert.equal(proof.bundleSha256,hash(a.files['source.zip']));assert.equal(proof.manifestSha256,hash(a.files['manifest.json']));
 assert.equal(proof.publication,'private-review-only');assert.equal(proof.browserVerified,false);
 assert.deepEqual(verifyCodeWorkbench({dataDir,taskId,expected:proof}),proof);assert.deepEqual(writeCodeWorkbench({dataDir,taskId,prepared:a,confirmed:true}),proof);
 assert.equal(readFileSync(join(root,'provider-receipt.json'),'utf8'),'immutable fixture');
 for(const [name,body] of Object.entries(unzipStored(a.files['source.zip'])))assert.deepEqual(body,a.files[name]);
 const item=readVerifiedCodeArtifact({dataDir,taskId,expected:proof,filename:'code-delivery/app.js'});assert.equal(item.bytes.toString(),'const visible = true;');
 assert.throws(()=>readVerifiedCodeArtifact({dataDir,taskId,expected:proof,filename:'../provider-receipt.json'}),/artifact/i);
}));
test('reject traversal, hidden, absolute, reserved, duplicate and host-device names, unapproved fields, oversized content',()=>{
 for(const name of ['../a.js','folder/a.js','/tmp/a.js','a\\b.js','.secret.js','a..b.js','run.sh','image.svg','QA.json','Manifest.json','receipt.json','con.txt','COM1.js','a.js.']){
  assert.throws(()=>prepareCodeWorkbench({title:'x',files:[{name,content:'x'}]}),/name|file/i,name);
 }
 for(const input of [{...example(),publish:true},{title:'',files:example().files},{title:'x',files:[]},{title:'x',files:Array.from({length:9},(_,i)=>({name:'f'+i+'.txt',content:'x'}))},{title:'x',files:[{name:'a.js',content:'x'},{name:'A.js',content:'x'}]},{title:'x',files:[{name:'a.txt',content:'a'.repeat(262145)}]},{title:'x',files:[{name:'a.txt',content:'x\u0000'}]}])assert.throws(()=>prepareCodeWorkbench(input),/invalid|file|duplicate|size|bounded|text|title/i)
});
test('bad JavaScript or JSON rejected before any workspace write, ESM parsed without execution',()=>{
 assert.throws(()=>prepareCodeWorkbench({title:'x',files:[{name:'x.js',content:'const = ;'}]}),/syntax/i);
 assert.throws(()=>prepareCodeWorkbench({title:'x',files:[{name:'x.json',content:'{"invalid": }'}]}),/syntax/i);
 // A missing ESM dependency and thrown exception prove parser does not run/link supplied code.
 const a=prepareCodeWorkbench({title:'x',files:[{name:'x.js',content:'import x from "./missing.js"; throw Error("must not run"); export const y=1;'}]});assert.equal(a.qa.syntaxPassed,true);
});
test('suspicious indicators and absent HTML metadata explicitly require review, not security approval',()=>{
 const a=prepareCodeWorkbench({title:'x',files:[{name:'x.html',content:'<script src="https://example.invalid/a.js"></script><a href="javascript:alert(1)">link</a>'},{name:'a.js',content:'fetch("https://example.invalid"); eval("1");'}]});
 assert.equal(a.qa.syntaxPassed,true);assert.equal(a.qa.htmlMetadataPassed,false);assert.equal(a.qa.securityReviewed,false);assert.equal(a.qa.reviewRequired,true);
 assert(a.qa.flags.some(f=>f.id==='remote-reference'));assert(a.qa.flags.some(f=>f.id==='dynamic-code'));assert(a.qa.flags.some(f=>f.id==='active-script'));
});
test('tampering, changed prepared output and linked files fail closed; no overwrite',()=>fixture(({dataDir,taskId,root})=>{
 const a=prepareCodeWorkbench(example()),proof=writeCodeWorkbench({dataDir,taskId,prepared:a,confirmed:true});
 const altered=example();altered.files[1].content='const changed=true;';assert.throws(()=>writeCodeWorkbench({dataDir,taskId,prepared:prepareCodeWorkbench(altered),confirmed:true}),/verification|hash|artifact/i);
 linkSync(join(root,'code-delivery','app.js'),join(dataDir,'hardlink'));assert.throws(()=>verifyCodeWorkbench({dataDir,taskId,expected:proof}),/artifact|workspace/i);rmSync(join(dataDir,'hardlink'));
 renameSync(join(root,'code-delivery','app.js'),join(dataDir,'outside'));symlinkSync(join(dataDir,'outside'),join(root,'code-delivery','app.js'));assert.throws(()=>verifyCodeWorkbench({dataDir,taskId,expected:proof}),/artifact|workspace/i);
}));
test('tampered source ZIP or untrusted proof denied; damaged prepared package creates no output',()=>fixture(({dataDir,taskId,root})=>{
 const a=prepareCodeWorkbench(example());a.files['source.zip']=Buffer.from('tampered');assert.throws(()=>writeCodeWorkbench({dataDir,taskId,prepared:a,confirmed:true}),/verification|hash|artifact/i);assert.equal(existsSync(join(root,'code-delivery')),false);
 const proof=writeCodeWorkbench({dataDir,taskId,prepared:prepareCodeWorkbench(example()),confirmed:true});assert.throws(()=>verifyCodeWorkbench({dataDir,taskId,expected:{...proof,manifestSha256:'0'.repeat(64)}}),/verification|hash|artifact/i);
 writeFileSync(join(root,'code-delivery','source.zip'),'tampered');assert.throws(()=>readVerifiedCodeArtifact({dataDir,taskId,expected:proof,filename:'code-delivery/source.zip'}),/verification|hash|artifact/i);
}));
