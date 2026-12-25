// node --test supabase/functions/google-calendar/core.test.js
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { service, wanted, changes, clock, lock, unlock, eventId } from './core.js'; import { fakes } from './fakes.js';
let NOW = Date.parse('2026-12-28T09:00:00Z'); const START = NOW, id = n => `0000000${n}-aaaa-4bbb-8ccc-000000000000`, BACK = 'https://app.example/gym/';
const row = (n, o) => ({ id:id(n), status:'planned', source:'me', slot:null, part:'evening', type:'gym', session_key:'lower', title:'Lower', created_at:'2026-12-27T00:00:00Z', details:'sore knee', ...o });
const env = { SUPABASE_URL:'https://db.example', SERVICE_KEY:'s', GOOGLE_CLIENT_ID:'c', GOOGLE_CLIENT_SECRET:'x', INTEGRATIONS_KEY:btoa('k'.repeat(32)), TIMER_KEY:'tick', REDIRECTS:BACK };
function world(){
  NOW = START;
  const T = { feature_flags:[{ user_id:'u1', flag:'google-calendar' }], plans:[{ active:true, plan:{ days:{ lower:[], upper:[] }, split:{ days:['lower', 'upper'] }, day_labels:{ lower:'Lower', upper:'Upper' } } }], profile_activities:[{ id:'a', key:'run', status:'active', days:[] }], profile_goals:[],
    activities:[{ type:'gym', session_key:'lower', day:'2026-12-20', started_at:'2026-12-20T18:10:00Z', created_at:'2026-12-20T20:00:00Z', duration_min:72, status:'done' }],
    schedule:[row(1, { day:'2026-12-30' }), row(2, { day:'2026-12-29', type:'run', session_key:null, title:'Run', part:'morning', mins:30, start:'07:10:00' }), row(3, { day:'2026-12-31', type:'cycle', session_key:null, title:'Cycle' })] };
  const G = {}, s = service(env, fakes(T, G, 'u1', () => NOW), () => NOW), call = async (q, h = { authorization:'Bearer mine', origin:'https://app.example' }) => { const r = await s.handle(new Request('https://f.example', { method:'POST', headers:h, body:JSON.stringify(q) })); return { status:r.status, cors:r.headers.get('access-control-allow-origin'), ...await r.json() }; };
  const finish = o => call({ action:'finish', code:'abc', back:BACK, tz:'Europe/London', ...o }), live = () => Object.values(Object.values(G.cals)[0].events).filter(e => e.status !== 'cancelled').map(e => `${e.summary} ${e.start.dateTime.slice(5, 16)}-${e.end.dateTime.slice(11, 16)}`).sort();
  const ev = n => { const c = Object.values(G.cals)[0].events; return c[n] || c[eventId({ id:id(n) })]; }, touch = (e, o) => Object.assign(e, o, { updated:new Date(NOW).toISOString() }), at = (a, b) => ({ start:{ dateTime:`2026-${a}:00Z` }, end:{ dateTime:`2026-${b}:00Z` } });
  const put = (k, o) => { Object.values(G.cals)[0].events[k] = touch({ id:k, status:'confirmed' }, o); }, later = m => { NOW += m * 60000; };
  return { T, G, call, finish, live, ev, touch, at, put, later };
}
test('the schedule rules are the app\'s', () => { const a = fs.readFileSync(new URL('../../../schedule.js', import.meta.url), 'utf8'); assert.ok(fs.readFileSync(new URL('./schedule.js', import.meta.url), 'utf8').includes(a), 'run build.sh'); });
test('connect, then move, shorten, skip and finish', async () => {
  const { T, G, call, finish, live } = world(), all = await finish(); assert.deepEqual([all.count, all.added], [3, 3]); assert.deepEqual(T.integrations[0].settings, { tz:'Europe/London', account:'you@example.com', calendar:'Training', since:'2026-12-28T09:00:00.000Z' });      // everything goes in
  T.schedule.pop(); await call({ action:'sync' }); assert.deepEqual(live(), ['Lower 12-30T18:15-19:25', 'Run 12-29T07:10-07:40']);
  assert.ok(!JSON.stringify(G.cals).includes('knee')); assert.ok(!JSON.stringify(T).includes('refresh-1'));
  assert.deepEqual(await call({ action:'sync' }).then(x => [x.added, x.changed, x.removed]), [0, 0, 0]);
  Object.assign(T.schedule[0], { day:'2026-12-31', mins:45 }); await call({ action:'sync' }); assert.ok(live().includes('Lower 12-31T18:15-19:00'));
  T.schedule[0].status = 'skipped'; await call({ action:'sync' }); assert.deepEqual(live(), ['Run 12-29T07:10-07:40']);
  T.schedule[0].status = 'planned'; await call({ action:'sync' }); assert.equal(live().length, 2);
  T.activities.push({ type:'run', session_key:null, day:'2026-12-29', created_at:'2026-12-29T09:00:00Z', status:'done' }); await call({ action:'sync' }); assert.equal(live().length, 2);
});
test('problems are kept and shown', async () => {
  const { T, G, call, finish } = world(); await finish(); G.expired = true;
  assert.equal((await call({ action:'sync' })).error, 'signin'); assert.deepEqual([T.integrations[0].status, T.integrations[0].error], ['problem', 'signin']);
  G.expired = false; await finish(); assert.deepEqual([T.integrations[0].status, Object.keys(G.cals).length], ['connected', 1]);
  G.cals = {}; assert.equal((await call({ action:'sync' })).error, 'gone'); await finish(); assert.equal(Object.keys(G.cals).length, 1);
});
test('who may do what', async () => {
  const { T, G, call, finish } = world();
  assert.equal((await call({ action:'sync' }, { authorization:'Bearer other' })).status, 401); assert.equal((await call({ action:'constructor' })).error, 'unknown');
  assert.equal((await finish({ back:'https://evil.example/' })).error, 'bad_address'); assert.equal((await call({ action:'sync' }, { authorization:'Bearer mine', origin:'https://evil.example' })).cors, 'null');
  G.scope = 'openid'; assert.equal((await finish()).error, 'not_allowed'); T.feature_flags = []; assert.equal((await call({ action:'sync' })).error, 'not_on');
  assert.equal((await call({}, { 'x-timer-key':'wrong' })).status, 401);
});
test('the timer only looks at what changed', async () => {
  const { T, call, finish, ev, touch, at, later } = world(); await finish(); const tick = () => call({}, { 'x-timer-key':'tick' });
  later(3); await tick(); later(3); await tick(); later(3); assert.equal((await tick()).done, 0); T.integrations[0].changed_at = new Date(NOW).toISOString(); assert.equal((await tick()).done, 1);
  later(3); await tick(); later(3); assert.equal((await tick()).done, 0); touch(ev(1), at('12-30T18:15', '12-30T19:00')); assert.equal((await tick()).done, 1); assert.equal(T.schedule[0].mins, 45);
});
test('disconnect', async () => {
  const { T, G, call, finish, live } = world(); await finish(); const r = await call({ action:'disconnect', remove:true });
  assert.deepEqual([r.left, live(), G.revoked, T.integrations.length, T.integration_secrets.length], [false, [], 'refresh-1', 0, 0]);
  await finish(); G.expired = true; assert.equal((await call({ action:'disconnect', remove:true })).left, true); assert.equal(T.integrations.length, 0);
});
test('times', () => {
  assert.deepEqual(clock('2026-07-01T06:30:00Z', 'Europe/London'), { day:'2026-07-01', min:450 });
  const rows = [row(1, { day:'2026-12-29' }), row(2, { day:'2026-12-29', session_key:'upper', title:'Upper' })], w = wanted({ rows, acts:[], plan:{ days:{ lower:[], upper:[] }, split:{ days:['lower', 'upper'] } }, sports:[], tz:'Europe/London', now:NOW });
  assert.deepEqual(w.list.map(e => e.at), [1110, 1185]);
  const theirs = [['someoneelse', '30'], [eventId({ id:id(9) }), '27']].map(([k, d]) => ({ id:k, start:{ dateTime:`2026-12-${d}T10:00:00Z` }, end:{ dateTime:`2026-12-${d}T11:00:00Z` } })); assert.deepEqual(changes([], theirs, [], new Set(), '2026-12-28', 'Europe/London').del, []);
});
test('the sign-in is only readable with the key and the right person', async () => { const x = await lock(env, 'u1', 'secret'); assert.equal(await unlock(env, 'u1', x), 'secret'); await assert.rejects(unlock(env, 'u2', x)); });

