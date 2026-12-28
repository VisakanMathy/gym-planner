// The sets on a workout card, in one list under the how-to: the one I'm on is open, with its weight already in, the done ones are a line I can tap to
// change, the ones to come say what's planned. A set in the draft is { w, r, rir, ok, skip }: ok once I've said it's done (skip: from sessions started when a set could be skipped), rir 0-5 or
// 'felt' (barely felt it, saved as sets.felt), w in kg. The card around it is session-cards.js; the weights to try come from start-weights.js.
/* global esc, cur, idx, list, activeEx, exKey, setsFor, setPlan, parseHold, num, fmtW, boxW, fromBox, unitOf, loadOf, LOADS, LB, EXERCISES, BANDS, lastSets, suggestion, findWeight, lbText, saveState,
   setVal, setN, addSet, removeSet, setUnit, askAboutEx, holdLeft, startRest, onward, nextCard, endHere, refreshCard, dropTimer, lastDone, restSlot, resting, restOver, preview */
let editSet = null, setErr = '';                        // the done set I've opened again ({ id, i }), and what's missing from the one I tried to finish
const FELT = 'felt', filled = v => String(v ?? '').trim() !== '';
const openSet = ex => { const s = setsFor(ex); return editSet?.id === ex.id && s[editSet.i]?.ok ? editSet.i : cur.checked[ex.id] === true ? -1 : s.findIndex(x => !x.ok); };
// Nothing to load (a plank): no weight box, unless I've used weight on it before
const weighed = ex => { const e = EXERCISES[exKey(ex)]; return !e?.measure || !!e.load || !!lastSets[exKey(ex)]?.sets.some(s => s.weight_kg != null); };
const isBand = ex => loadOf(ex) === LOADS.band, isHold = ex => parseHold(ex.detail || '') !== null;
const bandKg = b => num(b[1]), bandName = kg => { const b = BANDS.find(b => bandKg(b) === num(kg)); return b ? b[1].split(',')[0] : ''; };      // a band is stored as its weight (BANDS, plan-drafts.js)
const cardUnit = ex => ex.log && weighed(ex) && !isBand(ex) ? unitOf(ex) : 'kg', inUnit = u => u === 'lb' ? lbText : t => t;

// The weight for a set, in kg as it's stored, and why: found from my sets so far, else the same as the set before, the coach's, or last time's
function planSet(ex, u, i){
  const before = setsFor(ex).slice(0, i).filter(s => s.ok && filled(s.w)).pop();
  const f = findWeight(ex, u); if(f && !f.over) return { kg:u === 'lb' ? Math.round(f.fill / LB * 1000) / 1000 : f.fill, why:f.text, find:true };
  if(before) return { kg:num(before.w), why:'' };
  const said = String(ex.startW || '').split('→')[0], band = isBand(ex) && BANDS.find(b => said.toLowerCase().includes(b[0])), coach = band ? bandKg(band) : num(said), sug = suggestion(ex, u);
  if(coach != null) return { kg:coach, why:'' };
  if(sug?.next != null) return { kg:sug.next, why:`You did ${setPlan(ex.detail).hi} reps every set last time, so go up.` };
  return { kg:sug?.w ?? null, why:'' };
}
function sayW(ex, kg, u){
  const l = loadOf(ex); if(kg == null || !weighed(ex)) return ''; if(l === LOADS.band) return bandName(kg) ? bandName(kg) + ' band' : '';
  if(!kg) return l === LOADS.bag ? 'an empty bag' : 'no weight';
  return (l === LOADS.body ? '+' : '') + fmtW(kg, u) + (l === LOADS.hands ? ' each hand' : l === LOADS.bag ? ' in the bag' : '');
}
const tankText = v => v === FELT ? 'too light' : filled(v) ? `${Number(v) >= 5 ? '5+' : v} in tank` : '';
// "6-8 reps", "10 reps each leg", "30 sec each side": the plan's line without the number of sets
function repsText(ex){ const t = String(ex.detail || '').replace(/^\s*\d+\s*x\s*/i, ''); return isHold(ex) || /reps?\b/i.test(t) ? t : t.replace(/^\d+(\s*-\s*\d+)?/, '$& reps'); }
const setLine = (ex, s, u) => s.skip ? 'Skipped' : [sayW(ex, num(s.w), u), isHold(ex) ? `${s.r} sec` : s.r].filter(filled).join(' × ') + (tankText(s.rir) ? `, ${tankText(s.rir)}` : '');
// what a set that isn't done yet will be: the weight typed in, or the planned one
function nextLine(ex, i, u){
  const sets = setsFor(ex), at = openSet(ex), s = sets[i], p = planSet(ex, u, i), on = at >= 0 && !sets[at].ok ? sets[at] : null, w = filled(s.w) ? s.w : on && filled(on.w) ? on.w : p.kg;
  return [i !== at && p.find ? '' : sayW(ex, num(w), u), repsText(ex)].filter(filled).join(' × ');
}

