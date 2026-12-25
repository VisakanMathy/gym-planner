// A pretend Google and a pretend database, for core.test.js and the preview. T: { table: [rows] }. G: what Google holds.
export function fakes(T, G, user = 'u1', now = () => Date.now()){
  Object.assign(G, { cals:G.cals || {}, token:G.token || 'refresh-1', calls:[] });
  const res = (d, s = 200) => new Response(d === null ? null : JSON.stringify(d), { status:s });
  return async (url, o = {}) => {
    const u = new URL(url), m = o.method || 'GET', q = u.searchParams, b = o.body && (o.body[0] === '{' ? JSON.parse(o.body) : Object.fromEntries(new URLSearchParams(o.body)));
    if(u.pathname === '/auth/v1/user') return o.headers.Authorization === 'Bearer mine' ? res({ id:user }) : res({}, 401);
    if(u.pathname.startsWith('/rest/v1/')){
      const t = u.pathname.slice(9), rows = T[t] = T[t] || [], hit = r => [...q].every(([k, v]) => { const [, op, x] = v.match(/^(eq|gte|is)\.(.*)$/) || []; const mineToo = k === 'user_id' && r.user_id === undefined; return !op || mineToo || (op === 'gte' ? r[k] >= x : String(r[k]) === x); });
      if(m === 'GET') return res(rows.filter(hit));
      if(m === 'DELETE'){ T[t] = rows.filter(r => !hit(r)); return res(null, 204); }
      if(m === 'PATCH'){ rows.filter(hit).forEach(r => Object.assign(r, b)); return res(null, 204); }
      if(!b.service){ rows.push({ id:crypto.randomUUID(), created_at:new Date(now()).toISOString(), ...b }); return res(null, 201); }
      const old = rows.find(r => r.user_id === b.user_id && r.service === b.service); old ? Object.assign(old, b) : rows.push({ ...(t === 'integrations' && { settings:{}, last_sync:null, error:null, changed_at:new Date(0).toISOString() }), ...b }); return res(null, 201);
    }
    G.calls.push(m + ' ' + u.pathname);
    if(u.pathname === '/token') return G.expired && b.grant_type === 'refresh_token' ? res({ error:'invalid_grant' }, 400) : res({ access_token:'access', scope:G.scope ?? 'https://www.googleapis.com/auth/calendar.app.created', ...(b.code && { refresh_token:G.token, id_token:`x.${btoa(JSON.stringify({ email:G.email || 'you@example.com' })).replace(/=+$/, '')}.x` }) });
    if(u.pathname === '/revoke'){ G.revoked = b.token; return res({}); }
    if(o.headers.Authorization !== 'Bearer access') return res({}, 401);
    const [, , , , id, , ev] = u.pathname.split('/').map(decodeURIComponent); if(!id){ const c = 'cal' + (Object.keys(G.cals).length + 1); G.cals[c] = { ...b, events:{} }; return res({ id:c }); }
    const c = G.cals[id]; if(!c) return res({}, 404);
    const updated = new Date(now()).toISOString(), since = q.get('updatedMin');
    if(m === 'GET' && ev) return c.events[ev] ? res(c.events[ev]) : res({}, 404);
    if(m === 'GET') return res({ items:Object.values(c.events).filter(e => (e.status !== 'cancelled' || q.get('showDeleted')) && (!since || e.updated >= since)) });
    if(m === 'POST'){ if(c.events[b.id]) return res({}, 409); c.events[b.id] = { ...b, updated }; return res(b); }
    if(!c.events[ev]) return res({}, 404);
    if(m === 'PUT'){ c.events[ev] = { id:ev, ...b, updated }; return res(b); }
    if(m === 'PATCH'){ Object.assign(c.events[ev], b, { updated }); return res(b); }
    Object.assign(c.events[ev], { status:'cancelled', updated }); return res(null, 204);
  };
}
