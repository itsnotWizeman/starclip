import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebsite, validateWebsite, DEMO_BRIEF } from './web-starter.mjs';

const brief=()=>structuredClone(DEMO_BRIEF);

test('starter builds deterministic four-file private package from a valid brief',()=>{
  const a=buildWebsite(brief()),b=buildWebsite(brief());
  assert.deepEqual(a,b);
  assert.deepEqual(Object.keys(a.files).sort(),['README.md','index.html','preview.html','styles.css']);
  assert.equal(a.qa.passed,true);
  assert.equal(a.manifest.publication,'private-review-only');
  assert.equal(a.manifest.modelRequests,0);
  assert.equal(a.manifest.networkRequests,0);
  assert.equal(a.manifest.companyStatus,'unverified-owner-input');
});

test('HTML has responsive structure and no active contact form or external resources',()=>{
  const {files}=buildWebsite(brief()),html=files['index.html'];
  assert.match(html,/<meta name="viewport"/);
  assert.match(html,/<meta name="robots" content="noindex, nofollow, noarchive"/);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/form-action 'none'/);
  assert.match(html,/<html lang="en-GB">/);
  assert.match(html,/<href|<a\b/);
  assert.match(html,/Private review/);
  assert.match(html,/Enquiry submission is not enabled/);
  assert.match(html,/<h1(?:\s|>)/);
  assert.match(html,/<main id="main-content"\s/);
  assert.match(files['styles.css'],/@media\s*\(/);
  assert.match(files['preview.html'],/<style>/);
  assert.match(files['preview.html'],/style-src 'unsafe-inline'/);
  assert(!files['preview.html'].includes('href="styles.css"'));
  assert.doesNotMatch(html,/<(?:script|iframe|form)\b|(?:href|src)="https?:|mailto:|javascript:/i);
  assert.doesNotMatch(files['styles.css'],/@import|url\s*\(/i);
});

test('escapes hostile text in every rendered context',()=>{
  const b=brief();
  b.companyName='<script>alert(1)</script>';
  b.headline='"><img src=x onerror=alert(1)>';
  b.summary='A & B "quoted"';
  b.services[0].description='</section><svg onload=alert(1)>';
  const h=buildWebsite(b).files['index.html'];
  assert.match(h,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(h,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(h,/A &amp; B &quot;quoted&quot;/);
  assert.doesNotMatch(h,/<(?:script|img|svg)\b/i);
});

test('rejects malformed brief and unapproved arbitrary fields',()=>{
  for(const patch of [{companyNumber:'SC123456'},{companyNumber:'abc'},{companyName:''},{companyName:'X'.repeat(121)},{area:' '},{services:[]},{services:[{name:'x',description:'y',html:'<svg>'}]},{services:Array(7).fill({name:'A',description:'B'})},{contact:{email:'a@example.invalid\ncc:b@c.com'}},{contact:{phone:'javascript:alert(1)'}},{theme:'url(foo)'},{publish:true},{headline:'A\u0000B'}]) {
    assert.throws(()=>buildWebsite({...brief(),...patch}), /invalid|required|unsupported|length|unknown/i,JSON.stringify(patch));
  }
});

test('theme is allowlisted and accessible design check passes for all themes',()=>{
  for (const theme of ['ink','coast','sage']) {
    const r=buildWebsite({...brief(),theme});
    assert.equal(r.qa.passed,true);
    assert.equal(r.manifest.theme,theme);
    assert.match(r.files['styles.css'],/--accent:/);
    assert(r.qa.checks.some(c=>c.id==='contrast'&&c.pass));
  }
});

test('QA detects tampering and explicitly separates review from automatic checks',()=>{
  const r=buildWebsite(brief());
  assert.equal(validateWebsite(r.files).passed,true);
  assert(r.qa.reviewRequired.length>=5);
  const variants=[
    {...r.files,'index.html':r.files['index.html']+'<script src="https://example.invalid/a"></script>'},
    {...r.files,'index.html':r.files['index.html'].replace('noindex, nofollow, noarchive','index')},
    {...r.files,'styles.css':r.files['styles.css']+'@import "https://example.invalid/a";'},
    {...r.files,'preview.html':r.files['preview.html']+'<script></script>'},
    {...r.files,'extra.html':'<script></script>'},
  ];
  for(const files of variants) assert.equal(validateWebsite(files).passed,false);
});
