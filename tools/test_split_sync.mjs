// node tools/test_split_sync.mjs
import fs from 'node:fs'; import assert from 'node:assert/strict';
const { mergeBody, missing, same, altsNeeded } = new Function(fs.readFileSync(new URL('../split-sync.js', import.meta.url), 'utf8') + ';return { mergeBody, missing, same, altsNeeded }')();
const c = structuredClone, S = (id, o={}) => ({ id, exercise:id, stage:'main', detail:'3 x 8', startW:'16kg', ...o });
const base = { name:'UL', goal:'', days:{ a:[S('x'), S('y')], b:[S('z')] }, day_order:['a','b'], day_labels:{ a:'A', b:'B' } };
const go = (m, l, picks) => { const mine = c(base), live = c(base); m(mine); l(live); return mergeBody(base, mine, live, picks); };
const t = (name, f) => { f(); console.log('ok', name); };

t('no edits: exactly the live plan', () => assert.ok(same(go(() => {}, l => { l.days.a[0].startW = '18kg'; l.days.a.reverse(); }).body.days.a.map(s => [s.id, s.startW]), [['y','16kg'],['x','18kg']])));
t('coach and I change different things: both stay', () => {
  const r = go(m => { m.days.a[0].detail = '4 x 6'; m.day_order = ['b','a']; m.goal = 'g'; }, l => { l.days.a[0].startW = '18kg'; l.days.a[0].alts = [{ exercise:'q' }]; l.days.b[0].prog = 'tip'; });
  assert.equal(r.conflicts.length, 0); const x = r.body.days.a[0];
  assert.deepEqual([x.detail, x.startW, x.alts[0].exercise, r.body.days.b[0].prog, r.body.day_order[0], r.body.goal], ['4 x 6','18kg','q','tip','b','g']); });
t('same thing changed: conflict, then my pick', () => {
  const m = p => { p.days.a[0].startW = '20kg'; }, l = p => { p.days.a[0].startW = '18kg'; p.days.a[0].progression = { why:'w' }; };
  const r = go(m, l); assert.deepEqual(r.conflicts.map(x => [x.key, x.mine, x.live]), [['x|startW','20kg','18kg']]); assert.equal(r.body.days.a[0].startW, '20kg');
  const x = go(m, l, { 'x|startW':'live' }).body.days.a[0]; assert.deepEqual([x.startW, x.progression.why], ['18kg','w']); });
t('the same change by both is no conflict', () => assert.equal(go(m => { m.days.a[0].startW = '18kg'; }, l => { l.days.a[0].startW = '18kg'; l.days.a[0].progression = { why:'w' }; }).conflicts.length, 0));
t('coach swapped an exercise I edited', () => assert.deepEqual(go(m => { m.days.a[0].detail = '4 x 6'; }, l => { l.days.a[0].exercise = 'new'; }).conflicts.map(x => x.field), ['exercise']));
t('removed, added and new days', () => {
  const r = go(m => { m.days.a.shift(); m.days.a.push(S('mine')); m.days.c = [S('c')]; m.day_order.push('c'); }, l => { l.days.a[0].startW = '18kg'; l.days.a.splice(1, 0, S('coach')); });
  assert.deepEqual(r.body.days.a.map(s => s.id).sort(), ['coach','mine','y']); assert.deepEqual(r.body.day_order, ['a','b','c']); });
t('a day I removed stays removed', () => assert.deepEqual(go(m => { delete m.days.b; m.day_order = ['a']; }, l => { l.days.b[0].startW = '18kg'; }).body.day_order, ['a']));
t('missing', () => { assert.deepEqual(missing(base, k => k, s => s.id), []);
  assert.deepEqual(missing({ name:' ', days:{ a:[S('x', { detail:'' })], b:[] }, day_order:['a','b'] }, k => k, s => s.id), ['The split has no name','a: x has no sets or reps','b has no exercises']); });
t('key order, empty fields and was do not count', () => assert.ok(same({ a:1, b:{ was:2 }, c:'' }, { b:{}, a:1 })));
t('alternates needed', () => { const p = c(base); p.days.a[0].startW = '18kg'; p.days.a[0].alts = [{}]; p.days.b.push(S('n')); assert.deepEqual(altsNeeded(base, p), { keep:['x'], fresh:['n'] }); });
