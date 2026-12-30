import {lstatSync,readFileSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {InvalidClientMetadataError,InvalidGrantError,InvalidRequestError,InvalidTokenError,InvalidScopeError} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import {SCOPES} from './controller.mjs';
const secret=()=>randomBytes(32).toString('base64url');
const sha=x=>createHash('sha256').update(x).digest('hex');
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const escape=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uniq=x=>Array.isArray(x)&&x.length>0&&new Set(x).size===x.length&&x.every(s=>SCOPES.includes(s));
export function createPairingProvider({resource,issuer,redirectUris,now=Date.now,onRevoke=()=>{},storageFile=null}){
 if(!Array.isArray(redirectUris)||!redirectUris.length||redirectUris.some(x=>{try{const u=new URL(x);return u.protocol!=='https:'||!!u.hash||!!u.username||!!u.password||!!u.search}catch{return true}}))throw Error('Exact HTTPS callback allowlist required');
 const clients=new Map(),requests=new Map(),codes=new Map(),access=new Map(),refresh=new Map(),usedRefresh=new Map();
 let pairing=null,paired=null;
 let storageFault=false;
 function persist(){
  if(!storageFile)return;if(storageFault)throw new InvalidRequestError('Private connector storage unavailable');
  const tmp=storageFile+'.'+secret()+'.tmp';let fd,dir;
  try{
   fd=openSync(tmp,'wx',0o600);
   writeFileSync(fd,JSON.stringify({version:1,resource:resource.href,issuer:issuer.href,redirectUris,paired,clients:[...clients],access:[...access],refresh:[...refresh],usedRefresh:[...usedRefresh]}),'utf8');
   fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(tmp,storageFile);
   dir=openSync(dirname(storageFile),'r');fsyncSync(dir);closeSync(dir);dir=undefined;
  }catch{
   if(fd!==undefined)try{closeSync(fd)}catch{}if(dir!==undefined)try{closeSync(dir)}catch{}try{unlinkSync(tmp)}catch{}
   storageFault=true;pairing=null;paired=null;clients.clear();requests.clear();codes.clear();access.clear();refresh.clear();usedRefresh.clear();onRevoke();
   throw new InvalidRequestError('Private connector storage fault; access revoked');
  }
 }
 if(storageFile){
  if(!isAbsolute(storageFile))throw Error('Private connector storage path must be absolute');
  try{
   const st=lstatSync(storageFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(st.mode&0o077)!==0||st.uid!==process.getuid()||st.size>4_000_000)throw Error('Unsafe private connector storage');
   const d=JSON.parse(readFileSync(storageFile,'utf8'));
   if(d.version!==1||d.resource!==resource.href||d.issuer!==issuer.href||JSON.stringify(d.redirectUris)!==JSON.stringify(redirectUris))throw Error('Private connector identity changed');
   for(const [map,rows,max] of [[clients,d.clients,128],[access,d.access,1],[refresh,d.refresh,1],[usedRefresh,d.usedRefresh,4096]]){
    if(!Array.isArray(rows)||rows.length>max||rows.some(row=>!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[1]||typeof row[1]!=='object'))throw Error('Malformed private connector state');
    for(const [k,v] of rows)map.set(k,v);
   }
   paired=d.paired??null;
   if(paired&&(!clients.has(paired.clientId)||!uniq(paired.scopes)||!Number.isFinite(paired.expires)))throw Error('Invalid paired client');
  }catch(e){if(e.code!=='ENOENT')throw Error('Private connector state could not be verified; owner recovery required.')}
 }
 const expire=()=>{if(storageFault)throw new InvalidRequestError('Private connector storage unavailable');let changed=false;for(const map of [requests,codes,access,refresh,usedRefresh])for(const [k,v] of map)if(v.expires<=now()){map.delete(k);if([access,refresh,usedRefresh].includes(map))changed=true}for(const [k,v] of clients)if(k!==paired?.clientId&&v.localExpires<=now()){clients.delete(k);changed=true}if(pairing?.expires<=now())pairing=null;if(paired?.expires<=now()){paired=null;access.clear();refresh.clear();usedRefresh.clear();onRevoke();changed=true}if(changed)persist()};
 const revokeAll=()=>{pairing=null;paired=null;requests.clear();codes.clear();access.clear();refresh.clear();usedRefresh.clear();onRevoke();persist()};
 function issuePairing({scopes=SCOPES}={}){
  expire();if(!uniq(scopes))throw Error('Invalid scopes');
  const code=secret();pairing={digest:sha(code),scopes:[...scopes],expires:now()+300000,attempts:0};requests.clear();codes.clear();
  return {code,expiresAt:new Date(pairing.expires).toISOString(),scopes:pairing.scopes.slice()};
 }
 const exactResource=r=>r instanceof URL&&r.href===resource.href;
 const getClient=id=>{expire();const c=clients.get(id);if(!c)return undefined;const {localExpires,...out}=c;return out};
 const clientsStore={getClient,registerClient(c){
  expire();if(!pairing||clients.size>=128)throw new InvalidClientMetadataError('Owner must open private pairing window');
  if(c.redirect_uris.length!==1||!redirectUris.includes(c.redirect_uris[0])||!['none','client_secret_post'].includes(c.token_endpoint_auth_method)||c.grant_types?.some(g=>!['authorization_code','refresh_token'].includes(g))||c.response_types?.some(t=>t!=='code'))throw new InvalidClientMetadataError('Client metadata not allowed');
  const clean={client_id:c.client_id,client_id_issued_at:c.client_id_issued_at,redirect_uris:c.redirect_uris,token_endpoint_auth_method:c.token_endpoint_auth_method,grant_types:['authorization_code','refresh_token'],response_types:['code'],...(c.client_secret?{client_secret:c.client_secret,client_secret_expires_at:c.client_secret_expires_at}:{})};
  clients.set(clean.client_id,{...clean,localExpires:now()+3600000});persist();return clean;
 }};
 function codeRecord(c,code){
  expire();const d=typeof code==='string'&&code.length<=128?codes.get(sha(code)):null;
  if(!d||d.clientId!==c.client_id)throw new InvalidGrantError('Invalid authorization code');return d;
 }
 function issueTokens(clientId,scopes){
  if(!paired||paired.clientId!==clientId||paired.expires<=now())throw new InvalidGrantError('Pairing expired');
  const token=secret(),renew=secret(),expiry=Math.min(paired.expires,now()+15*60000);
  for(const [key,value] of access)if(value.clientId===clientId)access.delete(key);
  access.set(sha(token),{clientId,scopes:[...scopes],expires:expiry});
  refresh.set(sha(renew),{clientId,scopes:[...scopes],expires:paired.expires});
  persist();return {access_token:token,token_type:'Bearer',expires_in:Math.floor((expiry-now())/1000),refresh_token:renew,scope:scopes.join(' ')};
 }
 function authenticateNow(token){
  expire();const d=typeof token==='string'&&token.length<=128?access.get(sha(token)):null;
  if(!d||paired?.clientId!==d.clientId)throw new InvalidTokenError('Invalid or expired access token');
  return {token,clientId:d.clientId,scopes:[...d.scopes],expiresAt:Math.floor(d.expires/1000),resource};
 }
 const provider={clientsStore,
  async authorize(c,params,res){
   expire();const scopes=params.scopes?.length?params.scopes:['starclip.read'];
   if(!pairing||requests.size>=64||!exactResource(params.resource)||!redirectUris.includes(params.redirectUri)||!uniq(scopes)||!scopes.every(s=>pairing.scopes.includes(s))||!params.state||params.state.length>512||!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge))throw new InvalidRequestError('Pairing disabled or request is invalid');
   const nonce=secret();requests.set(sha(nonce),{clientId:c.client_id,params:{...params,scopes},expires:Math.min(pairing.expires,now()+180000)});
   res.status(200).type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><title>StarClip private pairing</title><h1>Pair StarClip</h1><p>Approve this exact connector callback:</p><p>'+escape(params.redirectUri)+'</p><p>Scopes: '+escape(scopes.join(', '))+'</p><p>Enter the single-use code generated in your private StarClip dashboard. Never paste it into chat.</p><form method="post" action="/starclip-oauth/consent"><input type="hidden" name="request" value="'+nonce+'"><label>Pairing code <input name="code" type="password" required autocomplete="off" maxlength="64"></label><button type="submit">Approve pairing</button></form>');
  },
  async challengeForAuthorizationCode(c,code){return codeRecord(c,code).params.codeChallenge},
  async exchangeAuthorizationCode(c,code,_verifier,redirectUri,r){
   const d=codeRecord(c,code);if(!exactResource(r)||redirectUri!==d.params.redirectUri)throw new InvalidGrantError('Mismatched authorization request');
   codes.delete(sha(code));access.clear();refresh.clear();usedRefresh.clear();onRevoke();paired={clientId:c.client_id,scopes:d.params.scopes,expires:now()+7*86400000};clients.get(c.client_id).localExpires=now()+30*86400000;
   return issueTokens(c.client_id,d.params.scopes);
  },
  async exchangeRefreshToken(c,token,requested,r){
   expire();if(typeof token!=='string'||token.length>128||!exactResource(r))throw new InvalidGrantError('Invalid refresh token');
   const key=sha(token),old=refresh.get(key);
   if(!old||old.clientId!==c.client_id){if(usedRefresh.get(key)?.clientId===c.client_id&&paired?.clientId===c.client_id)revokeAll();throw new InvalidGrantError('Invalid refresh token')}
   const scopes=requested??old.scopes;if(!uniq(scopes)||!scopes.every(s=>old.scopes.includes(s)))throw new InvalidScopeError('Cannot expand token scope');
   refresh.delete(key);usedRefresh.set(key,old);if(usedRefresh.size>=4096){revokeAll();throw new InvalidGrantError('Pairing exhausted; pair again')}
   paired.scopes=[...scopes];return issueTokens(c.client_id,scopes);
  },
  async verifyAccessToken(token){return authenticateNow(token)},
  async revokeToken(c,req){
   expire();if(typeof req.token!=='string'||req.token.length>128)return;
   const key=sha(req.token);if((access.get(key)||refresh.get(key)||usedRefresh.get(key))?.clientId===c.client_id)revokeAll();
  }
 };
 function consent({request,code}){
  expire();if(typeof request!=='string'||request.length!==43||typeof code!=='string'||code.length!==43||!pairing||pairing.attempts>=5)throw Error('Invalid or expired pairing request');
  const pending=requests.get(sha(request));if(!pending)throw Error('Invalid or expired pairing request');
  if(!eq(pairing.digest,sha(code))){pairing.attempts++;if(pairing.attempts>=5){pairing=null;requests.clear()}throw Error('Invalid or expired pairing request')}
  pairing=null;requests.clear();codes.clear();const value=secret();codes.set(sha(value),{...pending,expires:now()+120000});
  const redirect=new URL(pending.params.redirectUri);redirect.searchParams.set('code',value);redirect.searchParams.set('state',pending.params.state);redirect.searchParams.set('iss',issuer.href);return redirect.href;
 }
 function current(){expire();return paired?{clientId:paired.clientId,scopes:[...paired.scopes],expiresAt:new Date(paired.expires).toISOString()}:null}
 const isPaired=(id,scope)=>{expire();return !!paired&&paired.clientId===id&&paired.scopes.includes(scope)};
 return {provider,issuePairing,consent,revokeAll,current,isPaired,authenticateNow};
}
