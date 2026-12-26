// Made by build.sh from /schedule.js. Change that one.
// Pure rules for what's coming up, no page and no database: which gym sessions to suggest and which activities to put on the days I ticked, or on the best ones when a goal needs them for this week and
// next, on which day and part of the day, and which planned ones are already done. Used by coming-up.js.
// A planned row: { id, day, part, type, session_key, title, details, status, source, slot, created_at }. slot says what
// it was suggested for ("2026-12-21|gym|lower", "2026-12-21|run|1", "2026-12-28|football|Mon"), so moving it to another
// day or week never brings the same suggestion back. Rows I or the coach added have no slot.
const PARTS = ['morning', 'lunch', 'afternoon', 'evening'];
const WDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// The days ticked in the profile are the ones that go in the schedule by themselves. None ticked: only an activity I have
// a goal for is suggested, this many times a week, on the days that fit best
const setDays = s => (s?.days || []).filter(d => WDAYS.includes(d));
const forGoal = s => s.goal && !setDays(s).length ? { most_days:4, few_a_week:2, weekly:1 }[s.often] || 0 : 0;
function addDays(iso, n){ const d = new Date(iso + 'T12:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
const dayGap = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5);      // days from a to b
const wday = iso => (new Date(iso + 'T12:00').getDay() + 6) % 7;                                    // Monday = 0
const weekOf = iso => addDays(iso, -wday(iso));
const partOf = h => h < 12 ? 'morning' : h < 14 ? 'lunch' : h < 17 ? 'afternoon' : 'evening';
const byTime = (a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : PARTS.indexOf(a.part) - PARTS.indexOf(b.part) || (a.start && b.start ? a.start < b.start ? -1 : a.start > b.start ? 1 : 0 : 0);
const sameKind = (a, b) => a.type === b.type && (a.type !== 'gym' || a.session_key === b.session_key);

// When I normally do something, from what I've logged: the usual part of the day, how often on each weekday, how long
function usual(acts, what){
  const mine = acts.filter(a => sameKind(a, what)).slice(-8), parts = {}, days = Array(7).fill(0);
  const from = mine.length || what.type !== 'gym' ? mine : acts.filter(a => a.type === 'gym').slice(-8);
  for(const a of from) if(a.started_at){ const p = partOf(new Date(a.started_at).getHours()); parts[p] = (parts[p]||0) + 1; }
  for(const a of mine) days[wday(a.day)] += 1 / mine.length;
  const mins = mine.map(a => Number(a.duration_min)).filter(Boolean).sort((a, b) => a - b);
  return { part: PARTS.slice().sort((a, b) => (parts[b]||0) - (parts[a]||0))[0], known: Object.keys(parts).length > 0, days, mins: mins.length ? mins[mins.length >> 1] : null };
}

// Planned rows that have been done: each finished activity ticks off the nearest planned one of its kind, from the week
// it was planned for onwards. It has to have been saved after the row was made, or it was already counted then.
function doneRows(rows, acts){
  const done = new Set();
  for(const a of acts){
    const fits = rows.filter(r => r.status === 'planned' && !done.has(r.id) && sameKind(r, a) && (!r.slot || a.day >= r.slot.slice(0,10))
      && ((Math.abs(dayGap(r.day, a.day)) <= 6 && new Date(a.created_at) > new Date(r.created_at)) || (r.slot && r.type === 'gym' && weekOf(a.day) === r.slot.slice(0,10))));
    fits.sort((x, y) => Math.abs(dayGap(x.day, a.day)) - Math.abs(dayGap(y.day, a.day)) || byTime(x, y));
    if(fits[0]) done.add(fits[0].id);
  }
  return done;
}
const inSeason = (s, day) => !s.months?.length || s.months.some(m => String(m).slice(0,3) === ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+day.slice(5,7)-1] || +m === +day.slice(5,7));
// Does it still belong? My split or the days I ticked may have changed since it was suggested. What I moved or agreed stays.
function belongs(r, c){
  if(r.type === 'gym') return c.split.includes(r.session_key) || (r.source === 'me' && (c.sessions.includes(r.session_key) || r.session_key === 'custom'));      // custom = built as I go
  if(r.source === 'me' || !r.slot) return true;
  const s = c.sports.find(x => x.key === r.type), n = r.slot.split('|')[2];
  return !!s && inSeason(s, r.day) && (setDays(s).includes(n) || +n <= forGoal(s));
}
// What's still to come, soonest first
function openRows(c){
  const done = doneRows(c.rows, c.acts);
  return c.rows.filter(r => r.status === 'planned' && r.day >= c.today && !done.has(r.id) && belongs(r, c)).sort(byTime);
}

// The best day for one thing, given everything else already on those days. Lower cost is better.
function place(what, days, taken, c){
  const u = usual(c.acts, what), gym = what.type === 'gym', legs = gym && c.legs.includes(what.session_key), run = what.type === 'run';
  let best = null;
  days.forEach((day, i) => {
    const on = taken.filter(t => t.day === day), near = (n, f) => taken.some(t => dayGap(day, t.day) === n && f(t));
    const ball = t => t.type === 'football', isLegs = t => t.type === 'gym' && c.legs.includes(t.session_key);
    let free = PARTS.filter(p => (day > c.today || PARTS.indexOf(p) >= c.now) && !on.some(t => t.part === p));
    if(!free.length) return;
    const want = PARTS.indexOf(u.part);
    free = free.sort((a, b) => Math.abs(PARTS.indexOf(a) - want) - Math.abs(PARTS.indexOf(b) - want));
    let cost = on.length * 12 - u.days[wday(day)] * 10 + i * 0.3 + Math.abs(PARTS.indexOf(free[0]) - want);
    if(gym){
      if(on.some(t => t.type === 'gym')) cost += 80;
      if(near(1, t => t.type === 'gym') || near(-1, t => t.type === 'gym')) cost += 4;
      if(legs) cost += (near(1, ball) ? 100 : 0) + (near(0, ball) ? 60 : 0) + (near(-1, ball) ? 20 : 0) + (near(2, ball) ? 8 : 0) + (near(0, t => t.type === 'run') ? 15 : 0);
      else if(near(0, ball)) cost += 10;
    } else if(on.some(t => t.type === what.type)) cost += 100;
    if(run) cost += (near(0, ball) ? 50 : 0) + (near(1, t => t.type === 'run') || near(-1, t => t.type === 'run') ? 10 : 0) + (near(0, isLegs) ? 30 : 0) + (near(-1, isLegs) ? 8 : 0) + (near(1, ball) ? 3 : 0);
    if(!best || cost < best.cost) best = { day, part:free[0], cost };
  });
  return best && { day:best.day, part:best.part };
}
// Why it's there, in a few words
function reason(what, at, taken, c){
  const legs = what.type === 'gym' && c.legs.includes(what.session_key), gap = taken.filter(t => t.type === 'football').map(t => dayGap(at.day, t.day));
  const next = Math.min(...gap.filter(g => g > 0));
  if(legs && next >= 2 && next <= 4) return `Heavy legs, ${next} days before football.`;
  if(what.type !== 'gym'){
    const goal = c.sports.find(s => s.key === what.type)?.goal;
    return `For your goal${goal && goal.length <= 60 ? `: ${goal}` : ''}.${what.type === 'run' && next === 1 ? ' Keep it easy: football is the next day.' : ''}`;
  }
  if(!legs && gap.includes(-1)) return 'Upper body, the day after football.';
  if(usual(c.acts, what).days[wday(at.day)] >= 0.4) return `You often do this on a ${['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][wday(at.day)]}.`;
  return 'Fitted around the rest of your week.';
}

// What to add for this week and next, and where to move what I missed. c = { today, now: the part of the day it is (0-3,
// 4 = too late today), rows, acts, split: session keys, sessions: every session key, legs: leg-day keys, sports, noDays: the split's sessions aren't put on days,
// open: the session in progress }
function suggest(c){
  const add = [], move = [], done = doneRows(c.rows, c.acts), have = new Set(c.rows.map(r => r.slot).filter(Boolean)), weeks = [weekOf(c.today), addDays(weekOf(c.today), 7)];
  const taken = [...openRows(c), ...c.acts.filter(a => a.day >= addDays(c.today, -2)).map(a => ({ ...a, part: a.started_at ? partOf(new Date(a.started_at).getHours()) : null }))];
  const daysOf = mon => WDAYS.map((_, i) => addDays(mon, i)).filter(d => d > c.today || (d === c.today && c.now < 4));
  const put = (what, at, slot, why) => { const row = { ...what, ...at, slot, details: why || reason(what, at, taken, c), status:'planned', source:'agent' }; add.push(row); taken.push(row); };
  const count = (type, mon) => c.acts.filter(a => a.type === type && weekOf(a.day) === mon).length;
  const own = openRows(c).filter(r => !r.slot), mine = (what, mon) => own.filter(r => sameKind(r, what) && weekOf(r.day) === mon).length;      // added by hand: a week that has one needs one fewer
  const sports = c.sports.filter(s => s.key !== 'gym');
  // the days that don't move come first: football on Mondays
  for(const mon of weeks) for(const s of sports) for(const d of setDays(s)){
    const day = addDays(mon, WDAYS.indexOf(d)), slot = `${mon}|${s.key}|${d}`, u = usual(c.acts, { type:s.key });
    if(have.has(slot) || !daysOf(mon).includes(day) || !inSeason(s, day) || count(s.key, mon) >= setDays(s).length || own.some(r => r.type === s.key && r.day === day)) continue;
    const part = u.known ? u.part : 'evening';
    if(day === c.today && PARTS.indexOf(part) < c.now) continue;
    put({ type:s.key, session_key:null, title:s.name }, { day, part }, slot, 'On the days you picked in your profile.');
  }
  // missed, but its week isn't over: the next good day
  for(const r of c.rows.filter(r => r.status === 'planned' && r.day < c.today && r.slot && !done.has(r.id) && belongs(r, c) && !WDAYS.includes(r.slot.split('|')[2]))){
    const at = r.slot.slice(0,10) === weeks[0] && !(r.type === 'gym' && r.session_key === c.open) && place(r, daysOf(weeks[0]), taken, c);
    if(at){ move.push({ id:r.id, ...at, details:reason(r, at, taken, c) }); taken.push({ ...r, ...at }); }
  }
  for(const mon of weeks){
    const days = daysOf(mon); if(!days.length) continue;
    // the split, unless I do its sessions on whichever day suits me: every session once a week, leg days first because they have the fewest good days
    const left = c.noDays ? [] : c.split.filter(k => !have.has(`${mon}|gym|${k}`) && !(mon === weeks[0] && k === c.open) && !mine({ type:'gym', session_key:k }, mon) && !c.acts.some(a => a.type === 'gym' && a.session_key === k && weekOf(a.day) === mon));
    for(const k of left.sort((a, b) => c.legs.includes(b) - c.legs.includes(a))){
      const what = { type:'gym', session_key:k, title:c.names?.[k] || k }, at = place(what, days, taken, c);
      if(at) put(what, at, `${mon}|gym|${k}`);
    }
    // then what my goals need and has no set days; fewer of them when the week is nearly over
    for(const s of sports.filter(s => forGoal(s) && inSeason(s, days[0])).sort((a, b) => forGoal(b) - forGoal(a))){
      const did = count(s.key, mon) + mine({ type:s.key }, mon), need = Math.min(forGoal(s), did + Math.round(forGoal(s) * days.length / 7));
      for(let n = did + 1; n <= need; n++){
        const what = { type:s.key, session_key:null, title:s.name }, slot = `${mon}|${s.key}|${n}`, at = !have.has(slot) && place(what, days, taken, c);
        if(at) put(what, at, slot);
      }
    }
  }
  return { add, move };
}
// What to know before putting something on a day; empty when it's fine
function clash(row, at, open, legs){
  const rest = open.filter(r => r.id !== row.id);
  if(row.type === 'gym' && legs.includes(row.session_key) && rest.some(r => r.type === 'football' && dayGap(at.day, r.day) === 1)) return 'This is the day before football, so your legs may still be heavy.';
  if(row.type === 'football' && rest.some(r => r.type === 'gym' && legs.includes(r.session_key) && dayGap(r.day, at.day) === 1)) return 'This is the day after a leg session, so your legs may still be heavy.';
  return rest.some(r => r.day === at.day && r.part === at.part) ? 'You already have something planned then.' : '';
}
// Leg days, the same rule as the coach's (bot/nudge.py, leg_work): two or more weighted main lifts for the legs
function legDays(days, groupsOf){
  const heavy = ['legs','glutes','hamstrings'], light = ['calves','core','mobility','hips'];
  return Object.keys(days).filter(k => k === 'lower' || days[k].filter(s => { const g = groupsOf(s) || []; return s.stage === 'main' && !['bodyweight','no equipment'].includes(s.startW)
    && g.some(x => heavy.includes(x)) && !g.some(x => light.includes(x)) && !String(s.exercise).includes('balance'); }).length >= 2);
}
export { PARTS, addDays, partOf, sameKind, usual, doneRows, openRows };
