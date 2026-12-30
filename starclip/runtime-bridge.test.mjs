import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createRuntimeBridge} from './runtime-bridge.mjs';
const require = createRequire(import.meta.url);
const {SidecarFixture} = require('../test/helpers/sidecar-fixture.js');
const fixture = SidecarFixture.create({prefix:'starclip-bridge-',env:{
  STARNET_OPENROUTER_BASE:'http://127.0.0.1:1', SKYNET_OPENROUTER_BASE:'http://127.0.0.1:1',
  STARNET_CRON_ENABLED:'0',SKYNET_CRON_ENABLED:'0',STARNET_NIGHTSHIFT_ENABLED:'0',
  STARNET_CLOUD_URL:'',STARNET_CREDITS_URL:'',STARNET_LIVE_PRICES:'0'
}});
fixture.env.HOME=fixture.profile; fixture.env.USERPROFILE=fixture.profile;
try {
  await fixture.start();
  assert.throws(()=>createRuntimeBridge({port:0,token:fixture.token}),/loopback/);
  assert.throws(()=>createRuntimeBridge({port:fixture.port,token:'secret'}),/32-byte/);
  const snapshot=await createRuntimeBridge({port:fixture.port,token:fixture.token}).snapshot();
  assert.equal(snapshot.healthy,true); assert.equal(snapshot.paidAdmissionReady,false);
  assert.equal(snapshot.dayUsd,0);assert.deepEqual(snapshot.runs,[]);
  assert.equal(snapshot.accountingHealthy,true);
  await assert.rejects(createRuntimeBridge({port:fixture.port,token:'0'.repeat(64)}).snapshot(),/HTTP 403/);
  assert.ok(!JSON.stringify(snapshot).includes(fixture.token));
  console.log('StarClip bridge: real headless runtime, authenticated history, budget, denial and redaction passed');
} finally {await fixture.dispose();}