// ---------------------------------------------------------------- the list
const pickBox = (id, label, options, now, call) => `<label>${label}<select id="${id}" onchange="${call}">${options.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(now ?? '') ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
// numbers to choose from, with "–" (nothing chosen yet) just before the likely one, so the phone's wheel opens there
function numbers(from, to, step, near, now){
  const all = []; for(let v = from; v <= to; v += step) all.push(v);
  const n = num(now); if(n != null && !all.includes(n)){ all.push(n); all.sort((a, b) => a - b); }
  const out = all.map(v => [v, v]), at = out.findIndex(x => x[0] >= near); out.splice(at < 0 ? 0 : at, 0, ['', '–']); return out;
}
// Ticking a set says it's done; unticking opens it again. The ones to come wait their turn
const tickBox = (i, on, call, id) => `<label class="tk"><input type="checkbox"${id ? ` id="${id}"` : ''} aria-label="Set ${i + 1} done"${on ? ' checked' : ''}${call ? ` onchange="${call}"` : ' disabled'}></label>`;
function setForm(ex, i, u){
  const s = setsFor(ex)[i], hold = isHold(ex), sp = setPlan(ex.detail || ''), p = planSet(ex, u, i), hasW = weighed(ex), load = loadOf(ex), T = inUnit(u);
  const why = s.ok ? '' : p.why, unit = T(load?.unit || 'kg').replace(/^kg\b/, u);
  const w = !hasW ? '' : isBand(ex) ? pickBox('st-w', 'Band', [['', '–'], ...BANDS.map(b => [bandKg(b), bandName(bandKg(b))])], num(filled(s.w) ? s.w : p.kg), `chose(${i},'w',this.value)`)
    : `<label>${esc(unit)}<input id="st-w" inputmode="decimal" autocomplete="off" value="${esc(boxW(String(filled(s.w) ? s.w : p.kg ?? ''), u))}" onfocus="this.select()" oninput="typeW(${i},this.value)" onkeydown="if(event.key==='Enter') this.blur()"></label>`;
  const f = hold ? `<label>Seconds<input id="st-r" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="–" value="${esc(s.r ?? '')}" onfocus="this.select()" oninput="this.value=this.value.replace(/\\D/g,'');chose(${i},'r',this.value)" onkeydown="if(event.key==='Enter') this.blur()"></label>`
    : pickBox('st-r', 'Reps', numbers(1, 60, 1, sp.lo || 8, s.r), num(s.r), `chose(${i},'r',this.value)`)
      + pickBox('st-t', 'Could do more', [['', '–'], [FELT, 'Too light'], [5, '5+'], [4, 4], [3, 3], [2, 2], [1, 1], [0, 0]], s.rir, `chose(${i},'rir',this.value)`);
  return `<div class="st-now"><div class="st-h">${tickBox(i, s.ok, s.ok ? `undoSet(${i})` : 'setDone()', 'st-k')}<h3>Set ${i + 1} <small>${esc(T(repsText(ex)))}</small></h3></div>${why ? `<p>${esc(T(why))}</p>` : ''}${hold && !s.ok ? holdSlot() : ''}
    <div class="st-f${hasW && !hold ? ' three' : ''}">${w}${f}</div><p class="st-err" id="st-err" role="alert">${esc(setErr)}</p>${s.ok ? '<div class="st-end"><button class="st-lk" onclick="closeSet()">Cancel</button><button class="st-ok" onclick="setDone()">Save</button></div>' : ''}</div>`;
}
function setList(ex){
  const sets = setsFor(ex), at = openSet(ex), u = cardUnit(ex), T = inUnit(u);
  const quiet = at < 0 && !sets.some(s => s.ok);      // finished with Done and no sets written down
  // the rest is part of the set I just did (or the last one done): above the line that ends it
  const just = lastDone?.id === ex.id && sets[lastDone.i] && (sets[lastDone.i].ok || resting(ex)) ? lastDone.i : sets.findLastIndex(s => s.ok);
  const line = (s, i) => i === at ? setForm(ex, i, u) : s.ok ? `<div class="st-row">${tickBox(i, true, `undoSet(${i})`)}<button class="st-line" aria-label="Change set ${i + 1}" onclick="reopenSet(${i})"><b>Set ${i + 1}</b><span>${esc(setLine(ex, s, u))}</span></button></div>`
    : at < 0 ? '' : `<div class="st-row">${tickBox(i, false)}<div class="st-line later"><b>Set ${i + 1}</b><span data-set="${i}">${esc(T(nextLine(ex, i, u)))}</span></div></div>`;
  const lines = quiet ? '<div class="st-line"><b>Done, no sets written down</b></div>' : (just < 0 ? restSlot() : '') + sets.map((s, i) => i === just ? `<div class="st-set">${line(s, i)}${restSlot()}</div>` : line(s, i)).join('');
  const lb = !weighed(ex) || isBand(ex) ? '' : `<div class="st-u" role="group" aria-label="Weights in">${['kg', 'lb'].map(k => `<button aria-pressed="${k === u}" onclick="setUnit('${k}')">${k}</button>`).join('')}</div>`;      // once for the exercise, beside + Set
  const f = at < 0 && !quiet ? findWeight(ex, u) : null, left = sets.some(s => !s.ok);
  return `<div class="st">${lines}</div>${quiet ? '' : `<div class="st-tools"><button onclick="addSet()">+ Set</button><button onclick="removeSet()"${sets.length > 1 && left && at >= 0 ? '' : ' disabled'}>&minus; Set</button>${lb}</div>`}
    ${f?.over ? `<div class="xc-note"><b>Next time: ${esc(f.say)}</b><p>${esc(T(f.text))}</p></div>` : ''}`;
}

// ---------------------------------------------------------------- filling it in. Nothing is redrawn while I type or choose, so the next tap is never lost
function typeW(i, v){ const ex = activeEx(), u = cardUnit(ex); setVal(i, 'w', v); document.querySelectorAll('.xc.now [data-set]').forEach(x => { x.textContent = inUnit(u)(nextLine(ex, Number(x.dataset.set), u)); }); }
// Reps put in without ticking the set are still saved when I finish, so the weight that was already in the box goes with them
function chose(i, k, v){ const ex = activeEx(), s = setsFor(ex)[i]; if(k === 'r') keepW(ex, s); s[k] = v; saveState(); setErr = ''; const e = document.getElementById('st-err'); if(e) e.textContent = ''; }
function keepW(ex, s){ const b = document.getElementById('st-w'); if(b && !filled(s.w) && filled(b.value)) s.w = fromBox(b.value, cardUnit(ex)); }
function reopenSet(i){ editSet = { id:activeEx().id, i }; setErr = ''; refreshCard(); }
function closeSet(){ editSet = null; setErr = ''; refreshCard(); }
// what's still missing from a set, and the box it goes in
function lacking(ex, s, find){
  const hold = isHold(ex);
  return !(num(s.r) > 0) ? [hold ? 'Start the hold, or type how many seconds you held it.' : 'Choose how many reps you did.', 'st-r']
    : find && !filled(s.w) && loadOf(ex) !== LOADS.bag ? ['Put in the weight you used.', 'st-w']
    : find && !hold && !filled(s.rir) ? ['Choose how many more you could have done, so the next weight suits you.', 'st-t'] : null;
}
function setDone(){
  const ex = activeEx(), i = openSet(ex), s = setsFor(ex)[i]; if(!s) return;
  const was = s.ok, find = !was && planSet(ex, cardUnit(ex), i).find; keepW(ex, s);
  if(!was && isHold(ex) && !filled(s.r)){ const held = holdLeft(ex); if(held > 0){ s.r = String(held); setErr = `You held it for ${held} seconds. Change that if it's wrong, then tick the set again.`; dropTimer(); saveState(); refreshCard(); document.getElementById('st-r')?.scrollIntoView({ block:'center' }); return; } }      // stopped early: I check the seconds first
  const miss = lacking(ex, s, find);
  if(miss){ setErr = miss[0]; refreshCard(); const b = document.getElementById(miss[1]); b?.scrollIntoView({ block:'center' }); b?.focus({ preventScroll:true }); return; }
  s.ok = true; s.skip = false; editSet = null; setErr = '';
  if(was){ saveState(); return refreshCard(); }
  settleSets(ex); saveState(); if(nextCard() < 0 && cur.mode === 'plan') return endHere();
  if(!(isFree() && timer.running) && !(lastDone?.id === ex.id && lastDone.i >= i && resting(ex) && !restOver())) startRest(i); refreshCard();
}
// Ticking the exercise off (markDone): a set I'd filled in counts; the ones I didn't do are left out, and come back if I untick it
function finishSets(){ const ex = activeEx(), s = setsFor(ex)[openSet(ex)]; if(s && !s.ok && num(s.r) > 0){ keepW(ex, s); s.ok = true; } editSet = null; setErr = ''; }
// Every set done: the exercise counts as done
function settleSets(ex){ const sets = setsFor(ex); if(sets.every(s => s.ok)) cur.checked[ex.id] = sets.some(s => !s.skip); else delete cur.checked[ex.id]; }
// Unticking a set leaves the rest running: it's the set I'm correcting, not the rest. Ticking it again carries on with the same rest
function undoSet(i){ const ex = activeEx(), s = setsFor(ex)[i]; if(!s) return; s.ok = s.skip = false; delete cur.checked[ex.id]; editSet = null; setErr = ''; saveState(); refreshCard(); }
