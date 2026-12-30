// Creates a StarClip-specific headless patch in a NEW staging source tree.
// Upstream source is never modified unless --apply is explicit. Node 24+.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const source=path.resolve(process.argv[2]||'sidecar/index.js');
if(path.basename(source)!=='index.js'||path.basename(path.dirname(source))!=='sidecar')throw Error('Expected staging sidecar/index.js');
const original=fs.readFileSync(source,'utf8');
const markers=['const server = http.createServer((req, res) => {\n','const holding = http.createServer((req, res) => {\n'];
const patch=`  // STARCLIP_HEADLESS_GATE v2 — do not vend the station launch secret via the desktop frontend.
  if (['read-only','pilot'].includes(process.env.STARCLIP_HEADLESS_MODE)) {
    const url = String(req.url || '');
    const pathname = url.split('?')[0];
    const allowed = ['/api/health','/api/runs','/api/budget/status'];
    const permitted = (req.method === 'GET' && allowed.includes(pathname)) ||
      (process.env.STARCLIP_HEADLESS_MODE === 'pilot' && req.method === 'POST' && url === '/api/run');
    if (!permitted || !apiauth.apiTokenOk(req, API_TOKEN)) {
      res.writeHead(403, {'Content-Type':'text/plain','Cache-Control':'no-store'});
      return res.end('StarClip headless: forbidden');
    }
  }
`;
if(original.includes('STARCLIP_HEADLESS_GATE v2')) {console.log('Headless gate already present');process.exit(0)}
let patched=original;
for (const marker of markers) {
  if(patched.split(marker).length!==2)throw Error('Upstream entrypoint changed; review before applying');
  patched=patched.replace(marker,marker+patch);
}
if(process.argv[3]!=='--apply') {console.log('Dry run: would add authenticated headless route gate. No file changed.');process.exit(0)}
const bak=source+'.starclip-original';
fs.writeFileSync(bak,original,{flag:'wx',mode:0o600});
const tmp=source+'.starclip-next';
fs.writeFileSync(tmp,patched,{flag:'wx',mode:0o644});
// Root install uses umask 077; the staged code must remain readable by the service UID.
fs.chmodSync(tmp,0o644);
fs.renameSync(tmp,source);
console.log('Authenticated headless gate applied; original sha256 '+crypto.createHash('sha256').update(original).digest('hex'));
