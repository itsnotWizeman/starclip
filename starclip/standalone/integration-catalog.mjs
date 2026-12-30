// Public read-only integration routes. No credential storage, direct requests,
// arbitrary MCP invocation, private connector data, or writes are permitted here.
export const INTEGRATION_ROUTES=Object.freeze({request_business_verification:'business_verification',request_seo_audit:'seo_audit',request_website_qa:'website_qa',request_github_review:'github_review'});
export function normalizePublicTarget(raw,route){
 if(typeof raw!=='string'||raw.length>1500)throw Error('Invalid exact target');
 const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.search)throw Error('Use an exact public HTTPS URL without query, credentials, custom port or fragment');
 if(route==='github_review'&&(u.hostname!=='github.com'||!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(u.pathname)))throw Error('Use an exact public github.com/owner/repository URL');
 return u.href;
}
function normalize(name,args){
 const integration=INTEGRATION_ROUTES[name];if(!integration)throw Error('Unsupported integration');
 if(typeof args.goal!=='string'||!args.goal.trim()||args.goal.length>500)throw Error('Invalid bounded goal');
 if(integration==='business_verification'){
  if(typeof args.companyNumber!=='string'||!/^\d{8}$/.test(args.companyNumber)||typeof args.companyName!=='string'||!args.companyName.trim()||args.companyName.length>160)throw Error('Supply the exact 8-digit company number and company name');
  return {query:`${args.companyNumber} ${args.companyName.trim()}`,goal:args.goal.trim(),integration};
 }
 return {query:normalizePublicTarget(args.url,integration),goal:args.goal.trim(),integration};
}
// The single Target line and remaining bounded owner goal are authoritative.
// Other URLs are disallowed; not even a valid model-selected alternative can widen scope.
export function reviewedIntegrationBrief(name,brief){
 const lines=String(brief).trim().split(/\r?\n/),targets=lines.slice(1).filter(x=>/^\s*Target:/i.test(x));
 if(targets.length!==1)throw Error('Enter one exact Target: line');
 const raw=targets[0].replace(/^\s*Target:\s*/i,'').trim(),goal=lines.slice(1).filter(x=>!/^\s*Target:/i.test(x)).join('\n').trim();
 if(/(?:https?:\/\/|www\.)/i.test(goal))throw Error('Do not include extra URLs in the integration goal');
 if(INTEGRATION_ROUTES[name]==='business_verification'){
  const pair=raw.match(/^(\d{8})\s+(.{1,160})$/);if(!pair)throw Error('Use Target: 12345678 Exact Limited Company Name');
  return normalize(name,{companyNumber:pair[1],companyName:pair[2],goal});
 }
 return normalize(name,{url:raw,goal});
}
export function integrationRequest(name,args,reviewedBrief){
 const proposed=normalize(name,args);if(reviewedBrief===undefined)return proposed;
 const approved=reviewedIntegrationBrief(name,reviewedBrief);
 if(approved.query.toLowerCase()!==proposed.query.toLowerCase()||(approved.integration!=='business_verification'&&approved.query!==proposed.query))throw Error('Model integration target differs from exact owner-reviewed target');
 return approved; // provider goal is never new authority
}
