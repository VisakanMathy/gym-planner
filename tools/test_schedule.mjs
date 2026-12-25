// node tools/test_schedule.mjs
import fs from 'node:fs'; import assert from 'node:assert/strict';
const { suggest, openRows, doneRows, clash, addDays, weekOf, legDays, dayGap } = new Function(fs.readFileSync(new URL('../schedule.js', import.meta.url), 'utf8') + ';return { suggest, openRows, doneRows, clash, addDays, weekOf, legDays, dayGap }')();
const t = (name, f) => { f(); console.log('ok', name); };
const act = (day, type, hour, key=null) => ({ day, type, session_key:key, started_at:`${day}T${String(hour).padStart(2,'0')}:10:00`, created_at:`${day}T${String(hour).padStart(2,'0')}:10:00`, duration_min:60 });
const HIST = [act('2026-12-07','football',21), act('2026-12-11','gym',11,'lower'), act('2026-12-14','football',21), act('2026-12-15','run',9), act('2026-12-18','gym',11,'lower'), act('2026-12-21','gym',10,'upperH')];
const SPORTS = [{ key:'football', name:'Football', often:'weekly', days:['Mon'] }, { key:'run', name:'Running', often:'few_a_week', days:[] }, { key:'cycle', name:'Cycling', often:'most_days', days:['Mon','Tue'] }, { key:'tennis', name:'Tennis', often:'monthly', days:[] }];
const ctx = o => ({ today:'2026-12-25', now:0, rows:[], acts:HIST, split:['lower','upperH','upperV'], sessions:['lower','upperH','upperV','full'], legs:['lower'], sports:SPORTS, open:null, ...o });
const keep = (c, at='2026-12-25T08:00:00') => { const s = suggest(c); return { ...c, rows:[...c.rows.map(r => ({ ...r, ...(s.move.find(m => m.id === r.id)||{}) })), ...s.add.map((r, i) => ({ ...r, id:'n' + c.rows.length + '-' + i, created_at:at }))] }; };
const find = (c, slot) => c.rows.find(r => r.slot === slot);

const wd = d => dayGap(weekOf(d), d);
t('this week and next, each session once, nothing already done', () => {
  const c = keep(ctx()), slots = c.rows.map(r => r.slot).sort();
  assert.deepEqual(slots.filter(s => s.includes('gym')), ['2026-12-21|gym|lower','2026-12-21|gym|upperV','2026-12-28|gym|lower','2026-12-28|gym|upperH','2026-12-28|gym|upperV']);
  assert.deepEqual(slots.filter(s => s.includes('run')), ['2026-12-21|run|1','2026-12-28|run|1','2026-12-28|run|2']);
  assert.ok(!slots.some(s => /cycle|tennis/.test(s))); });
t('football on its day, at its usual time', () => { const f = find(keep(ctx()), '2026-12-28|football|Mon'); assert.deepEqual([f.day, f.part], ['2026-12-28','evening']); });
t('legs never the day before football, gym never twice a day', () => { for(let i = 0; i < 14; i++){
  const c = keep(ctx({ today:addDays('2026-12-22', i) })), legs = c.rows.filter(r => r.session_key === 'lower'), ball = c.rows.filter(r => r.type === 'football');
  if(wd(c.today) < 6) assert.ok(!legs.some(l => ball.some(b => dayGap(l.day, b.day) === 1)), c.today);
  const gym = c.rows.filter(r => r.type === 'gym' && r.day >= c.today).map(r => r.day); if(wd(c.today) < 5) assert.equal(new Set(gym).size, gym.length, c.today + gym);
  const at = c.rows.map(r => r.day + r.part); assert.equal(new Set(at).size, at.length, c.today); assert.ok(c.rows.every(r => r.day >= c.today)); } });
t('asking again changes nothing', () => { const c = keep(ctx()); assert.deepEqual(suggest(c), { add:[], move:[] }); });
t('moved to next week or skipped: not suggested again', () => {
  const c = keep(ctx()); Object.assign(find(c, '2026-12-21|gym|lower'), { day:'2026-12-30', source:'me' }); find(c, '2026-12-21|gym|upperV').status = 'skipped';
  assert.deepEqual(suggest(c).add, []); assert.ok(!openRows(c).some(r => r.slot === '2026-12-21|gym|upperV')); });
t('doing it ticks off the nearest one', () => {
  const c = keep(ctx()); c.acts = [...HIST, act('2026-12-26','gym',11,'lower')];
  assert.ok(doneRows(c.rows, c.acts).has(find(c, '2026-12-21|gym|lower').id)); assert.ok(!doneRows(c.rows, c.acts).has(find(c, '2026-12-28|gym|lower').id)); });
t('a run from before the plan was made is not counted twice', () => {
  const c = keep(ctx({ acts:[...HIST, act('2026-12-25','run',7)] })), r = c.rows.filter(x => x.type === 'run'); assert.equal(doneRows(r, c.acts).size, 0); });
t('missed: gym moves on within the week, football does not', () => {
  const c = keep(ctx({ today:'2026-12-28' }), '2026-12-28T08:00:00'), l = c.rows.filter(r => r.slot.startsWith('2026-12-28')); l.forEach(r => { r.day = '2026-12-28'; });
  const s = suggest({ ...c, today:'2026-12-30' }); assert.ok(s.move.length >= 3); assert.ok(s.move.every(m => m.day >= '2026-12-30')); assert.ok(!s.move.some(m => m.id === find(c, '2026-12-28|football|Mon').id)); });
t('a new split replaces the old suggestions, what I agreed stays', () => {
  const c = keep(ctx()); c.split = ['full']; assert.ok(!openRows(c).some(r => r.type === 'gym')); find(c, '2026-12-21|gym|lower').source = 'me'; assert.equal(openRows(c).filter(r => r.type === 'gym').length, 1);
  assert.equal(suggest(c).add.filter(r => r.session_key === 'full').length, 2); });
t('the session in progress is not suggested', () => assert.ok(!suggest(ctx({ open:'lower' })).add.some(r => r.slot === '2026-12-21|gym|lower')));
t('late in the evening nothing lands on today; a brand new user is fine', () => { assert.ok(suggest(ctx({ now:4 })).add.every(r => r.day > '2026-12-25')); assert.ok(suggest(ctx({ acts:[], sports:[] })).add.length === 6); assert.deepEqual(suggest(ctx({ acts:[], sports:[], split:[] })), { add:[], move:[] }); });
t('warnings', () => { const open = [{ id:1, type:'football', day:'2026-12-28', part:'evening' }], l = { id:2, type:'gym', session_key:'lower' };
  assert.match(clash(l, { day:'2026-12-27', part:'morning' }, open, ['lower']), /before football/); assert.match(clash(l, { day:'2026-12-28', part:'evening' }, open, []), /already/); assert.equal(clash(l, { day:'2026-12-26', part:'morning' }, open, ['lower']), ''); });
t('leg days', () => { const s = (e, w='16kg') => ({ exercise:e, stage:'main', startW:w }), g = { sq:['legs'], dl:['hamstrings'], calf:['legs','calves'], row:['back'] }; assert.deepEqual(legDays({ a:[s('sq'),s('dl')], b:[s('sq'),s('calf')], c:[s('row')], d:[s('sq','bodyweight'),s('dl')] }, x => g[x.exercise]), ['a']); });
