// Pure rules for My splits, no page and no database: what a split needs to be ready, and how my edits to the active
// split are combined with what the coach has changed in the live plan since. Used by plan-drafts.js.

// Same content? Key order, empty fields and the coach's "what it replaced" note (progression.was) don't count.
function tidy(v){
  if(Array.isArray(v)) return v.length ? v.map(tidy) : undefined;
  if(v && typeof v === 'object'){
    const out = {};
    for(const k of Object.keys(v).sort()){ const x = k === 'was' ? undefined : tidy(v[k]); if(x !== undefined) out[k] = x; }
    return Object.keys(out).length ? out : undefined;
  }
  return v === null || v === '' ? undefined : v;
}
const same = (a, b) => JSON.stringify(tidy(a)) === JSON.stringify(tidy(b));

// The training part of a split or session, without its state (ready, edited_at…).
const BODY = ['name', 'goal', 'days', 'day_order', 'day_labels', 'stage_labels'];
const bodyOf = p => Object.fromEntries(BODY.map(k => [k, p[k]]));
const sameBody = (a, b) => same({ ...bodyOf(a), stage_labels:null }, { ...bodyOf(b), stage_labels:null });

// What's still missing before it can be used, in words. dayName and exName say what to call things.
function missing(plan, dayName, exName){
  const days = (plan.day_order || Object.keys(plan.days)).filter(k => plan.days[k]), out = [];
  if(!String(plan.name||'').trim()) out.push(plan.kind === 'session' ? 'The session has no name' : 'The split has no name');
  if(!days.length) out.push('There are no sessions yet');
  for(const k of days){
    if(!plan.days[k].length) out.push(`${dayName(k)} has no exercises`);
    for(const s of plan.days[k]) if(s.stage === 'main' && !String(s.detail||'').trim()) out.push(`${dayName(k)}: ${exName(s)} has no sets or reps`);
  }
  return out;
}

// Three versions of one exercise: base (the live plan when my copy last matched it), mine and live. Whoever changed a
// field wins; if we both did, differently, it's a conflict: picks[key] says 'live' or (the default) mine.
// The weight and the coach's reason for it go together. Alternates are always the coach's: I can't edit them.
const noAlts = s => ({ ...s, alts:null });
function mergeSlot(base, mine, live, picks, conflicts){
  const it = structuredClone;
  if(same(noAlts(mine), noAlts(base))) return it(live);
  const alts = s => { const o = it(s); if(live.alts) o.alts = it(live.alts); else delete o.alts; return o; };
  if(same(noAlts(live), noAlts(base))) return alts(mine);
  const choose = (field, a, b) => { const key = `${mine.id}|${field}`; conflicts.push({ key, slot:mine, field, mine:a, live:b }); return picks?.[key] === 'live'; };
  if(live.exercise !== base.exercise) return choose('exercise', mine.exercise, live.exercise) ? it(live) : it(mine);     // the coach swapped it
  const out = alts(mine), take = (from, f) => { if(from[f] === undefined) delete out[f]; else out[f] = it(from[f]); };
  for(const f of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(live)])){
    if(f === 'id' || f === 'alts' || f === 'progression') continue;
    const both = f === 'startW' ? ['startW', 'progression'] : [f], part = s => both.map(k => s[k] ?? null);
    if(same(part(live), part(base)) || same(live[f], mine[f])) continue;
    if(same(part(mine), part(base)) || choose(f, mine[f], live[f])) both.forEach(k => take(live, k));
  }
  return out;
}
function mergeBody(base, mine, live, picks){
  const it = structuredClone, conflicts = [];
  if(sameBody(base, mine)) return { body:it(bodyOf(live)), conflicts };
  const pick = (b, m, l) => same(m, b) ? l : m, order = p => (p.day_order || Object.keys(p.days)).filter(k => p.days[k]);
  const days = {}, labels = {};
  for(const k of new Set([...order(mine), ...order(live)])){
    const b = base.days[k], m = mine.days[k], l = live.days[k];
    if(!m){ if(!b) days[k] = it(l); }                                      // new in the live plan; or one I took out
    else if(!l){ if(!b || !same(m, b)) days[k] = it(m); }                  // new in mine; or gone from the live plan
    else {
      const by = ss => new Map((ss||[]).map(s => [s.id, s])), B = by(b), M = by(m), L = by(l);
      const out = m.filter(s => L.has(s.id) || !B.has(s.id) || !same(noAlts(s), noAlts(B.get(s.id))))
        .map(s => L.has(s.id) ? mergeSlot(B.get(s.id) || L.get(s.id), s, L.get(s.id), picks, conflicts) : it(s));
      l.forEach((s, i) => {                                                // added to the live plan since: after the one it follows there
        if(M.has(s.id) || B.has(s.id)) return;
        const at = i ? out.findIndex(x => x.id === l[i-1].id) : -1; out.splice(i && at < 0 ? out.length : at + 1, 0, it(s));
      });
      days[k] = out;
    }
    const lab = pick(base.day_labels?.[k], mine.day_labels?.[k], live.day_labels?.[k]); if(days[k] && lab) labels[k] = lab;
  }
  const first = same(order(mine), order(base)) ? order(live) : order(mine);
  return { conflicts, body:{ name:pick(base.name, mine.name, live.name), goal:pick(base.goal, mine.goal, live.goal), days,
    day_order:[...new Set([...first, ...order(mine), ...order(live)])].filter(k => days[k]), day_labels:labels, stage_labels:it(live.stage_labels || mine.stage_labels) } };
}
// which exercises need alternates after an update: the same ones with new numbers, or new ones
function altsNeeded(before, after){
  const was = new Map(Object.values(before.days).flat().map(s => [s.id, s])), keep = [], fresh = [];
  for(const s of Object.values(after.days).flat()){
    const w = was.get(s.id);
    if(!w || w.exercise !== s.exercise) fresh.push(s.id);
    else if((w.startW||'') !== (s.startW||'') || (w.detail||'') !== (s.detail||'')) (s.alts?.length ? keep : fresh).push(s.id);
  }
  return { keep, fresh };
}
