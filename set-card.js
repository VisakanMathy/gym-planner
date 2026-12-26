// The sets on a workout card, one at a time under the how-to: only the set I'm on is open, with its weight already in. "Set done" folds it
// into a line, starts the rest and opens the next. A set in the draft is { w, r, rir, ok }: ok once I've said it's done, rir 0-5 or 'felt' (barely felt
// it, saved as sets.felt). Used by renderSlide (app.js); the weights to try come from start-weights.js.
/* global esc, cur, idx, list, activeEx, exKey, exBase, setsFor, setPlan, parseHold, num, fmtW, boxW, fromBox, unitOf, loadOf, LOADS, LB, EXERCISES, lastSets, suggestion, findWeight, lbText, updateTimerUI, saveState, renderSlide, go,
   timer, timerKey, timerInfo, resetTimer, toggleTimer, adjustTimer, setVal, setN, addSet, removeSet, toggleDone */
let editSet = null, setErr = '';                        // the done set I've opened again ({ id, i }), and what's missing from the one I tried to finish
const FELT = 'felt', filled = v => String(v ?? '').trim() !== '';
const openSet = ex => { const s = setsFor(ex); return editSet?.id === ex.id && s[editSet.i]?.ok ? editSet.i : s.findIndex(x => !x.ok); };
// Nothing to load (a plank): no weight box, unless I've used weight on it before
const weighed = ex => { const e = EXERCISES[exKey(ex)]; return !e?.measure || !!e.load || !!lastSets[exKey(ex)]?.sets.some(s => s.weight_kg != null); };

// The weight for a set, in kg as it's stored, and why: found from my sets so far, else the same as the set before, the coach's, or last time's
function planSet(ex, u, i){
  const f = findWeight(ex, u); if(f && !f.over) return { kg:u === 'lb' ? Math.round(f.fill / LB * 1000) / 1000 : f.fill, why:f.text, find:true };
  const before = setsFor(ex).slice(0, i).filter(s => s.ok && filled(s.w)).pop(); if(before) return { kg:num(before.w), why:'Same weight again.' };
  const coach = num(String(ex.startW || '').split('→')[0]), sug = suggestion(ex, u);
  if(coach != null) return { kg:coach, why:sug?.text || '' };
  if(sug?.next != null) return { kg:sug.next, why:`You did ${setPlan(ex.detail).hi} reps every set last time, so go up.` };
  return { kg:sug?.w ?? null, why:sug?.text || '' };
}
function sayW(ex, kg, u){
  const l = loadOf(ex); if(kg == null || !weighed(ex) || l === LOADS.band) return '';
  if(!kg) return l === LOADS.bag ? 'an empty bag' : 'no weight';
  return (l === LOADS.body ? '+' : '') + fmtW(kg, u) + (l === LOADS.hands ? ' each hand' : l === LOADS.bag ? ' in the bag' : '');
}
const tankText = v => v === FELT ? 'barely felt it' : filled(v) ? `${Number(v) >= 5 ? '5+' : v} in tank` : '';

