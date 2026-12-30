import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCodex } from './codex-runner.mjs';

async function fixture(t, script = '') {
  const root = await mkdtemp(path.join(os.tmpdir(),'starclip-fixture-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const work = path.join(root,'workspaces'), workspaceDir = path.join(work,'task1'), home = path.join(root,'codex');
  await mkdir(workspaceDir,{recursive:true}); await mkdir(home);
  const bin = path.join(root,'codex-bin');
  await writeFile(bin, '#!/usr/bin/env node\n' + `
const a=process.argv.slice(2);
if(a.includes('login')) { console.log('Logged in using ChatGPT'); process.exit(0); }
` + script,{mode:0o700});
  return {task:{title:'--dangerously-bypass-approvals-and-sandbox',description:'Create a report'},agent:{instructions:'Check results'},workspaceDir,env:{
    STARCLIP_MODE:'codex',STARCLIP_CODEX_TRUSTED_SINGLE_USER:'1',STARCLIP_CODEX_ENABLED:'1',STARCLIP_CODEX_BIN:bin,STARCLIP_WORKSPACE_ROOT:work,STARCLIP_CODEX_HOME:home,
    STARCLIP_CODEX_TIMEOUT_MS:'2000',OPENAI_API_KEY:'must-not-leak',
    PASSWORD:'must-not-leak',CUSTOM_PROVIDER_SECRET:'must-not-leak'
  }};
}

test('disabled by default',async()=>assert.rejects(runCodex({env:{}}),/disabled/));
test('real CLI-shaped fixture receives fixed arguments, no credentials, task via stdin',async t=>{
  const opts=await fixture(t,`
let p='';
process.stdin.on('data',c=>p+=c);
process.stdin.on('end',()=>{
  if(!a.includes('exec')||!a.includes('workspace-write')||!a.includes('never')||!a.includes('--json')||!a.includes('--ignore-user-config')||a.includes('--dangerously-bypass-approvals-and-sandbox'))process.exit(11);
  if(Object.values(process.env).includes('must-not-leak') || !p.includes('--dangerously-bypass-approvals-and-sandbox'))process.exit(12);
  console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',text:'secret trace'}}));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Done'}}));
});
`);
  assert.deepEqual(await runCodex(opts),{text:'Done',costMicros:0});
});
test('relative executable fails closed', async t=>{
  const o=await fixture(t);o.env.STARCLIP_CODEX_BIN='codex';await assert.rejects(runCodex(o),/absolute/);
});
test('workspace escape and symlink denied', async t=>{
  const o=await fixture(t);
  await assert.rejects(runCodex({...o,workspaceDir:o.env.STARCLIP_CODEX_HOME}),/below configured root/);
  const link=path.join(o.env.STARCLIP_WORKSPACE_ROOT,'link');
  await symlink(o.workspaceDir,link,'dir');
  await assert.rejects(runCodex({...o,workspaceDir:link}),/non-symlink/);
});
test('API login rejected', async t=>{
  const o=await fixture(t);
  await writeFile(o.env.STARCLIP_CODEX_BIN,'#!/usr/bin/env node\nconsole.log("Logged in using an API key");\n');
  await assert.rejects(runCodex(o),/verified ChatGPT login/);
});
test('failed CLI, excessive output, missing final text, timeout and cancellation',async t=>{
  const o=await fixture(t,'process.exit(13);');
  await assert.rejects(runCodex(o),/failed/);
  await writeFile(o.env.STARCLIP_CODEX_BIN,'#!/usr/bin/env node\nif(process.argv.includes("login")) console.log("Logged in using ChatGPT"); else console.log("x".repeat(2*1024*1024));');
  await assert.rejects(runCodex(o),/output exceeded/);
  await writeFile(o.env.STARCLIP_CODEX_BIN,'#!/usr/bin/env node\nif(process.argv.includes("login")) console.log("Logged in using ChatGPT"); else console.log("{}");');
  await assert.rejects(runCodex(o),/final assistant text/);
  await writeFile(o.env.STARCLIP_CODEX_BIN,'#!/usr/bin/env node\nif(process.argv.includes("login")) console.log("Logged in using ChatGPT"); else setInterval(()=>{},1000);');
  o.env.STARCLIP_CODEX_TIMEOUT_MS='100';await assert.rejects(runCodex(o),/timed out/);
  const ctrl=new AbortController();o.signal=ctrl.signal;
  setTimeout(()=>ctrl.abort(),100);
  await assert.rejects(runCodex(o),/cancelled/);
});
