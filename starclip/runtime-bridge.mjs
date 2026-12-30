// StarClip integration layer. Read-only server-side access to the upstream MIT runtime.
// No browser token vending, no task dispatch and no provider calls.
import {lstat, readFile} from 'node:fs/promises';
const money = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
const text = v => typeof v === 'string' ? v.slice(0, 100) : null;
function baseAddress(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port');
  return 'http://127.0.0.1:' + port;
}
async function tokenFromFile(file) {
  const st = await lstat(file);
  if (!st.isFile() || (st.mode & 0o037) || st.size > 256) throw new Error('Runtime token file must be private and regular');
  return (await readFile(file, 'utf8')).trim();
}
export function createRuntimeBridge({port, token, timeoutMs = 5000} = {}) {
  const base = baseAddress(port);
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) throw new Error('A 32-byte runtime token is required');
  async function get(route, parseJson = true) {
    const response = await fetch(base + route, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: {'x-starnet-token': token, origin: base}
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Runtime returned HTTP ' + response.status); }
    const reader = response.body.getReader(); const chunks = []; let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_000_000) throw new Error('Runtime response exceeds limit');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(()=>{}); }
    const body = Buffer.concat(chunks).toString('utf8');
    return parseJson ? JSON.parse(body) : body;
  }
  return Object.freeze({
    async snapshot() {
      if ((await get('/api/health', false)).trim() !== 'ok') throw new Error('Runtime is not healthy');
      const [history, budgets] = await Promise.all([
        get('/api/runs?agent=*&limit=20'), get('/api/budget/status')
      ]);
      if (!Array.isArray(history.runs) || !budgets.caps || !budgets.accounting) throw new Error('Unknown runtime response schema');
      const caps = Object.fromEntries(['perRun','perAgent','perDay','global'].map(k=>[k,money(budgets.caps[k])]));
      const accountingHealthy = budgets.accounting.complete === true && budgets.accounting.durable === true
        && budgets.accounting.unsettledRuns === 0 && budgets.accounting.damagedLines === 0;
      return {healthy: true, accountingHealthy, caps, paidAdmissionReady: false,
        dayUsd: money(budgets.day?.usd), globalUsd: money(budgets.global?.usd),
        liveRuns: money(budgets.live),
        runs: history.runs.slice(0,20).map(row=>({
          runId:text(row.runId), agentId:text(row.agentId), parentRunId:text(row.parentRunId),
          reason:text(row.reason), outcome:text(row.outcome), usd:money(row.usd)
        })),
        more: Boolean(history.nextCursor), snapshotAt: money(history.snapshotAt)};
    }
  });
}
if (import.meta.main) {
  try {
    const bridge = createRuntimeBridge({port:Number(process.env.STARCLIP_RUNTIME_PORT),token:await tokenFromFile(process.env.STARCLIP_RUNTIME_TOKEN_FILE)});
    console.log(JSON.stringify(await bridge.snapshot()));
  } catch (error) { console.error('Runtime probe failed: ' + error.message); process.exitCode = 1; }
}
