// Google Calendar, both ways. The sessions still to come go into a "Training" calendar the app makes in my Google account. What I change there
// comes back: a moved event moves the session, a longer or shorter one sets how long I have, a deleted one skips it, and a new one named after a
// session or activity is added to my plan. The coach asks about any other new one. integrations.sent is what was last put in Google, so a
// difference means I changed it there; when I've changed the session in the app too, the app wins. The app calls
// this with my sign-in ({ action }); a timer in the database calls it with a key when something changed (db/calendar_timer.sql).
// Google's sign-in (the refresh token) is kept encrypted in integration_secrets, which the app can't read. The permission asked for only
// reaches calendars this app made, plus my email address to show which account it is. Only the session's name and time go to Google. No Deno here, so core.test.js and the preview run it too.
import { addDays, partOf, sameKind, usual, doneRows, openRows } from './schedule.js';

export const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created', FLAG = 'google-calendar', SERVICE = 'google_calendar';
const API = 'https://www.googleapis.com/calendar/v3', TOKEN = 'https://oauth2.googleapis.com/token', AHEAD = 14;
const DEFAULT = { morning:480, lunch:750, afternoon:930, evening:1110 };       // minutes into the day, for something I've never logged at that time
class Known extends Error { constructor(code, status = 400){ super(code); this.code = code; this.status = status; } }

