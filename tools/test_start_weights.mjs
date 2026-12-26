// node tools/test_start_weights.mjs
import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), app = read('app.js');
const take = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));      // the card's own helpers, so both stay in step
const ctx = vm.createContext({ console, Math, preview:null, cur:null, lastSets:{}, SETS:{}, todayISO:() => '2026-12-26', esc:x => x, exKey:e => e.exercise, list:() => [], unitOf:() => 'kg', setsFor:e => ctx.SETS });
const all = JSON.parse(read('db/shared_exercises.json'));
vm.runInContext(`${read('loads.js')}; const EXERCISES = ${JSON.stringify(Object.fromEntries(all.map(e => [e.id, e])))};
${take('const num = v', '// kg or lb')}${take('const LB =', '\n')}\n${take('const r1 =', 'const boxW')}${take('const lbText =', '\n')}\n${take('const loadOf =', '\n')}\n${take('function setPlan', 'function setsFor')}${take('function parseHold', '\nfunction ')}\n${read('start-weights.js')}
${read('set-card.js')}
this.find = findWeight; this.FIRST = FIRST; this.LOADS = LOADS;`, ctx);
const T = (...rows) => rows.map(([w = '', r = '', rir = '']) => ({ w, r, rir, ok:String(r) !== '' })), E = [[], [], []];
const at = (id, sets, { detail = '3 x 8-12', u = 'kg', last = {}, ...more } = {}) => { ctx.SETS = T(...sets); ctx.lastSets = last; return ctx.find({ exercise:id, log:true, detail, ...more }, u); };
const t = (what, f) => { f(); console.log('ok  ' + what); };
t('every weighted exercise has a first weight, compared with one that stands on its own', () => {
  for(const e of all) if(e.load && !['body', 'band'].includes(e.load)) assert.ok(ctx.FIRST[e.id], e.id);
  for(const [id, [like]] of Object.entries(ctx.FIRST)){ assert.ok(all.some(e => e.id === id), id); if(like) assert.equal(ctx.FIRST[like][0], null, id); } });
t('first set: a safe guess', () => { const f = at('dumbbell-chest-press', E); assert.equal(f.say, '6kg each hand'); assert.equal(at('split-squat', E).say, 'no weight'); assert.match(at('backpack-row', E).say, /4kg in the bag/); });
t('barely felt it: a third heavier, or the next size up', () => { assert.equal(at('goblet-squat', [['20', '12', 'felt'], [], []]).fill, 26); assert.equal(at('goblet-squat', [['8', '12', 'felt'], [], []]).fill, 10); assert.equal(at('backpack-row', [['', '12', 'felt'], [], []]).fill, 1); });
t('too easy: up, never more than a third unless the smallest step is', () => { assert.equal(at('goblet-squat', [['8', '12', '6'], [], []]).say, '10kg'); assert.equal(at('leg-press', [['40', '12', '10'], [], []]).fill, 45); });
t('too heavy: down', () => { assert.equal(at('goblet-squat', [['16', '6', '0'], [], []]).fill, 14); assert.equal(at('seated-cable-row', [['20', '6', '0'], [], []]).fill, 17.5); });
t('about right: stay, for all the sets left', () => { const f = at('goblet-squat', [['12', '10', '2'], [], []]); assert.equal(f.say, '12kg'); assert.match(at('goblet-squat', [['12', '12', '0'], [], []]).text, /weight is fine/); assert.match(at('goblet-squat', [['12', '5', '6'], [], []]).text, /more reps/); });
t('never below the lightest there is', () => { assert.match(at('barbell-back-squat', [['20', '4', '0'], [], []]).text, /as light as/); assert.match(at('split-squat', [['', '4', '0'], [], []]).text, /without weight/); assert.equal(at('goblet-squat', [['2', '5', '0'], [], []]).fill, 0); });
t('an empty or missing bag counts as no weight', () => { assert.equal(at('backpack-row', [['', '12', '6'], [], []]).say, '1kg in the bag'); assert.equal(at('backpack-row', E, { last:{ 'backpack-row':{ day:'2026-12-20', sets:[{ weight_kg:null, reps:12 }] } } }), null); });
const did = (id, ...ws) => ({ [id]:{ day:'2026-12-20', sets:ws.map(w => ({ weight_kg:w, reps:10 })) } });
t('a similar lift done lately: worked out from it, a bit low; an old one is not used', () => {
  const f = at('incline-dumbbell-press', E, { last:did('dumbbell-chest-press', 20) }); assert.match(f.text, /dumbbell chest press/); assert.equal(f.fill, 12);
  assert.equal(at('incline-dumbbell-press', E, { last:{ 'dumbbell-chest-press':{ day:'2026-01-20', sets:[{ weight_kg:20, reps:10 }] } } }).fill, 4); });
t('next time: on from where it ended while it varied, then the usual progression', () => { assert.equal(at('goblet-squat', E, { last:did('goblet-squat', 8, 10, 12) }).say, '12kg'); assert.equal(at('goblet-squat', E, { last:did('goblet-squat', 12, 12, 12) }), null); });
t('the coach\'s weight wins', () => assert.equal(at('goblet-squat', E, { startW:'16kg → aim 18kg' }), null));
t('holds: no reps to judge by', () => { assert.equal(at('farmer-s-hold', E, { detail:'3 x 30 sec' }).fill, 8); assert.match(at('farmer-s-hold', [['8', '30'], [], []], { detail:'3 x 30 sec' }).text, /held on/); });
t('in lb: whole lb steps', () => { assert.equal(at('dumbbell-chest-press', E, { u:'lb' }).say, '15lb each hand'); assert.equal(at('barbell-back-squat', E, { u:'lb' }).say, '45lb'); });
t('all sets done: what to use next time', () => assert.equal(at('goblet-squat', [['8', '12', '6'], ['10', '12', '5'], ['12', '10', '2']]).say, '12kg'));
