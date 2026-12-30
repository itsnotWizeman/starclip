// StarClip visual seating only: no model access, capability grants, task state or external IO.
export const MAX_AGENTS = 250;
export const ROOMS_PER_DECK = 4;
export const SEATS_PER_ROOM = 3;
export const SEATS_PER_DECK = ROOMS_PER_DECK * SEATS_PER_ROOM;
export const MAX_DECKS = Math.ceil(MAX_AGENTS / SEATS_PER_DECK);
const ID = /^[A-Za-z0-9_-]{1,96}$/;
const RESERVED_ID = new Set(['__proto__','prototype','constructor']);
const DEFAULT_ROOMS = ['Observatory', 'Command', 'Workshop', 'Systems'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const LAYOUT_KEYS = ['version','decks'];
const DECK_KEYS = ['id','title','rooms'];
const ROOM_KEYS = ['id','title','division','role','slot','agents'];
const err = (msg) => { throw new Error('Station layout: '+msg); };
function record(x,keys,name,required=keys){
  if(!x || typeof x!=='object' || (Object.getPrototypeOf(x)!==Object.prototype && Object.getPrototypeOf(x)!==null)) err('Invalid '+name);
  const ds=Object.getOwnPropertyDescriptors(x);
  if(Reflect.ownKeys(ds).some(k => typeof k!=='string' || !keys.includes(k) || !Object.hasOwn(ds[k],'value'))) err('Invalid '+name+' fields');
  if(required.some(k=>!Object.hasOwn(ds,k))) err('Missing '+name+' fields');
}
function arr(x,min,max,name){
  if(!Array.isArray(x)||Object.getPrototypeOf(x)!==Array.prototype||x.length<min||x.length>max||Object.keys(x).length!==x.length||Reflect.ownKeys(x).length!==x.length+1) err('Invalid '+name+' array');
  for(let i=0;i<x.length;i++){const d=Object.getOwnPropertyDescriptor(x,String(i));if(!d||!Object.hasOwn(d,'value'))err('Invalid '+name+' entry')}
}
function id(v,name){if(typeof v!=='string'||!ID.test(v)||RESERVED_ID.has(v))err('Invalid '+name+' ID');return v;}
function field(v,max,name,required=false){if(typeof v!=='string'||v.length>max||CONTROL.test(v)||(required&&!v.trim()))err('Invalid '+name);return v.trim();}
function visualLabel(v,max){return typeof v==='string'?v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,max):''}
function liveAgents(agents){
  arr(agents,0,MAX_AGENTS,'agent list');const out=new Map();
  for(const a of agents){
    if(!a || typeof a!=='object'||Array.isArray(a))err('Invalid agent');
    const aid=id(a.id,'agent');if(out.has(aid))err('Duplicate agent ID');
    // Explicit allowlist projection. Secrets, prompts, execution configuration, status mutations are not carried in the layout.
    out.set(aid,{id:aid,name:visualLabel(a.name,80),division:visualLabel(a.division,60),role:visualLabel(a.role,100),status:typeof a.status==='string'?a.status:null,paused:typeof a.paused==='boolean'?a.paused:null});
  }
  return out;
}
function emptyDeck(n){
 const did='deck-'+String(n).padStart(2,'0');
 return {id:did,title:'Deck '+String(n).padStart(2,'0'),rooms:DEFAULT_ROOMS.map((title,slot)=>({id:did+'-room-'+(slot+1),title,division:'',role:'',slot,agents:[null,null,null]}))};
}
function findRoom(layout,rid){return layout.decks.flatMap(d=>d.rooms).find(r=>r.id===rid);}
function seats(layout){return layout.decks.flatMap(d=>d.rooms.flatMap(r=>r.agents));}
function sorted(a,b){return a<b?-1:a>b?1:0;}

