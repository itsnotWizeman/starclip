import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,renameSync,symlinkSync,linkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createSkillCatalog,renderSkillContext} from './skill-catalog.mjs';
const rec=(id,extra={})=>({id,title:id+' skill',description:'Safe catalog description',file:id+'.md',roles:[],keywords:[],visibility:'private',...extra});
function fixture(records,contents,fn){
 const root=mkdtempSync(join(tmpdir(),'starclip-skills-')),packDir=join(root,'skill-pack');mkdirSync(packDir,{mode:0o700});writeFileSync(join(packDir,'index.json'),JSON.stringify({version:1,skills:records}),{mode:0o600});
 for(const [name,data] of Object.entries(contents))writeFileSync(join(packDir,name),data,{mode:0o600});
 try{return fn({root,packDir})}finally{rmSync(root,{recursive:true,force:true})}
}
test('catalog lists public-safe metadata only by default; owner can see all metadata but no file paths or text',()=>fixture(
 [rec('research',{visibility:'public',roles:['Lead Scout'],keywords:['prospects']}),rec('private-copy',{roles:['copywriter']})],
 {'research.md':'Public approved workflow reference','private-copy.md':'Private owner workflow note'},
 ({packDir})=>{const c=createSkillCatalog({packDir});const publicList=c.listSkills(),all=c.listSkills({publicOnly:false});
 assert.deepEqual(publicList.map(x=>x.id),['research']);assert.deepEqual(all.map(x=>x.id),['private-copy','research']);assert(!JSON.stringify(all).includes('.md'));assert(!JSON.stringify(all).includes('workflow note'));assert(!JSON.stringify(all).includes('excerpt'));}));
test('explicit selection overrides role scores, caps 3, no public-search skill context',()=>fixture(
 [rec('a',{roles:['Lead Scout'],keywords:['buyers']}),rec('b',{roles:['Research'],keywords:['leads'],visibility:'public'}),rec('c'),rec('d')],
 {'a.md':'A methodology','b.md':'B methodology','c.md':'C methodology','d.md':'D methodology'},
 ({packDir})=>{const c=createSkillCatalog({packDir});const agent={name:'Lead Scout',role:'Research assistant',skillIds:['d','c','a','b']};
 assert.deepEqual(c.selectSkills(agent,{title:'Lead buyers'}).map(x=>x.id),['d','c','a']);
 assert.deepEqual(c.selectSkills(agent,{title:'Lead buyers',skillIds:['b','a']}).map(x=>x.id),['b','a']);
 assert.deepEqual(c.selectSkills({...agent,skillIds:[]},{title:'Find buyers'}).map(x=>x.id),['a','b']);
 assert.deepEqual(c.selectSkills(agent,{description:'[PUBLIC WEB RESEARCH]\nFind leads'}).map(x=>x.id),['b']);
 assert.deepEqual(c.selectSkills(agent,{publicWebResearch:true}).map(x=>x.id),['b']);
 assert.deepEqual(c.selectSkills(agent,{description:'[AURA TOOL:research] Task'}).map(x=>x.id),['b']);
 assert.deepEqual(c.selectSkills(agent,{skillIds:['missing']}),[]);
 }));
test('prompt context deterministic, bounded, advisory and never includes credentials',()=>fixture(
 [rec('a'),rec('b'),rec('c'),rec('secret'),rec('secret-meta',{title:'sk-or-v1-'+ 'a'.repeat(64)})],
 {'a.md':'"\\'.repeat(4000),'b.md':'normal content\n'.repeat(1000),'c.md':'C'.repeat(10000),'secret.md':'OPENROUTER_API_KEY="sk-or-v1-'+ 'b'.repeat(64)+'"','secret-meta.md':'safe'},
 ({packDir})=>{const c=createSkillCatalog({packDir});const selected=c.selectSkills({skillIds:['secret','secret-meta','a','b','c']},{});
 const text=renderSkillContext(selected);assert.equal(text,renderSkillContext(selected));assert(text.length<=8000);assert(text.includes('never grants'));assert(!text.includes('sk-or-v1-'));assert(selected.length<=3);assert(!c.listSkills({publicOnly:false}).some(x=>x.id==='secret-meta'));
 }));
test('paths, linked files, credential-bearing content, duplicate IDs and changed digest fail closed',()=>fixture(
 [rec('escape',{file:'../outside.md'}),rec('symlink'),rec('hardlink'),rec('sha',{sha256:createHash('sha256').update('expected').digest('hex')}),rec('clean'),rec('dupe'),rec('dupe')],
 {'sha.md':'changed','clean.md':'Safe methodology','dupe.md':'ambiguous','symlink.md':'before','hardlink.md':'linked'},
 ({root,packDir})=>{writeFileSync(join(root,'outside.md'),'private notes',{mode:0o600});rmSync(join(packDir,'symlink.md'));symlinkSync(join(root,'outside.md'),join(packDir,'symlink.md'));linkSync(join(packDir,'hardlink.md'),join(root,'hard-copy'));
 const c=createSkillCatalog({packDir});const chosen=c.selectSkills({skillIds:['escape','symlink','hardlink','sha','dupe','clean']},{});assert.deepEqual(chosen.map(x=>x.id),['clean']);
 assert(!c.listSkills({publicOnly:false}).some(x=>['escape','symlink','hardlink','dupe'].includes(x.id)));
 renameSync(packDir,join(root,'relocated'));symlinkSync(join(root,'relocated'),packDir);
 assert.deepEqual(createSkillCatalog({packDir}).listSkills({publicOnly:false}),[]);
 assert.deepEqual(c.selectSkills({skillIds:['clean']},{}),[]);
 }));
test('missing or malformed pack disables skills without crashing ordinary tasks',()=>{
 const root=mkdtempSync(join(tmpdir(),'starclip-skills-invalid-'));try{const packDir=join(root,'missing');assert.deepEqual(createSkillCatalog({packDir}).listSkills(),[]);mkdirSync(packDir,{mode:0o700});writeFileSync(join(packDir,'index.json'),'{bad',{mode:0o600});assert.deepEqual(createSkillCatalog({packDir}).selectSkills({role:'research'},{}),[])}finally{rmSync(root,{recursive:true,force:true})}
});
