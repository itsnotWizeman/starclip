import {createHash} from 'node:crypto';

// MindSearch-inspired, independent citation registry. Pure, bounded and local:
// this checks references and URL syntax, never opens sources, validates truth,
// invokes tools or executes directions embedded in evidence.
const LIMITS=Object.freeze({nodes:12,sourcesPerNode:8,claimsPerNode:12,refsPerClaim:8,excerptChars:1000,totalBytes:128*1024});
const ID=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const MAGIC=/^(?:__proto__|constructor|prototype)$/i;
const SECRET=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-or-v1-|sk-proj-|ghp_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]+|\b(?:sk-|hf_|AIza)[A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:password|passphrase|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|client[ _-]?secret|authorization|credential|cookie|private[ _-]?key)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{12,})/i;
const TOKEN_KEY=/(?:token|secret|passw|signature|session|auth|api[_ -]?key|private[_ -]?key|credential|cookie)/i;
const CONTROL=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const sha=s=>createHash('sha256').update(s).digest('hex');
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
function fields(x,keys,label){if(!plain(x)||Object.keys(x).some(k=>!keys.includes(k)))throw err('Invalid '+label);}
function id(x,label){if(typeof x!=='string'||!ID.test(x)||MAGIC.test(x))throw err('Invalid '+label);return x;}
function text(x,label,max,optional=false){if(x===undefined&&optional)return '';if(typeof x!=='string')throw err('Invalid '+label);const s=x.normalize('NFC').trim(),v=s.normalize('NFKC');if((!s&&!optional)||s.length>max||CONTROL.test(v)||SECRET.test(v))throw err('Invalid or credential-like '+label);return s;}
function list(x,label,min,max){if(!Array.isArray(x)||x.length<min||x.length>max)throw err(`Invalid ${label}: expected ${min}–${max}`);return x;}
function decode(x){try{return decodeURIComponent(x)}catch{throw err('Invalid source URL encoding')}}
export function canonicalResearchUrl(raw){
 if(typeof raw!=='string'||raw.length>1500||raw!==raw.trim()||!/^https?:\/\/[^/\s]/i.test(raw)||/[\\\x00-\x20\x7f]/.test(raw))throw err('Invalid public source URL');
 let u;try{u=new URL(raw)}catch{throw err('Invalid public source URL')}
 const host=u.hostname.toLowerCase().replace(/\.$/,'');
 // Require DNS-shaped public-looking host; no IP literals, internal suffixes,
 // custom ports, URL credentials or token-like query/fragment data. A caller
 // performing an actual retrieval must independently guard DNS and redirects.
 if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port||
  !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i.test(host)||
  /(?:^|\.)(?:localhost|local|internal|corp|home|test|invalid|example|onion)$/i.test(host)||
  [...u.searchParams].some(([k,v])=>TOKEN_KEY.test(k)||SECRET.test(v.normalize('NFKC')))||
  SECRET.test(decode(u.pathname).normalize('NFKC'))||SECRET.test(decode(u.hash).normalize('NFKC'))||
  /(?:^|[&#?])(?:token|secret|password|signature|session|auth|access_token|api_key)=/i.test(decode(u.hash)))throw err('Invalid or credential-like public source URL');
 u.hostname=host;
 // Fragments identify locations inside a page, not distinct page resources.
 // Preserve exact normalized location URLs in the registry; never sort/drop
 // query parameters as they may be semantically significant.
 const locationUrl=u.href;u.hash='';return {url:u.href,locationUrl};
}
function boundSize(input){let s;try{s=JSON.stringify(input)}catch{throw err('Research evidence must be serializable')};if(typeof s!=='string'||Buffer.byteLength(s,'utf8')>LIMITS.totalBytes)throw err('Research evidence exceeds input capacity');}
export function compileResearchEvidence(input){
 fields(input,['nodes'],'research evidence input');boundSize(input);
 const nodes=list(input.nodes,'research nodes',1,LIMITS.nodes),nodeIDs=new Set(),registry=new Map(),claims=[],summary=[];
 for(const raw of nodes){
  fields(raw,['id','question','sources','claims'],'research node');const nodeId=id(raw.id,'research node ID'),question=text(raw.question,'research question',500);
  if(nodeIDs.has(nodeId.toLowerCase()))throw err('Duplicate research node ID');nodeIDs.add(nodeId.toLowerCase());
  const sources=list(raw.sources,'node sources',0,LIMITS.sourcesPerNode),local=new Map(),localIDs=new Set();
  for(const s of sources){
   fields(s,['id','url','title','excerpt'],'research source');const localId=id(s.id,'local source ID');
   if(localIDs.has(localId.toLowerCase()))throw err('Duplicate local source ID');localIDs.add(localId.toLowerCase());
   const {url,locationUrl}=canonicalResearchUrl(s.url),title=text(s.title,'source title',220),excerpt=text(s.excerpt,'source excerpt',LIMITS.excerptChars,true),globalId='source-'+sha(url);
   const loc={nodeId,localSourceId:localId,url:locationUrl,title,excerpt};
   if(!registry.has(url))registry.set(url,{id:globalId,url,locations:[]});registry.get(url).locations.push(loc);
   local.set(localId,{globalId,url:locationUrl});
  }
  const seenClaims=new Set();for(const rawClaim of list(raw.claims,'node claims',0,LIMITS.claimsPerNode)){
   fields(rawClaim,['text','sourceIds'],'research claim');const claimText=text(rawClaim.text,'claim text',1000),refs=list(rawClaim.sourceIds,'claim source references',1,LIMITS.refsPerClaim);
   const seenRefs=new Set(),citations=[];
   for(const rawRef of refs){const ref=id(rawRef,'claim source reference');if(seenRefs.has(ref))throw err('Duplicate claim source reference');seenRefs.add(ref);const s=local.get(ref);if(!s)throw err(`Unresolved claim source reference in node ${nodeId}`,409);citations.push({sourceId:s.globalId,localSourceId:ref,url:s.url});}
   citations.sort((a,b)=>cmp(a.localSourceId,b.localSourceId));
   const globalRefs=[...new Set(citations.map(c=>c.sourceId))].sort(cmp),claimId='claim-'+sha(JSON.stringify([nodeId,claimText,globalRefs]));
   if(seenClaims.has(claimId))throw err('Duplicate claim in research node');seenClaims.add(claimId);
   claims.push({id:claimId,nodeId,text:claimText,sourceIds:globalRefs,citations});
  }
  summary.push({id:nodeId,question,sourceIds:[...new Set([...local.values()].map(s=>s.globalId))].sort(cmp),claimCount:raw.claims.length});
 }
 const sources=[...registry.values()].sort((a,b)=>cmp(a.id,b.id));for(const source of sources){source.locations.sort((a,b)=>cmp(a.nodeId,b.nodeId)||cmp(a.localSourceId,b.localSourceId));source.title=source.locations[0].title;}
 const result={version:1,kind:'research_citation_registry',nodes:summary.sort((a,b)=>cmp(a.id,b.id)),sources,claims:claims.sort((a,b)=>cmp(a.nodeId,b.nodeId)||cmp(a.id,b.id)),unresolved:[],referencesValidated:true,sourceAccess:'not_checked',factualTruth:'not_verified'};
 return {...result,digest:sha(JSON.stringify(result))};
}
export const RESEARCH_EVIDENCE_LIMITS=LIMITS;
