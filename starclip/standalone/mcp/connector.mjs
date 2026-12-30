import express from 'express';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {authorizationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import {tokenHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import {clientRegistrationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import {revocationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import {requireBearerAuth} from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {z} from 'zod';
import {createPairingProvider} from './oauth.mjs';
import {createRemoteController,SCOPES} from './controller.mjs';

export function createStarClipConnector({engine,salesPipeline=null,publicOrigin,redirectUris,allowedOrigins=[],now=Date.now,storageFile=null}){
 const origin=new URL(publicOrigin);
 if(origin.protocol!=='https:'||origin.origin!==publicOrigin)throw Error('Exact HTTPS public origin required');
 const resource=new URL('/starclip-mcp',origin),issuer=new URL('/starclip-oauth',origin),metadata=new URL('/.well-known/oauth-protected-resource/starclip-mcp',origin);
 const callbackOrigins=[...new Set(redirectUris.map(x=>new URL(x).origin))].join(' ');
 let controller;const pair=createPairingProvider({resource,issuer,redirectUris,now,storageFile,onRevoke:()=>controller?.revokeAll()});
 controller=createRemoteController({engine,salesPipeline,now,isPaired:pair.isPaired});
 const app=express();app.disable('x-powered-by');app.set('trust proxy','loopback');app.enable('case sensitive routing');app.enable('strict routing');
 // Firefox can send Origin: null on form POSTs under no-referrer.
 // Only permit that form on the exact consent endpoint with same-origin Fetch Metadata.
 const sameOriginConsent=req=>req.method==='POST'&&req.path==='/starclip-oauth/consent'&&req.headers['sec-fetch-site']==='same-origin'&&(req.headers.origin==='null'||!req.headers.origin);
 app.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; form-action 'self' "+callbackOrigins+"; base-uri 'none'; frame-ancestors 'none'"});
  if(req.headers.host!==origin.host||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return res.status(421).end();
  if(req.headers.origin&&req.headers.origin!==publicOrigin&&!allowedOrigins.includes(req.headers.origin)&&!sameOriginConsent(req))return res.status(403).end();
  if(req.originalUrl.length>4096||Number(req.headers['content-length'])>32768)return res.status(413).end();
  next();
 });
 app.get(metadata.pathname,(_req,res)=>res.json({resource:resource.href,authorization_servers:[issuer.href],scopes_supported:SCOPES,bearer_methods_supported:['header'],resource_name:'Private StarClip'}));
 app.get('/.well-known/oauth-authorization-server/starclip-oauth',(_req,res)=>res.json({issuer:issuer.href,authorization_endpoint:issuer.href+'/authorize',token_endpoint:issuer.href+'/token',registration_endpoint:issuer.href+'/register',revocation_endpoint:issuer.href+'/revoke',response_types_supported:['code'],code_challenge_methods_supported:['S256'],grant_types_supported:['authorization_code','refresh_token'],token_endpoint_auth_methods_supported:['none','client_secret_post'],revocation_endpoint_auth_methods_supported:['none','client_secret_post'],authorization_response_iss_parameter_supported:true,scopes_supported:SCOPES}));
 // SDK handles protocol validation, rate limits, registration, client auth and PKCE.
 app.use('/starclip-oauth/authorize',(req,res,next)=>{
  res.set('Referrer-Policy','strict-origin');
  // SDK's error redirect must carry the same issuer as successful consent (RFC 9207).
  const redirect=res.redirect.bind(res);res.redirect=(status,target)=>{
   if(typeof status==='string'){target=status;status=302}
   const u=new URL(target);if(!redirectUris.includes(u.origin+u.pathname))return res.status(400).end();
   u.searchParams.set('iss',issuer.href);return redirect(status,u.href);
  };next();
 },express.urlencoded({extended:false,limit:'8kb',inflate:false,parameterLimit:16}),authorizationHandler({provider:pair.provider}));
 app.use('/starclip-oauth/register',express.json({limit:'8kb',inflate:false}),clientRegistrationHandler({clientsStore:pair.provider.clientsStore}));
 app.use('/starclip-oauth/token',express.urlencoded({extended:false,limit:'8kb',inflate:false,parameterLimit:16}),tokenHandler({provider:pair.provider}));
 app.use('/starclip-oauth/revoke',express.urlencoded({extended:false,limit:'8kb',inflate:false,parameterLimit:8}),revocationHandler({provider:pair.provider}));
 app.post('/starclip-oauth/consent',express.urlencoded({extended:false,limit:'2kb',inflate:false,parameterLimit:2}),(req,res)=>{
  if(!sameOriginConsent(req)&&(req.headers.origin!==publicOrigin||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return res.status(403).end();
  try{if(Object.keys(req.body).length!==2)throw Error();return res.redirect(303,pair.consent(req.body))}catch{return res.status(400).type('text').send('Invalid or expired pairing request. Open a new private pairing window.')}
 });
 let windowStart=now(),requests=0,active=0;
 const bearer=requireBearerAuth({verifier:pair.provider,expectedResource:resource,resourceMetadataUrl:metadata.href});
 app.all(resource.pathname,bearer,(req,res,next)=>req.method==='POST'?next():res.status(405).set('Allow','POST').end());
 const safeId=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
 app.post(resource.pathname,express.json({limit:'32kb',inflate:false}),async(req,res)=>{
  if(!req.body||Array.isArray(req.body)||typeof req.body!=='object')return res.status(400).end();
  if(now()-windowStart>=60000){windowStart=now();requests=0}
  if(requests>=60||active>=4)return res.status(429).end();
  requests++;active++;res.once('close',()=>{active--});
  const server=new McpServer({name:'starclip-private',version:'1.3.0'});
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  const add=(name,description,inputSchema,handler,annotations)=>server.registerTool(name,{description,inputSchema,annotations},async args=>{
   try{const latestAuth=pair.authenticateNow(req.auth.token);const result=handler(args,latestAuth);return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result}}
   catch(e){return {isError:true,content:[{type:'text',text:e.statusCode>=400&&e.statusCode<500?String(e.message).slice(0,400):'Operation failed; inspect private StarClip dashboard.'}]}}
  });
  add('fleet_list','Read the private agent fleet, budget and status (paged).',z.object({offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional()}).strict(),controller.fleet,{readOnlyHint:true});
  add('task_status','Read existing task status, result and review digest. The digest itself does not authorize dispatch.',z.object({taskId:safeId}).strict(),controller.status,{readOnlyHint:true});
  add('task_create_draft','Create one mission draft only; never dispatches. For an unassigned independent public research task, start description with [PUBLIC WEB RESEARCH]. Owner review required; never include private data. Request ID is required for retry safety.',z.object({title:z.string().min(1).max(160),description:z.string().min(1).max(12000),agentId:safeId,requestId:safeId}).strict(),controller.draft,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  add('task_start_reviewed','Start exactly one mission previously reviewed and authorized by owner within the private dashboard; consumes one-time grant, existing engine guards remain mandatory.',z.object({taskId:safeId,reviewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),controller.start,{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false});
  const agentProfile={name:z.string().min(1).max(80),role:z.string().min(1).max(100),division:z.string().max(60).optional(),model:z.string().min(1).max(180),description:z.string().max(2000).optional(),systemPrompt:z.string().max(4000).optional(),skillIds:z.array(safeId).max(6).optional()};
  add('agent_create','Create a new non-running text agent with a supported OpenRouter model. Does not spend or dispatch.',z.object({...agentProfile,requestId:safeId}).strict(),controller.createAgent,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  add('agent_update','Configure an existing settled OpenRouter text agent; no schedule or dispatch changes. Agent changes invalidate prior reviews.',z.object({...agentProfile,name:agentProfile.name.optional(),role:agentProfile.role.optional(),model:agentProfile.model.optional(),agentId:safeId}).strict(),controller.updateAgent,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  add('agent_pause','Pause or unpause a settled text agent without dispatching missions.',z.object({agentId:safeId,paused:z.boolean()}).strict(),controller.pauseAgent,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  add('workflow_create_draft','Create an owner-agreed ordered workflow of 1–6 linked task drafts. No dispatch; each step requires a reviewed start after its predecessor completes.',z.object({title:z.string().min(1).max(160),projectId:safeId.optional(),requestId:safeId,steps:z.array(z.object({title:z.string().min(1).max(160),description:z.string().min(1).max(12000),agentId:safeId,priority:z.enum(['low','normal','high','urgent']).optional()}).strict()).min(1).max(6)}).strict(),controller.workflowDraft,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  if(typeof engine.listMissionPlans==='function'){
   add('operations_overview','Read actual fleet, workflow status, budget and attention queue. No private memory or model dispatch.',z.object({}).strict(),controller.operationsOverview,{readOnlyHint:true});
   add('workflow_create_graph_draft','Create an owner-agreed graph workflow draft with bounded fan-out/fan-in and conditional steps. No dispatch; owner reviews exact graph in dashboard.',z.object({title:z.string().min(1).max(160),projectId:safeId.optional(),requestId:safeId,steps:z.array(z.object({key:safeId,title:z.string().min(1).max(160),description:z.string().min(1).max(12000),agentId:safeId,priority:z.enum(['low','normal','high','urgent']).optional(),dependsOn:z.array(safeId).max(11),when:z.object({step:safeId,status:z.enum(['done','failed'])}).strict().optional(),join:z.enum(['all','selected']).optional()}).strict()).min(1).max(12)}).strict(),controller.graphWorkflowDraft,{readOnlyHint:false,openWorldHint:false,idempotentHint:true});
  }
  const page={offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(50).optional()};
  if(salesPipeline){
   const digest=z.string().regex(/^[a-f0-9]{64}$/);
   add('tool_requests_list','Read exact pending Aura public research or draft-only outreach handoffs. Requires tools scope. No execution.',z.object({}).strict(),controller.toolRequests,{readOnlyHint:true});
   add('tool_request_claim','Claim an owner-reviewed pending tool request until its lease expires to avoid duplicate work. An expired lease can be reclaimed with the same digest. A claim does not authorize sending or paid inference.',z.object({requestId:safeId,expectedDigest:digest}).strict(),controller.claimTool,{readOnlyHint:false,openWorldHint:false});
   const source=z.object({url:z.string().max(2000),title:z.string().max(180),excerpt:z.string().max(800).optional()}).strict();
   const result=z.union([z.object({outcome:z.literal('completed'),searchedAt:z.string(),sources:z.array(source).min(1).max(8),summary:z.string().max(6000)}).strict(),z.object({outcome:z.literal('drafted'),draftReference:z.string().max(220),recipient:z.string().max(254),draftedAt:z.string()}).strict(),z.object({outcome:z.literal('blocked'),reason:z.string().max(1000)}).strict()]);
   add('tool_request_complete','Record actual Aura research sources or a private draft reference for the exact claimed handoff. No send, publish or paid inference.',z.object({requestId:safeId,expectedDigest:digest,claimId:safeId,result}).strict(),controller.completeTool,{readOnlyHint:false,idempotentHint:true,openWorldHint:false});
   add('skills_list','Read installed skill metadata for agent assignment; never expose raw skill files. Requires agent-management scope.',z.object({}).strict(),controller.skillsList,{readOnlyHint:true});
  }
  if(salesPipeline){
   const source=z.string().url().max(2000),iso=z.string().max(40),evidence=z.object({type:z.string().max(40),reference:z.string().min(1).max(240),occurredAt:iso,note:z.string().max(1000).optional()}).strict();
   const lead=z.object({companyNumber:z.string().min(8).max(8),companyName:z.string().min(1).max(160),location:z.string().min(1).max(130),category:z.string().min(1).max(100),contactEmail:z.string().email().max(254),companySource:source,contactSource:source,websiteStatus:z.enum(['no_standalone_found','weak_existing','website_request']),websiteSource:source,qualifiedAt:iso,notes:z.string().max(1000).optional()}).strict();
   add('sales_list','Read the private evidence-backed customer pipeline and actual milestone counts; no contact or dispatch.',z.object(page).strict(),controller.salesList,{readOnlyHint:true});
   add('sales_create','Record an owner-approved public Ltd business prospect with source references; does not send or spend. Requires sales scope.',z.object({lead,confirmed:z.literal(true)}).strict(),controller.salesCreate,{readOnlyHint:false,idempotentHint:true,openWorldHint:false});
   add('sales_transition','Record an owner-authorized actual sales milestone with durable evidence and exact record version. Never sends an email, books a meeting, or marks inferred sales.',z.object({leadId:safeId,stage:z.string().max(30),expectedVersion:z.number().int().min(1),evidence,confirmed:z.literal(true)}).strict(),controller.salesTransition,{readOnlyHint:false,openWorldHint:false});
   const contact=z.object({phone:z.string().max(32).optional(),email:z.string().max(180).optional()}).strict(),service=z.object({name:z.string().min(1).max(70),description:z.string().min(1).max(400)}).strict();
   const brief=z.object({companyName:z.string().min(1).max(120),companyNumber:z.string().length(8),area:z.string().min(1).max(120),headline:z.string().min(1).max(135),summary:z.string().min(1).max(600),services:z.array(service).min(1).max(6),contact,about:z.string().max(1000).optional(),theme:z.enum(['ink','coast','sage']).optional()}).strict();
   add('website_build_private','Build and verify a private static HTML/CSS website ZIP from an exact owner-approved structured brief. No paid model, external network, publishing or email. Requires artifacts scope.',z.object({brief,requestId:safeId,agentId:safeId.optional(),projectId:safeId.optional(),confirmed:z.literal(true)}).strict(),controller.websiteBuild,{readOnlyHint:false,idempotentHint:true,openWorldHint:false});
   add('text_export_private','Export exact completed provider output to a verified private text artifact. No new model call or external send; requires artifacts scope.',z.object({taskId:safeId,confirmed:z.literal(true)}).strict(),controller.textExport,{readOnlyHint:false,idempotentHint:true,openWorldHint:false});
  }

  add('council_create_draft','Create a bounded council draft: two distinct text speakers, 1–3 rounds, optional summarizer and project. Never dispatches or spends; launch requires owner review in private dashboard.',z.object({title:z.string().min(1).max(160),description:z.string().min(1).max(12000),agentAId:safeId,agentBId:safeId,rounds:z.number().int().min(1).max(3).optional(),summarizerId:safeId.optional(),projectId:safeId.optional(),requestId:safeId}).strict(),controller.councilDraft,{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false});
  add('council_list','Read compact private council summaries and turn status, paginated.',z.object(page).strict(),controller.listCouncils,{readOnlyHint:true});
  add('workflow_list','Read workflow steps, status and available project IDs, paginated.',z.object(page).strict(),controller.listWorkflows,{readOnlyHint:true});
  add('task_list','Read compact mission summaries; filter by agent or status and page.',z.object({...page,agentId:safeId.optional(),status:z.enum(['backlog','queued','running','needs_review','done','cancelled','failed']).optional()}).strict(),controller.listTasks,{readOnlyHint:true});
  res.on('close',()=>{void transport.close();void server.close()});
  try{await server.connect(transport);await transport.handleRequest(req,res,req.body)}catch{if(!res.headersSent)res.status(500).end()}
 });
 app.use((_req,res)=>res.status(404).end());
 app.use((e,_req,res,_next)=>{if(!res.headersSent)res.status(e.status===413?413:400).end()});
 // No private mutation or control methods are mounted publicly.
 const local={issuePairing:pair.issuePairing,pairedClient:pair.current,revokePairing:pair.revokeAll,prepareReview:controller.prepareReview,grantReviewedTask:controller.grantReviewedTask};
 return {app,local};
}
