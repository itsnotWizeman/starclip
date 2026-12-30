// Projection guard. Even accidental upstream transport attempts cannot reach a service.
// CSP independently denies external network connections.
window.__blockedTransport=[];
window.fetch=(...args)=>{__blockedTransport.push(String(args[0]));return Promise.reject(new Error('Spike has no transport'))};
window.EventSource=class{constructor(url){__blockedTransport.push(String(url));throw new Error('Spike has no sidecar')}};
// Original neutral identity dictionary; no branded asset bundles or external artwork.
const DATA={AGENT:{},SKINS:{neutral:{name:'Neutral suit',set:'neutral'}},DEFAULT_SKIN:'neutral'};
function registerAgent(id,color){DATA.AGENT[id]={id,color};return DATA.AGENT[id]}
// Original code-drawn crew artwork. All dimensions are world pixels; neutral
// spacesuit silhouette and agent-supplied color, no copied sprite sheet/characters.
const SPRITES={
 ready:true,loading:false,
 drawBody(ctx,a,now,opts={}){
  const x=Math.round(a.px), y=Math.round(a.py);
  const walk=a.state==='walk', pose=walk&&Math.floor(now/125+a.phase)%2?1:0;
  const bob=opts.reducedMotion?0:walk?pose:Math.round(Math.sin(now/420+a.phase)*.4);
  const top=y-17+bob;
  ctx.save(); ctx.translate(x,top);
  // pixel contact shadow, suit outline, backpack and visor.
  ctx.fillStyle='rgba(0,0,0,.45)';ctx.fillRect(-5,15,10,3);
  const px=(col,l,t,w,h)=>{ctx.fillStyle=col;ctx.fillRect(l,t,w,h)};
  px('#17242b',-4,1,8,6);px('#17242b',-5,3,10,10);
  px('#46535c',-4,8,2,5);px('#46535c',3,8,2,5);
  px('#c9d3d6',-3,1,6,1);px('#c9d3d6',-4,2,8,4);
  px('#e5ece8',-3,2,5,1);px('#223b46',-3,4,6,3);px('#77bbc4',-2,4,3,1);
  px(a.color||'#83b9b6',-3,8,6,5);px('#e6dec3',-2,8,2,2);
  px('#65747c',-3,13,2,4-pose);px('#65747c',1,13,2,3+pose);
  px('#99a7ab',-3,16-pose,3,1);px('#99a7ab',1,15+pose,3,1);
  if(a.working){px('#fbd484',1,9,1,1);}
  ctx.restore();a._renderLive=walk;return {top};
 }
};
// Original prop artwork (not upstream palettes, texture recipes, sprite atlas, or copied paths).
// Generic neutral workbench, console, cabinet, vegetation and chair.
const PropSprites=(()=>{
 let ctx;
 const types=new Set(['desk','workbench','plant','chair','seatchair','cabinet']);
 const r=(x,y,w,h,c)=>{ctx.fillStyle=c;ctx.fillRect(x,y,w,h)};
 function draw(p,working=false){
  const x=Math.round(p.x*12),y=Math.round(p.y*12),w=(p.w||1)*12,h=(p.h||1)*12;
  if(p.t==='plant'){
   r(x+2,y+7,w-4,5,'#4d665c');r(x+5,y+1,2,8,'#91bf88');r(x+1,y+2,4,3,'#7eac74');r(x+7,y,3,5,'#8fba8b');
  }else if(p.t==='chair'||p.t==='seatchair'){
   r(x+3,y+5,w-6,5,'#3d4c57');r(x+3,y+1,w-6,4,'#687b87');r(x+4,y+10,2,2,'#8e969a');r(x+w-6,y+10,2,2,'#8e969a');
  }else if(p.t==='cabinet'){
   r(x+1,y-7,w-2,h+7,'#24343c');r(x+1,y-8,w-2,3,'#819599');r(x+3,y-2,w-6,4,'#536670');r(x+3,y+4,w-6,2,'#475960');r(x+w-4,y+1,1,2,'#e6ab5e');
  }else{
   r(x+1,y-4,w-2,h+3,'#26373e');r(x+1,y-4,w-2,h-2,'#839195');r(x+2,y+4,w-4,3,'#5f757a');r(x+3,y+h-2,2,2,'#8c9a9c');r(x+w-5,y+h-2,2,2,'#8c9a9c');
   if(p.t==='desk'){
    r(x+5,y-10,w-10,8,'#0d1d27');r(x+6,y-9,w-12,6,working?'#71bfab':'#355260');r(x+7,y-8,w-14,1,working?'#e9e6a9':'#668d92');r(x+7,y-5,3,1,'#819d9e');r(x+6,y-1,w-12,3,'#425a63');
   } else {r(x+3,y-9,w-6,5,'#586d72');r(x+4,y-8,3,2,'#cfb078');r(x+w-8,y-8,3,2,'#a4b2b5')}
  }
 }
 return {EMIT:{},setCtx:c=>{ctx=c},setNow:()=>{},draw,has:t=>types.has(t),spec:t=>types.has(t)?{name:t,w:t==='desk'||t==='workbench'?2:1,h:1}:null,footprintAt:t=>({w:t==='desk'||t==='workbench'?2:1,h:1}),drawShadow(p){r(p.x*12-1,p.y*12+3,(p.w||1)*12+2,(p.h||1)*12-1,'rgba(0,0,0,.18)')}};
})();
const SpaceBG={draw(ctx,w,h){
 ctx.fillStyle='#040810';ctx.fillRect(0,0,w,h);
 const hash=i=>{let v=(i*1664525+1013904223)>>>0;v^=v>>>16;return v>>>0};
 for(let i=0;i<360;i++){
   const x=hash(i*3+5)%w, y=hash(i*17+154)%h;
   ctx.fillStyle=i%29===0?'#6d91ad':i%13===0?'#445969':'#25323e';ctx.fillRect(x,y,i%29===0?2:1,i%29===0?2:1);
 }
}};
