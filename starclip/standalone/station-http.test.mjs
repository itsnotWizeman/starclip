import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStarclipServer} from './server.mjs';
test('station shell only serves explicit public HTML and scripts, with private fleet API',async()=>{
 const root=await mkdtemp(join(tmpdir(),'starclip-station-http-')),publicDir=join(root,'public');
 await mkdir(join(publicDir,'station','vendor'),{recursive:true});
 await writeFile(join(publicDir,'station','index.html'),'<html><script src="boot.js"></script></html>');
 await writeFile(join(publicDir,'station','boot.js'),'const stationBoot = true;');
 await writeFile(join(publicDir,'station','vendor','world.js'),'const fakeWorld = true;');
 await writeFile(join(publicDir,'station','secret.txt'),'not public');
 const s=createStarclipServer({engine:{},password:'station-fixture-password',publicDir,dataDir:root});
 await new Promise(ok=>s.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+s.address().port;
 try{
  const page=await fetch(base+'/station/');assert.equal(page.status,200);assert.match(await page.text(),/boot\.js/);
  assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
  assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
  assert.equal((await fetch(base+'/station/boot.js')).status,200);
  const js=await fetch(base+'/station/vendor/world.js?v=1.1.0',{headers:{'Accept-Encoding':'gzip'}});assert.equal(js.status,200);assert.match(js.headers.get('cache-control'),/immutable/);assert.equal(js.headers.get('content-encoding'),'gzip');assert.equal(await js.text(),'const fakeWorld = true;');
  assert.equal((await fetch(base+'/station/vendor/world.js')).status,200);
  for(const uri of ['/station/secret.txt','/station/vendor/not-present.js','/station/%2e%2e/secret.txt','/station/vendor/../private.js'])assert.equal((await fetch(base+uri)).status,404);
  assert.equal((await fetch(base+'/api/fleet')).status,401);
 }finally{await new Promise(ok=>s.close(ok));await rm(root,{recursive:true,force:true})}
});
