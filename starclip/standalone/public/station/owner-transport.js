// Only the station controller receives this narrowly scoped transport.
// Upstream renderer's own fetch/SSE are blocked by adapter.js.
const stationTransport = (() => {
 const request=window.fetch.bind(window);
 return Object.freeze({
  get:(revision)=>request('/api/fleet'+(revision?'?since='+encodeURIComponent(revision):''),{headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)}),
  login:password=>request('/api/login',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},credentials:'same-origin',body:JSON.stringify({password}),signal:AbortSignal.timeout(10000)})
 });
})();
