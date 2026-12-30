import { spawn } from 'node:child_process';
import { promises as fs, constants } from 'node:fs';
import path from 'node:path';

const OUTPUT_LIMIT = 1024 * 1024;
const PROMPT_LIMIT = 128 * 1024;
const DEFAULT_TIMEOUT = 300_000;
export class CodexRunnerError extends Error {}
const error = message => new CodexRunnerError(message);
function timeoutValue(env) {
  const n = Number(env.STARCLIP_CODEX_TIMEOUT_MS || DEFAULT_TIMEOUT);
  if (!Number.isSafeInteger(n) || n < 100 || n > 900_000) throw error('Invalid Codex timeout.');
  return n;
}
async function directory(value, label) {
  if (!value || !path.isAbsolute(value)) throw error(label + ' must be absolute.');
  const resolved = await fs.realpath(value);
  if (resolved !== path.resolve(value) || !(await fs.stat(resolved)).isDirectory()) throw error(label + ' must be a real, non-symlink directory.');
  return resolved;
}
async function executable(value) {
  if (!value || !path.isAbsolute(value)) throw error('Configure an absolute STARCLIP_CODEX_BIN.');
  const resolved = await fs.realpath(value);
  if (!(await fs.stat(resolved)).isFile()) throw error('Codex executable is not a regular file.');
  await fs.access(resolved, constants.X_OK);
  return resolved;
}
function processRun(bin, args, { cwd, env, input = '', timeout, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(error('Codex cancelled.'));
    const child = spawn(bin, args, { cwd, env, shell: false, detached: true, stdio: ['pipe','pipe','pipe'] });
    let finished = false, stopping = false, size = 0, stdout = [], stderr = [];
    const groupAlive=()=>{if(!child.pid)return false;try{process.kill(-child.pid,0);return true}catch(e){return e.code!=='ESRCH'}};
    const kill = sig => { if (child.pid) try { process.kill(-child.pid, sig); } catch {} };
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    function settle(err, value) {
      if (finished) return;
      finished = true; cleanup();
      err ? reject(err) : resolve(value);
    }
    function stop(message) {
      if (finished || stopping) return;
      stopping = true; kill('SIGTERM');
      // Do not settle before escalation; child group may continue after leader exits.
      clearTimeout(timer);
      setTimeout(()=>{
        kill('SIGKILL');let checks=0;
        const check=()=>{if(!groupAlive())return settle(error(message));if(++checks>=20)return settle(error(message+' Process-group termination unconfirmed; inspect before retry.'));setTimeout(check,100)};
        check();
      },500);
    }
    const abort = () => stop('Codex cancelled.');
    const timer = setTimeout(() => stop('Codex timed out.'), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    const gather = dest => chunk => {
      if (finished) return;
      size += chunk.length;
      if (size > OUTPUT_LIMIT) return stop('Codex output exceeded limit.');
      dest.push(chunk);
    };
    child.stdout.on('data', gather(stdout));
    child.stderr.on('data', gather(stderr));
    child.on('error', () => settle(error('Cannot start Codex executable.')));
    child.on('close', code => {if(stopping)return;if(groupAlive())return stop('Codex descendants still running.');settle(null,{code,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')})});
    child.stdin.on('error', () => {}); // EPIPE if CLI rejects input.
    child.stdin.end(input);
  });
}
export async function runCodex({task, agent, workspaceDir, signal, env = process.env}) {
  if (env.STARCLIP_MODE!=='codex'||env.STARCLIP_CODEX_ENABLED!=='1'||env.STARCLIP_CODEX_TRUSTED_SINGLE_USER!=='1'||env.OPENROUTER_API_KEY) throw error('Codex disabled. Trusted single-user opt-in, separate provider mode, and owner ChatGPT login required.');
  const [bin, root, cwd, codexHome] = await Promise.all([
    executable(env.STARCLIP_CODEX_BIN),
    directory(env.STARCLIP_WORKSPACE_ROOT, 'Workspace root'),
    directory(workspaceDir, 'Task workspace'),
    directory(env.STARCLIP_CODEX_HOME, 'Codex home'),
  ]);
  if (!cwd.startsWith(root + path.sep)) throw error('Task workspace must be below configured root.');
  if (codexHome === cwd || codexHome.startsWith(root + path.sep) || root.startsWith(codexHome + path.sep)) throw error('Codex home must be separate from task workspaces.');
  if (process.getuid?.() === 0) throw error('Codex runner must not run as root.');
  const title = typeof task === 'string' ? task : task?.title ?? '';
  const description = typeof task === 'string' ? '' : task?.description ?? task?.prompt ?? '';
  const instructions = typeof agent === 'string' ? agent : agent?.instructions ?? agent?.systemPrompt ?? '';
  if (typeof title !== 'string' || typeof description !== 'string' || typeof instructions !== 'string') throw error('Task and agent instructions must be text.');
  const prompt = ['Agent instructions:', instructions, 'Task title:', title, 'Task description:', description].join('\n');
  if (!(title.trim() || description.trim()) || Buffer.byteLength(prompt) > PROMPT_LIMIT) throw error('Missing or oversized Codex prompt.');
  // Positive allow-list: never forward API tokens, app session keys, proxies or arbitrary environment variables.
  const childEnv = {
    PATH: path.dirname(process.execPath) + ':/usr/local/bin:/usr/bin:/bin',
    HOME: path.dirname(codexHome), CODEX_HOME: codexHome,
    LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
  };
  const shared = { cwd, env: childEnv, signal };
  const auth = await processRun(bin, ['-c','forced_login_method="chatgpt"','login','status'], {...shared, timeout: 15_000});
  if (auth.code !== 0 || !/logged in (using|with) chatgpt/i.test(auth.stdout + '\n' + auth.stderr) ||
      /api key/i.test(auth.stdout + '\n' + auth.stderr)) throw error('Codex requires a verified ChatGPT login; API credentials are not accepted.');
  // Force OpenAI subscription auth. Ignore per-user config that could register another provider or MCP.
  const result = await processRun(bin, [
    '-a','never','-c','forced_login_method="chatgpt"',
    'exec','--ignore-user-config','--ephemeral','--sandbox','workspace-write',
    '-c','sandbox_workspace_write.network_access=false',
    '-c','model_provider="openai"','--skip-git-repo-check','--color','never','--json','-',
  ], {...shared, input:prompt, timeout:timeoutValue(env)});
  if (result.code !== 0) throw error('Codex failed (exit ' + (result.code ?? 'signal') + '). Check dedicated login, CLI compatibility and subscription allowance.');
  // Emit only final assistant text, not shell traces or internal tool events.
  let final = '';
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') final = event.item.text;
  }
  if (!final.trim()) throw error('Codex did not return final assistant text.');
  return {text:final,costMicros:0};
}
