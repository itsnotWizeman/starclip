// Explicit owner-reviewed local/private tool requests. The provider may select
// one predefined operation; this module only validates its proposal and never
// touches files, contacts, networks, accounts, or the owner's state.
import {createHash} from 'node:crypto';
import {INTEGRATION_ROUTES,integrationRequest} from './integration-catalog.mjs';
import {validateAuraToolArgs} from './aura-tool-handoff.mjs';
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const text=(max,min=1,pattern)=>({type:'string',minLength:min,maxLength:max,...(pattern===undefined?{}:{pattern})});
const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const array=(items,minItems,maxItems)=>({type:'array',items,minItems,maxItems});
const utf8=s=>Buffer.byteLength(s,'utf8');
const codeName='^[A-Za-z0-9][A-Za-z0-9._-]{0,90}\\.(?:html|css|js|json|md|txt)$';
const companyNumber='^\\d{8}$';
const emailPattern="^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+$";
const phonePattern='^(?:|\\+?[0-9][0-9(). -]{5,29}[0-9])$';
const deepFreeze=o=>{if(o&&typeof o==='object'&&!Object.isFrozen(o)){Object.freeze(o);Object.values(o).forEach(deepFreeze)}return o};
const specs=[
 ['[LOCAL TOOL: WEBSITE]','build_website','Prepare a private static website draft for the reviewed business. No live form, publication, external requests or client contact.',obj({
   companyName:text(120),companyNumber:text(8,8,companyNumber),area:text(120),headline:text(135),summary:text(600),
   services:array(obj({name:text(70),description:text(400)}),1,6),contact:obj({phone:text(32,0,phonePattern),email:text(180,0,'^(?:|'+emailPattern.slice(1,-1)+')$')}),
   about:text(1000,0),theme:{type:'string',enum:['ink','coast','sage']}
  })],
 ['[LOCAL TOOL: CODE]','build_code','Prepare a private code artifact bundle for download and inspection only. One to eight flat HTML, CSS, JavaScript, JSON, Markdown or text files; never execute commands or code.',obj({title:text(160),files:array(obj({name:text(96,1,codeName),content:text(262144,0)}),1,8)})],
 ['[LOCAL TOOL: COPY]','write_copy','Prepare private plain-text copy for the reviewed deliverable. No publication, sending or external action.',obj({title:text(160),content:text(65536)})],
 ['[AURA TOOL: PUBLIC RESEARCH]','request_public_research','Request an owner-reviewed public business research task. Use public sources only; never pass secrets, private data, personal contact records or authenticated resources.',obj({query:text(500),goal:text(500)})],
 ['[AURA TOOL: BUSINESS VERIFY]','request_business_verification','Verify the exact owner-reviewed registered company and publicly listed generic business contact. No contacting, guessing or personal data.',obj({companyNumber:text(8,8,companyNumber),companyName:text(160),goal:text(500)})],
 ['[AURA TOOL: SEO AUDIT]','request_seo_audit','Request an evidence-backed public SEO inspection of exactly the reviewed HTTPS URL. No authenticated pages, paid calls, edits or promises.',obj({url:text(1500),goal:text(500)})],
 ['[AURA TOOL: WEBSITE QA]','request_website_qa','Request public read-only website usability and accessibility inspection at exactly the reviewed HTTPS URL. No form submissions or state changes; report test limitations.',obj({url:text(1500),goal:text(500)})],
 ['[AURA TOOL: GITHUB REVIEW]','request_github_review','Request read-only public GitHub repository inspection of exactly the owner-reviewed repository URL. Never inspect private data, execute code, or write, comment or open pull requests.',obj({url:text(1500),goal:text(500)})],
 ['[AURA TOOL: OUTREACH DRAFT]','request_outreach_draft','Prepare an owner-reviewable email draft for the exact verified company and public generic business inbox supplied in the reviewed brief. No send, external transmission, guessed contacts or commitments.',obj({companyName:text(160),companyNumber:text(8,8,companyNumber),recipient:text(254,3,emailPattern),contactSource:text(1400),subject:text(180),body:text(6000)})]
];
export const LOCAL_TOOL_PROFILES=deepFreeze(specs.map(([marker,name,description,parameters])=>({marker,name,definition:{type:'function',function:{name,description,strict:true,parameters}},toolChoice:{type:'function',function:{name}}})));
export function localToolProfile(taskOrDescription){
 const value=typeof taskOrDescription==='string'?taskOrDescription:taskOrDescription?.description;
 if(typeof value!=='string')return null;
 const brief=value.trimStart();
 const profile=LOCAL_TOOL_PROFILES.find(p=>brief.startsWith(p.marker)&&(brief.length===p.marker.length||/\s/.test(brief[p.marker.length])))??null;
 if(profile&&/(?:^|\n)[ \t]*\[(?:(?:LOCAL|AURA) TOOL:|PUBLIC WEB RESEARCH\])/i.test(brief.slice(profile.marker.length)))return null;
 return profile;
}
function stableValue(value){if(Array.isArray(value))return value.map(stableValue);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stableValue(value[key])]));return value}
const canonical=value=>JSON.stringify(stableValue(value));
export function toolInvocationDigest(invocation){return createHash('sha256').update(canonical(invocation),'utf8').digest('hex')}
export function localToolFields(profile){
 const spec=LOCAL_TOOL_PROFILES.find(p=>p===profile||p.name===profile?.name&&p.marker===profile?.marker);
 if(!spec)throw TypeError('Unknown local tool profile');
 return {tools:[structuredClone(spec.definition)],tool_choice:structuredClone(spec.toolChoice),parallel_tool_calls:false};
}
export function isExactLocalToolPayload(payload){
 if(!Array.isArray(payload?.tools)||payload.tools.length!==1||payload.parallel_tool_calls!==false||payload.max_tool_calls!==undefined||payload.stop_server_tools_when!==undefined)return null;
 const profile=LOCAL_TOOL_PROFILES.find(p=>canonical(payload.tools[0])===canonical(p.definition)&&canonical(payload.tool_choice)===canonical(p.toolChoice));
 if(!profile||!Array.isArray(payload.messages)||payload.messages.length!==2||typeof payload.messages[1]?.content!=='string')return null;
 // The engine supplies the explicitly reviewed marker in the description, not in
 // untrusted dependency data. Match the leading description (or title then description).
 const content=payload.messages[1].content,index=content.indexOf('\n');
 const firstLine=localToolProfile(index<0?content:content.slice(0,index));
 const atStart=localToolProfile(content),afterTitle=index<0?null:localToolProfile(content.slice(index+1));
 if((firstLine&&!atStart)||(atStart&&atStart!==profile)||(afterTitle&&afterTitle!==profile)||(!atStart&&!afterTitle)||(atStart&&afterTitle))return null;
 const brief=(atStart?content:content.slice(index+1)).trimStart();
 if(!brief.slice(profile.marker.length).trim())return null;
 return profile;
}
// JSON.parse accepts duplicate object members; reject those, excessive nesting,
// enormous input, and trailing content before turning model data into tool args.
function parseStrictJson(raw){
 if(typeof raw!=='string'||utf8(raw)>320*1024||!raw.trim())throw Error('Invalid arguments');
 let i=0,nodes=0;
 function ws(){while(i<raw.length&&/[\x20\t\r\n]/.test(raw[i]))i++}
 function string(){
  if(raw[i]!=='"')throw Error('Expected string');
  const from=i++;
  while(i<raw.length){const c=raw[i++];if(c==='\\'){if(i>=raw.length)throw Error('Invalid escape');i++;continue}if(c==='"')return JSON.parse(raw.slice(from,i));}
  throw Error('Unclosed string');
 }
 function value(depth){
  if(depth>12||++nodes>256)throw Error('Too many argument nodes');ws();const c=raw[i];
  if(c==='"')return string();
  if(c==='{'){
   i++;ws();const entries=[],seen=new Set();
   if(raw[i]==='}'){i++;return Object.fromEntries(entries)}
   for(;;){ws();const k=string();if(seen.has(k))throw Error('Duplicate argument key');seen.add(k);ws();if(raw[i++]!==':')throw Error('Expected colon');entries.push([k,value(depth+1)]);ws();const sep=raw[i++];if(sep==='}')return Object.fromEntries(entries);if(sep!==',')throw Error('Invalid object separator')}
  }
  if(c==='['){
   i++;ws();const entries=[];if(raw[i]===']'){i++;return entries}
   for(;;){entries.push(value(depth+1));ws();const sep=raw[i++];if(sep===']')return entries;if(sep!==',')throw Error('Invalid array separator')}
  }
  // The allowlisted schema uses only strings, arrays, and objects.
  throw Error('Unsupported argument value');
 }
 const result=value(0);ws();if(i!==raw.length)throw Error('Trailing argument data');return result;
}
function matchesSchema(value,schema){
 if(schema.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype||
     Object.keys(value).length!==schema.required.length||schema.required.some(k=>!Object.hasOwn(value,k)))return false;
  return Object.entries(schema.properties).every(([k,s])=>matchesSchema(value[k],s));
 }
 if(schema.type==='array')return Array.isArray(value)&&value.length>=schema.minItems&&value.length<=schema.maxItems&&value.every(v=>matchesSchema(v,schema.items));
 if(schema.type!=='string'||typeof value!=='string'||controls.test(value)||Buffer.from(value,'utf8').toString('utf8')!==value)return false;
 if(schema.enum)return schema.enum.includes(value);
 return value.length>=schema.minLength&&value.length<=schema.maxLength&&(!schema.minLength||!!value.trim())&&(!schema.pattern||new RegExp(schema.pattern,'u').test(value));
}
function containsCredentials(value,apiKey){
 if(Array.isArray(value))return value.some(v=>containsCredentials(v,apiKey));
 if(value&&typeof value==='object')return Object.values(value).some(v=>containsCredentials(v,apiKey));
 if(typeof value!=='string')return true;
 const key=String(apiKey??'').trim();
 const token=/\b(?:sk-(?:or-v1-|proj-|svcacct-|ant-api\d+-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|hf_|AIza)[A-Za-z0-9_-]{12,}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/i;
 const pem=/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/i;
 const bearer=/\bAuthorization\s*[:=]\s*["']?Bearer\s+[A-Za-z0-9_.+/=-]{12,}/i;
 const assignment=/\b(?:[\w-]+[_-])?(?:api[_ -]?key|access[_ -]?token|auth[_ -]?token|client[_ -]?secret|secret[_ -]?key|password|passwd)\s*[:=]\s*(?:["'][^"'\r\n]{12,}["']|(?=[A-Za-z0-9_.+/!@$%&*=:-]*\d)(?=[A-Za-z0-9_.+/!@$%&*=:-]*[A-Za-z])[A-Za-z0-9_.+/!@$%&*=:-]{12,})/i;
 const userInfo=/https?:\/\/[^\s/@:]+:[^\s/@]+@/i;
 return (key&&value.includes(key))||token.test(value)||pem.test(value)||bearer.test(value)||assignment.test(value)||userInfo.test(value);
}
function noNewlines(value){if(Array.isArray(value))return value.every(noNewlines);if(value&&typeof value==='object')return Object.values(value).every(noNewlines);return typeof value==='string'&&!/[\r\n\t]/.test(value)}
function specialValid(name,args){
 if(name==='build_website')return noNewlines(args)&&!!(args.contact.phone.trim()||args.contact.email.trim())&&(args.about===''||!!args.about.trim());
 if(name==='build_code'){const size=args.files.reduce((n,f)=>n+utf8(f.content),0);return noNewlines(args.title)&&new Set(args.files.map(f=>f.name.toLowerCase())).size===args.files.length&&!args.files.some(f=>f.name.includes('..')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(f.name)||['qa.json','manifest.json','receipt.json'].includes(f.name.toLowerCase()))&&size>0&&size<=256*1024}
 if(name==='write_copy')return noNewlines(args.title)&&utf8(args.content)<=64*1024;
 if(Object.hasOwn(INTEGRATION_ROUTES,name)){validateAuraToolArgs('public_research',integrationRequest(name,args));return true;}
 if(name==='request_public_research'||name==='request_outreach_draft'){
  validateAuraToolArgs(name==='request_public_research'?'public_research':'outreach_draft',args);
  return true;
 }
 return false;
}
export function validateToolInvocation(choice,profile,{apiKey}={}){
 try{
  const spec=LOCAL_TOOL_PROFILES.find(p=>p.name===profile?.name&&p.marker===profile?.marker);
  const m=choice?.message;
  if(!spec||choice.error||choice.finish_reason!=='tool_calls'||m?.role!=='assistant'||m.refusal||m.function_call||!(m.content==null||typeof m.content==='string')||!Array.isArray(m.tool_calls)||m.tool_calls.length!==1)return null;
  const call=m.tool_calls[0];
  if(call?.type!=='function'||typeof call.id!=='string'||! /^[A-Za-z0-9_.:-]{1,160}$/.test(call.id)||call.function?.name!==spec.name)return null;
  const args=parseStrictJson(call.function.arguments);
  if(!matchesSchema(args,spec.definition.function.parameters)||!specialValid(spec.name,args)||containsCredentials(args,apiKey))return null;
  return {name:spec.name,args};
 }catch{return null}
}
