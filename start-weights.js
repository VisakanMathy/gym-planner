// Finding a starting weight, for the set card (set-card.js): what to try on the first set of something I've no weight for,
// then up, down or stay from the reps I did and what was left in the tank. Once I've done it at one weight, or the coach has set one, the
// usual progression takes over. The first weights and ratios are judgement, light on purpose, not published figures.
/* global LOADS, EXERCISES, lastSets, cur, preview, list, exKey, loadOf, parseHold, setPlan, num, toUnit, LB, setsFor, sayW, FELT, todayISO */
// exercise: [compared with, times its weight, first weight in kg]. Weights are what the app stores: one dumbbell of a pair, plates added…
const FIRST = {
  'goblet-squat':[null,1,8], 'barbell-back-squat':['goblet-squat',1.6,20], 'box-squat':['goblet-squat',1,8], 'double-dumbbell-front-squat':['goblet-squat',.6,4],
  'leg-press':['goblet-squat',2.5,20], 'split-squat':['goblet-squat',.35,0], 'bulgarian-split-squat':['goblet-squat',.3,0], 'dumbbell-lunges-both-hands':['goblet-squat',.35,0],
  'walking-lunges':['goblet-squat',.3,0], 'suitcase-reverse-lunge':['goblet-squat',.5,0],
  'romanian-deadlift':[null,1,6], 'stiff-leg-dumbbell-deadlift':['romanian-deadlift',.9,6], 'good-morning':['romanian-deadlift',.5,4], 'dumbbell-hip-thrust':['romanian-deadlift',1.4,8],
  'weighted-glute-bridge':['romanian-deadlift',1.4,8], 'lying-leg-curl-slow-lowering':[null,1,10],
  'dumbbell-chest-press':[null,1,6], 'incline-dumbbell-press':['dumbbell-chest-press',.8,4], 'seated-dumbbell-shoulder-press':[null,1,4], 'seated-cable-shoulder-press':[null,1,5], 'side-lateral-raise':[null,1,2],
  'seated-cable-row':[null,1,15], 'one-arm-dumbbell-row':[null,1,6], 'two-dumbbell-row':['one-arm-dumbbell-row',.8,4], 'lat-pulldown':[null,1,15], 'close-grip-pulldown':['lat-pulldown',1,15],
  'dumbbell-bicep-curl':[null,1,4], 'machine-bicep-curl':[null,1,5], 'triceps-pushdown':[null,1,5], 'seated-triceps-press':[null,1,4], 'farmer-s-hold':[null,1,8],
  'standing-calf-raise-both':[null,1,0], 'single-leg-calf-raise':[null,1,0], 'seated-calf-raise':[null,1,10],
  'pallof-press':[null,1,5], 'cable-wood-chop':[null,1,5], 'cable-external-rotation':[null,1,2.5], 'cable-hip-adduction':[null,1,5],
  'backpack-row':[null,1,4], 'one-arm-backpack-row':['backpack-row',.8,3], 'backpack-overhead-press':[null,1,3], 'backpack-curl':[null,1,3],
};
const isBag = ex => loadOf(ex) === LOADS.bag, rootOf = id => FIRST[id]?.[0] || id;
// the smallest useful change, and the lightest it goes, in the unit on the card
function stepOf(ex, w, u){
  const l = loadOf(ex), lb = u === 'lb';
  if(l === LOADS.bag) return lb ? 2 : 1;
  if(l === LOADS.bar) return lb ? 10 : 5;
  if(l === LOADS.stack || l === LOADS.plates) return w >= (lb ? 45 : 20) ? (lb ? 10 : 5) : (lb ? 5 : 2.5);
  return lb ? 5 : 2;
}
const lightest = (ex, u) => { const l = loadOf(ex); return l === LOADS.bar ? (u === 'lb' ? 45 : 20) : l === LOADS.stack ? (u === 'lb' ? 5 : 2.5) : 0; };
const repRange = ex => { const p = setPlan(ex.detail || ''); return p.lo ? p : { lo:8, hi:12 }; };