// ---------------------------------------------------------------- the sets
// The set I'm on is always in the same place, with the done ones below it
function setCard(ex, u, T){
  const sets = setsFor(ex), at = openSet(ex), hold = parseHold(ex.detail || '') !== null, sp = setPlan(ex.detail || ''), hasW = weighed(ex), load = loadOf(ex), any = sets.some(s => s.ok), done = cur.checked[ex.id] === true;
  const line = s => [sayW(ex, num(s.w), u), hold ? `${s.r} sec` : s.r].filter(Boolean).join(' × ') + (tankText(s.rir) ? `, ${tankText(s.rir)}` : '');
  const open = i => {
    const s = sets[i], p = planSet(ex, u, i), w = filled(s.w) ? s.w : p.kg ?? '', say = s.ok ? '' : sayW(ex, p.kg, u);
    const unit = !hasW ? '' : load === LOADS.band ? 'Weight' : T(load?.unit || 'kg').replace(/^kg\b/, u);
    return `<div class="sc-now"><div class="sc-rest" id="sc-rest" hidden><span>Rest</span><button aria-label="15 seconds less" onclick="adjustTimer(-15)">&minus;15</button><b class="timer-display" id="timer-display"></b><button aria-label="15 seconds more" onclick="adjustTimer(15)">+15</button><button class="sc-skip" onclick="skipRest()">Skip</button></div>
      <h3>Set ${i + 1} of ${sets.length}${say ? `: ${esc(say)}` : ''}</h3>${!s.ok && p.why ? `<p>${esc(T(p.why))}</p>` : ''}
      <div class="sc-f">${hasW ? `<label>${esc(unit)}<input id="sc-w" inputmode="decimal" value="${esc(boxW(String(w), u))}" oninput="setVal(${i},'w',this.value)"></label>` : ''}<label>${hold ? 'Seconds' : 'Reps'}<input id="sc-r" inputmode="numeric" placeholder="${hold ? parseHold(ex.detail) : sp.lo ? sp.lo === sp.hi ? sp.lo : `${sp.lo}-${sp.hi}` : ''}" value="${esc(s.r)}" oninput="typeReps(${i},this.value)"></label></div>
      ${hold ? '' : `<span class="sc-q" id="sc-q">How many more could you have done?</span><div class="sc-tank" role="group" aria-labelledby="sc-q">${[0, 1, 2, 3, 4, 5].map(n => `<button aria-pressed="${filled(s.rir) && String(s.rir) === String(n)}" onclick="setTank(${i},${n},this)">${n === 5 ? '5+' : n}</button>`).join('')}<button class="all" aria-pressed="${s.rir === FELT}" onclick="setTank(${i},FELT,this)">Barely felt it</button></div>`}
      <p class="sc-err" id="sc-err" role="alert">${esc(setErr)}</p><button class="pf-btn go" id="sc-go" onclick="setDone(${i})">${s.ok ? 'Save' : 'Set done'}</button></div>`;
  };
  const f = at < 0 ? findWeight(ex, u) : null, last = idx === list().length - 1;
  const prog = f ? `<div class="wt-plan"><span class="prog-label">Progression</span><b>Next time: ${esc(f.say)}</b><p>${esc(T(f.text))}</p></div>`
    : ex.startW || ex.prog ? `<div class="wt-plan"><span class="prog-label">Progression</span>${ex.startW ? `<b>${esc(T(ex.startW))}${load === LOADS.hands && !/each hand/.test(ex.startW) ? ' each hand' : ''}</b>` : ''}${ex.prog ? `<p>${esc(T(ex.prog))}</p>` : ''}</div>` : '';
  return `<div class="log-block sc">${prog}${at < 0 ? '' : open(at)}${sets.map((s, i) => s.ok && i !== at ? `<button class="sc-line" aria-label="Change set ${i + 1}" onclick="reopenSet(${i})"><b>Set ${i + 1}</b><span>${esc(line(s))}</span></button>` : '').join('')}
    ${at < 0 && !last ? '<button class="pf-btn go sc-next" onclick="go(1)">Next exercise</button>' : ''}
    <div class="set-tools"><button onclick="addSet()">+ set</button>${sets.length > 1 && !sets.at(-1).ok ? '<button onclick="removeSet()">− set</button>' : ''}${any ? '' : `<button aria-pressed="${done}" onclick="toggleDone()">${done ? 'Done without numbers &middot; undo' : 'Done, no numbers'}</button>`}</div>
    <div class="log-row"><input type="text" placeholder="How it felt" aria-label="How it felt" value="${esc(cur.notes[ex.id] || '')}" oninput="setN(this.value)"></div></div>`;
}
// Only the sets are drawn again, so the picture stays on the position I chose and a video keeps playing
function redrawSets(){ const ex = activeEx(), u = loadOf(ex) === LOADS.band ? 'kg' : unitOf(ex); document.querySelector('.sc').outerHTML = setCard(ex, u, u === 'lb' ? lbText : t => t); updateTimerUI(); }
// Reps typed without tapping Set done are still saved when I finish, so the weight that was already in the box goes with them
function typeReps(i, v){ const ex = activeEx(), s = setsFor(ex)[i]; if(!filled(s.w)){ const b = document.getElementById('sc-w'); if(b && filled(b.value)) s.w = fromBox(b.value, unitOf(ex)); } setVal(i, 'r', v); }
function setTank(i, v, b){ const s = setsFor(activeEx())[i]; s.rir = String(s.rir) === String(v) ? '' : v; saveState(); for(const x of b.parentNode.children) x.setAttribute('aria-pressed', x === b && filled(s.rir)); }
function reopenSet(i){ editSet = { id:activeEx().id, i }; setErr = ''; redrawSets(); }
function setDone(i){
  const ex = activeEx(), u = unitOf(ex), s = setsFor(ex)[i], hold = parseHold(ex.detail || '') !== null, box = document.getElementById('sc-w'), find = !s.ok && planSet(ex, u, i).find, was = s.ok;
  if(box && !filled(s.w) && filled(box.value)) s.w = fromBox(box.value, u);
  const [miss, at] = !(num(s.r) > 0) ? [hold ? 'Put in how many seconds you held it.' : 'Put in how many reps you did.', '#sc-r'] : find && !filled(s.w) && loadOf(ex) !== LOADS.bag ? ['Put in the weight you used.', '#sc-w'] : find && !hold && !filled(s.rir) ? ['Tap how many more you could have done, so the next weight suits you.', '.sc-tank button'] : [];
  if(miss){ document.getElementById('sc-err').textContent = miss; document.querySelector(at)?.focus(); return; }
  s.ok = true; editSet = null; setErr = '';
  const left = setsFor(ex).some(x => !x.ok); if(!left) cur.checked[ex.id] = true;
  saveState(); if(!was && left && !hold){ const t = timerInfo(ex); resetTimer(t.mode === 'rest' ? t.seconds : 60, 'rest', 'Rest between sets'); toggleTimer(); }
  redrawSets(); document.querySelector('.sc-now')?.scrollIntoView({ block:'nearest' });
}
function skipRest(){ const t = timerInfo(activeEx()); resetTimer(t.seconds, t.mode, t.label); }
// the rest strip is there only while this card's rest is running, or has just ended (updateTimerUI, app.js)
function showRest(done){
  const b = document.getElementById('sc-rest'); if(!b) return;
  b.hidden = !(timer.key === timerKey(activeEx()) && timer.mode === 'rest' && (timer.running || done || timer.remaining < timer.total));
  b.querySelector('span').textContent = done ? 'Rest over' : 'Rest'; if(done) document.getElementById('timer-display').textContent = 'Go';
}
