import {verifyCodeWorkbench,readVerifiedCodeArtifact} from './code-workbench.mjs';
import {verifyTextWorkbench,readVerifiedTextArtifact,TEXT_WORKBENCH_FILE_NAMES} from './text-workbench.mjs';
import {createSalesPipeline} from './sales-pipeline.mjs';
import {prepareWebsiteWorkbench,verifyWebsiteWorkbench,readVerifiedWebsiteArtifact,WEB_WORKBENCH_FILE_NAMES} from './website-workbench.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {promisify} from 'node:util';
import {readFile,stat,mkdir,lstat,readdir,realpath,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url)),scrypt=promisify(crypto.scrypt);
const safeId=/^[a-zA-Z0-9_-]{1,100}$/;
const MAX_BODY=64*1024,SESSION_MS=12*60*60*1000,VERSION='1.3.0';
function fail(statusCode,message){return Object.assign(new Error(message),{statusCode})}
function token(){return crypto.randomBytes(32).toString('hex')}
function equal(a,b){return typeof a==='string'&&typeof b==='string'&&/^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b))}
function stateRevision(state){return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex')}
function select(data,keys){return Object.fromEntries(keys.filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]))}
async function jsonBody(req,max=MAX_BODY){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'Expected application/json');
 if(Number(req.headers['content-length'])>max){req.resume();throw fail(413,'Request too large')}
 let chunks=[],len=0;
 for await(const part of req){len+=part.length;if(len>max){req.resume();throw fail(413,'Request too large')}chunks.push(part)}
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw fail(400,'Invalid JSON')}
 if(!value||typeof value!=='object'||Array.isArray(value))throw fail(400,'Expected JSON object');
 return value;
}
function cookieId(cookie=''){let parts=cookie.split(';');let c=parts.find(x=>x.trim().startsWith('starclip_session='));return c?.trim().slice('starclip_session='.length)||''}
function cookie(id,maxAge){return 'starclip_session='+id+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge}
function headers(res){res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');res.setHeader('Cross-Origin-Resource-Policy','same-origin')}
function send(res,status,obj){res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(obj))}
function cleanError(e){const status=Number(e.statusCode);if(status===503&&new Set(['Local PDF text extraction unavailable (pdftotext is not installed).','Local PDF extractor cannot start.','Local PDF extractor unavailable.']).has(String(e.message)))return [503,String(e.message)];return Number.isInteger(status)&&status>=400&&status<500?[status,String(e.message).slice(0,350)]:[500,'Internal server error. Check server logs.']}
function acceptHost(req,port){return ['127.0.0.1:'+port,'localhost:'+port,'[::1]:'+port].includes(String(req.headers.host||'').toLowerCase())}
function originOkay(req){return req.headers.origin==='http://'+String(req.headers.host).toLowerCase()&&(!req.headers['sec-fetch-site']||['same-origin','none'].includes(req.headers['sec-fetch-site']))}
function validWorkspacePath(p){return typeof p==='string'&&p.length<=1000&&p.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!s.startsWith('.')&&!/[\\\x00-\x1f]/.test(s))}
async function privateRoot(root){try{const info=await lstat(root);if(!info.isDirectory()||info.isSymbolicLink())throw fail(404,'Workspace not found');const absolute=await realpath(root);if(absolute!==path.resolve(root))throw fail(404,'Linked workspace not available');return absolute}catch(e){if(e.code==='ENOENT')throw fail(404,'Workspace not found');throw e}}
async function workspaceRoot(dataDir,id){return privateRoot(path.join(dataDir,'workspaces',id))}
async function listFiles(root){const rows=[];async function walk(rel,depth){if(depth>8||rows.length>=200)return;for(const ent of await readdir(path.join(root,rel),{withFileTypes:true})){if(rows.length>=200)break;if(ent.name.startsWith('.')||(ent.name==='outside-canary'&&rel.startsWith('isolated-artifacts/'))||ent.isSymbolicLink()||['node_modules','vendor'].includes(ent.name))continue;const next=rel?rel+'/'+ent.name:ent.name;if(!validWorkspacePath(next))continue;if(ent.isDirectory())await walk(next,depth+1);else if(ent.isFile()){const s=await lstat(path.join(root,next));if(s.isFile()&&s.nlink===1&&!s.isSymbolicLink())rows.push({path:next,size:s.size})}}}await walk('',0);return rows}
async function downloadFile(root,relative,res,verified=null){
 if(!validWorkspacePath(relative))throw fail(400,'Invalid workspace path');
 const target=path.join(root,relative);let resolved;
 try{resolved=await realpath(target)}catch{throw fail(404,'File not found')}
 if(!resolved.startsWith(root+path.sep)||resolved!==target)throw fail(404,'Linked file unavailable');
 let handle;try{handle=await open(resolved,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);if(process.platform!=='linux'||await realpath('/proc/self/fd/'+handle.fd)!==resolved)throw fail(404,'File path changed');const s=await handle.stat();if(!s.isFile()||s.nlink!==1)throw fail(404,'File not found');if(s.size>32*1024*1024)throw fail(413,'File exceeds 32 MiB download limit');
 const filename=path.basename(relative).replace(/[^a-zA-Z0-9_.-]/g,'_')||'artifact';if(verified){if(s.size!==verified.bytes||s.size>65536)throw fail(409,'Verified artifact changed');const content=await handle.readFile();if(content.length!==verified.bytes||crypto.createHash('sha256').update(content).digest('hex')!==verified.sha256)throw fail(409,'Verified artifact changed');res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+filename+'"');res.setHeader('Content-Length',String(content.length));return res.end(content)}res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+filename+'"');res.setHeader('Content-Length',String(s.size));let stream=handle.createReadStream();handle=null;stream.on('error',()=>res.destroy());stream.pipe(res);
 }finally{if(handle)await handle.close()}
}
async function readResource(root,relative,internalManifest=false){
 if(!validWorkspacePath(relative)||(!relative.toLowerCase().endsWith('.md')&&!(internalManifest&&relative.endsWith('/manifest.json'))))throw fail(400,'Only archived Markdown can be read');
 const target=path.join(root,relative);let resolved;
 try{resolved=await realpath(target)}catch{throw fail(404,'Resource not found')}
 if(!resolved.startsWith(root+path.sep)||resolved!==target)throw fail(404,'Linked resource unavailable');
 let handle;try{handle=await open(resolved,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);if(process.platform!=='linux'||await realpath('/proc/self/fd/'+handle.fd)!==resolved)throw fail(404,'File path changed');const s=await handle.stat();if(!s.isFile()||s.nlink!==1)throw fail(404,'Resource not found');if(s.size>1024*1024)throw fail(413,'Resource too large');return {path:relative,text:await handle.readFile({encoding:'utf8'})}}finally{if(handle)await handle.close()}
}
async function labeledResources(root){
 const files=(await listFiles(root)).filter(f=>f.path.toLowerCase().endsWith('.md')),labels=new Map();
 for(const folder of new Set(files.map(f=>path.posix.dirname(f.path)))){
  if(!/^[a-f0-9]{64}$/.test(folder))continue;
  try{const {text}=await readResource(root,folder+'/manifest.json',true);const manifest=JSON.parse(text);
   for(const f of manifest.files||[])if(typeof f.name==='string'&&/^[a-f0-9]{64}\.md$/.test(f.name)&&validWorkspacePath(f.originalPath))labels.set(folder+'/'+f.name,f.originalPath.slice(0,240));
  }catch{/* archives without a valid manifest remain readable by safe path */}
 }
 return files.map(f=>({...f,label:labels.get(f.path)||f.path}))
}
export function createStarclipServer({engine,password,passwordRecord,publicDir=path.join(HERE,'public'),dataDir=path.join(HERE,'data'),now=Date.now,connectorLocal=null,salesPipeline=null}={}){
 if(!engine)throw Error('Engine required');
 let salt,verifier;
 if(passwordRecord){if(passwordRecord.version!==1||!(/^[a-f0-9]{32}$/.test(passwordRecord.salt||''))||!(/^[a-f0-9]{64}$/.test(passwordRecord.digest||'')))throw Error('Invalid admin password verifier');salt=Buffer.from(passwordRecord.salt,'hex');verifier=Buffer.from(passwordRecord.digest,'hex')}
 else{if(typeof password!=='string'||password.length<12||password.length>1024)throw Error('Admin password must be 12–1024 characters');salt=crypto.randomBytes(16);verifier=crypto.scryptSync(password,salt,32);password=null}

 let sales=salesPipeline;const getSales=()=>sales??=createSalesPipeline({dataDir,now});
 const sessions=new Map(),stationAssets=new Map();let failed=0,windowStarted=now(),checking=0,documentAnalysisActive=0;
 const taskKeys=['title','description','agentId','kind','clientId','priority','dispatch','dependsOn','projectId','dueDate'];
 const draftKeys=['title','description','agentId','priority','dependsOn','projectId','dueDate'];
 const projectKeys=['name','description','knowledge'];
 const scheduleKeys=['title','description','agentId','firstRunAt','intervalMinutes','maxRuns','confirmed'];
 const councilKeys=['title','description','agentAId','agentBId','rounds','summarizerId','clientId','confirmed','dispatch','projectId'];
 const agentKeys=['name','role','description','model','harness','systemPrompt','memory','division','skillIds'];
 const server=http.createServer(async(req,res)=>{
  headers(res);res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try{
   const port=server.address()?.port;
   if(!acceptHost(req,port))throw fail(421,'Invalid host; use private localhost tunnel');
   if(!['GET','POST'].includes(req.method))throw fail(405,'Method not allowed');
   const url=new URL(req.url,'http://'+req.headers.host),p=url.pathname;
   if(req.method==='GET'&&p==='/api/health')return send(res,200,{status:'ok',version:VERSION});
   if(req.method==='GET'&&p==='/station'){res.statusCode=302;res.setHeader('Location','/station/');return res.end()}
   if(req.method==='GET'&&(p==='/station/'||/^\/station\/(?:vendor\/)?[a-zA-Z0-9_-]+\.js$/.test(p))){
    const relative=p==='/station/'?'index.html':p.slice('/station/'.length);
    const versioned=relative!=='index.html'&&url.searchParams.get('v')===VERSION;
    let entry=versioned?stationAssets.get(relative):null;
    if(!entry){let raw;try{raw=await readFile(path.join(publicDir,'station',relative))}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')throw fail(404,'Station file not found');throw e}
      entry={raw,gzip:versioned?gzipSync(raw):null};if(versioned&&stationAssets.size<32)stationAssets.set(relative,entry)}
    if(versioned){res.setHeader('Cache-Control','private, max-age=31536000, immutable');res.setHeader('Vary','Accept-Encoding')}
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
    res.setHeader('Content-Type',relative==='index.html'?'text/html; charset=utf-8':'application/javascript; charset=utf-8');
    if(entry.gzip&&/\bgzip\b(?!\s*;\s*q=0(?:\.0+)?(?:\s|,|$))/i.test(req.headers['accept-encoding']||'')){res.setHeader('Content-Encoding','gzip');return res.end(entry.gzip)}
    return res.end(entry.raw);
   }
   if(req.method==='GET'&&p==='/'){
    const nonce=crypto.randomBytes(16).toString('base64'),raw=await readFile(path.join(publicDir,'index.html'),'utf8');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
    res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(raw.replace(/<script(?=[\s>])/gi,'<script nonce="'+nonce+'"'));
   }
   if(req.method==='POST'&&!originOkay(req))throw fail(403,'Same-origin request required');
   if(req.method==='POST'&&p==='/api/login'){
    if(now()-windowStarted>60000){windowStarted=now();failed=0}
    if(failed>=5||checking>=2)throw fail(429,'Too many login attempts. Wait one minute.');
    const body=await jsonBody(req);if(typeof body.password!=='string'||body.password.length>1024)throw fail(400,'Invalid login request');
    if(failed>=5||checking>=2)throw fail(429,'Too many login attempts. Wait one minute.');
    checking++;let actual;try{actual=await scrypt(body.password,salt,32)}finally{checking--}
    if(!crypto.timingSafeEqual(actual,verifier)){failed++;throw fail(401,'Incorrect password')}
    failed=0;sessions.delete(cookieId(req.headers.cookie));const id=token(),csrf=token();sessions.set(id,{csrf,expires:now()+SESSION_MS});while(sessions.size>16)sessions.delete(sessions.keys().next().value);
    res.setHeader('Set-Cookie',cookie(id,SESSION_MS/1000));return send(res,200,{ok:true,csrf});
   }
   if(!p.startsWith('/api/'))throw fail(404,'Not found');
   const id=cookieId(req.headers.cookie),session=sessions.get(id);
   if(!session||session.expires<=now()){sessions.delete(id);throw fail(401,'Sign in required')}
   if(req.method==='POST'&&!equal(req.headers['x-csrf-token'],session.csrf))throw fail(403,'Invalid request token');
   let requestBody;
   if(req.method==='POST'){
    requestBody=await jsonBody(req,p==='/api/documents/analyze'?1500*1024:MAX_BODY);
    if(sessions.get(id)!==session||session.expires<=now())throw fail(401,'Session expired or revoked.');
    // Check the exact state reviewed by a browser before executing a synchronous mutation.
    // Revisions are optional for older clients; never implicitly replay a rejected write.
    const expected=req.headers['x-starclip-revision'];
    const scopedCancel=/^\/api\/tasks\/[a-zA-Z0-9_-]{1,100}\/cancel$/.test(p)&&Object.hasOwn(requestBody,'reviewDigest');
    const scopedWorkflow=/^\/api\/(workflows|councils)\/[a-zA-Z0-9_-]{1,100}\/start$/.test(p);
    const scopedCharge=/^\/api\/tasks\/[a-zA-Z0-9_-]{1,100}\/(verify-charge|recover-step|website-proposal|tool-resume)$/.test(p);
    const scopedBusiness=/^\/api\/tool-requests\/[a-f0-9-]{36}\/(claim|complete)$/i.test(p)||p==='/api/tasks/batch-start'||p==='/api/sales'||/^\/api\/sales\/[a-f0-9-]{36}\/update$/i.test(p);
    if(expected!==undefined&&p!=='/api/logout'&&!scopedCancel&&!scopedWorkflow&&!scopedCharge&&!scopedBusiness){
     if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))throw fail(400,'Invalid reviewed revision');
     if(stateRevision(engine.getState({forumSummary:req.headers['x-starclip-forum-summary']==='1'}))!==expected)throw fail(409,'State changed since review. Refresh and review again; nothing was submitted.');
    }
   }
   if(req.method==='GET'&&p==='/api/connector')return send(res,200,{enabled:!!connectorLocal,endpoint:connectorLocal?.endpoint??null,paired:connectorLocal?.pairedClient()??null});
   if(p.startsWith('/api/connector/')){
    if(!connectorLocal)throw fail(404,'Aura connection disabled');
    if(req.method==='GET'&&p==='/api/connector/review')return send(res,200,connectorLocal.prepareReview(url.searchParams.get('taskId')));
    if(req.method==='POST'&&p==='/api/connector/pair'){
     const scopes=requestBody.scopes;if(!Array.isArray(scopes)||!scopes.length||scopes.length>8||new Set(scopes).size!==scopes.length||scopes.some(s=>!['starclip.read','starclip.draft','starclip.start','starclip.agents','starclip.workflows','starclip.sales','starclip.artifacts','starclip.tools'].includes(s)))throw fail(400,'Invalid connector scopes');
     return send(res,200,connectorLocal.issuePairing({scopes}));
    }
    if(req.method==='POST'&&p==='/api/connector/grant'){
     if(requestBody.confirmed!==true)throw fail(400,'Confirm exact mission and agent for one remote start');
     return send(res,200,connectorLocal.grantReviewedTask(select(requestBody,['taskId','reviewDigest','clientId'])));
    }
    if(req.method==='POST'&&p==='/api/connector/revoke'){
     if(requestBody.confirmed!==true)throw fail(400,'Confirm connector revocation');
     connectorLocal.revokePairing();return send(res,200,{revoked:true});
    }
    throw fail(404,'Not found');
   }
   if(req.method==='GET'&&p==='/api/fleet'){
    if(typeof engine.getFleet!=='function')throw fail(404,'Fleet projection unavailable');
    const fleet=engine.getFleet(),revision=stateRevision(fleet);
    if(url.searchParams.get('since')===revision)return send(res,200,{unchanged:true,revision});
    return send(res,200,{...fleet,revision});
   }
   if(req.method==='GET'&&p==='/api/state'){
    const state=await engine.getState({forumSummary:req.headers['x-starclip-forum-summary']==='1'}),revision=stateRevision(state);
    if(url.searchParams.get('since')===revision)return send(res,200,{unchanged:true,revision,csrf:session.csrf});
    return send(res,200,{...state,revision,csrf:session.csrf});
   }
   if(req.method==='GET'&&p==='/api/provider-check'){if(typeof engine.inspectProvider!=='function')throw fail(404,'Provider diagnostics unavailable');return send(res,200,await engine.inspectProvider(url.searchParams.get('agentId')));}
   if(req.method==='GET'&&p==='/api/diagnostics'){
    const state=await engine.getState(),int=state.instance||{},tasks=state.tasks||[],budget=state.budget||{},mode=int.mode||'disabled';
    const counts={agents:state.agents?.length||0,tasks:tasks.length,projects:state.projects?.length||0,queued:tasks.filter(t=>t.status==='queued').length,running:tasks.filter(t=>t.status==='running').length,needsReview:tasks.filter(t=>t.status==='needs_review').length};
    const checks=[{name:'Persistence',status:'ok',detail:'Engine state readable; full backup and disk verification are separate.'},
     {name:'Execution',status:int.modelEnabled?'ok':'attention',detail:mode==='mock'?'Fixture execution only.':mode==='disabled'?'Provider disabled. Drafts remain available.':'Configured; live inference must be verified independently.'},
     {name:'Billing',status:budget.uncertain?'attention':mode==='openrouter'?'ok':'not_applicable',detail:budget.uncertain?'Unresolved charge; paid dispatch frozen.':mode==='openrouter'?'Local ledger only; provider cap checked before requests.':'No OpenRouter dispatch in this mode.'},
     {name:'Dispatch',status:int.dispatchHeld?'attention':'ok',detail:int.dispatchHeld?'Held by owner; drafts and account review remain available.':'Not globally held.'},
     {name:'Interrupted work',status:counts.needsReview?'attention':'ok',detail:counts.needsReview+' task(s) require owner review.'}];
    return send(res,200,{version:VERSION,uptimeSeconds:Math.floor(process.uptime()),mode,runtimeBackend:int.runtimeBackend,modelEnabled:!!int.modelEnabled,counts,budget,checks});
   }
   if(req.method==='POST'&&p==='/api/dispatch-hold'){
    if(typeof engine.setDispatchHold!=='function')throw fail(404,'Dispatch hold not available');
    const body=requestBody;if(typeof body.held!=='boolean')throw fail(400,'held must be boolean');
    return send(res,200,await engine.setDispatchHold({held:body.held}));
   }
   if(req.method==='POST'&&p==='/api/isolation/probe'){if(typeof engine.probeArtifactTools!=='function')throw fail(404,'Artifact tools unavailable');return send(res,200,await engine.probeArtifactTools(select(requestBody,['confirmed'])));}
   if(req.method==='POST'&&p==='/api/dispatch-limit'){if(typeof engine.setPaidConcurrency!=='function')throw fail(404,'Dispatch limit not available');return send(res,200,await engine.setPaidConcurrency(select(requestBody,['limit','confirmed'])));}
   if(req.method==='POST'&&p==='/api/station/layout')return send(res,200,{layout:await engine.configureStation(select(requestBody,['action','confirmed','agentId','roomId','seat','deckId','title','division','role']))});
   if(req.method==='GET'&&p==='/api/tool-requests')return send(res,200,engine.listToolRequests());
   const toolPath=p.match(/^\/api\/tool-requests\/([a-f0-9-]{36})\/(claim|complete)$/i);
   if(req.method==='POST'&&toolPath){
    if(requestBody.confirmed!==true)throw fail(400,'Explicit owner confirmation is required.');
    if(toolPath[2]==='claim')return send(res,200,engine.claimToolRequest(toolPath[1],{expectedDigest:requestBody.expectedDigest,actor:'owner'}));
    return send(res,200,{task:engine.completeToolRequest(toolPath[1],{...select(requestBody,['expectedDigest','claimId','result']),actor:'owner'})});
   }
   // Native owner-only mission planning, project intelligence, tool hub and pacing policy.
   if(req.method==='POST'&&p==='/api/research/compile'){if(requestBody.confirmed!==true)throw fail(400,'Confirm exact private citation compilation.');const {compileResearchEvidence}=await import('./research-evidence.mjs');return send(res,200,{evidence:compileResearchEvidence(select(requestBody,['nodes']))});}
   if(req.method==='POST'&&p==='/api/council-panels')return send(res,201,engine.createIndependentCouncilPanel(select(requestBody,['title','description','advisorIds','chairId','projectId','clientId','evidenceRefs','confirmed'])));
   const councilPanelPath=p.match(/^\/api\/council-panels\/([a-zA-Z0-9_-]{1,100})$/);if(req.method==='GET'&&councilPanelPath)return send(res,200,engine.getIndependentCouncilPanel(councilPanelPath[1]));
   if(req.method==='GET'&&p==='/api/execution-trace'){const opts={};for(const k of ['workflowId','projectId','agentId'])if(url.searchParams.has(k))opts[k]=url.searchParams.get(k);if(url.searchParams.has('limit'))opts.limit=Number(url.searchParams.get('limit'));return send(res,200,engine.executionTrace(opts));}
   if(req.method==='GET'&&p==='/api/improvement-lab')return send(res,200,engine.listImprovementLab());
   const improvementPath=p.match(/^\/api\/improvement-lab\/(proposal|evidence|decision)$/);if(req.method==='POST'&&improvementPath){const keys=improvementPath[1]==='proposal'?['confirmed','id','expectedDigest','projectId','targetType','targetId','baselineSummary','proposedChange','acceptanceCases','holdoutCases','source']:improvementPath[1]==='evidence'?['confirmed','id','expectedDigest','caseId','baselineTaskId','candidateTaskId']:['confirmed','id','expectedDigest','status','reason'];return send(res,200,engine.mutateImprovementLab(improvementPath[1],select(requestBody,keys)));}
   if(req.method==='GET'&&p==='/api/mission-plans')return send(res,200,engine.listMissionPlans());
   if(req.method==='POST'&&p==='/api/mission-plans')return send(res,201,{plan:engine.createMissionPlan(select(requestBody,['taskId','title','goal','requirements','nextAction','confirmed']))});
   const missionPath=p.match(/^\/api\/mission-plans\/([a-zA-Z0-9_-]{1,100})\/(amend|checkpoint|evidence|finalize)$/);
   if(req.method==='POST'&&missionPath){const [,taskId,action]=missionPath;return send(res,200,{plan:engine.mutateMissionPlan(taskId,action,select(requestBody,['expectedDigest','confirmed','goal','title','requirements','nextAction','reason','state','note','requirementId','evidence']))});}
   if(req.method==='GET'&&p==='/api/project-intelligence')return send(res,200,engine.listProjectIntelligence({projectId:url.searchParams.get('projectId')??undefined}));
   const intelligencePath=p.match(/^\/api\/project-intelligence\/(team|memory|assign)$/);
   if(req.method==='POST'&&intelligencePath){const allowed=intelligencePath[1]==='team'?['confirmed','id','expectedDigest','name','description','projectIds','members','archived']:intelligencePath[1]==='memory'?['confirmed','id','expectedDigest','projectId','title','text','kind','tags','source','expiresAt','allowPrompt','archived']:['confirmed','teamId','expectedDigest','taskId','remove'];return send(res,200,engine.mutateProjectIntelligence(intelligencePath[1],select(requestBody,allowed)));}
   if(req.method==='GET'&&p==='/api/tool-hub'){const {getToolHub}=await import('./tool-hub.mjs');return send(res,200,getToolHub({instance:engine.getFleet().instance,auraConnected:!!connectorLocal?.pairedClient()?.scopes?.includes('starclip.tools')}));}
   if(req.method==='POST'&&p==='/api/documents/analyze'){
    if(requestBody.confirmed!==true)throw fail(400,'Confirm this private local document analysis.');
    if(documentAnalysisActive>=2)throw fail(429,'Two local document analyses already active.');documentAnalysisActive++;try{const {prepareDocumentAnalysis}=await import('./document-workbench.mjs');return send(res,200,{analysis:await prepareDocumentAnalysis(select(requestBody,['filename','content','encoding']))});}finally{documentAnalysisActive--;}
   }
   if(req.method==='GET'&&p==='/api/execution-policy')return send(res,200,engine.getExecutionPolicy());
   if(req.method==='GET'&&p==='/api/execution-policy/review'){const cap=url.searchParams.get('capMicros');return send(res,200,engine.previewExecutionCap({scope:url.searchParams.get('scope'),id:url.searchParams.get('id'),capMicros:cap==='null'?null:cap===null?undefined:Number(cap)}));}
   if(req.method==='POST'&&p==='/api/execution-policy')return send(res,200,engine.applyExecutionCap(select(requestBody,['scope','id','capMicros','confirmed','reviewDigest'])));
   const policyTask=p.match(/^\/api\/tasks\/([a-zA-Z0-9_-]{1,100})\/(deadline|recommendation)$/);
   if(req.method==='POST'&&policyTask?.[2]==='deadline')return send(res,200,{task:engine.setTaskDeadline(policyTask[1],select(requestBody,['confirmed','deadlineAt']))});
   if(req.method==='GET'&&policyTask?.[2]==='recommendation')return send(res,200,engine.taskRecommendation(policyTask[1],{complexity:url.searchParams.get('complexity')??'standard'}));
   if(req.method==='GET'&&p==='/api/skills')return send(res,200,{skills:engine.listSkills({publicOnly:false})});
   if(req.method==='GET'&&p==='/api/sales'){
    const offset=Number(url.searchParams.get('offset')??0),limit=Number(url.searchParams.get('limit')??100);
    return send(res,200,getSales().list({offset,limit}));
   }
   if(req.method==='POST'&&p==='/api/sales')return send(res,201,{record:getSales().create(requestBody)});
   const leadPath=p.match(/^\/api\/sales\/([a-f0-9-]{36})\/update$/i);
   if(req.method==='POST'&&leadPath){if(requestBody.stage==='built'&&requestBody.evidence?.reference?.startsWith('artifact:'))engine.verifyBuiltArtifact(requestBody.evidence.reference);return send(res,200,{record:getSales().transition(leadPath[1],requestBody)});}
   if(req.method==='GET'&&p==='/api/tasks/batch-review'){
    const ids=String(url.searchParams.get('ids')??'').split(',');
    return send(res,200,engine.previewBatchStart(ids));
   }
   if(req.method==='POST'&&p==='/api/tasks/batch-start')return send(res,200,engine.startBatch(select(requestBody,['confirmed','taskIds','reviewDigest'])));
   if(req.method==='POST'&&p==='/api/business/website')return send(res,201,{task:await engine.buildLocalWebsite(select(requestBody,['confirmed','brief','clientId','agentId','projectId']))});
   if(req.method==='GET'&&p==='/api/business/resource'){
    const id=url.searchParams.get('division'),rel=url.searchParams.get('path'),kit=(await engine.getBusiness()).kits.find(k=>k.id===id);
    if(!kit?.resources?.some(r=>r.path===rel)||!validWorkspacePath(rel)||!rel.endsWith('.md'))throw fail(404,'Business resource not found');
    return send(res,200,await readResource(HERE,rel));
   }
   if(req.method==='GET'&&p==='/api/business')return send(res,200,await engine.getBusiness());
   if(req.method==='POST'&&p==='/api/business/install')return send(res,201,{business:await engine.installBusiness({confirmed:requestBody.confirmed})});
   if(req.method==='POST'&&p==='/api/business/workflow')return send(res,201,{workflow:await engine.stageBusinessWorkflow(select(requestBody,['divisionId','workflowId','brief','intake','clientId','confirmed','dispatch']))});
   const forumThreadPath=p.match(/^\/api\/forum\/threads\/([a-zA-Z0-9_-]{1,100})$/);if(req.method==='GET'&&forumThreadPath)return send(res,200,{thread:await engine.getForumThread(forumThreadPath[1])});
   if(req.method==='POST'&&p==='/api/forum/threads')return send(res,201,{thread:await engine.createForumThread(select(requestBody,['projectId','title','body','clientId']))});
   const fm=p.match(/^\/api\/forum\/threads\/([a-zA-Z0-9_-]{1,100})\/(entries|handoff|state)$/);
   if(req.method==='POST'&&fm){
    if(fm[2]==='entries')return send(res,201,{thread:await engine.addForumEntry(fm[1],select(requestBody,['type','text','mentionAgentId','taskId','clientId','confirmed']))});
    if(fm[2]==='handoff')return send(res,201,{thread:await engine.createForumHandoff(fm[1],select(requestBody,['agentId','title','description','clientId','confirmed','dispatch']))});
    return send(res,200,{thread:await engine.setForumClosed(fm[1],select(requestBody,['closed','clientId','confirmed']))});
   }
   if(req.method==='POST'&&p==='/api/projects'){
    if(typeof engine.createProject!=='function')throw fail(404,'Projects not available');
    return send(res,201,{project:await engine.createProject(select(requestBody,projectKeys))});
   }
   const pm=p.match(/^\/api\/projects\/([a-zA-Z0-9_-]{1,100})$/);
   if(req.method==='POST'&&pm){
    if(typeof engine.updateProject!=='function')throw fail(404,'Projects not available');
    return send(res,200,{project:await engine.updateProject(pm[1],select(requestBody,[...projectKeys,'archived']))});
   }
   // Scoped workflow digest replaces the unrelated workspace revision for this
   // one authenticated/CSRF-protected write; all other writes retain checks.
   const wm=p.match(/^\/api\/workflows\/([a-zA-Z0-9_-]{1,100})\/(review|start)$/);
   if(wm&&wm[2]==='review'&&req.method==='GET')return send(res,200,await engine.previewWorkflowStart(wm[1]));
   if(wm&&wm[2]==='start'&&req.method==='POST')return send(res,200,await engine.startWorkflow(wm[1],select(requestBody,['confirmed','reviewDigest'])));
   if(req.method==='POST'&&p==='/api/workflows'){
    if(typeof engine.createWorkflow!=='function')throw fail(404,'Workflows not available');
    const body=requestBody;
    if(body.dispatch!==undefined&&body.dispatch!==false)throw fail(400,'Workflows create drafts only');
    if(!Array.isArray(body.steps)||body.steps.length<1||body.steps.length>(body.graph===true?12:6)||body.steps.some(s=>!s||typeof s!=='object'||Array.isArray(s)))throw fail(400,'Provide 1–6 linear steps or 1–12 graph steps');
    const data=select(body,['title','projectId','clientId','confirmed','graph']);data.steps=body.steps.map(s=>select(s,body.graph===true?['key','title','description','agentId','priority','dependsOn','when','join']:['title','description','agentId','priority']));
    return send(res,201,{workflow:await engine.createWorkflow(data)});
   }
   if(req.method==='POST'&&p==='/api/logout'){sessions.delete(id);res.setHeader('Set-Cookie',cookie('',0));return send(res,200,{ok:true})}
   if(req.method==='POST'&&p==='/api/tasks'){const body=requestBody;return send(res,201,{task:await engine.createTask(select(body,taskKeys))})}
   if(req.method==='GET'&&p==='/api/resources'){
    try{const root=await privateRoot(path.join(dataDir,'imported-resources'));return send(res,200,{files:await labeledResources(root)})}
    catch(e){if(e.statusCode===404)return send(res,200,{files:[]});throw e}
   }
   if(req.method==='GET'&&p==='/api/resources/read'){
    const root=await privateRoot(path.join(dataDir,'imported-resources'));return send(res,200,await readResource(root,url.searchParams.get('path')));
   }
   const councilRun=p.match(/^\/api\/councils\/([a-zA-Z0-9_-]{1,100})\/(review|start)$/);
   if(councilRun&&councilRun[2]==='review'&&req.method==='GET')return send(res,200,await engine.previewCouncilStart(councilRun[1]));
   if(councilRun&&councilRun[2]==='start'&&req.method==='POST')return send(res,200,{council:await engine.startCouncil(councilRun[1],select(requestBody,['confirmed','reviewDigest']))});
   if(req.method==='POST'&&p==='/api/councils'){
    if(typeof engine.createCouncil!=='function')throw fail(404,'Council not available');
    const body=requestBody;return send(res,201,{council:await engine.createCouncil(select(body,councilKeys))});
   }
   const cm=p.match(/^\/api\/councils\/([a-zA-Z0-9_-]{1,100})\/stop$/);
   if(req.method==='POST'&&cm){
    if(typeof engine.stopCouncil!=='function')throw fail(404,'Council not available');
    return send(res,200,{council:await engine.stopCouncil(cm[1])});
   }
   if(req.method==='POST'&&p==='/api/schedules'){
    if(typeof engine.createSchedule!=='function')throw fail(404,'Schedules not available');
    const body=requestBody;return send(res,201,{schedule:await engine.createSchedule(select(body,scheduleKeys))})
   }
   const sm=p.match(/^\/api\/schedules\/([a-zA-Z0-9_-]{1,100})\/(pause|cancel)$/);
   if(req.method==='POST'&&sm){
    if(typeof engine.pauseSchedule!=='function')throw fail(404,'Schedules not available');
    const body=requestBody;
    if(sm[2]==='cancel'){if(typeof engine.cancelSchedule!=='function')throw fail(404,'Not available');return send(res,200,{schedule:await engine.cancelSchedule(sm[1])})}
    if(typeof body.paused!=='boolean')throw fail(400,'paused must be boolean');
    return send(res,200,{schedule:await engine.pauseSchedule(sm[1],{paused:body.paused})})
   }
   if(req.method==='POST'&&p==='/api/agents'){const body=requestBody;return send(res,201,{agent:await engine.createAgent(select(body,agentKeys))})}
   let m=p.match(/^\/api\/tasks\/([a-zA-Z0-9_-]{1,100})(?:\/(start|cancel|cancel-review|resolve-cost|verify-charge|receipt|artifact|artifacts|download|edit|recover|recover-step-review|recover-step|website-qa|website-proposal|text-delivery|tool-resume-review|tool-resume))?$/);
   if(m){const [,taskId,action]=m;
    if(req.method==='GET'&&!action){const task=await engine.getTask(taskId);if(!task)throw fail(404,'Task not found');return send(res,200,{task})}
    if(req.method==='GET'&&action==='cancel-review'){
     if(typeof engine.reviewCancellation!=='function')throw fail(404,'Not available');
     return send(res,200,engine.reviewCancellation(taskId));
    }
    if(req.method==='GET'&&action==='receipt'){
     if(!/^[a-f0-9-]{36}$/i.test(taskId))throw fail(404,'Task not found');
     const task=await engine.getTask(taskId);if(!task)throw fail(404,'Task not found');
     const root=await workspaceRoot(dataDir,taskId);
     async function receiptFile(name){
      const filename=path.join(root,name);let f;
      try{
       if(await realpath(filename)!==filename)throw fail(404,'Receipt unavailable');
       f=await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const info=await f.stat();
       if(!info.isFile()||info.nlink!==1||info.size>8192)throw fail(404,'Receipt unavailable');
       return JSON.parse((await f.readFile()).toString('utf8'));
      }finally{await f?.close()}
     }
     let doc,source='final';
     try{doc=await receiptFile('provider-receipt.json')}catch(e){if(e.code!=='ENOENT')throw fail(404,'Provider receipt unavailable; check provider activity.');try{doc=await receiptFile('starnet-receipt.json')}catch(e){if(e.code!=='ENOENT')throw fail(404,'Runtime receipt unavailable; check provider activity.');try{doc=await receiptFile('provider-admission.json');source='admission'}catch{throw fail(404,'Runtime receipt not available; check provider activity.')}}}
     const receipt={source};for(const k of ['backend','phase','model','runId','reason','generationId','requestHash','at'])if(typeof doc[k]==='string')receipt[k]=doc[k].slice(0,160);
     if(source==='final'){for(const k of ['success','submitted','providerCompleted'])if(typeof doc[k]==='boolean')receipt[k]=doc[k];for(const k of ['providerStatus','reportedUsd','childExitCode','webSearchRequests','webSourceCount'])if(typeof doc[k]==='number'&&Number.isFinite(doc[k]))receipt[k]=doc[k];}
     else{receipt.submitted=null;receipt.success=null;}
     if(source==='final'&&doc.providerUsage&&['inputTokens','outputTokens'].every(k=>Number.isSafeInteger(doc.providerUsage[k])&&doc.providerUsage[k]>=0&&doc.providerUsage[k]<=10000000))receipt.providerUsage={inputTokens:doc.providerUsage.inputTokens,outputTokens:doc.providerUsage.outputTokens};
     return send(res,200,{receipt});
    }
    if(action==='website-proposal'){
     const task=await engine.getTask(taskId);
     if(!task||task.status!=='done'||!['openrouter','codex'].includes(task.resultHarness)||typeof task.result!=='string'||task.result.length>30000)throw fail(409,'A completed real agent result with a structured JSON website brief is required.');
     let brief;try{const raw=task.result.trim(),match=raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);brief=JSON.parse(match?match[1]:raw);prepareWebsiteWorkbench(brief)}catch{throw fail(400,'Result is not an exact valid structured website brief. Ask the agent for the approved JSON schema.')}
     const reviewDigest=stateRevision([task.id,task.updatedAt,task.result,task.projectId,task.agentId]);
     if(req.method==='GET')return send(res,200,{taskId,title:task.title,brief,reviewDigest,warning:'Private static preview only. Client facts, permissions, form and deployment checks remain required.'});
     if(req.method==='POST'){
      if(requestBody.confirmed!==true||requestBody.reviewDigest!==reviewDigest)throw fail(409,'Confirm the exact current website proposal.');
      return send(res,201,{task:await engine.buildLocalWebsite({confirmed:true,brief,clientId:'proposal:'+taskId,agentId:task.agentId,projectId:task.projectId,sourceTaskId:taskId})});
     }
    }
    if(req.method==='GET'&&action==='website-qa'){
     const task=await engine.getTask(taskId);if(!task||task.status!=='done'||!task.websiteBundle)throw fail(404,'No verified website workbench receipt.');
     return send(res,200,{proof:verifyWebsiteWorkbench({dataDir,taskId,expected:task.websiteBundle})});
    }
    if(req.method==='GET'&&action==='tool-resume-review')return send(res,200,engine.previewToolResume(taskId));
    if(req.method==='POST'&&action==='tool-resume')return send(res,200,{task:engine.resumeTool(taskId,select(requestBody,['confirmed','reviewDigest']))});
    if(req.method==='POST'&&action==='text-delivery')return send(res,201,{task:await engine.exportTextDelivery(taskId,select(requestBody,['confirmed']))});
    if(req.method==='GET'&&['artifacts','download'].includes(action)){
     if(!/^[a-f0-9-]{36}$/i.test(taskId))throw fail(404,'Task not found');const task=await engine.getTask(taskId);if(!task)throw fail(404,'Task not found');if(task.status!=='done')throw fail(409,'Only verified completed task artifacts are downloadable; inspect interrupted work locally.');
     const root=await workspaceRoot(dataDir,taskId);
     if(task.websiteBundle){
      if(action==='artifacts'){
       verifyWebsiteWorkbench({dataDir,taskId,expected:task.websiteBundle});
       return send(res,200,{files:(await listFiles(root)).filter(f=>WEB_WORKBENCH_FILE_NAMES.includes(f.path)),websiteVerified:true});
      }
      const artifact=readVerifiedWebsiteArtifact({dataDir,taskId,expected:task.websiteBundle,filename:url.searchParams.get('path')});
      res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+artifact.name+'"');res.setHeader('Content-Length',String(artifact.bytes.length));return res.end(artifact.bytes);
     }
     const codePath=p=>p==='code-delivery'||p?.startsWith('code-delivery/');
     if(action==='artifacts'&&task.codeBundle)verifyCodeWorkbench({dataDir,taskId,expected:task.codeBundle});
     if(action==='download'&&codePath(url.searchParams.get('path'))){
      if(!task.codeBundle)throw fail(404,'No verified code bundle receipt');
      const f=readVerifiedCodeArtifact({dataDir,taskId,expected:task.codeBundle,filename:url.searchParams.get('path')});
      res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+path.basename(f.name)+'"');res.setHeader('Content-Length',String(f.bytes.length));return res.end(f.bytes);
     }
     const textPath=p=>p==='text-delivery'||p?.startsWith('text-delivery/');
     if(action==='artifacts'&&task.textDelivery)verifyTextWorkbench({dataDir,task,expected:task.textDelivery});
     if(action==='download'&&textPath(url.searchParams.get('path'))){
      if(!task.textDelivery)throw fail(404,'No verified text deliverable receipt');
      const f=readVerifiedTextArtifact({dataDir,task,expected:task.textDelivery,filename:url.searchParams.get('path')});
      res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment; filename="'+path.basename(f.name)+'"');res.setHeader('Content-Length',String(f.bytes.length));return res.end(f.bytes);
     }
     const verified=task.artifactDelivery?.status==='verified'?task.artifactDelivery:null;
     const isolated=p=>p==='isolated-artifacts'||p?.startsWith('isolated-artifacts/');
     if(action==='artifacts')return send(res,200,{files:(await listFiles(root)).filter(f=>(!isolated(f.path)||f.path===verified?.path)&&(!textPath(f.path)||!!task.textDelivery&&TEXT_WORKBENCH_FILE_NAMES.includes(f.path))&&(!codePath(f.path)||!!task.codeBundle&&task.codeBundle.artifactPaths.includes(f.path)))});
     const relative=url.searchParams.get('path');if(isolated(relative)&&relative!==verified?.path)throw fail(404,'Artifact has no verified delivery receipt');
     return await downloadFile(root,relative,res,isolated(relative)?verified:null);
    }
    if(req.method==='POST'&&action==='artifact'){if((await engine.getTask(taskId))?.websiteBundle)throw fail(409,'Verified website ZIP already available.');if(typeof engine.deliverArtifact!=='function')throw fail(404,'Artifact tools unavailable');return send(res,200,await engine.deliverArtifact(taskId,select(requestBody,['confirmed'])));}
    if(req.method==='POST'&&action==='recover')return send(res,201,{task:await engine.recoverTask(taskId,select(requestBody,['confirmed','clientId']))});
    if(req.method==='POST'&&action==='edit'){
     if(typeof engine.updateTask!=='function')throw fail(404,'Draft editing not available');
     return send(res,200,{task:await engine.updateTask(taskId,select(requestBody,draftKeys))});
    }
    if(req.method==='GET'&&action==='recover-step-review')return send(res,200,await engine.previewWorkflowStepRecovery(taskId));
    if(req.method==='POST'&&action==='recover-step')return send(res,200,{task:await engine.recoverWorkflowStep(taskId,select(requestBody,['confirmed','reviewDigest']))});
    if(req.method==='POST'&&action==='verify-charge'){
     if(requestBody.confirmed!==true||typeof engine.reconcileVerifiedTask!=='function')throw fail(400,'Confirm verification of the exact provider receipt');
     return send(res,200,{task:await engine.reconcileVerifiedTask(taskId)});
    }
    if(req.method==='POST'&&['start','cancel','resolve-cost'].includes(action)){
     const body=requestBody;
     if(action==='resolve-cost'){
      if(typeof engine.resolveTaskCost!=='function')throw fail(404,'Not available');
      if(body.confirmed!==true||!Number.isSafeInteger(body.costMicros)||body.costMicros<0)throw fail(400,'Verify the exact provider charge before resolving.');
      return send(res,200,{task:await engine.resolveTaskCost(taskId,{costMicros:body.costMicros})});
     }
     if(action==='cancel'&&Object.hasOwn(body,'reviewDigest')){
      if(typeof body.reviewDigest!=='string'||!/^[a-f0-9]{64}$/.test(body.reviewDigest)||typeof engine.reviewCancellation!=='function')throw fail(400,'Invalid cancellation review');
      return send(res,200,{task:await engine.cancelTask(taskId,{reviewDigest:body.reviewDigest})});
     }
     return send(res,200,{task:await (action==='start'?engine.startTask(taskId):engine.cancelTask(taskId))});
    }
   }
   m=p.match(/^\/api\/agents\/([a-zA-Z0-9_-]{1,100})\/(update|pause)$/);
   if(m&&req.method==='POST'){const body=requestBody;if(m[2]==='pause'&&typeof body.paused!=='boolean')throw fail(400,'paused must be boolean');return send(res,200,{agent:await (m[2]==='update'?engine.updateAgent(m[1],select(body,agentKeys)):engine.pauseAgent(m[1],{paused:body.paused}))})}
   throw fail(404,'Not found');
  }catch(e){if(res.headersSent){res.destroy();return}const [status,message]=cleanError(e);if(status===500)console.error('StarClip request failed:',e.code||e.name||'Error');send(res,status,{error:message})}
 });
 server.requestTimeout=30000;server.headersTimeout=15000;server.keepAliveTimeout=5000;server.maxHeadersCount=50;server.maxConnections=64;
 if(!salesPipeline)server.once('close',()=>sales?.close());
 return server;
}
async function main(){
 const env=process.env,port=Number(env.STARCLIP_PORT||3200);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid STARCLIP_PORT');
 const dataDir=path.resolve(env.STARCLIP_DATA_DIR||path.join(HERE,'data')),passwordFile=env.STARCLIP_ADMIN_PASSWORD_FILE;
 if(!passwordFile||!path.isAbsolute(passwordFile))throw Error('Set STARCLIP_ADMIN_PASSWORD_FILE to an absolute private file');
 const info=await lstat(passwordFile);if(!info.isFile()||info.isSymbolicLink()||(info.mode&0o037)!==0||info.size>2048)throw Error('Password verifier must be private (0600 or 0640), regular and small');
 const passwordRecord=JSON.parse(await readFile(passwordFile,'utf8'));
 await mkdir(dataDir,{recursive:true,mode:0o700});
 const salesPipeline=createSalesPipeline({dataDir});
 const {createEngine}=await import('./engine.mjs');const engine=await createEngine({dataDir,env,salesPipeline});
 let connectorServer=null,connectorLocal=null,server=null;
 try{
 if(env.STARCLIP_MCP_ENABLED==='1'){
  const publicOrigin=env.STARCLIP_MCP_PUBLIC_ORIGIN,redirect=env.STARCLIP_MCP_REDIRECT_URI;
  if(!publicOrigin||!redirect)throw Error('Configure exact connector HTTPS origin and redirect URI first');
  const {createStarClipConnector}=await import('./mcp/connector.mjs');
  const connector=createStarClipConnector({engine,salesPipeline,publicOrigin,redirectUris:[redirect],storageFile:path.join(dataDir,'connector-auth.json')});
  connectorLocal={...connector.local,endpoint:publicOrigin+'/starclip-mcp'};
  connectorServer=http.createServer({requestTimeout:15000,headersTimeout:8000,keepAliveTimeout:3000,maxHeaderSize:16*1024},connector.app);
  connectorServer.maxConnections=64;
  await new Promise((resolve,reject)=>{connectorServer.once('error',reject);connectorServer.listen(3201,'127.0.0.1',resolve)});
 }
 server=createStarclipServer({engine,passwordRecord,dataDir,connectorLocal,salesPipeline});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
 console.log('StarClip private loopback ready on port '+port);
 }catch(e){connectorServer?.close();server?.close();salesPipeline.close();await engine.close();throw e}
 let closing=false;const stop=async()=>{if(closing)return;closing=true;server.close();connectorServer?.close();salesPipeline.close();try{await engine.close()}catch{console.error('Engine shutdown failed')}process.exit(0)};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
if(import.meta.main)main().catch(e=>{console.error('StarClip startup failed:',e.message);process.exitCode=1});