// After a set: too light, too heavy or about right. What I could have done at most (reps + left in the tank) has to cover the range with 2 to spare
function afterSet(ex, s, u){
  const w = toUnit(num(s.w) || 0, u);
  if(parseHold(ex.detail || '') !== null) return { w, way:'stay', text:'Stay here if you could have held on a little longer. If not, go a bit lighter.' };
  if(s.rir === FELT){ const step = stepOf(ex, w, u); return { w:Math.max(w + step, Math.floor(w * 1.3 / step) * step), way:'up', text:'You barely felt that, so go heavier.' }; }
  const { lo, hi } = repRange(ex), r = num(s.r), left = num(s.rir) || 0, most = r + left, step = stepOf(ex, w, u), low = lightest(ex, u);
  if(most < lo + 2){
    if(w <= low) return { w, way:'floor', text:w ? 'That\'s as light as this one goes, so do fewer reps for now, or swap it for an easier one.' : 'It\'s hard enough without weight. Do fewer reps for now, or swap it for an easier one.' };
    const cut = stepOf(ex, w - .01, u); return { w:Math.max(low, Math.min(w - cut, Math.round(w * .85 / cut) * cut)), way:'down', text:'That was close to your limit, so come down a bit.' };
  }
  if(left > 3 && r >= lo){
    const fits = w * (1 + most / 30) / (1 + (hi + 2) / 30);                         // never more than a third heavier in one go
    return { w:Math.max(w + step, Math.floor(Math.min(w * 1.3, fits) / step) * step), way:'up', text:'That was easy, so go up a bit.' };
  }
  return { w, way:'stay', text:left > 3 ? `The weight is fine. Do more reps, up to ${hi}.` : left < 2 ? 'The weight is fine. Stop when you could still do 2 or 3 more.' : 'About right, so stay here.' };
}
// From a lift I've done lately (or earlier in this session) that works the same muscles in the same way, set a bit low
function fromSimilar(ex, u){
  const id = exKey(ex), mine = FIRST[id], hit = [], days = d => (new Date(todayISO()) - new Date(d)) / 864e5;
  if(!mine || !mine[1]) return null;
  for(const [k, l] of Object.entries(lastSets)) if(days(l.day) < 180) for(const s of l.sets) if(num(s.weight_kg) > 0 && s.reps) hit.push([k, l.day, s.weight_kg, s.reps + (s.reps_in_tank || 0)]);
  if(cur) for(const b of list()) for(const s of cur.sets[b.id] || []) if(!cur.swaps[b.id] && b.log && num(s.w) > 0 && num(s.r) > 0) hit.push([exKey(b), todayISO(), num(s.w), num(s.r) + (num(s.rir) || 0)]);
  const near = hit.filter(h => h[0] !== id && FIRST[h[0]] && rootOf(h[0]) === rootOf(id) && EXERCISES[h[0]]?.measure === 'reps').sort((a, b) => b[1].localeCompare(a[1]));
  if(!near.length) return null;
  const best = Math.max(...near.filter(h => h[0] === near[0][0] && h[1] === near[0][1]).map(h => h[2] * (1 + Math.min(h[3], 15) / 30)));
  const kg = best / FIRST[near[0][0]][1] * mine[1] / (1 + (repRange(ex).hi + 3) / 30) * .9, w = toUnit(kg, u), step = stepOf(ex, w, u);
  return { w:Math.max(lightest(ex, u), Math.floor(w / step + .001) * step), name:EXERCISES[near[0][0]].name };
}
// What to try next and why, or null when the usual progression has it covered. over: every set is done, so it's for next time. fill is in the card's unit
function findWeight(ex, u){
  const id = exKey(ex), first = FIRST[id], load = loadOf(ex); if(preview || !ex.log || !first || !load || num(String(ex.startW || '').split('→')[0]) != null) return null;
  const say = w => sayW(ex, u === 'lb' ? w / LB : w, u), before = lastSets[id]?.sets || [], old = before.filter(s => s.weight_kg != null), sets = setsFor(ex);
  if(old.length ? old.every(s => Number(s.weight_kg) === Number(old[0].weight_kg)) : before.length && (isBag(ex) || !first[2])) return null;      // found: or done with no weight at all
  const at = sets.findIndex(s => !s.ok), over = at < 0;
  if(at === 0){
    const last = old.length ? { w:toUnit(Number(old.at(-1).weight_kg), u) } : null, like = last || fromSimilar(ex, u), step = stepOf(ex, toUnit(first[2], u), u);
    const w = like ? like.w : first[2] ? Math.max(lightest(ex, u), step, Math.round(toUnit(first[2], u) / step) * step) : 0;
    return { fill:w, say:say(w), text:(last ? 'What you finished on last time.' : like ? `Worked out from your ${like.name.toLowerCase()}, and set a bit low.` : 'A safe guess, light on purpose. It changes to suit you after each set.')
      + (isBag(ex) ? ` A litre of water weighs 1kg. No bag? ${ex.alts?.length ? 'Swap it for one that needs nothing.' : 'Skip this one.'}` : '') };
  }
  const n = afterSet(ex, sets[over ? sets.length - 1 : at - 1], u);
  return { fill:n.w, say:say(n.w), over, text:over && n.way === 'stay' ? 'Start here next time.' : n.text };
}
