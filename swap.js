// "Swap this exercise" on a workout card: say what's not working, do something that fits instead today, or leave it out if it hurts.
// Only today's session changes. draft.swaps[slot] = { to, name, why } or { out:true, why }, plus did: the sets I'd already done of what I swapped
// away from. The coach reads it when it reviews the session (bot.py) and asks about changing it for good; the answer is on the Train page.
/* global db, EXERCISES, list, draft, activeEx, exKey, exBase, exThumb, esc, setPlan, setsFor, parseHold, num, saveState, renderSlide, showPicker, pickTo:writable, videoView:writable */
const SWAP_WHY = [['hard', 'Too hard'], ['easy', 'Too easy'], ['hurts', 'It hurts'], ['dislike', "Don't like it"], ['kit', 'No equipment']];
// How hard an exercise is to do, whatever the weight: 1 steady or supported, 3 needs balance or a lot of strength, 2 for the rest. Judgement, not published figures
const LEVEL = Object.fromEntries([
  [1, 'bodyweight-squat box-squat-bodyweight box-squat banded-squat leg-press glute-bridge banded-glute-bridge incline-push-up seated-cable-row lat-pulldown close-grip-pulldown machine-bicep-curl seated-cable-shoulder-press triceps-pushdown backpack-row backpack-curl face-down-y-t-raise seated-calf-raise standing-calf-raise-both dead-bug bird-dog mcgill-curl-up'],
  [3, 'barbell-back-squat double-dumbbell-front-squat bulgarian-split-squat walking-lunges suitcase-reverse-lunge nordic-curl single-leg-deadlift banded-single-leg-deadlift pike-push-ups copenhagen-side-plank side-plank-hip-dips'],
].flatMap(([n, ids]) => ids.split(' ').map(id => [id, n])));
// Exercises that do the same job, the ones to offer first at the front
const MOVES = [
  'box-squat leg-press split-squat split-squat-bodyweight box-squat-bodyweight barbell-back-squat bulgarian-split-squat goblet-squat bodyweight-squat squat-with-pause dumbbell-lunges-both-hands double-dumbbell-front-squat walking-lunges suitcase-reverse-lunge',
  'romanian-deadlift dumbbell-hip-thrust weighted-glute-bridge single-leg-glute-bridge glute-bridge stiff-leg-dumbbell-deadlift good-morning single-leg-deadlift',
  'lying-leg-curl-slow-lowering romanian-deadlift single-leg-glute-bridge nordic-curl',
  'dumbbell-chest-press push-ups incline-push-up incline-dumbbell-press',
  'seated-dumbbell-shoulder-press seated-cable-shoulder-press pike-push-ups backpack-overhead-press',
  'seated-cable-row one-arm-dumbbell-row two-dumbbell-row backpack-row one-arm-backpack-row face-down-y-t-raise',
  'lat-pulldown close-grip-pulldown one-arm-dumbbell-row',
  'dumbbell-bicep-curl machine-bicep-curl backpack-curl', 'triceps-pushdown seated-triceps-press',
  'standing-calf-raise-both seated-calf-raise single-leg-calf-raise', 'pallof-press cable-wood-chop dead-bug', 'plank dead-bug mcgill-curl-up sit-up', 'side-plank side-plank-hip-dips copenhagen-side-plank',
].map(x => x.split(' '));
const levelOf = id => LEVEL[id] || 2, loadId = id => EXERCISES[id]?.load || null;
const NEEDS_KIT = new Set(['nordic-curl', 'dead-hang', 'rowing-machine', 'stationary-bike', 'brisk-treadmill-walk']);      // no weight, but not something to do with nothing
const FITS = {
  hard:(id, was) => levelOf(id) < levelOf(was), easy:(id, was) => levelOf(id) > levelOf(was), dislike:() => true,
  kit:id => !!EXERCISES[id] && [null, 'body'].includes(loadId(id)) && !NEEDS_KIT.has(id),
};
const SWAP_SAY = {
  hard:id => ['stack', 'plates'].includes(loadId(id)) ? 'Easier: a machine keeps you steady' : loadId(id) === 'body' ? 'Easier: just your body weight' : 'Easier to control',
  easy:() => 'Harder to do', dislike:() => 'Works the same muscles', kit:() => 'Needs nothing',
};
// Up to two that fit the reason: what the coach already picked for this exercise first, then others that do the same job. With an injury on my
// profile (or when that couldn't be checked) only the coach's, because it chose those with the injury in mind
function swapOptions(base, now, why, coachOnly){
  const was = exKey(now), today = new Set(list().map(exKey)), ok = id => id !== was && FITS[why](id, was), alts = (base.alts || []).map(exKey);
  const same = MOVES.find(m => m.includes(was)) || [], atHome = [null, 'body', 'bag'].includes(loadId(was));
  const others = coachOnly || base.stage !== 'main' ? [] : same.filter(id => EXERCISES[id] && !today.has(id) && !alts.includes(id) && (!atHome || ['body', 'bag'].includes(loadId(id))));
  return [...alts, ...others].filter(ok).slice(0, 2);
}
// The exercise to do instead, with the sets it had. A backpack or dumbbell weight never carries over: the set card finds its own
function swappedTo(base, sw){
  const alt = (base.alts || []).find(a => exKey(a) === sw.to); if(alt) return alt;
  const e = EXERCISES[sw.to], p = setPlan(base.detail || ''), n = p.n || 3, reps = p.lo ? p.lo + (p.hi > p.lo ? '-' + p.hi : '') : '8-12', timed = parseHold(base.detail || '') !== null;
  const detail = e?.measure === 'sec' ? `${n} x 30s` : `${n} x ${timed ? '8-12' : reps}`;
  return { ...(e ? exBase(sw.to) : { name:sw.name }), exercise:sw.to, log:true, tips:[], detail:detail + (e?.per ? ` each ${e.per}` : '') };
}
const sayDone = s => num(s.r) != null;
function changeTo(val){
  const base = list()[idx], d = draft(), was = d.swaps[base.id] || {}, now = activeEx(), did = [...(was.did || [])], done = was.out ? [] : (d.sets[base.id] || []).filter(sayDone);
  if(done.length) did.push({ ex:exKey(now), name:now.name, hold:parseHold(now.detail || '') !== null, sets:done });
  const key = val.out ? null : val.to || exKey(base), back = did.filter(x => x.ex === key), rest = did.filter(x => x.ex !== key), next = { ...val, ...(rest.length && { did:rest }) };
  if(Object.keys(next).length) d.swaps[base.id] = next; else delete d.swaps[base.id];
  delete d.sets[base.id]; delete d.checked[base.id];
  if(back.length){ const sets = back.flatMap(x => x.sets), n = setPlan(activeEx().detail || '').n; while(sets.length < n) sets.push({ w:'', r:'' }); d.sets[base.id] = sets; }
  editSet = null; videoView = false; saveState(); renderSlide();
}
const resetSwap = () => changeTo({});