// Returns fresh canonical copies, never mutates supplied input. If agents omitted, validates only structure;
// consumers must use a live agent roster for any persistence/import exposed to the user.
export function validateLayout(layout,agents){
  const known=agents===undefined?null:liveAgents(agents);
  record(layout,LAYOUT_KEYS,'layout');if(layout.version!==1)err('Unsupported layout version');
  arr(layout.decks,1,MAX_DECKS,'deck list');
  const dids=new Set(),rids=new Set(),assigned=new Set(),decks=[];
  for(const d of layout.decks){
    record(d,DECK_KEYS,'deck');const did=id(d.id,'deck');if(dids.has(did)||rids.has(did))err('Duplicate deck ID');dids.add(did);
    const title=field(d.title,80,'deck title',true);arr(d.rooms,ROOMS_PER_DECK,ROOMS_PER_DECK,'room list');
    const slots=new Set(),rooms=[];
    for(const r of d.rooms){
      record(r,ROOM_KEYS,'room');const rid=id(r.id,'room');if(rids.has(rid)||dids.has(rid))err('Duplicate room ID');rids.add(rid);
      if(!Number.isInteger(r.slot)||r.slot<0||r.slot>=ROOMS_PER_DECK||slots.has(r.slot))err('Invalid or duplicate room slot');slots.add(r.slot);
      arr(r.agents,SEATS_PER_ROOM,SEATS_PER_ROOM,'seat list');
      const assignedAgents=r.agents.map(a=>{
        if(a===null)return null;
        const aid=id(a,'agent');
        if(known&&!known.has(aid))err('Unknown assigned agent '+aid);
        if(assigned.has(aid))err('Duplicate assigned agent '+aid);
        assigned.add(aid);if(assigned.size>MAX_AGENTS)err('Agent assignment cap exceeded');
        return aid;
      });
      rooms.push({id:rid,title:field(r.title,80,'room title',true),division:field(r.division,60,'room division'),role:field(r.role,100,'room role'),slot:r.slot,agents:assignedAgents});
    }
    rooms.sort((a,b)=>a.slot-b.slot);
    decks.push({id:did,title,rooms});
  }
  return {version:1,decks};
}
// Use for explicit initial creation only. Do not regenerate on polling or filtering.
export function createLayout(agents){
 const known=liveAgents(agents);
 const ordered=[...known.values()].sort((a,b)=>sorted(a.division,b.division)||sorted(a.role,b.role)||sorted(a.name,b.name)||sorted(a.id,b.id));
 const decks=Array.from({length:Math.max(1,Math.ceil(ordered.length/SEATS_PER_DECK))},(_,i)=>emptyDeck(i+1));
 let cursor=0;
 for(const deck of decks)for(const room of deck.rooms){
    const group=ordered.slice(cursor,cursor+SEATS_PER_ROOM);cursor+=SEATS_PER_ROOM;
    group.forEach((a,i)=>{room.agents[i]=a.id});
    if(group.length){room.division=group.every(a=>a.division===group[0].division)?group[0].division:'';room.role=group.every(a=>a.role===group[0].role)?group[0].role:''}
 }
 return validateLayout({version:1,decks},agents);
}
export function parseLayoutJSON(text,agents){
 if(typeof text!=='string'||text.length>256*1024)err('Layout JSON exceeds import limit');
 let value;try{value=JSON.parse(text)}catch{err('Malformed layout JSON')}
 return validateLayout(value,agents);
}
export function moveAgent(layout,change,agents){
 const next=validateLayout(layout,agents),known=liveAgents(agents);
 record(change,['agentId','roomId','seat'],'move',['agentId','roomId']);
 const aid=id(change.agentId,'agent');if(!known.has(aid))err('Unknown agent '+aid);
 let room=null,slot=null;
 if(change.roomId===null){if(Object.hasOwn(change,'seat')&&change.seat!==null)err('Seat forbidden when unassigning agent');}
 else {
  room=findRoom(next,id(change.roomId,'room'));if(!room)err('Unknown room');
  slot=change.seat;if(!Number.isInteger(slot)||slot<0||slot>=SEATS_PER_ROOM)err('Invalid seat');
  if(room.agents[slot]!==null&&room.agents[slot]!==aid)err('Seat occupied');
 }
 for(const deck of next.decks)for(const r of deck.rooms)for(let i=0;i<SEATS_PER_ROOM;i++)if(r.agents[i]===aid)r.agents[i]=null;
 if(room)room.agents[slot]=aid;
 return next;
}
export function addDeck(layout,agents){
 const next=validateLayout(layout,agents);if(next.decks.length>=MAX_DECKS)err('Deck capacity reached');
 const used=new Set(next.decks.flatMap(d=>[d.id,...d.rooms.map(r=>r.id)]));
 // Imported custom IDs might clash with a default ID; choose a bounded deterministic unused set.
 for(let n=1;n<=used.size+1;n++){
   const d=emptyDeck(n);
   if(![d.id,...d.rooms.map(r=>r.id)].some(i=>used.has(i))){next.decks.push(d);return next}
 }
 err('Unable to allocate deck ID');
}
export function removeDeck(layout,deckId,agents){
 const next=validateLayout(layout,agents);
 const i=next.decks.findIndex(d=>d.id===id(deckId,'deck'));
 if(i<0)err('Unknown deck');
 if(next.decks.length===1)err('A station must retain one deck');
 if(next.decks[i].rooms.some(r=>r.agents.some(a=>a!==null)))err('Cannot remove occupied deck');
 next.decks.splice(i,1);return next;
}
export function updateRoom(layout,change,agents){
 const next=validateLayout(layout,agents);
 record(change,['roomId','title','division','role'],'room edit',['roomId']);
 const room=findRoom(next,id(change.roomId,'room'));if(!room)err('Unknown room');
 if(Object.hasOwn(change,'title'))room.title=field(change.title,80,'room title',true);
 if(Object.hasOwn(change,'division'))room.division=field(change.division,60,'room division');
 if(Object.hasOwn(change,'role'))room.role=field(change.role,100,'room role');
 return next;
}
// Reconciliation never reassigns unassigned/new crew. Deleted IDs are removed from their existing seats.
// Keep the returned list so the caller can show the change; this function alone cannot persist it.
export function reconcileLayout(layout,agents){
 const next=validateLayout(layout),known=liveAgents(agents),removedAgentIds=[];
 for(const d of next.decks)for(const r of d.rooms)for(let i=0;i<SEATS_PER_ROOM;i++){
   const aid=r.agents[i];if(aid!==null&&!known.has(aid)){removedAgentIds.push(aid);r.agents[i]=null}
 }
 const assigned=new Set(seats(next).filter(a=>a!==null));
 const unassignedAgentIds=[...known.keys()].filter(a=>!assigned.has(a)).sort(sorted);
 return {layout:next,removedAgentIds,unassignedAgentIds};
}
// Real status and assignment view. position indexes the existing 12-element artwork coordinate table.
// Null agent is empty, never a synthetic person. Caller is responsible for showing fresh/stale status.
export function layoutView(layout,agents,deckId){
 const known=liveAgents(agents),next=validateLayout(layout,agents);
 const deck=next.decks.find(d=>d.id===id(deckId,'deck'));if(!deck)err('Unknown deck');
 return {id:deck.id,title:deck.title,rooms:deck.rooms.map(r=>({
   id:r.id,title:r.title,division:r.division,role:r.role,slot:r.slot,
   seats:r.agents.map((aid,seat)=>({seat,position:r.slot*SEATS_PER_ROOM+seat,agent:aid===null?null:known.get(aid)}))
 }))};
}
