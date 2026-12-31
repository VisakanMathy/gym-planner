// The open session: one card per exercise, slid left and right, with the ones either side showing at the edges. How to do it and the sets scroll inside the
// card; the tick for the whole exercise is at the end of it, and the rest counts down under the set just done. Looking through a session in Build uses the older card (renderSlide, app.js). The sets are set-card.js.
// There's one timer at a time (app.js) and it belongs to the card it was started on: it keeps counting when I look at another one.
/* global esc, cur, preview, view:writable, idx:writable, list, activeEx, exKey, setsFor, saveState, setTabs, sessTitle, howTo, videoView, cueList, STAGE_LABEL, timer, timerKey, timerLen, timerInfo, parseHold, resetTimer, toggleTimer, adjustTimer,
   timeLeft, startTick, stopTick, storeTimer, readTimer, toast, showPicker, removeItem, wholeSession, finishSession, discardSession, fmtMins, suggestion, setList, setLine, openSet, cardUnit, inUnit, isHold, setDone, finishSets, undoSet,
   editSet:writable, setErr:writable, resetSwap, openSwap, canSwap, SWAP_ICON, videoUrl, askAboutEx */
const CHAT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>';
const CLOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2h5"/></svg>';
let ending = null, lastDone = null, deckState = '';      // the session I'm on the last screen of, the set I just did ({ id, i }), and what the timer looked like when it was drawn
const $deck = s => document.querySelector('.xc.now ' + s);
const skipped = b => !!cur.skips?.[b.id] || (b.log && !!cur.sets[b.id]?.length && cur.sets[b.id].every(s => s.skip));
const isOut = b => !!cur.swaps[b.id]?.out, calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
// finished with: done, skipped or left out
const handled = b => isOut(b) || !!cur.skips?.[b.id] || cur.checked[b.id] === true || (b.log && !!cur.sets[b.id]?.length && cur.sets[b.id].every(s => s.ok));
// the next card with something left on it, this one first, then round to any I passed
function nextCard(){ const l = list(), n = l.length; for(let k = 0; k < n; k++){ const i = (idx + k) % n; if(!handled(l[i])) return i; } return -1; }
const onCard = (i, fn) => { const was = idx; idx = i; try { return fn(); } finally { idx = was; } };
const clock = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// ---------------------------------------------------------------- the timer
const ringSvg = '<svg viewBox="0 0 120 120" aria-hidden="true"><circle class="bg" cx="60" cy="60" r="54"/><circle class="fg" cx="60" cy="60" r="54"/></svg>';
const ring = text => `<div class="xt-ring" data-ring>${ringSvg}<b data-clock>${text}</b></div>`;
const isFree = () => timer.mode === 'free' && !!timer.on, mine = (ex, mode) => timer.mode === mode && (mode === 'free' ? isFree() : timer.key === timerKey(ex));
const RESTS = [30, 60, 90, 120, 150];                 // the quick lengths, in seconds
const resting = ex => mine(ex, 'rest') && !!timer.on, restOver = () => !timer.running && timer.remaining <= 0;
const restOf = ex => { const t = timerInfo(ex); return timerLen[timerKey(ex) + '|rest'] || (t.mode === 'rest' ? t.seconds : ex.rest || 60); };
const canRest = (b, ex) => !b.activity && !isOut(b) && (b.log || timerInfo(ex).mode === 'rest');
const holdLen = ex => timerLen[timerKey(ex)] || parseHold(ex.detail), sidesOf = ex => /each (side|leg|arm)/i.test(ex.detail || '') ? 2 : 1;
function dropTimer(mode){ if(mode && timer.mode !== mode) return; stopTick(); Object.assign(timer, { running:false, key:'', remaining:0, total:0, on:false }); storeTimer(); refreshFree(); }
function startRest(i){ const ex = activeEx(); if(i != null) lastDone = { id:ex.id, i }; moreRest(restOf(ex)); }
// My own timer: a tiny clock in the bottom corner. Once it's going it comes loose as a bubble that floats over every tab, can be dragged, and opens into the full timer
let freeUp = false, freeAt = null;      // freeAt: where I dragged it
function floatBox(){
  let f = document.getElementById('ft'); if(f) return f; f = document.createElement('div'); f.id = 'ft';
  f.innerHTML = '<button class="fb"></button><div class="fp rest" role="group" aria-label="Timer"></div>'; document.body.append(f); const b = f.firstChild; let at = null;
  b.onpointerdown = e => { const q = b.getBoundingClientRect(); at = { x:e.clientX - q.x, y:e.clientY - q.y, sx:e.clientX, sy:e.clientY, moved:false }; b.setPointerCapture(e.pointerId); };
  b.onpointermove = e => { if(!at || !at.moved && Math.hypot(e.clientX - at.sx, e.clientY - at.sy) < 6) return; at.moved = true; freeAt = { x:e.clientX - at.x, y:e.clientY - at.y }; placeFree(); };
  b.onpointerup = b.onpointercancel = () => { if(!at) return; const m = at.moved; at = null; if(!m) return; const was = b.getBoundingClientRect(); freeAt.x = was.x + was.width / 2 < innerWidth / 2 ? 0 : innerWidth; placeFree(); if(!calm()) b.animate([{ transform:`translateX(${was.x - b.getBoundingClientRect().x}px)` }, { transform:'none' }], { duration:200, easing:'ease-out' }); b.dataset.moved = 1; setTimeout(() => delete b.dataset.moved); };
  b.onclick = () => { if(!b.dataset.moved) openFree(); }; addEventListener('resize', placeFree); return f;
}
function placeFree(){
  const b = document.querySelector('.fb'), nav = document.getElementById('btn-home').parentElement.getBoundingClientRect().top, w = document.querySelector('.fw')?.getBoundingClientRect(); if(!b) return;
  const p = freeAt || (w ? { x:w.right - 60, y:w.bottom - 62 } : { x:innerWidth, y:nav - 72 }), keep = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  b.style.left = keep(p.x, 8, innerWidth - 56) + 'px'; b.style.top = keep(p.y, 8, nav - 56) + 'px'; b.nextSibling.style.bottom = innerHeight - nav + 10 + 'px';
}
// the panel grows out of the clock, and shrinks back into it
function growFree(p, back){
  const b = document.querySelector('.fb'), q = p.getBoundingClientRect(), x = parseFloat(b.style.left) + 24, y = parseFloat(b.style.top) + 24, from = { transform:`translate(${x - q.x - q.width / 2}px,${y - q.y - q.height / 2}px) scale(.12)`, opacity:0 }, to = { transform:'none', opacity:1 };
  return p.animate(back ? [to, from] : [from, to], { duration:back ? 180 : 260, easing:back ? 'ease-in' : 'cubic-bezier(.2,.8,.3,1)', fill:back ? 'forwards' : 'none' });
}
function openFree(){ if(!isFree()){ resetTimer(timerLen.free || 60, 'free', 'Timer'); Object.assign(timer, { on:true, key:'free', card:timerKey(activeEx()) }); storeTimer(); } freeUp = true; freshen(); const p = document.querySelector('.fp'); p.querySelector('.rest-b button')?.focus({ preventScroll:true }); if(!calm()) growFree(p); }
function hideFree(stop){
  const p = document.querySelector('.fp'), end = () => { freeUp = false; if(isFree() && (stop || !timer.running && (timer.remaining <= 0 || timer.remaining === timer.total))) dropTimer(); freshen(); };
  if(calm()) return end(); p.inert = true; const a = growFree(p, true); a.onfinish = () => { end(); p.inert = false; a.cancel(); };
}
const freshen = () => { if(view === 'workout' && cur && !isEnding()){ refreshHold(); refreshFoot(); } refreshFree(); };
function refreshFree(){
  const c = document.querySelector('.fc'), on = isFree() && !!cur && !preview; if(!on && !document.getElementById('ft')) { if(c) c.hidden = busyCard(); return; }
  const f = floatBox(), [b, p] = f.children, up = on && freeUp; if(c) c.hidden = on || busyCard();
  b.hidden = !on || up; p.hidden = !up; p.innerHTML = up ? freeRow() : ''; if(on && !b.innerHTML) b.innerHTML = `${ringSvg}<b data-clock></b>`;
  b.classList.toggle('up', on && restOver()); b.setAttribute('aria-label', restOver() ? 'Timer, time is up' : timer.running ? 'Timer, running' : 'Timer, paused'); placeFree(); if(on) paintFree();
}
// the card's own timer is going, or Finish is in the corner
const busyCard = () => timer.running && (mine(activeEx(), 'rest') || mine(activeEx(), 'hold')) || !!$deck('.xf')?.innerHTML;
function paintFree(){ const left = timeLeft(), at = timer.total ? left / timer.total : 0; document.querySelectorAll('.fb, .fp [data-ring]').forEach(x => { const t = x.querySelector('[data-clock]'), g = x.querySelector('.fg'); if(!t) return; t.textContent = clock(left); g.style.strokeDashoffset = 339.3 * (1 - at); g.style.opacity = left ? 1 : 0; }); }
function moreFree(s){ const up = freeUp; resetTimer(s, 'free', 'Timer'); Object.assign(timer, { on:true, key:'free' }); freeUp = up; toggleTimer(); }
function freeFor(s){ if(!restOver()) return adjustTimer(s - timer.total); timerLen.free = s; moreFree(s); }
function skipRest(){ dropTimer(); refreshFoot(); }
function moreRest(s){ resetTimer(s, 'rest', activeEx().name); timer.on = true; toggleTimer(); }
// A quick length: the time I've already rested counts, and the exercise's other sets get it too
function restFor(s){ const ex = activeEx(); if(!restOver()) return adjustTimer(s - timer.total); timerLen[timerKey(ex) + '|rest'] = s; moreRest(s); }
function holdGo(){ const ex = activeEx(); if(!mine(ex, 'hold')) resetTimer(holdLen(ex), 'hold', ex.name); toggleTimer(); }
const isLong = ex => /\d\s*min/i.test(ex.detail || '');      // cardio, not a hold
function holdAgain(){ stopTick(); timer.running = false; timer.remaining = timer.total; toggleTimer(); }      // this side from the top
function holdAdd(d){ const ex = activeEx(); if(mine(ex, 'hold')) return adjustTimer(d); timerLen[timerKey(ex)] = Math.max(5, holdLen(ex) + d); refreshHold(); }
// how long I've held so far, when I stop before the end. With two sides it's the shorter one
function holdLeft(ex){ if(!mine(ex, 'hold')) return 0; const got = Math.round(timer.total - timeLeft()); return timer.side === 2 ? got ? Math.min(timer.first, got) : timer.first : got; }
// The hold ran out (tick, app.js), maybe while I was in another tab: the other side next, or the set is done
function holdOver(){
  const at = list().findIndex((b, i) => onCard(i, () => timerKey(activeEx())) === timer.key); if(at < 0) return dropTimer();
  const was = idx, away = view === 'workout' && was !== at && !isEnding(); idx = at;      // I may have jumped to another card meanwhile: it stays where I am
  const ex = activeEx(), first = timer.first ?? timer.total, held = Math.min(first, timer.total), s = ex.log && setsFor(ex)[openSet(ex)];
  if(sidesOf(ex) === 2 && timer.side !== 2){ Object.assign(timer, { side:2, first:timer.total, remaining:timer.total }); storeTimer(); if(away) toast(`${ex.name}: swap sides`); else refreshCard(); }
  else {
    dropTimer();
    if(s && !s.ok){ s.r = String(held); setDone(); }
    else if(!ex.log){ toast(`${ex.name} done`); if(away){ cur.checked[ex.id] = true; if(cur.skips) delete cur.skips[ex.id]; saveState(); } else markDone(true); }      // cardio or a stretch: ticked, like tapping the box
    else refreshCard();
  }
  if(away && !isEnding()){ idx = was; drawDeck(); }
}
// Every quarter of a second while it runs. The buttons are only drawn again when they change, so a tap or something half typed isn't lost
function deckTimer(done){
  const ex = cur && list()[idx] && activeEx();
  if(done && timer.mode === 'rest' && !(view === 'workout' && ex && timer.key === timerKey(ex))) toast('Rest over: ' + timer.label);
  if(done && isFree() && !freeUp) toast('Time is up');
  if(isFree()){ const look = timerLook(); if(look !== freeLook){ freeLook = look; refreshFree(); } else paintFree(); }
  if(view !== 'workout' || !ex || !$deck('.xf')) return;
  if(timerLook() !== deckState){ refreshHold(); refreshFoot(); } else paintTimer();
}
let freeLook = '';
const timerLook = () => [timer.key, timer.mode, timer.running, timer.remaining <= 0, timer.total, timer.side].join();
function paintTimer(){
  const left = timeLeft(), at = timer.total ? left / timer.total : 0;
  const x = $deck((timer.mode === 'rest' ? '.rest' : '.xt') + ' [data-ring]'); if(!x || !mine(activeEx(), timer.mode)) return;
  x.querySelector('[data-clock]').textContent = clock(left); x.querySelector('.fg').style.strokeDashoffset = 339.3 * (1 - at); x.querySelector('.fg').style.opacity = left ? 1 : 0;
}