let swapping = null;                                     // the open sheet: { why, coachOnly, health }, the last two once they're known
async function openSwap(){
  const at = swapping = { why:null }; drawSwap(); const box = document.getElementById('move');
  box.classList.add('mid'); box.addEventListener('close', () => { box.classList.remove('mid'); if(swapping === at) swapping = null; }, { once:true }); box.showModal();      // Esc closes it too
  const late = new Promise(r => setTimeout(() => r([{ error:1 }, { error:1 }]), 3000));                   // no signal in the gym: carry on, on the safe side
  const [i, p] = await Promise.race([Promise.all([db.from('profile_injuries').select('id').eq('kind', 'injury').limit(1), db.from('profile').select('data').limit(1)]), late]).catch(() => [{ error:1 }, { error:1 }]);
  at.coachOnly = !!i.error || i.data.length > 0; at.health = !p.error && p.data[0]?.data?.health?.ok !== false; at.ready = true;
  if(swapping === at) drawSwap();
}
function closeSwap(){ swapping = null; document.getElementById('move').close(); }
function swapWhy(w){ swapping.why = w; drawSwap(); document.querySelector('#move [aria-pressed=true]')?.focus(); }
function drawSwap(){
  const w = swapping.why, opts = w && w !== 'hurts' && swapping.ready ? swapOptions(list()[idx], activeEx(), w, swapping.coachOnly) : [];
  const more = `<button class="extra-link" onclick="swapPick()">Pick another exercise</button>`;
  document.getElementById('move').innerHTML = `<div class="mv-head"><h2 id="move-title">What's not working?</h2><button class="mv-x" aria-label="Close" onclick="closeSwap()">&times;</button></div>
    <div class="pf-chips sw-why">${SWAP_WHY.map(([k, t]) => `<button aria-pressed="${k === w}" onclick="swapWhy('${k}')">${t}</button>`).join('')}</div>`
    + (!w ? '' : !swapping.ready ? '<div class="loading">Loading&hellip;</div>'
      : w === 'hurts' ? `<div class="sw-hurts"><b>Leave this one out today</b><p>Don't push through pain. If it's sharp, or still there in a few days, see a physio or doctor.</p><button class="pf-btn go" onclick="leaveOut()">Leave it out today</button></div>`
      : opts.length ? `<h3>Do this today instead</h3>${opts.map(id => `<button class="sw-op" onclick="swapFor('${esc(id)}')">${exThumb(id)}<span><b>${esc(EXERCISES[id]?.name || (list()[idx].alts || []).find(a => exKey(a) === id)?.name || id)}</b><small>${esc(SWAP_SAY[w](id))}</small></span></button>`).join('')}${more}`
      : `<p class="mv-why sw-none">${w === 'hard' ? 'Nothing easier is saved for this one. You could do fewer reps or go lighter.' : w === 'easy' ? 'Nothing harder is saved for this one. You could go heavier.' : 'Nothing saved for this one fits.'}</p>${more}`);
}
function swapFor(id, name){ const why = swapping.why; closeSwap(); changeTo({ to:id, name:name || EXERCISES[id]?.name || id, why }); }
// why it's left out is a health detail, so it's only kept while the coach may use those
function leaveOut(){ const keep = swapping.health; closeSwap(); changeTo({ out:true, ...(keep && { why:'hurts' }) }); }
function swapPick(){
  const why = swapping.why; closeSwap();
  showPicker({ tab:'home', title:'Do this today instead', hint:'Search, or type a new one.', back:'swapBack()', backLabel:'Back to the session',
    add:ex => { swapBack(); changeTo({ to:exKey(ex), name:ex.name, why }); } });
}
function swapBack(){ pickTo = null; renderSlide(); }
const SWAP_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
function swapButton(base){
  const sw = draft().swaps[base.id] || {}, alts = base.alts || [];
  if(sw.out || base.added || base.activity || !(alts.length || (!preview && base.log && base.stage === 'main'))) return '';
  const label = !sw.to ? 'Swap this exercise' : preview ? `Swapped &middot; ${alts.findIndex(a => exKey(a) === sw.to) + 1} of ${alts.length}` : 'Swapped for today';
  return `<button class="swap-btn ${sw.to ? 'swapped' : ''}" onclick="${preview ? 'nextAlt()' : 'openSwap()'}">${SWAP_ICON}<span>${label}</span></button>${sw.to ? '<button class="swap-reset" onclick="resetSwap()">Back to original</button>' : ''}`;
}
function nextAlt(){ const base = list()[idx], n = base.alts.findIndex(a => exKey(a) === draft().swaps[base.id]?.to) + 1, a = base.alts[n]; changeTo(a ? { to:exKey(a), name:a.name } : {}); }      // looking through them in Build
const leftOut = last => `<div class="sw-hurts"><b>Left out for today</b><p>The coach will look at it after your session.</p><button class="extra-link" onclick="resetSwap()">Undo</button></div>${last ? '' : '<button class="pf-btn go sw-next" onclick="go(1)">Next exercise</button>'}`;

