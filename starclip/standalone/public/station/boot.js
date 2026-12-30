'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 const palette=['#73ded2','#e9ba77','#8baae7','#b89ae6','#98c485','#e7838b','#b2a5d8','#86d9bf'];
 const activeStatus=new Map();let snapshot=null,revision=null,deckId=null,layoutKey='',selected=null,initialized=false,started=false,loading=false,stale=true;
 const roomsSpec=[{name:'Operations',kind:'lab',rect:{x1:0,y1:0,x2:17,y2:10},desks:[[4,2],[9,2],[13,2]]},
 {name:'Web Studio',kind:'lab',rect:{x1:24,y1:0,x2:41,y2:10},desks:[[28,2],[33,2],[37,2]]},
 {name:'Editorial',kind:'quarters',rect:{x1:0,y1:17,x2:17,y2:27},desks:[[4,19],[9,19],[13,19]]},
 {name:'Systems',kind:'lab',rect:{x1:24,y1:17,x2:41,y2:27},desks:[[28,19],[33,19],[37,19]]}];
 function decks(){
  const known=new Set(snapshot.agents.map(a=>a.id)),assigned=new Set();
  const result=(snapshot.stationLayout?.decks||[]).map(d=>({id:d.id,title:d.title,rooms:d.rooms.slice(0,4).map(r=>({title:r.title,agents:r.agents.slice(0,3).map(id=>{if(!known.has(id)||assigned.has(id))return null;assigned.add(id);return id})}))}));
  const extra=snapshot.agents.filter(a=>!assigned.has(a.id));for(let i=0;i<extra.length;i+=12){const slice=extra.slice(i,i+12);result.push({id:'auto-'+i,title:'Deck '+(result.length+1),rooms:roomsSpec.map((r,j)=>({title:r.name,agents:slice.slice(j*3,j*3+3).map(a=>a.id)}))})}
  if(!result.length)result.push({id:'empty',title:'Deck 1',rooms:roomsSpec.map(r=>({title:r.name,agents:[]}))});
  return result;
 }
 function chosenDeck(){const all=decks();return all.find(d=>d.id===deckId)||all[0]}
 function buildStation(deck,crew){
  const station=WorldModel.create(),home=station.spawnRoomId(),check=x=>{if(!x.ok)throw Error('Station geometry invalid')};station.renameRoom(home,deck.rooms[0]?.title||roomsSpec[0].name);
  for(const rect of [{x1:18,y1:4,x2:23,y2:6},{x1:7,y1:11,x2:9,y2:16},{x1:31,y1:11,x2:33,y2:16},{x1:18,y1:21,x2:23,y2:23}])check(station.placeHallway({rect}));
  for(let i=1;i<4;i++){const s=roomsSpec[i];check(station.addRoom({name:deck.rooms[i]?.title||s.name,kind:s.kind,rect:s.rect}))}
  for(let i=0;i<4;i++){const room=deck.rooms[i],spec=roomsSpec[i];for(let j=0;j<3;j++){const [x,y]=spec.desks[j];const agentId=room?.agents[j];check(station.addProp({t:'desk',x,y,w:2,h:1,...(agentId?{agentId}:{}),block:true}))}
   const x=spec.rect.x1+2,y=spec.rect.y1+7;station.addProp({t:'plant',x,y,w:1,h:1,block:false});station.addProp({t:'cabinet',x:spec.rect.x2-2,y,w:1,h:1,block:true});
  }
  if(!initialized){World.init($('stage'));World.setOnClick(select);World.crt.scan=.02;World.crt.grain=.0;World.crt.curve=0;World.crt.vig=.05;World.crt.aberr=0;World.crt.dust=0;World.crt.film=0;World.setCinecamIdle(3600000);initialized=true}
  if(started){World.stop();started=false}activeStatus.clear();
  for(const a of crew)registerAgent(a.id,a.color);
  if(!crew.length){$('stage').style.visibility='hidden';$('cover').hidden=false;$('cover').textContent='This deck has no crew.';return}
  $('stage').style.visibility='visible';$('cover').hidden=true;World.loadStation(station);World.spawn(crew[0]);for(const a of crew.slice(1))World.spawnAgent(a);
  World.start();started=true;World.refit();
 }
 function select(id){const a=snapshot?.agents.find(x=>x.id===id);if(!a)return;selected=id;showCrew(chosenDeck());}
 function showCrew(deck){
  const ids=deck.rooms.flatMap(r=>r.agents).filter(Boolean),crew=ids.map(id=>snapshot.agents.find(a=>a.id===id)).filter(Boolean);
  const list=$('crew-list');list.replaceChildren();for(const a of crew){
   const b=document.createElement('button'),name=document.createElement('span'),status=document.createElement('span');b.dataset.agent=a.id;b.className=a.status+(selected===a.id?' selected':'');name.className='name';name.textContent=a.name;status.className='status';status.textContent=stale?'last: '+a.status:a.status==='running'&&a.paused?'running · pause set':a.status;b.append(name,status);b.onclick=()=>{select(a.id);if(initialized&&started)World.focusBody(a.id)};list.append(b)
  }
  const a=crew.find(a=>a.id===selected);$('selected').textContent=a?a.name+' · '+a.role:'Select a crew member';$('mission').textContent=a?(a.latestTask?a.latestTask.title+' · '+a.latestTask.status:'No recorded missions'):'';
  const consoleLink=$('agent-console'),taskLink=$('agent-task');consoleLink.hidden=!a;taskLink.hidden=!a?.latestTask;
  if(a)consoleLink.href='/?agent='+encodeURIComponent(a.id)+'#console';else consoleLink.removeAttribute('href');
  if(a?.latestTask)taskLink.href='/?task='+encodeURIComponent(a.latestTask.id)+'#missions';else taskLink.removeAttribute('href');
 }
 function render(){
  const all=decks(),deck=chosenDeck();deckId=deck.id;
  const combo=$('deck');combo.replaceChildren();for(const d of all){const o=document.createElement('option');o.value=d.id;o.textContent=d.title+' · '+d.rooms.flatMap(r=>r.agents).filter(Boolean).length;combo.append(o)}combo.value=deck.id;
  $('deck-title').textContent=deck.title;$('room-legend').textContent=deck.rooms.map(r=>r.title).join(' / ');
  const ids=deck.rooms.flatMap(r=>r.agents).filter(Boolean),crew=ids.map((id,i)=>{const a=snapshot.agents.find(a=>a.id===id);return a?{...a,color:palette[i%palette.length]}:null}).filter(Boolean);
  const key=JSON.stringify([deck,crew.map(a=>[a.id,a.name,a.color])]);if(key!==layoutKey){buildStation(deck,crew);layoutKey=key}
  for(const a of crew){const kind=!stale&&a.status==='running'?'task':'idle';if(started&&activeStatus.get(a.id)!==kind){World.setActivityFor(a.id,kind);activeStatus.set(a.id,kind)}}
  showCrew(deck);$('connection').textContent=stale?'STALE · no live status':(snapshot.instance.mode==='mock'?'MOCK · SIMULATED':snapshot.instance.mode.toUpperCase())+' · '+(snapshot.instance.dispatchHeld?'Dispatch paused':'Connected');
  $('counters').textContent=snapshot.agents.length+' crew · '+(snapshot.totals.running||0)+' running · '+(snapshot.totals.queued||0)+' queued';
  $('budget').textContent='Spent $'+(snapshot.budget.spentMicros/1000000).toFixed(4);
 }
 function locked(){snapshot=null;revision=null;layoutKey='';selected=null;deckId=null;activeStatus.clear();if(started){World.stop();started=false}$('crew-list').replaceChildren();$('selected').textContent='Select a crew member';$('mission').textContent='';$('agent-console').hidden=true;$('agent-task').hidden=true;$('shell').hidden=true;$('login').hidden=false;}
 async function refresh(force=false){
  if(loading||document.hidden)return;loading=true;$('reload').disabled=true;try{
   const r=await stationTransport.get(force?null:revision);if(r.status===401){locked();return}if(!r.ok)throw Error('Fleet unavailable (HTTP '+r.status+')');
   const data=await r.json();if(!data.unchanged){if(!Array.isArray(data.agents)||!data.instance||!data.budget||!data.totals)throw Error('Invalid fleet state');snapshot=data;}
   if(!snapshot)throw Error('No fleet state');const wasStale=stale;stale=false;revision=data.revision;$('login').hidden=true;$('shell').hidden=false;if(!data.unchanged||wasStale)render();
  }catch(e){stale=true;if(snapshot){try{render()}catch{}$('connection').textContent='STALE · '+e.message}else{$('login').hidden=false;$('auth-error').textContent=e.message}}finally{loading=false;$('reload').disabled=false}
 }
 $('login').querySelector('form').onsubmit=async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;$('auth-error').textContent='';let password=$('password').value;$('password').value='';try{const r=await stationTransport.login(password);if(!r.ok)throw Error('Unable to sign in (HTTP '+r.status+')');await refresh(true)}catch(e){$('auth-error').textContent=e.message}finally{password='';button.disabled=false}};
 $('fit').onclick=()=>{if(started)World.refit()};$('reload').onclick=()=>refresh(true);$('deck').onchange=e=>{deckId=e.target.value;selected=null;render()};
 let resizeTimer;window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(started)World.refit()},180)});
 document.addEventListener('visibilitychange',()=>{if(initialized)World.setStageOccluded(document.hidden);if(!document.hidden){stale=true;if(snapshot)render();refresh(true)}});
 setInterval(()=>{if(snapshot&&!document.hidden)refresh()},5000);refresh(true);
})();