// ---------------------------------------------------------------- what should be in the calendar
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function clock(t, tz){                            // a moment, as the day and minute it is where I am
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone:tz, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { day:`${p.year}-${p.month}-${p.day}`, min:+p.hour * 60 + +p.minute };
}
function startOf(r, acts, tz){                           // the time I set, or when I usually start in that part of the day
  if(r.start) return +r.start.slice(0, 2) * 60 + +r.start.slice(3, 5);
  const at = a => clock(a.started_at, tz).min, inPart = acts.filter(a => a.started_at && partOf(Math.floor(at(a) / 60)) === r.part);
  const mine = inPart.filter(a => sameKind(a, r)), from = (mine.length ? mine : r.type === 'gym' ? inPart.filter(a => a.type === 'gym') : []).slice(-8).map(at).sort((a, b) => a - b);
  return from.length ? Math.round(from[from.length >> 1] / 15) * 15 : DEFAULT[r.part] ?? DEFAULT.evening;
}
export function wanted({ rows, acts, plan, sports, tz, now, keep = {} }){
  const today = clock(now, tz).day, days = plan?.days || {};
  const open = openRows({ today, rows, acts, split:(plan?.split?.days || []).filter(k => days[k]), sessions:Object.keys(days), sports });
  const list = open.filter(r => r.day <= addDays(today, AHEAD) || keep[r.id]).map(r => ({ id:r.id, event:eventId(r), day:r.day, set:!!r.start, at:startOf(r, acts, tz), mins:r.mins || Math.max(15, Math.round((usual(acts, r).mins || (r.type === 'gym' ? 60 : 45)) / 5) * 5),
    name:r.type === 'gym' ? plan?.day_labels?.[r.session_key] || r.title : r.title })).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.at - b.at || b.set - a.set);
  let last = null;                                       // two that would overlap: the second waits, unless I set its time
  for(const e of list){ if(last?.day === e.day && !e.set && e.at < last.at + last.mins) e.at = Math.min(last.at + last.mins + 15, 23 * 60); last = e; }
  return { today, list, done:doneRows(rows, acts) };
}
export const eventId = r => r.google_id || 'gp' + r.id.replace(/-/g, '');       // google_id: an event I made in Google myself
function body(e, tz){
  const t = m => ({ dateTime:`${addDays(e.day, Math.floor(m / 1440))}T${hhmm(m % 1440)}:00`, timeZone:tz });
  return { summary:e.name, start:t(e.at), end:t(e.at + e.mins), status:'confirmed' };
}
function timesOf(ev, tz){                                // where an event is now; at: null when I made it all day
  if(!ev.start?.dateTime) return ev.start?.date ? { day:ev.start.date, at:null, mins:null } : null;
  const s = clock(ev.start.dateTime, tz); return { day:s.day, at:s.min, mins:Math.round((new Date(ev.end.dateTime) - new Date(ev.start.dateTime)) / 60000) };
}
// what to change in Google: only events tied to a session, and never one from before today or one I've done
export function changes(list, events, rows, done, today, tz, sent = {}){
  const have = new Map(events.map(e => [e.id, e])), own = new Map(rows.map(r => [eventId(r), r])), put = [], add = [];
  for(const e of list){
    const old = have.get(e.event), want = body(e, tz); have.delete(e.event); if(!old){ add.push({ id:e.event, ...want }); continue; }
    const t = timesOf(old, tz), moved = !t || t.day !== e.day || t.at !== e.at || t.mins !== e.mins, named = sent[e.id] && sent[e.id].name !== e.name;      // a name or note I wrote in Google stays
    if(moved || named) put.push([e.event, { ...(moved && { start:want.start, end:want.end }), ...(named && { summary:want.summary }) }]);
  }
  return { add, put, del:[...have.values()].filter(e => { const r = own.get(e.id), t = timesOf(e, tz); return (r ? !done.has(r.id) : e.id.startsWith('gp')) && t && t.day >= today; }).map(e => e.id) };
}
const raw = r => [r.day, r.part, r.start?.slice(0, 5) || '', r.mins || ''].join('|'), fair = m => Math.min(300, Math.max(10, m));
const at = t => t.at === null ? {} : { start:hhmm(t.at), part:partOf(Math.floor(t.at / 60)) };
// the session or activity an event is named after: the whole name, give or take "session" or "workout". Anything looser is the coach's to ask about
export function named(name, plan, sports){
  const flat = s => String(s).toLowerCase().replace(/\b(session|workout|training|day)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim(), n = flat(name); if(!n) return null;
  for(const k of Object.keys(plan?.days || {})){ const title = plan.day_labels?.[k] || k; if([flat(k), flat(title)].includes(n)) return { type:'gym', session_key:k, title }; }
  const a = sports.find(a => a.key !== 'gym' && [flat(a.key), flat(a.name || a.key)].includes(n)); return a ? { type:a.key, session_key:null, title:a.name || a.key } : null;
}

// ---------------------------------------------------------------- Google's sign-in, encrypted with a key only this service has
const b64 = u => btoa(String.fromCharCode(...u)), un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)), utf = s => new TextEncoder().encode(s);
const key = env => crypto.subtle.importKey('raw', un64(env.INTEGRATIONS_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
export async function lock(env, user, text){ const iv = crypto.getRandomValues(new Uint8Array(12)); return b64(iv) + '.' + b64(new Uint8Array(await crypto.subtle.encrypt({ name:'AES-GCM', iv, additionalData:utf(user) }, await key(env), utf(text)))); }
export async function unlock(env, user, box){ const [iv, d] = box.split('.').map(un64); return new TextDecoder().decode(await crypto.subtle.decrypt({ name:'AES-GCM', iv, additionalData:utf(user) }, await key(env), d)); }

// which Google account it is, to show me. It came straight from Google, so there's no signature to check
function emailIn(jwt){ try { return JSON.parse(new TextDecoder().decode(un64(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))).email || null; } catch(e){ return null; } }

export function service(env, fetch, now = () => Date.now()){
  async function rest(method, path, data, prefer){
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { method, headers:{ apikey:env.SERVICE_KEY, Authorization:`Bearer ${env.SERVICE_KEY}`, 'Content-Type':'application/json', ...(prefer && { Prefer:prefer }) }, body:data && JSON.stringify(data) });
    if(!r.ok) throw Error(`database ${r.status} on ${method} ${path.split('?')[0]}`);
    const t = await r.text(); return t ? JSON.parse(t) : null;
  }
  const mine = (table, user, q = '') => `${table}?user_id=eq.${encodeURIComponent(user)}${q && '&' + q}`;
  const state = (user, data) => rest('POST', 'integrations?on_conflict=user_id,service', { user_id:user, service:SERVICE, ...data }, 'resolution=merge-duplicates');
  const secret = async user => (await rest('GET', mine('integration_secrets', user, `service=eq.${SERVICE}&select=*`)))[0];
  async function token(form){
    const r = await fetch(TOKEN, { method:'POST', headers:{ 'Content-Type':'application/x-www-form-urlencoded' }, body:new URLSearchParams({ client_id:env.GOOGLE_CLIENT_ID, client_secret:env.GOOGLE_CLIENT_SECRET, ...form }).toString() });
    const t = await r.json().catch(() => ({})); if(!r.ok) throw t.error === 'invalid_grant' ? new Known('signin') : Error(`Google sign-in ${r.status} ${t.error || ''}`); return t;
  }
  const google = access => async (method, path, data) => {
    const r = await fetch(API + path, { method, headers:{ Authorization:`Bearer ${access}`, 'Content-Type':'application/json' }, body:data && JSON.stringify(data) });
    if(r.status === 401) throw new Known('signin');
    return { ok:r.ok, status:r.status, data:r.status === 204 ? null : await r.json().catch(() => null) };
  };
  const must = (r, what, ...fine) => { if(!r.ok && !fine.includes(r.status)) throw Error(`Google ${r.status} on ${what}`); return r; };
  const access = async (user, s) => google((await token({ grant_type:'refresh_token', refresh_token:await unlock(env, user, s.secret) })).access_token);
  async function listed(g, cal, from){
    const out = []; let page = '';
    do { const r = await g('GET', `/calendars/${encodeURIComponent(cal)}/events?maxResults=250&timeMin=${encodeURIComponent(from)}${page && '&pageToken=' + page}`); if([404, 410].includes(r.status)) throw new Known('gone'); must(r, 'reading'); out.push(...r.data.items || []); page = r.data.nextPageToken || ''; } while(page);
    return out.filter(e => e.status !== 'cancelled');
  }
  // What I changed in Google since last time, into my plan. Changes rows, sent and found as it goes
  async function pull({ user, g, cal, events, rows, plan, sports, sent, found, tz, today, finished:done }){
    const live = new Map(events.map(e => [e.id, e])), got = { moved:0, skipped:0, added:0, asked:0 };
    const save = async (r, p) => { await rest('PATCH', mine('schedule', user, `id=eq.${r.id}`), p); Object.assign(r, p); };
    for(const r of rows){
      const x = sent[r.id], ev = live.get(eventId(r)), t = ev && timesOf(ev, tz); if(done.has(r.id)) continue;
      if(!x){                                            // skipped, then put back in Google
        if(r.status === 'skipped' && t && t.day >= today){ await save(r, { status:'planned', day:t.day, ...at(t), source:'me' }); got.moved++; } continue; }
      if(r.status !== 'planned' || x.day < today || raw(r) !== x.raw) continue;      // changed in the app as well: the app wins
      if(!ev){ const e = await g('GET', `${cal}/${eventId(r)}`); if(e.ok && e.data.status === 'cancelled'){ await save(r, { status:'skipped' }); delete sent[r.id]; got.skipped++; } continue; }
      if(!t || t.day < today) continue;                  // not into the past: it goes back where it was
      const moved = t.day !== x.day || (t.at !== null && t.at !== x.at), long = t.mins !== null && t.mins !== x.mins; if(!moved && !long) continue;
      await save(r, { ...(moved && { day:t.day, ...at(t), source:'me' }), ...(long && { mins:fair(t.mins), fit:null }) }); got.moved++;
      sent[r.id] = { ...x, raw:raw(r) };
    }
    const own = new Set(rows.map(eventId)), ask = [];
    for(const e of events){
      const t = timesOf(e, tz), name = String(e.summary || '').replace(/[\x00-\x1f<>[\]]+/g, ' ').trim().slice(0, 80);
      if(own.has(e.id) || e.id.startsWith('gp') || e.recurrence || e.recurringEventId || !name || !t || t.at === null || t.day < today || t.day > addDays(today, 90)){ delete found[e.id]; continue; }
      if(now() - new Date(e.updated) < (env.SETTLE ?? 60000)) continue;      // I may still be typing its name
      const what = named(name, plan, sports);
      if(what){
        const r = { id:crypto.randomUUID(), day:t.day, ...at(t), mins:fair(t.mins), ...what, status:'planned', source:'me', slot:null, google_id:e.id };
        await rest('POST', 'schedule', { user_id:user, ...r }); rows.push({ ...r, created_at:new Date(now()).toISOString() }); sent[r.id] = { name:what.title }; delete found[e.id]; got.added++;
      } else { if(found[e.id]?.name !== name) ask.push({ name, ...t }); found[e.id] = { name, day:t.day, at:hhmm(t.at), mins:fair(t.mins) }; }
    }
    for(const k of Object.keys(found)) if(!live.has(k)) delete found[k];
    if(ask.length){                                      // the coach asks once, in My week; the answer is an ordinary message to it (bot/weekplan.py knows these events)
      const say = x => `"${x.name}" on ${new Date(x.day + 'T12:00Z').toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' })} at ${hhmm(x.at)}`;
      await rest('POST', 'messages', { user_id:user, role:'agent', channel:'app', topic:'week', text:`You added ${ask.map(say).join(' and ')} to your Training calendar. ${ask.length > 1 ? 'Are they' : 'Is it'} training I should plan around? Tell me what ${ask.length > 1 ? 'they are' : 'it is'}, or say no and I'll leave ${ask.length > 1 ? 'them' : 'it'} alone.` }); got.asked = ask.length;
    }
    return got;
  }
  async function sync(user, given){
    const [me] = await rest('GET', mine('integrations', user, `service=eq.${SERVICE}&select=*`)), s = await secret(user); if(!me || !s?.calendar_id) throw new Known('not_connected');
    const began = new Date(now()).toISOString(), tz = me.settings?.tz || 'Europe/London', back = n => clock(now() - n * 864e5, tz).day, sent = me.sent || {}, found = me.found || {};
    try {
      const [rows, acts, plans, sports, goals] = await Promise.all([rest('GET', mine('schedule', user, `select=*&day=gte.${back(14)}&order=day`)), rest('GET', mine('activities', user, `select=type,session_key,day,started_at,created_at,duration_min&status=eq.done&day=gte.${back(70)}&order=day`)),
        rest('GET', mine('plans', user, 'select=plan&active=is.true&limit=1')), rest('GET', mine('profile_activities', user, 'select=id,key,name,status,often,days,months')), rest('GET', mine('profile_goals', user, 'select=activity_id,goal,due&order=position'))]);
      const today = back(0), own = sports.filter(a => a.status === 'active').map(a => ({ ...a, goal:goals.find(x => x.activity_id === a.id && (!x.due || x.due >= today))?.goal || null }));      // the same rule as the app (coming-up.js, withGoals)
      const g = given || await access(user, s), cal = `/calendars/${encodeURIComponent(s.calendar_id)}/events`, events = await listed(g, s.calendar_id, new Date(now() - 864e5).toISOString()), plan = plans[0]?.plan;
      const finished = doneRows(rows, acts), got = await pull({ user, g, cal, events, rows, plan, sports, sent, found, tz, today, finished });
      const w = wanted({ rows, acts, plan, sports:own, tz, now:now(), keep:sent }), c = changes(w.list, events, rows, w.done, w.today, tz, sent), byEvent = new Map(rows.map(r => [eventId(r), r.id])), item = new Map(w.list.map(e => [e.event, e]));
      const note = ev => { const e = item.get(ev), r = rows.find(x => x.id === e.id); sent[e.id] = { day:e.day, at:e.at, mins:e.mins, name:e.name, raw:raw(r) }; };
      for(const e of c.add){ const r = must(await g('POST', cal, e), 'adding', 409); if(r.status === 409) must(await g('PUT', `${cal}/${e.id}`, e), 'adding again'); note(e.id); }      // 409: it was there once and was removed
      for(const [id, p] of c.put){ must(await g('PATCH', `${cal}/${id}`, p), 'changing'); note(id); }
      for(const id of c.del){ must(await g('DELETE', `${cal}/${id}`), 'removing', 404, 410); delete sent[byEvent.get(id)]; }
      for(const e of w.list) note(e.event);
      for(const k of Object.keys(sent)) if(!w.list.some(e => e.id === k)) delete sent[k];
      await state(user, { status:'connected', last_sync:began, error:null, sent, found });
      return { count:w.list.length, added:c.add.length, changed:c.put.length, removed:c.del.length, back:got };
    } catch(e){                                          // keep what did get through, so it isn't mistaken for a change of mine
      if(e instanceof Known) await state(user, { status:'problem', error:e.code, sent, found }); else await state(user, { error:'retry', sent, found });
      throw e;
    }
  }
  const actions = {
    async connect(user, q){
      if(!(env.REDIRECTS || '').split(',').includes(q.back)) throw new Known('bad_address');
      return { url:(env.GOOGLE_AUTH || 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + new URLSearchParams({ client_id:env.GOOGLE_CLIENT_ID, redirect_uri:q.back, response_type:'code', scope:`openid email ${SCOPE}`, access_type:'offline', prompt:'consent', state:String(q.state) }) };
    },
    async finish(user, q){                               // called by the app, signed in as me, so nobody can attach their Google to my account
      if(!(env.REDIRECTS || '').split(',').includes(q.back)) throw new Known('bad_address');
      let tz = 'Europe/London'; try { new Intl.DateTimeFormat('en', { timeZone:q.tz }); if(q.tz) tz = q.tz; } catch(e){ /* not a real one */ }
      const t = await token({ grant_type:'authorization_code', code:String(q.code), redirect_uri:q.back });
      if(!t.refresh_token || !String(t.scope || '').split(' ').includes(SCOPE)) throw new Known('not_allowed');
      const g = google(t.access_token), old = await secret(user); let cal = old?.calendar_id, fresh = {};
      if(cal && !(await g('GET', `/calendars/${encodeURIComponent(cal)}/events?maxResults=1`)).ok) cal = null;      // deleted, or another Google account
      if(!cal){ cal = must(await g('POST', '/calendars', { summary:'Training', timeZone:tz }), 'making the calendar').data.id, fresh = { sent:{}, found:{} }; }
      await rest('POST', 'integration_secrets?on_conflict=user_id,service', { user_id:user, service:SERVICE, secret:await lock(env, user, t.refresh_token), calendar_id:cal }, 'resolution=merge-duplicates');
      const [was] = await rest('GET', mine('integrations', user, `service=eq.${SERVICE}&select=settings`)), account = emailIn(t.id_token);
      await state(user, { status:'connected', settings:{ tz, account, calendar:'Training', since:(was?.settings?.account === account && was.settings.since) || new Date(now()).toISOString() }, error:null, ...fresh });
      return sync(user, g);
    },
    sync:user => sync(user),
    async disconnect(user, q){
      const s = await secret(user); let left = false;
      if(s) try {
        const refresh = await unlock(env, user, s.secret);
        if(q.remove && s.calendar_id){ const linked = new Set((await rest('GET', mine('schedule', user, 'select=*&status=eq.planned'))).map(r => r.google_id).filter(Boolean)), g = await access(user, s); for(const e of await listed(g, s.calendar_id, new Date(now()).toISOString())) if(e.id.startsWith('gp') || linked.has(e.id)) must(await g('DELETE', `/calendars/${encodeURIComponent(s.calendar_id)}/events/${e.id}`), 'removing', 404, 410); }
        await fetch('https://oauth2.googleapis.com/revoke', { method:'POST', headers:{ 'Content-Type':'application/x-www-form-urlencoded' }, body:new URLSearchParams({ token:refresh }).toString() });
      } catch(e){ left = !!q.remove; }                   // Google won't let us in any more: still disconnect here, and say so
      await rest('DELETE', mine('integration_secrets', user, `service=eq.${SERVICE}`)); await rest('DELETE', mine('integrations', user, `service=eq.${SERVICE}`));
      return { left };
    },
  };
  // anything changed in Google since last time? Two minutes further back, for an event I was still typing then
  async function touched(x){
    const s = await secret(x.user_id), g = await access(x.user_id, s), r = await g('GET', `/calendars/${encodeURIComponent(s.calendar_id)}/events?maxResults=1&showDeleted=true&updatedMin=${encodeURIComponent(new Date(new Date(x.last_sync) - 120000).toISOString())}`);
    return !r.ok || !!r.data.items?.length;
  }
  async function timer(){                                // once a minute: everyone whose plan or calendar changed, and each at least every 6 hours
    const all = await rest('GET', `integrations?service=eq.${SERVICE}&status=eq.connected&select=user_id,last_sync,changed_at`), out = { done:0, failed:0 };
    for(const x of all) try {
      if(x.last_sync && new Date(x.changed_at) <= new Date(x.last_sync) && now() - new Date(x.last_sync) < 6 * 36e5 && !(await touched(x).catch(() => true))) continue;
      await sync(x.user_id); out.done++;
    } catch(e){ out.failed++; if(!(e instanceof Known)) console.error('calendar:', e.message); }
    return out;
  }
  async function handle(req){
    const cors = { 'Access-Control-Allow-Origin':(env.REDIRECTS || '').split(',').map(u => new URL(u).origin).find(o => o === req.headers.get('origin')) || 'null', 'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info', Vary:'Origin' };
    const say = (data, status = 200) => new Response(JSON.stringify(data), { status, headers:{ ...cors, 'Content-Type':'application/json' } });
    if(req.method === 'OPTIONS') return new Response(null, { status:204, headers:cors });
    if(req.method !== 'POST') return say({ error:'post_only' }, 405);
    try {
      const k = req.headers.get('x-timer-key'); if(k) return env.TIMER_KEY && k === env.TIMER_KEY ? say(await timer()) : say({ error:'no' }, 401);
      const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers:{ apikey:env.SERVICE_KEY, Authorization:req.headers.get('authorization') || '' } }); if(!u.ok) return say({ error:'signed_out' }, 401);
      const user = (await u.json()).id, q = await req.json().catch(() => ({})); if(!user) return say({ error:'signed_out' }, 401);
      if(!Object.hasOwn(actions, q.action)) return say({ error:'unknown' }, 400);
      if(q.action !== 'disconnect' && !(await rest('GET', mine('feature_flags', user, `flag=eq.${FLAG}&select=flag`))).length) return say({ error:'not_on' }, 403);
      return say(await actions[q.action](user, q));
    } catch(e){
      if(e instanceof Known) return say({ error:e.code }, e.status);
      console.error('calendar:', e.message); return say({ error:'failed' }, 500);
    }
  }
  return { handle, sync };
}
