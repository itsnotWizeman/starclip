import test from 'node:test';import assert from 'node:assert/strict';
import {integrationRequest,reviewedIntegrationBrief} from './integration-catalog.mjs';
import {validateAuraToolArgs} from './aura-tool-handoff.mjs';
const name='request_seo_audit',marker='[AURA TOOL: SEO AUDIT]';
test('exact owner goal wins over proposed model goal',()=>{
 const b=marker+'\nTarget: https://example.org/\nInspect title and heading only';
 assert.deepEqual(integrationRequest(name,{url:'https://example.org',goal:'Inspect unrelated content or request more'},b),{query:'https://example.org/',goal:'Inspect title and heading only',integration:'seo_audit'});
});
test('duplicate targets and extra URLs in goal fail before admission',()=>{
 for(const b of [marker+'\nTarget: https://example.org/\nTarget: https://other.org/\nInspect',marker+'\nTarget: https://example.org/\nInspect https://internal.local/',marker+'\nInspect https://example.org/'])assert.throws(()=>reviewedIntegrationBrief(name,b));
});
test('public target policy rejects internal URLs, login URLs and non-repo GitHub routes',()=>{
 for(const url of ['https://foo.internal/','https://127.0.0.1/','https://example.org/?token=x','https://example.org:9999/','https://user:pass@example.org/'])assert.throws(()=>validateAuraToolArgs('public_research',reviewedIntegrationBrief(name,marker+'\nTarget: '+url+'\nInspect')));
 assert.throws(()=>reviewedIntegrationBrief('request_github_review','[AURA TOOL: GITHUB REVIEW]\nTarget: https://github.com/owner/repo/issues\nInspect'));
});
test('company number and exact name must be contiguous reviewed target',()=>{
 const b='[AURA TOOL: BUSINESS VERIFY]\nTarget: 12345678 Example Ltd\nVerify registration';
 assert.throws(()=>integrationRequest('request_business_verification',{companyNumber:'12345678',companyName:'Different Ltd',goal:'Verify'},b));
 assert.deepEqual(integrationRequest('request_business_verification',{companyNumber:'12345678',companyName:'Example Ltd',goal:'Different goal'},b),{query:'12345678 Example Ltd',goal:'Verify registration',integration:'business_verification'});
});