// After the session: the coach's one question about changing it for good, answered under its review on the Train page
function swapOffer(id, a){
  const rv = a.data.review, op = rv.ops?.length === 1 && rv.ops[0].op === 'swap' && rv.ops[0].was ? rv.ops[0] : null; if(!op) return '';
  const name = x => EXERCISES[x]?.name || x, was = name(op.was), kept = a.data.swaps?.[op.slot]?.to === op.exercise;
  const after = { yes:'Changed from your next session.', no:`${was} stays in your split.`, failed:"That couldn't be changed. Ask about it in chat." }[rv.decided];
  return `<div class="sw-ask"><b>${esc(kept ? `Keep ${name(op.exercise)} instead of ${was}?` : `Do ${name(op.exercise)} instead of ${was}?`)}</b>${op.why ? `<p>${esc(op.why)}</p>` : ''}`
    + (after ? `<p role="status">${esc(after)}</p>` : reviewAsked.has(id) ? '<p role="status">Sent, the coach is on it&hellip;</p>'
      : `<div><button class="pf-btn go" onclick="answerSwap('${id}', true)">Yes, change it</button><button class="pf-btn" onclick="answerSwap('${id}', false)">No, keep it as it was</button></div>`) + '</div>';
}
async function answerSwap(id, ok){ await reviewDecide(id, ok); loadReview(id); }
