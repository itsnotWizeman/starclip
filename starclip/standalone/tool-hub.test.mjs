import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getToolHub} from './tool-hub.mjs';
import {LOCAL_TOOL_PROFILES} from './local-tool-profile.mjs';
import {pdfExtractionAvailable} from './document-workbench.mjs';
const state={localTools:true,auraToolRequests:true,auraIntegrationRequests:true,publicWebResearch:true};
const by=(hub,id)=>hub.tools.find(t=>t.id===id);
test('capability manifest reflects all exact profiles and stable digest',()=>{
 const hub=getToolHub({instance:state});
 for(const profile of LOCAL_TOOL_PROFILES){
  const entry=by(hub,profile.name);assert(entry);
  assert.equal(entry.marker,profile.marker);
  assert.deepEqual(entry.schema,profile.definition.function.parameters);
  assert.equal(entry.arbitraryExecution,false);assert.equal(entry.externalWrite,false);
 }
 assert.match(hub.digest,/^[a-f0-9]{64}$/);assert.equal(hub.digest,getToolHub().digest);
 assert.equal(hub.tools.length,new Set(hub.tools.map(t=>t.id)).size);
 hub.tools[0].schema.properties.changed={};
 assert.equal(getToolHub().tools[0].schema.properties.changed,undefined);
});
test('route status distinguishes disabled, held, owner-reviewed, pairing unknown and PDF availability',()=>{
 const enabled=getToolHub({instance:state});
 assert.equal(by(enabled,'build_code').status,'review_required');
 assert.equal(by(enabled,'request_business_verification').status,'pairing_unverified');
 assert.equal(by(enabled,'provider_public_web').status,'review_required');
 assert.equal(by(enabled,'document_analyze').status,'available');
 assert.equal(by(enabled,'document_analyze').providerCallRequired,false);
 assert.equal(by(enabled,'document_pdf_extract').status,pdfExtractionAvailable()?'available':'unavailable');
 assert.equal(by(enabled,'export_verified_text').status,'probe_required');
 const held=getToolHub({instance:{...state,dispatchHeld:true,artifactTools:{ready:true}},auraConnected:true});
 assert.equal(by(held,'build_code').status,'held');assert.equal(by(held,'request_seo_audit').status,'held');
 assert.equal(by(held,'document_analyze').status,'available');assert.equal(by(held,'export_verified_text').status,'available');
 assert.equal(by(getToolHub({instance:state,auraConnected:true}),'request_website_qa').connection,'scope_verified');
 assert.equal(by(getToolHub(), 'build_code').status,'disabled');
});
test('registry never leaks supplied secrets or trusts arbitrary routes',()=>{
 const hub=getToolHub({instance:{...state,apiKey:'PRIVATESECRET',artifactTools:{ready:true,proof:'PRIVATEPROOF'}}});
 const raw=JSON.stringify(hub);assert(!raw.includes('PRIVATESECRET'));assert(!raw.includes('PRIVATEPROOF'));
 assert(hub.tools.every(t=>t.externalWrite===false&&t.arbitraryExecution===false));
});
