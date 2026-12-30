import test from 'node:test';
import assert from 'node:assert/strict';
import {createLayout,validateLayout,parseLayoutJSON,moveAgent,addDeck,removeDeck,updateRoom,reconcileLayout,layoutView} from './spatial-layout.mjs';

const crew = Array.from({length:250},(_,i)=>({id:'agent-'+i,name:'Agent '+i,role:i%2?'Research':'Editing',division:i<130?'Web':'Copy',status:'idle',paused:false,secret:'must-not-project'}));
const one=(layout)=>layout.decks[0].rooms[0];
const flattened=(layout)=>layout.decks.flatMap(d=>d.rooms.flatMap(r=>r.agents.filter(Boolean)));
const rejection=(fn)=>assert.throws(fn, /layout|agent|room|deck|seat/i);

test('initial deck assignment is explicit, deterministic, geometry-compatible and safe for 250',()=>{
 const l=createLayout(crew); assert.equal(l.decks.length,21);
 assert.equal(l.decks[0].rooms.length,4);
 assert.equal(one(l).agents.length,3);
 assert.deepEqual([...flattened(l)].sort(),crew.map(a=>a.id).sort());
 assert.equal(new Set(flattened(l)).size,250);
 assert.deepEqual(createLayout(crew),l);
 assert.deepEqual(createLayout([...crew].reverse()),l);
 assert.equal(crew[0].division,'Web');
 assert.equal(one(l).division,'Copy');
 assert.equal(one(l).role,'Editing');
 assert.equal(l.decks[20].rooms[3].agents.filter(Boolean).length,1);
 assert.deepEqual(validateLayout(l,crew),l);
 assert.equal(createLayout([]).decks.length,1);
});

test('move changes only assignment, never live agent configuration or original layout',()=>{
 const a=crew.slice(0,4),before=JSON.stringify(a),l=createLayout(a);
 const id=one(l).agents[0],target=l.decks[0].rooms[3].id;
 const n=moveAgent(l,{agentId:id,roomId:target,seat:2},a);
 assert.equal(one(n).agents[0],null);
 assert.equal(n.decks[0].rooms[3].agents[2],id);
 assert.equal(one(l).agents[0],id);
 assert.equal(JSON.stringify(a),before);
 const u=moveAgent(n,{agentId:id,roomId:null},a);
 assert.equal(flattened(u).includes(id),false);
 const r=moveAgent(u,{agentId:id,roomId:target,seat:0},a);
 assert.equal(r.decks[0].rooms[3].agents[0],id);
});

test('occupied seats, unknown agent IDs, invalid positions are rejected without mutation',()=>{
 const a=crew.slice(0,4),l=createLayout(a),old=JSON.stringify(l),r=one(l);
 rejection(()=>moveAgent(l,{agentId:r.agents[0],roomId:r.id,seat:1},a));
 rejection(()=>moveAgent(l,{agentId:'not-agent',roomId:r.id,seat:0},a));
 rejection(()=>moveAgent(l,{agentId:r.agents[0],roomId:r.id,seat:3},a));
 rejection(()=>moveAgent(l,{agentId:r.agents[0],roomId:'missing',seat:0},a));
 rejection(()=>moveAgent(l,{agentId:r.agents[0],roomId:r.id,seat:0,paused:true},a));
 assert.equal(JSON.stringify(l),old);
 assert.deepEqual(moveAgent(l,{agentId:r.agents[0],roomId:r.id,seat:0},a),l);
});

test('elastic deck editing preserves assignments and rejects deleting populated rooms/decks',()=>{
 const a=crew.slice(0,1),l=createLayout(a),n=addDeck(l,a);
 assert.equal(n.decks.length,2);
 assert.equal(flattened(n).length,1);
 rejection(()=>removeDeck(n,n.decks[0].id,a));
 const r=updateRoom(n,{roomId:n.decks[1].rooms[3].id,title:'Copy desk',division:'Editorial',role:'Editing'},a);
 assert.equal(r.decks[1].rooms[3].title,'Copy desk');
 assert.equal(r.decks[1].rooms[3].division,'Editorial');
 assert.equal(r.decks[1].rooms[3].role,'Editing');
 assert.equal(n.decks[1].rooms[3].title,'Systems');
 assert.deepEqual(removeDeck(r,r.decks[1].id,a),l);
 rejection(()=>removeDeck(l,l.decks[0].id,a));
 rejection(()=>addDeck(createLayout(crew),crew));
 rejection(()=>updateRoom(l,{roomId:one(l).id,title:'x',permissions:['shell']},a));
});