test('what I change in Google comes back', async () => {
  const { T, call, finish, live, ev, touch, at } = world(), sync = () => call({ action:'sync' }), [lower, run] = T.schedule; await finish();
  touch(ev(1), { ...at('12-31T07:30', '12-31T08:40'), summary:'Legs!', description:'my note' }); await sync();
  assert.deepEqual([lower.day, lower.start, lower.part, lower.mins, lower.source, lower.details], ['2026-12-31', '07:30', 'morning', undefined, 'me', 'sore knee']);
  lower.fit = { mins:70 }; touch(ev(1), at('12-31T07:30', '12-31T08:15')); await sync(); assert.deepEqual([lower.mins, lower.fit], [45, null]);
  lower.day = '2027-01-01'; await sync(); assert.ok(live().includes('Legs! 01-01T07:30-08:15')); assert.equal(ev(1).description, 'my note');
  touch(ev(1), at('12-30T10:00', '12-30T10:45')); lower.mins = 60; await sync(); assert.deepEqual([lower.day, ev(1).start.dateTime], ['2027-01-01', '2027-01-01T07:30:00']);      // both changed: the app wins
  touch(ev(1), at('12-20T10:00', '12-20T10:45')); await sync(); assert.equal(lower.day, '2027-01-01'); assert.equal(ev(1).start.dateTime, '2027-01-01T07:30:00');           // not into the past
  touch(ev(2), { status:'cancelled' }); await sync(); assert.equal(run.status, 'skipped'); assert.equal((await sync()).back.skipped, 0);
  touch(ev(2), { status:'confirmed' }); await sync(); assert.equal(run.status, 'planned');                                                                                  // undone in Google
  assert.deepEqual(await sync().then(x => [x.added, x.changed, x.removed, x.back.moved]), [0, 0, 0, 0]);
});
test('an event missing without being deleted is put back, not skipped', async () => {
  const { T, G, call, finish, live } = world(); await finish(); Object.values(G.cals)[0].events = {}; await call({ action:'sync' }); assert.equal(live().length, 3); assert.ok(T.schedule.every(r => r.status === 'planned'));
});
test('new events: known names go in, the coach asks once about the rest', async () => {
  const { T, call, finish, at, put, later, ev, touch } = world(), sync = () => call({ action:'sync' }); await finish(); T.messages = [];
  put('new1', { summary:'Lower session', ...at('12-29T17:00', '12-29T18:00') }); put('new2', { summary:'Dinner <with> Sam', ...at('12-29T19:00', '12-29T21:00') }); put('new3', { summary:'Run', recurrence:['RRULE:FREQ=DAILY'], ...at('12-29T06:00', '12-29T06:30') });
  await sync(); assert.equal(T.schedule.length, 3); later(2); const r = await sync(); assert.deepEqual([r.back.added, r.back.asked], [1, 1]);
  const mine = T.schedule[3]; assert.deepEqual([mine.type, mine.session_key, mine.day, mine.start, mine.mins, mine.google_id, mine.user_id], ['gym', 'lower', '2026-12-29', '17:00', 60, 'new1', 'u1']);
  assert.match(T.messages[0].text, /^You added "Dinner with +Sam|^You added "Dinner/); assert.equal(ev('new1').summary, 'Lower session'); assert.deepEqual(Object.keys(T.integrations[0].found), ['new2']);
  await sync(); assert.deepEqual([T.schedule.length, T.messages.length], [4, 1]);
  touch(ev('new2'), { summary:'Run' }); later(2); await sync(); assert.deepEqual([T.schedule.length, T.integrations[0].found], [5, {}]);
  T.schedule[3].status = 'skipped'; await sync(); assert.equal(ev('new1').status, 'cancelled'); assert.equal(ev('new3').status, 'confirmed');
});
