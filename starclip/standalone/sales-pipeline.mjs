import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,lstatSync,realpathSync,openSync,closeSync,chmodSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';

const STAGES=Object.freeze(['qualified','drafted','contacted','replied','meeting','approved','built','qa_verified','security_verified','release_approved','delivered','opted_out','declined','bounced']);
const TERMINAL=new Set(['opted_out','declined','bounced']);
const WEBSITE=new Set(['no_standalone_found','weak_existing','website_request']);
const NEXT=Object.freeze({
 qualified:['drafted'],drafted:['contacted'],contacted:['replied','declined','bounced'],
 replied:['meeting','approved','declined'],meeting:['approved','declined'],approved:['built'],built:['qa_verified'],qa_verified:['security_verified'],security_verified:['release_approved'],release_approved:['delivered'],delivered:[]
});
const TYPES=Object.freeze({drafted:'draft',contacted:'sent_email',replied:'reply',meeting:'confirmed_meeting',approved:'client_approval',built:'build_artifact',qa_verified:'qa_verification',security_verified:'security_verification',release_approved:'release_signoff',delivered:'delivery',opted_out:'opt_out',declined:'decline',bounced:'bounce'});
const REFS=Object.freeze({
 draft:['draft','gmail-draft','task','doc','owner'],sent_email:['gmail','mail'],
 reply:['gmail','mail','owner'],confirmed_meeting:['calendar','gmail','mail','owner'],
 client_approval:['gmail','mail','doc','owner'],build_artifact:['artifact','owner'],qa_verification:['doc','owner'],security_verification:['doc','owner'],release_signoff:['doc','owner'],delivery:['gmail','mail','owner'],
 opt_out:['gmail','mail','owner'],decline:['gmail','mail','owner'],bounce:['gmail','mail']
});
const CREATE_KEYS=['companyNumber','companyName','location','category','contactEmail','companySource','contactSource','websiteStatus','websiteSource','qualifiedAt','notes'];
const MAX_RECORDS=10000;
const bad=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-or-v1-[a-z0-9]+|(?:password|api[_ -]?key|access[_ -]?token|authorization)\s*[:=])/i;
function object(v,keys,label){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw bad('Invalid '+label);
}
function str(v,label,max,{optional=false,multiline=false}={}){
 if(v===undefined&&optional)return '';
 if(typeof v!=='string'||v.length>max||(!optional&&!v.trim()))throw bad('Invalid '+label);
 const out=v.normalize('NFKC').trim();
 if(out.length>max||secret.test(out)||(multiline?/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/:/[\x00-\x1f\x7f]/).test(out))throw bad('Invalid '+label);
 return out;
}
function companyNo(v){
 const n=str(v,'company number',8).toUpperCase();
 if(!/^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/.test(n))throw bad('Company number must be an eight-character Companies House number');
 return n;
}
function url(v,label){
 const s=str(v,label,1400);let u;
 try{u=new URL(s)}catch{throw bad('Invalid '+label)}
 // These are evidence references only; they are never fetched by the pipeline.
 if(u.protocol!=='https:'||u.username||u.password||u.port||!u.hostname.includes('.')||u.hostname.endsWith('.local')||u.hostname.endsWith('.internal')||u.hostname.endsWith('.invalid')||u.hostname.endsWith('.test')||u.hostname.endsWith('.localhost')||/^[0-9.]+$/.test(u.hostname)||u.hostname.includes(':')||[...u.searchParams.keys()].some(k=>/token|secret|passw|signature|api[_-]?key|session|auth/i.test(k)))throw bad('Invalid public HTTPS '+label);
 return u.href;
}
function date(v,label,now){
 if(typeof v!=='string'||!(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v)||/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(v)))throw bad('Invalid '+label+' (use ISO date or timestamp)');
 const d=new Date(v),calendarDay=new Date(v.slice(0,10)+'T00:00:00Z');
 if(!Number.isFinite(+d)||!Number.isFinite(+calendarDay)||calendarDay.toISOString().slice(0,10)!==v.slice(0,10)||+d>+now)throw bad('Invalid or future '+label);
 return d.toISOString();
}
function email(v,company){
 const out=str(v,'public business inbox',254).toLowerCase();
 if(!/^[a-z0-9][a-z0-9.!#$%&'*+/=?^_`{|}~-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(out)||out.includes('..'))throw bad('Invalid business email');
 let [local,domain]=out.split('@');
 local=local.split('+')[0];
 // No guessed or personal-name inboxes. Require an ordinary business role or
 // a company-branded local part. The owner still has to attest that the public
 // source belongs to the company (the app cannot establish this by syntax).
 const generic=/^(?:info|hello|contact|office|enquiries|enquiry|sales|support|bookings|booking|team|admin|accounts|reception|shop|business|mail|orders|customer(?:service|services|care)|service|services|estimates|quotes|quote|marketing)$/i;
 const stop=new Set(['limited','ltd','cyf','cyfyngedig','the','and','company','holdings','group','services','service','solutions','roofing','trade','trades','business','uk','wales']);
 const names=company.toLowerCase().replace(/[^a-z0-9]+/g,' ').split(' ').filter(w=>w.length>=3&&!stop.has(w));
 const compact=local.replace(/[^a-z0-9]/g,'');
 if(!generic.test(compact)&&!names.some(w=>compact.includes(w)))throw bad('Use a published generic or company-branded business inbox, not a personal address');
 if(domain==='googlemail.com')domain='gmail.com';
 if(domain==='gmail.com')local=local.replace(/\./g,'');
 return {display:out,canonical:local+'@'+domain};
}
function qualified(data,now){
 object(data,CREATE_KEYS,'lead fields');
 const n=companyNo(data.companyNumber),name=str(data.companyName,'legal company name',160);
 if(!/(?:\b(?:limited|ltd|cyfyngedig|cyf)\.?$)/i.test(name))throw bad('Only a limited company legal name can qualify');
 const inbox=email(data.contactEmail,name);
 const companySource=url(data.companySource,'Companies House source'),u=new URL(companySource);
 if(u.hostname!=='find-and-update.company-information.service.gov.uk'||u.pathname.replace(/\/$/,'')!=='/company/'+n)throw bad('Companies House source must match the exact company number');
 const websiteStatus=str(data.websiteStatus,'website status',40);
 if(!WEBSITE.has(websiteStatus))throw bad('Qualification requires a specific supported website opportunity, not unknown website status');
 const info={
 companyNumber:n,companyName:name,location:str(data.location,'Welsh trading location',130),category:str(data.category,'business category',100),
 contactEmail:inbox.display,companySource,contactSource:url(data.contactSource,'public business contact source'),
 websiteStatus,websiteSource:url(data.websiteSource,'website opportunity evidence'),qualifiedAt:date(data.qualifiedAt,'qualification date',now),
 notes:str(data.notes,'qualification notes',1000,{optional:true,multiline:true})
 };
 return {info,canonical:inbox.canonical};
}
function eventFor(stage,value,now,last){
 object(value,['type','reference','occurredAt','note'],'milestone evidence');
 if(value.type!==TYPES[stage])throw bad('Evidence type must be '+TYPES[stage]);
 const type=value.type,reference=str(value.reference,'evidence reference',240);
 const m=reference.match(/^([a-z-]+):([A-Za-z0-9][A-Za-z0-9_.:@/+\-=]{0,190})$/);
 if(!m||!REFS[type].includes(m[1]))throw bad('Supply a durable evidence reference ('+REFS[type].map(x=>x+':<id>').join(', ')+')');
 const note=str(value.note,'evidence note',1000,{optional:true,multiline:true});
 if((m[1]==='owner'||['qa_verification','security_verification','release_signoff'].includes(type))&&!note)throw bad('Actual test or owner sign-off evidence requires a note');
 const occurredAt=date(value.occurredAt,'event date',now);
 if(occurredAt<last.occurredAt)throw bad('Evidence must be chronological; event predates the preceding recorded milestone');
 return {stage,type,reference,occurredAt,note};
}
function storage(dataDir){
 if(typeof dataDir!=='string'||!dataDir.trim())throw bad('dataDir required');
 const dir=resolve(dataDir);mkdirSync(dir,{recursive:true,mode:0o700});
 const st=lstatSync(dir);if(!st.isDirectory()||realpathSync(dir)!==dir||(st.mode&0o022))throw bad('Unsafe sales data directory',409);
 const filename=join(dir,'sales-pipeline.sqlite');
 function check(name,mayAbsent){
  try{const s=lstatSync(name);if(!s.isFile()||s.nlink!==1||realpathSync(name)!==name)throw bad('Unsafe sales database file',409);return true}
  catch(e){if(mayAbsent&&e.code==='ENOENT')return false;throw e}
 }
 // Reject unexpected sidecars/symlinks instead of opening attacker-selected paths.
 check(filename+'-journal',true); // SQLite can recover a legitimate hot DELETE journal.
 for(const suffix of ['-wal','-shm'])if(check(filename+suffix,true))throw bad('Unexpected WAL sidecars; inspect sales ledger offline',409);
 if(!check(filename,true)){
  try{const fd=openSync(filename,'wx',0o600);closeSync(fd)}catch(e){if(e.code!=='EEXIST')throw e;check(filename,false)}
 }
 chmodSync(filename,0o600);
 return filename;
}
/**
 * Private owner-recorded acquisition ledger. It does not browse, send, or
 * independently verify evidence, and cannot turn generated drafts into actual
 * customer milestones. Every transition must be explicitly recorded by owner.
 */
export function createSalesPipeline({dataDir,now=()=>new Date()}={}){
 const filename=storage(dataDir),db=new DatabaseSync(filename);
 try{
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version!==0&&version!==1)throw bad('Unsupported sales ledger version',503);
  db.exec('CREATE TABLE IF NOT EXISTS sales_leads (id TEXT PRIMARY KEY, company_number TEXT NOT NULL UNIQUE, contact_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL, record TEXT NOT NULL); PRAGMA user_version=1;');
 }catch(e){db.close();throw e}
 let closed=false;
 const assertOpen=()=>{if(closed)throw bad('Sales ledger closed',503)};
 const time=()=>{const t=new Date(now());if(!Number.isFinite(+t))throw bad('Sales ledger clock unavailable',503);return t};
  const tx=fn=>{
  assertOpen();db.exec('BEGIN IMMEDIATE');
  try{const value=fn();db.exec('COMMIT');return value}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
 };
 const decode=row=>{
  if(!row)throw bad('Lead not found',404);
  const x=JSON.parse(row.record);
  if(x.id!==row.id||x.version!==row.version||x.companyNumber!==row.company_number||!STAGES.includes(x.stage)||!Array.isArray(x.history)||x.history.at(-1)?.stage!==x.stage)throw bad('Invalid sales ledger record; inspect backup',503);
  return x;
 };
 const byId=id=>{if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))throw bad('Invalid lead ID');return decode(db.prepare('SELECT * FROM sales_leads WHERE id=?').get(id))};
 function create(data){
  const t=time(),{info,canonical}=qualified(data,t);
  return tx(()=>{
   const existing=db.prepare('SELECT * FROM sales_leads WHERE company_number=?').get(info.companyNumber);
   if(existing){
    const r=decode(existing);
    if(CREATE_KEYS.every(k=>r[k]===info[k]))return r;
    throw bad('Company already exists; review its existing lead rather than contacting twice',409);
   }
   if(db.prepare('SELECT id FROM sales_leads WHERE contact_key=?').get(canonical))throw bad('Business inbox already exists or is suppressed; do not duplicate outreach',409);
   if(db.prepare('SELECT COUNT(*) AS total FROM sales_leads').get().total>=MAX_RECORDS)throw bad('Sales ledger limit reached',409);
   const at=t.toISOString(),r={id:randomUUID(),...info,createdAt:at,updatedAt:at,version:1,stage:'qualified',suppressed:false,
    history:[{stage:'qualified',type:'public_company_evidence',reference:info.companySource,occurredAt:info.qualifiedAt,note:'Owner recorded public company/contact/website sources; independent verification is not performed by this ledger.',recordedAt:at}]};
   db.prepare('INSERT INTO sales_leads(id,company_number,contact_key,version,record) VALUES(?,?,?,?,?)').run(r.id,r.companyNumber,canonical,r.version,JSON.stringify(r));
   return r;
  });
 }
 function transition(id,data){
  object(data,['stage','expectedVersion','evidence'],'lead transition');
  if(!Number.isSafeInteger(data.expectedVersion)||data.expectedVersion<1||!Object.hasOwn(TYPES,data.stage))throw bad('Invalid transition stage or version');
  return tx(()=>{
   const r=byId(id);
   if(r.version!==data.expectedVersion)throw bad('Lead changed; refresh before recording a milestone',409);
   const stage=data.stage;
   if(stage===r.stage||stage!=='opted_out'&&(TERMINAL.has(r.stage)||!(NEXT[r.stage]??[]).includes(stage)))throw bad('Milestone cannot be skipped, repeated or reopened; suppressed leads must not be contacted',409);
   const t=time(),event=eventFor(stage,data.evidence,t,r.history.at(-1)),at=t.toISOString();
   const next={...r,version:r.version+1,updatedAt:at,stage,suppressed:r.suppressed||TERMINAL.has(stage),history:[...r.history,{...event,recordedAt:at}]};
   const changed=db.prepare('UPDATE sales_leads SET version=?, record=? WHERE id=? AND version=?').run(next.version,JSON.stringify(next),id,r.version);
   if(changed.changes!==1)throw bad('Lead changed; refresh before recording a milestone',409);
   return next;
  });
 }
 function get(id){assertOpen();return byId(id)}
 function list({offset=0,limit=100}={}){
  assertOpen();
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>500)throw bad('Invalid sales pagination');
  const all=db.prepare('SELECT * FROM sales_leads ORDER BY rowid DESC').all().map(decode);
  const metrics={total:all.length,...Object.fromEntries(STAGES.map(s=>[s,0])),suppressed:0,replyRate:0};
  for(const r of all){
   const stages=new Set(r.history.map(e=>e.stage));
   for(const s of stages)if(STAGES.includes(s))metrics[s]++;
   if(r.suppressed)metrics.suppressed++;
  }
  metrics.replyRate=metrics.contacted?metrics.replied/metrics.contacted:0;
  return {records:all.slice(offset,offset+limit),metrics,stages:[...STAGES],total:all.length,offset,limit,hasMore:offset+limit<all.length,evidenceBasis:'owner_recorded_source_references'};
 }
 function close(){if(!closed){closed=true;db.close()}}
 return {list,get,create,transition,close};
}