// ---------------------------------------------------------------- a card, for whichever exercise idx is on
function cardHead(){
  const b = list()[idx], ex = activeEx(), sw = cur.swaps[b.id] || {}, T = inUnit(cardUnit(ex)), stage = ex.stage && ex.stage !== 'main' ? `<span class="stage-badge stage-${esc(ex.stage)}">${esc(STAGE_LABEL[ex.stage] || ex.stage)}</span>` : '';
  return `<h2 class="ex-name" tabindex="-1">${esc(ex.name)}</h2>${!ex.log && ex.detail && !isOut(b) ? `<p class="xc-sub">${esc(T(ex.detail))}</p>` : ''}
    <div class="xc-tags"><div>${stage}${ex.target ? `<span class="target-pill">${esc(ex.target)}</span>` : ''}</div>${canSwap(b) && !handled(b) ? `<button class="xc-swap" onclick="openSwap()">${SWAP_ICON}Swap exercise</button>` : ''}</div>
    ${sw.to ? `<div class="xc-was"><span>Swapped for today, from ${esc(b.name)}</span><button class="st-lk" onclick="resetSwap()">Go back</button></div>` : ''}`;
}
// The timer for holds, stretches and cardio: under the how-to, in the set it's for. Minutes go up and down in bigger steps
function cardHold(){
  const b = list()[idx], ex = activeEx(); if(isOut(b) || !isHold(ex) || handled(b)) return '';
  const on = mine(ex, 'hold'), total = on ? timer.total : holdLen(ex), left = on ? timeLeft() : total, run = on && timer.running, part = on && !run && left < total, two = sidesOf(ex) === 2, side = on && timer.side === 2 ? 2 : 1, long = isLong(ex);
  const title = part ? 'Paused' : side === 2 && !run ? 'Swap sides' : long ? 'Timer' : 'Hold', sides = !two ? '' : run || part || side === 2 ? `, side ${side} of 2` : ' each side';
  const steps = long ? [-60, -30, 30, 60] : [-15, -5, 5, 15], say = d => (d < 0 ? '&minus;' : '+') + (long ? clock(Math.abs(d)) : Math.abs(d));
  return `<div class="rest-top">${ring(clock(left))}<div><div class="rest-h"><h3>${title}</h3></div><p>of ${clock(total)}${sides}</p>
    <div class="rest-b"><button onclick="holdGo()">${run ? 'Pause' : part ? 'Resume' : side === 2 ? 'Start side 2' : 'Start'}</button>${run || part ? '<button onclick="holdAgain()">Restart</button>' : ''}</div></div></div>
    <div class="rest-b">${steps.map(d => `<button aria-label="${Math.abs(d)} seconds ${d < 0 ? 'less' : 'more'}" onclick="holdAdd(${d})">${say(d)}</button>`).join('')}</div>`;
}
const holdSlot = () => `<div class="xt" role="group" aria-label="Timer">${cardHold()}</div>`;
function cardGuide(key){
  const b = list()[idx], ex = activeEx(), u = cardUnit(ex), T = inUnit(u); if(isOut(b)) return '<div class="xc-note"><b>Left out for today</b><p>The coach will look at it after your session.</p></div>';
  const tips = cueList(ex.tips).map(T), last = ex.log ? suggestion(ex, u)?.text : '', coach = [ex.startW && `<b>${esc(T(ex.startW))}</b>`, ex.prog && `<p>${esc(T(ex.prog))}</p>`].filter(Boolean).join('');
  return howTo({ ...ex, cues:T(cueList(ex.cues)), tips:[] }, key, key === 'card' && videoView)
    + (tips.length ? `<div class="xc-you"><b>For you</b>${tips.map(t => `<p>${esc(t)}</p>`).join('')}</div>` : '')
    + (coach || last ? `<div class="xc-note">${coach ? `<b>Coach's note</b>${coach}` : ''}${last ? `<p class="last">${esc(last)}</p>` : ''}</div>` : '')
    + (b.activity ? '' : `<button class="xc-swap xc-ask" aria-label="Ask about this exercise" onclick="askAboutEx()">${CHAT_ICON}Ask</button>`);
}
function cardSets(){
  const b = list()[idx], ex = activeEx(); if(isOut(b)) return '';
  if(b.activity) return `<label class="act-did">What did you do?<textarea rows="4" maxlength="1000" placeholder="${b.exercise === 'climb' ? 'e.g. 8 routes, two hard ones, forearms went first' : 'How it went, in your own words'}" oninput="setN(this.value)">${esc(cur.notes[b.id] || '')}</textarea></label>`;
  return ex.log ? setList(ex) + `<input class="xc-felt" type="text" placeholder="How it felt" aria-label="How it felt" value="${esc(cur.notes[b.id] || '')}" oninput="setN(this.value)">` : holdSlot() + restSlot();
}
const row = (main, call, alt, altCall) => `<div class="xf-row">${alt ? `<button class="alt" onclick="${altCall}">${alt}</button>` : ''}<button class="pf-btn go" onclick="${call}">${main}</button></div>`;
// The rest, in its place under the set I just did (empty until one starts). It's looked for again whenever the timer changes, so the sets aren't redrawn
function restRow(){ const b = list()[idx], ex = activeEx(); return canRest(b, ex) && resting(ex) ? countdown('Rest', 'skipRest()', 'moreRest', 'restFor') : ''; }
// My own timer, opened from the clock: nothing to do with a set, and it stays with me from card to card
function freeRow(){ return isFree() ? countdown('Timer', 'hideFree(true)', 'moreFree', 'freeFor') : ''; }
function countdown(name, shut, more, pick){
  const over = restOver(), total = timer.total, fresh = !timer.running && timer.remaining === total, free = timer.mode === 'free';
  const b1 = (text, call, attrs = '') => `<button${attrs} onclick="${call}">${text}</button>`, steps = [-15, -5, 5, 15], end = free ? fresh || over ? '' : 'Stop' : over ? 'Close' : 'Skip';
  return `<div class="rest-top">${ring(clock(timeLeft()))}<div><div class="rest-h"><h3>${over ? free ? 'Time is up' : 'Rest over' : timer.running || free && fresh ? name : 'Paused'}</h3>${end ? `<button class="st-lk" aria-label="${{ Skip:'Skip the rest', Stop:'Stop the timer', Close:'Close the timer' }[end]}" onclick="${shut}">${end}</button>` : ''}${free ? `<button class="fp-x" aria-label="Shrink the timer" onclick="hideFree()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>` : ''}</div><p>of ${clock(total)}</p>
    <div class="rest-b">${over ? b1('Again', `${more}(timer.total)`) : free && fresh ? b1('Start', 'toggleTimer()') : b1(timer.running ? 'Pause' : 'Resume', 'toggleTimer()') + b1('Restart', `${more}(timer.total)`)}</div></div></div>
    <div class="rest-b">${steps.map(d => b1((d < 0 ? '&minus;' : '+') + Math.abs(d), over ? `${more}(${d})` : `adjustTimer(${d})`, ` aria-label="${Math.abs(d)} seconds ${d < 0 ? 'less' : 'more'}"${over && d < 0 ? ' disabled' : ''}`)).join('')}</div>
    <div class="rest-b">${RESTS.map(s => b1(s < 60 ? s + 's' : clock(s), `${pick}(${s})`, ` aria-label="${name} for ${s} seconds" aria-pressed="${s === total}"`)).join('')}</div>`;
}
const restSlot = () => `<div class="rest" role="group" aria-label="Rest timer">${restRow()}</div>`;
const freeSlot = () => `<div class="fw"><button class="fc" aria-label="Timer" onclick="openFree()">${CLOCK_ICON}</button></div>`;
// The end of the card: the tick for the whole exercise, and what else I can do. Only finishing an activity is fixed to the bottom edge (.xf)
function cardFoot(){
  const b = list()[idx], ex = activeEx(), done = handled(b), on = done && !cur.skips?.[b.id];
  if(isOut(b)) return '<div class="xl-row"><button onclick="resetSwap()">Put it back in</button><button class="go" onclick="onward()">Next</button></div>';
  if(b.activity && !done && list().every(x => x === b || handled(x))) return row('Finish &amp; save', 'finishSession()');
  const more = done ? '<button class="go" onclick="onward()">Next</button>' : (ex.log || b.activity ? '' : '<button onclick="tickOff(true)">Skip</button>');
  return `<div class="xl-row"><label class="done-toggle${on ? ' checked' : ''}"><input type="checkbox" ${on ? 'checked ' : ''}onchange="markDone(this.checked)"><span>${on ? 'Done' : 'Mark as done'}</span></label><div>${more}</div></div>`;
}
// The tick box: ticked, only the tick changes and then the next card comes; unticked, it's open again. Either way the box stays where I tapped it
function markDone(on){
  const b = list()[idx], ex = activeEx(), at = idx;
  const box = $deck('.done-toggle'), y = box?.getBoundingClientRect().top;
  if(!on){ const sets = ex.log ? setsFor(ex) : []; sets.length && sets.every(s => s.ok) ? undoSet(sets.length - 1) : redo(); const now = $deck('.done-toggle'); if(now && y != null) $deck('.bd').scrollTop += now.getBoundingClientRect().top - y; return; }
  if(ex.log) finishSets(); cur.checked[b.id] = true; if(cur.skips) delete cur.skips[b.id]; if(mine(ex, 'hold')) dropTimer(); saveState(); if(box){ box.classList.add('checked'); box.querySelector('input').checked = true; box.querySelector('span').textContent = 'Done'; }
  setTimeout(() => { if(view === 'workout' && cur && idx === at && list()[at]?.id === b.id && cur.checked[b.id] === true && !isEnding()) onward(); }, 350);
}
// Warm-ups and the activity itself: done or skipped as a whole
function tickOff(skip){ const id = list()[idx].id; if(skip) (cur.skips = cur.skips || {})[id] = true; else cur.checked[id] = true; saveState(); if(mine(activeEx(), 'hold')) dropTimer(); onward(); }
function redo(){ const id = list()[idx].id; delete cur.checked[id]; if(cur.skips) delete cur.skips[id]; saveState(); refreshCard(); }

// ---------------------------------------------------------------- drawing the deck
function barHtml(){
  const l = list(), part = b => handled(b) ? 100 : b.log && cur.sets[b.id]?.length ? cur.sets[b.id].filter(s => s.ok).length / cur.sets[b.id].length * 100 : 0;
  return `<div class="dk-segs" aria-hidden="true">${l.map((b, i) => `<span class="${i === idx && !isEnding() ? 'on' : ''}"><i style="width:${part(b)}%"></i></span>`).join('')}</div>
    <button class="dk-cnt" aria-label="Exercise ${idx + 1} of ${l.length}, see them all" onclick="showCards()">${idx + 1} of ${l.length}</button><button class="dk-more" aria-label="More for this session" onclick="cardMenu()"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>`;
}
const inText = html => html.startsWith('<div class="xl-row"');
const cardInner = key => { const f = cardFoot(); return `<div class="bd"><div class="xh">${cardHead()}</div><div class="xg">${cardGuide(key)}</div><div class="xs">${cardSets()}</div><div class="xl">${inText(f) ? f : ''}</div></div><div class="xf">${inText(f) ? '' : f}</div>`; };
// the card before or after, drawn in full so what slides in is what I get; nothing in it can be tapped or plays
function sideCard(i, where){
  const t = document.createElement('template'); t.innerHTML = `<div class="xc pk ${where}" inert aria-hidden="true">${onCard(i, () => cardInner('card-' + where))}</div>`;
  t.content.querySelectorAll('iframe').forEach(x => x.remove()); t.content.querySelectorAll('[id]').forEach(x => x.removeAttribute('id')); return t.content.firstChild;
}
const isEnding = () => !!cur && ending === cur.started_at;
let deckFor = null, deckAt = null, letGo = 0;                            // the card on screen ({ id, i }), and how far my finger had pulled it when I let go
function drawDeck(){
  view = 'workout'; setTabs('workout'); if(!timer.key) readTimer(); if(timer.running) startTick();
  // opened again after a reload: the card whose timer is going, else the first with something left
  if(deckFor !== cur.started_at){ deckFor = cur.started_at; deckAt = null; if(!idx){ const t = timer.key ? list().findIndex((b, i) => onCard(i, () => timerKey(activeEx())) === (isFree() ? timer.card : timer.key)) : -1; idx = t >= 0 ? t : Math.max(0, nextCard()); } }
  const root = document.getElementById('root'), old = root.querySelector('.xc.now'), y = old?.querySelector('.bd').scrollTop || 0, from = deckAt, dx = letGo, b = list()[idx], end = isEnding(); letGo = 0;
  if(isFree()){ timer.card = timerKey(activeEx()); storeTimer(); }      // mine isn't a card's, so it remembers which one I'm on
  if(editSet && editSet.id !== b.id) editSet = null; if(from?.id !== b.id) setErr = '';
  root.innerHTML = `<div class="dk"><div class="dk-bar">${barHtml()}</div><div class="deck"><div class="xc now">${end ? endHtml() : cardInner('card')}</div></div>${end ? '' : freeSlot()}</div>`; if(!end) refreshFree();
  const d = root.querySelector('.deck'), now = d.firstElementChild, same = from?.id === b.id && from.end === end; deckAt = { id:b.id, i:idx, end }; window.scrollTo(0, 0);
  if(!end){ if(idx) d.append(sideCard(idx - 1, 'l')); if(list()[idx + 1]) d.append(sideCard(idx + 1, 'r')); }
  if(same && old) now.querySelector('.bd').scrollTop = y;
  d.onclick = e => { if(e.target === d) slide(e.clientX < innerWidth / 2 ? -1 : 1); };
  deckState = timerLook(); paintTimer(); if(timer.running) requestAnimationFrame(() => tick());
  if(!old || !from || same) return; now.querySelector('h2').focus({ preventScroll:true }); if(calm()) return;
  // the card I was on slides away as the new one comes in, carrying on from where my finger let go
  const way = end || idx > from.i ? 1 : -1, side = way > 0 ? 'l' : 'r', put = d.querySelector('.pk.' + side); if(put) put.hidden = true;
  old.className = `xc pk going ${side}`; old.inert = true; old.querySelectorAll('iframe').forEach(x => x.remove()); old.querySelectorAll('[id]').forEach(x => x.removeAttribute('id')); d.append(old); old.querySelector('.bd').scrollTop = y;
  d.animate([{ transform:`translateX(${way * (now.offsetWidth + 10) + dx}px)` }, { transform:'none' }], { duration:280, easing:'cubic-bezier(.2,.8,.3,1)' }).onfinish = () => { old.remove(); if(put) put.hidden = false; };
}
// Only what changed is drawn again, so the picture stays on the position I chose and a video keeps playing
function refreshCard(){
  if(view !== 'workout' || !$deck('.xs')) return;
  const f = document.activeElement?.id; $deck('.xh').innerHTML = cardHead(); $deck('.xs').innerHTML = cardSets(); document.querySelector('.dk-bar').innerHTML = barHtml(); refreshHold(); refreshFoot(); if(f?.startsWith('st-')) document.getElementById(f)?.focus({ preventScroll:true });
}
function refreshHold(){ const x = $deck('.xt'); if(x) x.innerHTML = cardHold(); paintTimer(); }
function refreshFoot(){ const x = $deck('.xf'); if(!x) return; const f = cardFoot(), l = $deck('.xl'), t = $deck('.rest'); x.innerHTML = inText(f) ? '' : f; if(l) l.innerHTML = inText(f) ? f : ''; if(t) t.innerHTML = restRow(); refreshFree(); deckState = timerLook(); paintTimer(); }

// ---------------------------------------------------------------- moving between cards
const holding = () => timer.running && mine(activeEx(), 'hold');      // no sliding away from a hold by accident
function toCard(i){ ending = null; idx = Math.max(0, Math.min(i, list().length - 1)); drawDeck(); }
function slide(d){ if(isEnding() || holding() || !list()[idx + d]) return; toCard(idx + d); }
function onward(){ if(resting(activeEx())) dropTimer(); const n = nextCard(); n < 0 ? endHere() : toCard(n); }
function endHere(){ dropTimer(); ending = cur.started_at; drawDeck(); }
{ let at = null;
  addEventListener('pointerdown', e => { at = null; if(view !== 'workout' || !e.isPrimary || !e.target.closest?.('.deck') || e.target.closest('input,select,iframe') || isEnding()) return; at = { x:e.clientX, y:e.clientY, dx:0, vx:0, lx:e.clientX, lt:e.timeStamp, way:null }; });
  addEventListener('pointermove', e => {
    if(!at || !e.isPrimary) return; const dx = e.clientX - at.x, dy = e.clientY - at.y, d = document.querySelector('.deck'); if(!d){ at = null; return; }
    if(!at.way && Math.hypot(dx, dy) > 8){ at.way = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; if(at.way === 'x') d.getAnimations().forEach(a => a.finish()); }
    if(at.way !== 'x') return; at.vx = (e.clientX - at.lx) / Math.max(1, e.timeStamp - at.lt); at.lx = e.clientX; at.lt = e.timeStamp; at.dx = dx;
    d.style.transform = `translateX(${holding() || !list()[idx + (dx < 0 ? 1 : -1)] ? dx * .25 : dx}px)`;      // nothing that way: it gives a little, then springs back
  });
  const end = ok => {
    if(!at) return; const { way, dx, vx } = at, d = document.querySelector('.deck'); at = null; if(way !== 'x' || !d) return;
    const swallow = e => { e.stopPropagation(); e.preventDefault(); }; addEventListener('click', swallow, { capture:true, once:true }); setTimeout(() => removeEventListener('click', swallow, { capture:true }));      // letting go over a button isn't a tap
    const was = d.style.transform, to = dx < 0 ? 1 : -1, far = Math.abs(dx) > Math.min(innerWidth * .18, 70), flick = Math.abs(dx) > 20 && Math.abs(vx) > .25 && Math.sign(vx) === Math.sign(dx); d.style.transform = '';
    if(ok && (far || flick) && list()[idx + to] && !holding()){ letGo = dx; return slide(to); }
    if(!calm()) d.animate([{ transform:was }, { transform:'none' }], { duration:200, easing:'ease-out' });
  };
  addEventListener('pointerup', () => end(true)); addEventListener('pointercancel', () => end(false));
  addEventListener('dragstart', e => { if(e.target.closest?.('.deck')) e.preventDefault(); });
}

// ---------------------------------------------------------------- the sheets: every exercise, and more for the session
let sheetNext = null;
function openCardSheet(title, html){
  const box = document.getElementById('move'); box.classList.add('mid'); box.innerHTML = `<div class="mv-head"><h2 id="move-title">${title}</h2><button class="mv-x" aria-label="Close" onclick="sheetThen()">&times;</button></div>${html}`;
  if(box.open) return; sheetNext = null; box.addEventListener('close', () => { box.classList.remove('mid'); const f = sheetNext; sheetNext = null; f?.(); }, { once:true }); box.showModal();
}
function sheetThen(fn){ sheetNext = fn || null; document.getElementById('move').close(); }      // what's next waits until it has closed, as it may use the same sheet
const sheetRow = (text, call, sub = '', cls = '') => `<button class="dk-row ${cls}" onclick="sheetThen(() => ${call})"><span>${text}</span>${sub ? `<small>${sub}</small>` : ''}</button>`;
function showCards(){
  const here = isEnding() ? -1 : idx, rows = list().map((b, i) => onCard(i, () => { const ex = activeEx(), n = b.log ? (cur.sets[b.id] || []).filter(s => s.ok).length : 0;
    return `<button class="dk-row" ${i === here ? 'aria-current="step"' : ''} onclick="sheetThen(() => toCard(${i}))"><span>${esc(ex.name)}${ex.detail ? `<small>${esc(ex.detail)}</small>` : ''}</span><small>${isOut(b) ? 'Left out' : skipped(b) ? 'Skipped' : handled(b) ? 'Done' : n ? `${n} of ${cur.sets[b.id].length}` : ''}</small></button>`; })).join('');
  openCardSheet('This session', `${cur.fit ? `<div class="fit-line"><span>Fitted to ${fmtMins(cur.fit.mins)}</span><button onclick="sheetThen(wholeSession)">Do the full session</button></div>` : ''}<div class="dk-rows">${rows}</div>
    <button class="pf-btn dk-add" onclick="sheetThen(() => showPicker())">Add an exercise</button><div class="dk-rows">${sheetRow('Finish now', 'endHere()', "Saves the sets you've done")}</div>`);
}
// Only what's about the whole session: the rest is on the card
function cardMenu(){
  const b = list()[idx], at = cur.started_at ? new Date(cur.started_at).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) : '';
  openCardSheet(esc(sessTitle()), `${at ? `<p class="xc-sub">Started ${at}</p>` : ''}<div class="dk-rows">${sheetRow('Add an exercise', 'showPicker()')}${b.added && !b.activity && !isEnding() ? sheetRow(`Remove ${esc(activeEx().name)}`, 'removeItem()') : ''}${sheetRow('Discard the session', 'discardSession()', '', 'bad')}</div>`);
}

// ---------------------------------------------------------------- the last screen: everything I did, to check before it's saved
function endHtml(){
  const l = list(), rows = l.map((b, i) => onCard(i, () => {
    if(b.activity) return ''; const ex = activeEx(), u = cardUnit(ex), sets = (b.log && cur.sets[b.id] || []).map((s, k) => [s, k]).filter(([s]) => s.ok || String(s.r || '').trim());
    const said = isOut(b) ? 'Left out for today' : skipped(b) ? 'Skipped' : !sets.length ? cur.checked[b.id] === true ? 'Done' : 'Not done' : '';
    return `<div class="end-ex"><button class="st-line" onclick="toCard(${i})"><b>${esc(ex.name)}</b><span>${said}</span></button>${said ? '' : sets.map(([s, k]) => `<button class="st-line set" aria-label="Change set ${k + 1} of ${esc(ex.name)}" onclick="endEdit(${i},${k})"><span>Set ${k + 1}</span><span>${esc(setLine(ex, s, u))}</span></button>`).join('')}</div>`; })).join('');
  return `<div class="bd"><h2 class="ex-name" tabindex="-1">${l.every(handled) ? "That's everything" : 'Finish here?'}</h2><p class="xc-sub">Tap anything to change it, then save.</p>${rows}<button class="pf-btn dk-add" onclick="showPicker()">Add another exercise</button></div><div class="xf">${row('Finish and save', 'finishSession(true)', 'Back', `toCard(${idx})`)}</div>`;
}
function endEdit(i, k){ const id = list()[i].id; if(cur.sets[id][k].ok) editSet = { id, i:k }; toCard(i); const x = document.querySelector('.xc.now .st-now'); x?.scrollIntoView({ block:'center' }); }
