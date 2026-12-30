// Read-only capability registry. Uses the exact existing profile definitions
// so a documented tool cannot silently drift from its reviewed invocation.
// Capability presence is not connection, authentication, or an execution grant.
import {createHash} from 'node:crypto';
import {LOCAL_TOOL_PROFILES} from './local-tool-profile.mjs';
import {INTEGRATION_ROUTES} from './integration-catalog.mjs';
import {PUBLIC_WEB_MARKER,WEB_SEARCH_LIMIT,webTool} from './public-web.mjs';
import {DOCUMENT_MAX_BYTES,pdfExtractionAvailable} from './document-workbench.mjs';
export const TOOL_HUB_VERSION=1;
const details=Object.freeze({
 build_website:{title:'Private website draft',category:'creation',permission:'reviewed_local_artifact',effect:'private_artifact'},
 build_code:{title:'Private code bundle',category:'creation',permission:'reviewed_local_artifact',effect:'private_artifact'},
 write_copy:{title:'Private written copy',category:'creation',permission:'reviewed_local_artifact',effect:'private_artifact'},
 request_public_research:{title:'Public research handoff',category:'research',permission:'reviewed_public_read',effect:'scoped_handoff'},
 request_business_verification:{title:'Public business verification',category:'business',permission:'reviewed_public_read',effect:'scoped_handoff'},
 request_seo_audit:{title:'Public SEO audit',category:'research',permission:'reviewed_public_read',effect:'scoped_handoff'},
 request_website_qa:{title:'Public website QA',category:'quality',permission:'reviewed_public_read',effect:'scoped_handoff'},
 request_github_review:{title:'Public repository review',category:'quality',permission:'reviewed_public_read',effect:'scoped_handoff'},
 request_outreach_draft:{title:'Private outreach draft handoff',category:'business',permission:'reviewed_private_draft',effect:'scoped_handoff'}
});
const manifest=Object.freeze([
 ...LOCAL_TOOL_PROFILES.map(profile=>{
  const d=details[profile.name];if(!d)throw Error('Tool hub missing exact profile metadata');
  const route=d.effect==='scoped_handoff'?'aura_handoff':'local_artifact';
  return {id:profile.name,title:d.title,category:d.category,permission:d.permission,effect:d.effect,route,marker:profile.marker,providerCallRequired:true,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,...(INTEGRATION_ROUTES[profile.name]?{integration:INTEGRATION_ROUTES[profile.name]}:{}),schema:profile.definition.function.parameters,description:profile.definition.function.description};
 }),
 {id:'provider_public_web',title:'Capped provider public research',category:'research',permission:'reviewed_public_read',effect:'public_read',route:'provider',marker:PUBLIC_WEB_MARKER,providerCallRequired:true,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,schema:webTool(),maxToolCalls:WEB_SEARCH_LIMIT,description:'Explicit reviewed public-web brief; provider-capped search and returned citations. No private account access or state changes.'},
 {id:'document_analyze',title:'Private document analysis',category:'analysis',permission:'owner_supplied_local_read',effect:'private_analysis',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,schema:{type:'object',additionalProperties:false,required:['filename','content','encoding'],properties:{filename:{type:'string',maxLength:128},content:{type:'string',maxLength:Math.ceil(DOCUMENT_MAX_BYTES/3)*4},encoding:{enum:['utf8','base64']}}},formats:['txt','md','markdown','csv','json'],maxInputBytes:DOCUMENT_MAX_BYTES,description:'Local text, Markdown, CSV and JSON analysis: bounded stats and excerpt, SHA-256 of exact input bytes. No provider request.'},
 {id:'document_pdf_extract',title:'Private PDF text extraction',category:'analysis',permission:'owner_supplied_local_read',effect:'private_analysis',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,schema:{type:'object',additionalProperties:false,required:['filename','content','encoding'],properties:{filename:{type:'string',maxLength:128,pattern:'\\.[Pp][Dd][Ff]$'},content:{type:'string',maxLength:Math.ceil(DOCUMENT_MAX_BYTES/3)*4},encoding:{const:'base64'}}},formats:['pdf'],maxInputBytes:DOCUMENT_MAX_BYTES,description:'Optional fixed system PDF extraction, bounded time and output. No OCR or layout guarantee, no provider.'},
 {id:'research_citation_registry',title:'Research citation registry',category:'research',permission:'owner_reviewed_local_read',effect:'private_analysis',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,description:'Compile exact public source references into a deduplicated claim registry. No source fetching or factual verification.'},
 {id:'independent_council_draft',title:'Independent council draft',category:'coordination',permission:'owner_reviewed_draft',effect:'private_draft',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,description:'Draft two or three independent advisor nodes and optional synthesis. Actual execution separately reviewed and budgeted.'},
 {id:'mission_acceptance',title:'Mission acceptance evidence',category:'quality',permission:'owner_reviewed_evidence',effect:'private_record',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,description:'Exact revision and trusted artifact/receipt acceptance gate; no automatic model retry.'},
 {id:'execution_trace',title:'Private execution trace',category:'quality',permission:'owner_local_read',effect:'private_analysis',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:false,description:'Metadata-only task status, measured timing, cost and receipt references; no raw prompts or replay execution.'},
 {id:'improvement_lab',title:'Controlled improvement lab',category:'quality',permission:'owner_reviewed_evidence',effect:'private_record',route:'owner_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,description:'Compare verified baseline/candidate and separate holdout cases. Advisory decisions only; no self-modification.'},
 {id:'export_verified_text',title:'Verified text result export',category:'delivery',permission:'owner_confirmed_private_export',effect:'private_artifact',route:'isolated_local',providerCallRequired:false,arbitraryExecution:false,externalWrite:false,ownerReviewRequired:true,schema:{type:'object',required:['confirmed'],properties:{confirmed:{const:true}},additionalProperties:false},description:'Existing isolated artifact export for an eligible verified provider result; containment probe must pass first.'}
]);
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const digest=createHash('sha256').update(JSON.stringify(stable({version:TOOL_HUB_VERSION,tools:manifest}))).digest('hex');

function current(tool,instance,auraConnected){
 if(tool.route==='owner_local'){
  const native=['research_citation_registry','independent_council_draft','mission_acceptance','execution_trace','improvement_lab'].includes(tool.id);const available=native?instance.missionControl===true:tool.id!=='document_pdf_extract'||pdfExtractionAvailable();
  return {status:available?'available':'unavailable',connection:'local',reason:available?'Private local capability; explicit owner scope applies.':native?'Mission Control runtime not confirmed.':'Fixed system PDF text extractor not available.'};
 }
 if(tool.route==='isolated_local'){
  const checked=instance.artifactTools?.ready===true,checking=instance.artifactTools?.checking===true;
  return {status:checked?'available':checking?'checking':'probe_required',connection:'local',reason:checked?'Containment probe passed; eligible export requires owner confirmation.':'Run the existing owner-confirmed containment probe first.'};
 }
 const enabled=tool.route==='provider'?instance.publicWebResearch===true:tool.route==='aura_handoff'?(tool.integration?instance.auraIntegrationRequests===true:instance.auraToolRequests===true):instance.localTools===true;
 const connection=tool.route==='aura_handoff'?(auraConnected===true?'scope_verified':'pairing_unverified'):'provider_configured';
 if(!enabled)return {status:'disabled',connection:tool.route==='aura_handoff'?connection:'not_configured',reason:'Required reviewed route is not enabled.'};
 if(instance.dispatchHeld===true)return {status:'held',connection,reason:'Dispatch is held; this route requires a provider admission.'};
 if(tool.route==='aura_handoff'&&auraConnected!==true)return {status:'pairing_unverified',connection,reason:'The route can create a reviewed handoff; completion requires independently verified Aura claim scope.'};
 return {status:'review_required',connection,reason:'Route is enabled; exact owner review and execution admission still required.'};
}
export function getToolHub({instance={},auraConnected=false}={}){
 return {version:TOOL_HUB_VERSION,digest,tools:manifest.map(tool=>({...structuredClone(tool),...current(tool,instance,auraConnected)})),scopeNote:'Registry is capabilities only. It never installs packages, exposes credentials, grants access, fetches arbitrary URLs, or executes code. Aura completion and provider admissions remain independently guarded.'};
}