test('strict import rejects duplicates, unknown agents, type confusion, unsafe properties and oversized layouts',()=>{
 const a=crew.slice(0,4),l=createLayout(a);
 assert.deepEqual(parseLayoutJSON(JSON.stringify(l),a),l);
 for(const mutate of [
  x=>{x.version=2},
  x=>{x.decks.push(structuredClone(x.decks[0]))},
  x=>{x.decks[0].rooms[1].id=x.decks[0].rooms[0].id},
  x=>{x.decks[0].rooms[1].id=x.decks[0].id},
  x=>{one(x).id='__proto__'},
  x=>{x.decks[0].rooms[1].slot=0},
  x=>{x.decks[0].rooms[1].agents[0]=one(x).agents[0]},
  x=>{one(x).agents[0]='unknown'},
  x=>{one(x).agents.push(null)},
  x=>{one(x).agents[0]={id:a[0].id}},
  x=>{one(x).permissions={shell:true}},
  x=>{one(x).title='a'.repeat(81)},
  x=>{one(x).title='line\nbreak'},
  x=>{x.decks[0].title=0},
  x=>{x.decks[0].rooms.shift()}
 ]){
  const b=structuredClone(l); mutate(b); rejection(()=>validateLayout(b,a));
 }
 rejection(()=>parseLayoutJSON(JSON.stringify(l).replace('"version":1','"version":1,"__proto__":{}'),a));
 rejection(()=>parseLayoutJSON('{"version":1,"version":2}',a));
 rejection(()=>parseLayoutJSON('x'.repeat(300000),a));
 rejection(()=>createLayout([...crew,crew[0]]));
 rejection(()=>createLayout([a[0],a[0]]));
});

test('reconcile returns removed and unassigned explicitly, existing assignment never rearranged',()=>{
 const a=crew.slice(0,4),l=createLayout(a),removed=one(l).agents[0],kept=flattened(l).filter(id=>id!==removed);
 const live=[...a.filter(x=>x.id!==removed),crew[8]];
 const result=reconcileLayout(l,live);
 assert.deepEqual(result.removedAgentIds,[removed]);
 assert.deepEqual(result.unassignedAgentIds,[crew[8].id]);
 assert.deepEqual(flattened(result.layout),kept);
 for(const id of kept){
  const get=(x)=>x.decks[0].rooms.flatMap(r=>r.agents).indexOf(id);
  assert.equal(get(result.layout),get(l));
 }
 assert.equal(flattened(l).length,4);
});

test('view projects actual agent statuses with explicit empty positions and never includes credentials',()=>{
 const a=crew.slice(0,3),l=createLayout(a);
 const live=a.map(x=>({...x,status:x.id===one(l).agents[0]?'running':'blocked',paused:true}));
 const v=layoutView(l,live,l.decks[0].id);
 assert.equal(v.rooms.length,4);
 assert.equal(v.rooms[0].seats[0].position,0);
 assert.equal(v.rooms[0].seats[0].agent.status,'running');
 assert.equal(v.rooms[0].seats[0].agent.paused,true);
 assert.equal(v.rooms[3].seats[2].agent,null);
 assert.equal(v.rooms[3].seats[2].position,11);
 assert.equal(JSON.stringify(v).includes('must-not-project'),false);
 rejection(()=>layoutView(l,live,'missing'));
});

test('imported custom IDs cannot exhaust the bounded deck allocator',()=>{
 const l=createLayout(crew.slice(0,228)); // 19 decks with five identifiers each.
 let n=1;
 for(const d of l.decks){
   d.id='deck-'+String(n++).padStart(2,'0');
   for(const r of d.rooms){r.id='deck-'+String(n++).padStart(2,'0')}
 }
 const out=addDeck(l,crew.slice(0,228));
 assert.equal(out.decks.length,20);
 assert.equal(flattened(out).length,228);
});
