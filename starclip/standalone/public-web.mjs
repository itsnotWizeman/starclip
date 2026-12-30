// Public research is opt-in in the reviewed task brief. No arbitrary tools,
// URLs to fetch, API keys, private project context, or external writes.
export const PUBLIC_WEB_MARKER='[PUBLIC WEB RESEARCH]';
export const wantsPublicWeb=t=>typeof t?.description==='string'&&t.description.trimStart().startsWith(PUBLIC_WEB_MARKER);
export const webTool=()=>({type:'openrouter:web_search',parameters:{engine:'exa',mode:'instant',max_uses:2,max_results:4,max_total_results:8,search_context_size:'low'}});
export const WEB_SEARCH_LIMIT=2,WEB_SEARCH_USD=0.014;
export function isExactWebPayload(payload){
 return payload?.max_tool_calls===WEB_SEARCH_LIMIT&&Array.isArray(payload.tools)&&payload.tools.length===1&&JSON.stringify(payload.tools[0])===JSON.stringify(webTool())&&payload.stop_server_tools_when===undefined&&payload.tool_choice===undefined;
}
function citation(item){
 if(item?.type!=='url_citation')return null;
 const c=item.url_citation??item;
 if(typeof c.url!=='string'||c.url.length>1500)return null;
 let u;try{u=new URL(c.url)}catch{return null}
 if(!['https:','http:'].includes(u.protocol)||u.username||u.password||!u.hostname.includes('.')||u.hostname.endsWith('.local')||u.hostname.endsWith('.internal')||/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)||u.hostname==='localhost')return null;
 return {url:u.href,title:typeof c.title==='string'?c.title.slice(0,180):u.hostname};
}
export function webProof(json){
 const count=json?.usage?.server_tool_use_details?.web_search_requests;
 const annotations=json?.choices?.[0]?.message?.annotations;
 if(!Number.isSafeInteger(count)||count<1||count>WEB_SEARCH_LIMIT||!Array.isArray(annotations))return null;
 const seen=new Set(),sources=[];
 for(const item of annotations.slice(0,48)){const c=citation(item);if(c&&!seen.has(c.url)){seen.add(c.url);sources.push(c);if(sources.length===8)break}}
 return sources.length?{searches:count,sources}:null;
}
