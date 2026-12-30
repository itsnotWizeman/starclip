import { createHash } from 'node:crypto';

/** Pure, deterministic, offline website starter. No network, storage or model calls. */
const THEMES=Object.freeze({
  ink:Object.freeze({paper:'#f9f6ef',surface:'#ffffff',text:'#202b32',muted:'#455b62',accent:'#1c5149',dark:'#18352f',line:'#d4ddd9',soft:'#e1efea'}),
  coast:Object.freeze({paper:'#f1f6f9',surface:'#ffffff',text:'#18323f',muted:'#3c5969',accent:'#174974',dark:'#173d58',line:'#ccdce5',soft:'#deecf5'}),
  sage:Object.freeze({paper:'#f5f5ec',surface:'#ffffff',text:'#273128',muted:'#4d5d4d',accent:'#35572f',dark:'#263c23',line:'#d5ddd0',soft:'#e7eddd'})
});
const FILE_NAMES=['README.md','index.html','preview.html','styles.css'];
const REVIEW=Object.freeze([
 'Verify the company registration, active limited-company status, location in Wales and decision-maker authority against an authoritative source.',
 'Confirm all supplied services, contact details, statements, trading address and brand rights; obtain explicit client approval.',
 'Review the actual mobile/desktop rendering, copy, keyboard navigation and screen-reader experience of this draft.',
 'Confirm real enquiry routing and privacy notice, consent, spam controls, retention and delivery testing before enabling a form.',
 'Check required company disclosures, policies, accessibility and sector-specific obligations with the owner before publication.',
 'Obtain explicit approval for domain/hosting purchases, deployment, outreach or transmitting any client information.'
]);
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
const own=(o,k)=>Object.hasOwn(o,k);
const obj=(value,label,allowed)=>{
  if(value===null||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw new TypeError('Invalid '+label+': object required');
  for(const k of Object.keys(value))if(!allowed.includes(k))throw new TypeError('Unknown '+label+' field: '+k);
  return value;
};
const clean=(value,label,max,optional=false)=>{
  if(optional&&(value===undefined||value===null||value===''))return '';
  if(typeof value!=='string')throw new TypeError('Invalid '+label+': text required');
  if(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value))throw new TypeError('Invalid '+label+': control characters');
  const text=value.normalize('NFC').trim();
  if(!text||text.length>max)throw new TypeError('Invalid '+label+' length (1–'+max+')');
  return text;
};
const esc=s=>s.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function normalize(raw){
 const b=obj(raw,'brief',['companyName','companyNumber','area','headline','summary','services','contact','about','theme']);
 const companyName=clean(b.companyName,'companyName',120);
 const companyNumber=clean(b.companyNumber,'companyNumber',8);
 if(!/^\d{8}$/.test(companyNumber))throw new TypeError('Invalid companyNumber: expected eight-digit England & Wales company number; verify company type/location separately');
 const area=clean(b.area,'area',120),headline=clean(b.headline,'headline',135),summary=clean(b.summary,'summary',600);
 if(!Array.isArray(b.services)||b.services.length<1||b.services.length>6)throw new TypeError('Invalid services length: choose 1–6 services');
 const services=b.services.map((item,i)=>{const x=obj(item,'service',['name','description']);return {name:clean(x.name,'service '+(i+1)+' name',70),description:clean(x.description,'service '+(i+1)+' description',400)}});
 const contact=obj(b.contact,'contact',['phone','email']);
 const phone=clean(contact.phone,'phone',32,true),email=clean(contact.email,'email',180,true);
 if(phone&&!/^\+?[0-9][0-9(). -]{5,29}[0-9]$/.test(phone))throw new TypeError('Invalid phone format');
 if(email&&!/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email))throw new TypeError('Invalid email format');
 if(!phone&&!email)throw new TypeError('Contact phone or email required');
 const about=clean(b.about,'about',1000,true);
 const theme=b.theme===undefined?'ink':clean(b.theme,'theme',16);
 if(!own(THEMES,theme))throw new TypeError('Unsupported theme');
 return {companyName,companyNumber,area,headline,summary,services,contact:{phone,email},about,theme};
}
function cssFor(t){return `/* Original static website starter; generated locally. */
:root{--paper:${t.paper};--surface:${t.surface};--text:${t.text};--muted:${t.muted};--accent:${t.accent};--dark:${t.dark};--line:${t.line};--soft:${t.soft};--on-dark:#ffffff;--max:72rem}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--paper);color:var(--text);font:1rem/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:3px}a:focus-visible{outline:3px solid currentColor;outline-offset:5px}h1,h2,h3,p{overflow-wrap:anywhere}h1,h2,h3{line-height:1.12;letter-spacing:-.035em}h1{font-size:clamp(2.25rem,5vw,4.6rem);margin:.5rem 0 1rem;max-width:16ch}h2{font-size:clamp(1.9rem,3.6vw,3rem);margin:0 0 1rem}h3{font-size:1.3rem;margin:.65rem 0}p{margin:0 0 1rem}.shell{width:min(100% - 2rem,var(--max));margin-inline:auto}.skip{position:absolute;top:.5rem;left:.5rem;padding:.6rem 1rem;background:var(--surface);transform:translateY(-200%);z-index:2}.skip:focus{transform:translateY(0)}.draft-note{background:var(--soft);color:var(--text);font-size:.8rem;text-align:center;border-bottom:1px solid var(--line);padding:.35rem 1rem}.draft-note p{margin:0}.header{background:var(--surface);border-bottom:1px solid var(--line)}.header-row{display:flex;align-items:center;justify-content:space-between;gap:1.25rem;padding-block:1.1rem;flex-wrap:wrap}.brand{font-weight:780;font-size:1.2rem;color:var(--text);display:flex;align-items:center;gap:.7rem;text-decoration:none;min-width:0;overflow-wrap:anywhere}.brand-mark{display:inline-grid;place-items:center;width:2.4rem;height:2.4rem;flex:none;background:var(--accent);border-radius:.75rem;color:white;font-size:1rem;font-weight:850}.nav{display:flex;gap:1rem;flex-wrap:wrap;align-items:center}.nav a{font-weight:650;font-size:.88rem;color:var(--text)}.nav .small-cta{background:var(--accent);color:white;padding:.6rem .9rem;border-radius:.5rem;text-decoration:none}.eyebrow{font-size:.76rem;letter-spacing:.13em;text-transform:uppercase;font-weight:780;color:var(--accent);margin:0 0 .65rem}.hero{padding-block:clamp(2.4rem,7vw,6.2rem);display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,.8fr);align-items:center;gap:clamp(1.8rem,5vw,4.8rem)}.hero-copy .summary{font-size:clamp(1.02rem,1.4vw,1.22rem);color:var(--muted);max-width:42rem}.buttons{display:flex;gap:.9rem;flex-wrap:wrap;margin-top:1.7rem}.button{display:inline-flex;align-items:center;justify-content:center;min-height:2.9rem;border-radius:.55rem;padding:.75rem 1.2rem;text-decoration:none;font-size:.95rem;font-weight:720;background:var(--accent);color:white}.button.secondary{background:transparent;border:1px solid var(--accent);color:var(--accent)}.hero-panel{background:var(--dark);color:var(--on-dark);padding:clamp(1.4rem,4vw,3rem);min-width:0;border-radius:1.25rem;box-shadow:0 12px 32px #16292422;position:relative;overflow:hidden}.hero-panel h2{font-size:1.5rem;letter-spacing:-.025em} .hero-panel .eyebrow{color:white;opacity:.9}.panel-rule{height:1px;background:#ffffff44;margin:1.5rem 0}.mini-service{display:flex;gap:.75rem;align-items:flex-start;margin:.85rem 0}.mini-service .number{border:1px solid #ffffff66;border-radius:.5rem;padding:.2rem .45rem;flex:none;font-weight:700;font-size:.7rem}.section{padding-block:clamp(2.6rem,6vw,4.8rem);border-top:1px solid var(--line)}.section-head{max-width:42rem;margin-bottom:1.75rem}.section-head p{color:var(--muted)}.services{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:1rem}.service{padding:1.5rem;background:var(--surface);border:1px solid var(--line);border-radius:.9rem}.service-number{color:var(--accent);font-size:.8rem;font-weight:800;letter-spacing:.1em}.service p{color:var(--muted);margin-bottom:0}.about-grid{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:2rem}.about-grid p{color:var(--muted);font-size:1.05rem}.contact-card{background:var(--accent);color:white;padding:clamp(1.5rem,3vw,2.6rem);border-radius:1rem;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.8fr);gap:1.6rem;align-items:start}.contact-card .eyebrow{color:white}.contact-card h2{font-size:2rem}.contact-details{border-left:1px solid #ffffff88;padding-left:1.5rem;overflow-wrap:anywhere}.contact-details dl{margin:0}.contact-details dt{font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;font-weight:750}.contact-details dd{margin:0 0 .8rem;font-weight:700}.footer{padding-block:1.8rem;background:var(--surface);border-top:1px solid var(--line)}.footer-row{display:flex;gap:1.3rem;justify-content:space-between;flex-wrap:wrap;color:var(--muted);font-size:.85rem}.footer-row p{margin:0;max-width:40rem}.footer strong{color:var(--text)}
@media(max-width:760px){.header-row{gap:.75rem}.nav{gap:.8rem}.hero,.about-grid,.contact-card{grid-template-columns:1fr}.hero{padding-top:2rem;gap:1.5rem}.contact-details{border-left:0;border-top:1px solid #fff8;padding:1rem 0 0}.hero h1{max-width:24ch}.nav a{font-size:.86rem}}
@media(max-width:380px){.shell{width:calc(100% - 1.25rem)}.button{width:100%}.nav{width:100%}.brand{font-size:1.05rem}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
`}
function render(b,css,standalone){
 const e=esc;const mark=e((b.companyName.match(/[\p{L}\p{N}]/u)||['W'])[0].toLocaleUpperCase('en-GB'));
 const csp="default-src 'none'; style-src "+(standalone?"'unsafe-inline'":"'self'")+"; img-src 'none'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
 const meta=e(b.summary.slice(0,160));
 const styles=standalone?'<style>'+css+'</style>':'<link rel="stylesheet" href="styles.css">';
 const services=b.services.map((s,i)=>`<article class="service"><span class="service-number" aria-hidden="true">${String(i+1).padStart(2,'0')}</span><h3>${e(s.name)}</h3><p>${e(s.description)}</p></article>`).join('');
 const mini=b.services.slice(0,4).map((s,i)=>`<div class="mini-service"><span class="number" aria-hidden="true">${String(i+1).padStart(2,'0')}</span><span>${e(s.name)}</span></div>`).join('');
 const about=b.about?`<section id="about" class="section"><div class="about-grid"><div><p class="eyebrow">About us</p><h2>Meet ${e(b.companyName)}</h2></div><p>${e(b.about)}</p></div></section>`:'';
 const contact=(b.contact.phone?`<dt>Telephone</dt><dd>${e(b.contact.phone)}</dd>`:'')+(b.contact.email?`<dt>Email</dt><dd>${e(b.contact.email)}</dd>`:'');
 return `<!doctype html>
<html lang="en-GB">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer"><meta name="description" content="${meta}">
<title>${e(b.companyName)} | ${e(b.area)}</title>${styles}</head>
<body><a class="skip" href="#main-content">Skip to content</a>
<aside class="draft-note" aria-label="Private review"><p><strong>Private review draft.</strong> Not approved for publication. No submissions enabled.</p></aside>
<header class="header"><div class="header-row shell"><a class="brand" href="#main-content"><span class="brand-mark" aria-hidden="true">${mark}</span><span>${e(b.companyName)}</span></a><nav class="nav" aria-label="Primary"><a href="#services">Services</a>${b.about?'<a href="#about">About</a>':''}<a class="small-cta" href="#contact">Contact</a></nav></div></header>
<main id="main-content" class="shell" tabindex="-1"><section class="hero" aria-labelledby="hero-heading"><div class="hero-copy"><p class="eyebrow">${e(b.area)}</p><h1 id="hero-heading">${e(b.headline)}</h1><p class="summary">${e(b.summary)}</p><div class="buttons"><a class="button" href="#contact">Contact us</a><a class="button secondary" href="#services">Explore services</a></div></div><aside class="hero-panel" aria-label="Services at a glance"><p class="eyebrow">At a glance</p><h2>How we can help</h2><div class="panel-rule" aria-hidden="true"></div>${mini}</aside></section>
<section id="services" class="section"><div class="section-head"><p class="eyebrow">What we do</p><h2>Our services</h2></div><div class="services">${services}</div></section>
${about}
<section id="contact" class="section"><div class="contact-card"><div><p class="eyebrow">Get in touch</p><h2>Contact details</h2><p>Enquiry submission is not enabled in this private prototype. Details are displayed for owner review only.</p></div><div class="contact-details"><dl>${contact}<dt>Area</dt><dd>${e(b.area)}</dd></dl></div></div></section></main>
<footer class="footer"><div class="footer-row shell"><p><strong>${e(b.companyName)}</strong><br>Company number supplied for review: ${e(b.companyNumber)} (unverified).</p><p>Private starter website. Company details, disclosures, privacy notice and enquiry route require owner verification before launch.</p></div></footer></body></html>
`;
}
const README=`# Web Will Work — private review starter

These files are a local prototype, not a live customer website. Open **preview.html** directly for a one-file offline review, or open **index.html** with **styles.css** in the same directory. The preview contains no active forms, call links, external requests, trackers, remote assets or scripts. Company details and factual claims came from the supplied brief and have not been independently verified. Do not upload this draft to public hosting.

## Delivery checklist
${REVIEW.map(a=>'- [ ] '+a).join('\n')}

## Internal service workflow
1. Lead researcher: verify a Wales limited company and eligible public contact route; record source and date. Do not collect unrelated personal data. No unsolicited outreach.
2. Account lead: qualify website need, agree scope, client asset rights, content obligations, owner-approved quote target offer (internal planning, not public quote), timeline and revision allowance. Stop until owner approves the brief.
3. Copywriter: use client-supplied facts only; record missing claims instead of inventing testimonials, statistics, qualifications or offers.
4. Designer/developer: build private mobile-first review; verify layout, accessibility and acceptance. No external data transmissions or purchases.
5. QA reviewer: independently test content, responsiveness, keyboard, security, contact workflow and privacy. Record evidence and unresolved items.
6. Owner: approve final content, disclosures, data processing, scope and pricing before client delivery or publication. Hosting, domain and any live lead capture require separately approved changes.

The generator provides a reusable first draft, not a certified ready-to-publish website or customer work.
`;
function luminance(hex){
 const channels=hex.slice(1).match(/../g).map(p=>parseInt(p,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
 return .2126*channels[0]+.7152*channels[1]+.0722*channels[2]
}
function ratio(a,b){const [lo,hi]=[luminance(a),luminance(b)].sort((x,y)=>x-y);return (hi+.05)/(lo+.05)}
/** Checks only this generator's static contract, not arbitrary HTML safety or WCAG conformance. */
export function validateWebsite(files){
 const checks=[];
 const add=(id,pass,detail)=>checks.push({id,pass:Boolean(pass),detail});
 const isPackage=files&&typeof files==='object'&&!Array.isArray(files);
 const names=isPackage?Object.keys(files).sort():[];
 add('files',JSON.stringify(names)===JSON.stringify(FILE_NAMES)&&names.every(n=>typeof files[n]==='string'&&files[n].length<=150000),'Exactly four fixed bounded text files');
 const idx=typeof files?.['index.html']==='string'?files['index.html']:'';
 const preview=typeof files?.['preview.html']==='string'?files['preview.html']:'';
 const css=typeof files?.['styles.css']==='string'?files['styles.css']:'';
 const docs=typeof files?.['README.md']==='string'?files['README.md']:'';
 const all=[idx,preview];
 add('offline',all.every(h=>!/<(?:script|iframe|frame|object|embed|form|input|img|svg|video|audio|source|base|meta[^>]+http-equiv=["']refresh)\b/i.test(h)&&!/<[^>]+\son[a-z]+\s*=/i.test(h)&&[...h.matchAll(/\s(?:href|src|action)\s*=\s*"([^"]*)"/gi)].every(m=>m[1]==='styles.css'||/^#[a-z-]+$/.test(m[1])))&&!/@import|url\s*\(/i.test(css),'No active elements or external resource URL in generated package');
 add('private',all.every(h=>h.includes('name="robots" content="noindex, nofollow, noarchive"')&&h.includes('Private review draft.')&&h.includes('no-referrer')&&h.includes("default-src 'none'")&&h.includes("script-src 'none'")&&h.includes("connect-src 'none'")&&h.includes("form-action 'none'")&&h.includes("base-uri 'none'")),'Visible private review, noindex and restrictive meta CSP');
 add('preview',idx.includes('<link rel="stylesheet" href="styles.css">')&&idx.includes("style-src 'self'")&&preview.includes("style-src 'unsafe-inline'")&&preview.includes('<style>'+css+'</style>')&&preview===idx.replace("style-src 'self'","style-src 'unsafe-inline'").replace('<link rel="stylesheet" href="styles.css">','<style>'+css+'</style>'),'Single-file preview is exactly the same generated page and CSS');
 add('semantics',all.every(h=>h.includes('<html lang="en-GB">')&&h.includes('name="viewport"')&&h.includes('<main id="main-content"')&&h.includes('href="#main-content"')&&h.includes('aria-label="Primary"')&&(h.match(/<h1(?:\s|>)/g)||[]).length===1&&['services','contact'].every(id=>h.includes('id="'+id+'"')&&h.includes('href="#'+id+'"'))),'Language, one H1, skip link, landmarks, contact/service anchors');
 add('responsive',css.includes('@media(max-width:760px)')&&css.includes('@media(max-width:380px)')&&css.includes('prefers-reduced-motion')&&css.includes(':focus-visible')&&css.includes('overflow-wrap:anywhere'),'Responsive rules, wrapping, keyboard focus, reduced-motion handling');
 const palette=Object.values(THEMES).find(t=>css===cssFor(t));
 const min=palette?Math.min(ratio(palette.text,palette.paper),ratio(palette.text,palette.surface),ratio(palette.muted,palette.paper),ratio(palette.muted,palette.surface),ratio('#ffffff',palette.dark),ratio('#ffffff',palette.accent),ratio(palette.accent,palette.paper),ratio(palette.text,palette.soft)):0;
 add('contrast',!!palette&&min>=4.5,palette?'Approved palette; tested minimum text-pair contrast '+min.toFixed(2)+':1':'CSS does not match an approved generated palette');
 add('review',docs===README&&all.every(h=>h.includes('Enquiry submission is not enabled')&&h.includes('(unverified).')),'Explicit factual, privacy, accessibility and publication review requirements');
 return {passed:checks.every(c=>c.pass),checks,reviewRequired:[...REVIEW],scope:'Static generated-template checks only; manual and browser reviews remain required.'};
}
/** Build a verified private starter. Unknown keys and unsupported inputs are rejected. */
export function buildWebsite(brief){
 const b=normalize(brief),css=cssFor(THEMES[b.theme]);
 const files={'index.html':render(b,css,false),'styles.css':css,'preview.html':render(b,css,true),'README.md':README};
 const qa=validateWebsite(files);
 if(!qa.passed)throw new Error('Generated website failed static QA: '+qa.checks.filter(x=>!x.pass).map(x=>x.id).join(', '));
 return {files,qa,manifest:{version:1,kind:'web-will-work-starter',publication:'private-review-only',companyStatus:'unverified-owner-input',theme:b.theme,modelRequests:0,networkRequests:0,sha256:Object.fromEntries(Object.keys(files).sort().map(n=>[n,hash(files[n])]))}};
}
export const DEMO_BRIEF=Object.freeze({
 companyName:'Cwm Example Services Ltd',companyNumber:'00000000',area:'Swansea, Wales',headline:'Practical care for your property',summary:'An entirely fictional property services company. This example demonstrates a clear, responsive website starter for private review.',
 services:Object.freeze([
  Object.freeze({name:'Maintenance',description:'Routine property maintenance, organised around the customer\'s agreed requirements.'}),
  Object.freeze({name:'Small improvements',description:'A sample service description for repairs and improvements.'}),
  Object.freeze({name:'Property care',description:'An example of how a service business can present its offering without unsupported claims.'})
 ]),contact:Object.freeze({email:'review@example.invalid'}),about:'This company and number are synthetic fixtures, not a real client or an assertion of registered status. All text is illustrative.',theme:'ink'
});
