// The open session: one card per exercise, slid left and right, with the ones either side showing at the edges. How to do it and the sets scroll inside the
// card; what to do next is text at the end of it, and the rest timer is its bottom edge. Looking through a session in Build uses the older card (renderSlide, app.js). The sets are set-card.js.
// There's one timer at a time (app.js) and it belongs to the card it was started on: it keeps counting when I look at another one.
/* global esc, cur, preview, view:writable, idx:writable, list, activeEx, exKey, setsFor, saveState, setTabs, sessTitle, howTo, videoView, cueList, STAGE_LABEL, timer, timerKey, timerLen, timerInfo, parseHold, resetTimer, toggleTimer, adjustTimer,
   timeLeft, startTick, stopTick, storeTimer, readTimer, toast, showPicker, removeItem, wholeSession, finishSession, discardSession, fmtMins, suggestion, setList, setLine, openSet, cardUnit, inUnit, nextLine, isHold, setDone, finishSets, undoSet,
   editSet:writable, setErr:writable, resetSwap, openSwap, canSwap, SWAP_ICON, videoUrl, askAboutEx */
const CHAT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>';
const TICK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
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
const mine = (ex, mode) => timer.key === timerKey(ex) && timer.mode === mode;
const resting = ex => mine(ex, 'rest') && (timer.running || timer.remaining < timer.total), restOver = () => !timer.running && timer.remaining <= 0;
const restOf = ex => { const t = timerInfo(ex); return timerLen[timerKey(ex) + '|rest'] || (t.mode === 'rest' ? t.seconds : ex.rest || 60); };
const canRest = (b, ex) => !b.activity && !isOut(b) && (b.log || timerInfo(ex).mode === 'rest');
const holdLen = ex => timerLen[timerKey(ex)] || parseHold(ex.detail), sidesOf = ex => /each (side|leg|arm)/i.test(ex.detail || '') ? 2 : 1;
function dropTimer(mode){ if(mode && timer.mode !== mode) return; stopTick(); Object.assign(timer, { running:false, key:'', remaining:0, total:0, hid:false }); storeTimer(); }
function startRest(i){ const ex = activeEx(); if(i != null) lastDone = { id:ex.id, i }; resetTimer(restOf(ex), 'rest', ex.name); toggleTimer(); }
function openRest(){ if(resting(activeEx())){ timer.hid = false; storeTimer(); refreshFoot(); } else startRest(); }
function hideRest(){ if(restOver()) dropTimer(); else { timer.hid = true; storeTimer(); } refreshFoot(); }
function moreRest(s){ resetTimer(s, 'rest', activeEx().name); toggleTimer(); }
function goOn(){ handled(list()[idx]) ? onward() : hideRest(); }
function holdGo(){ const ex = activeEx(); if(!mine(ex, 'hold')) resetTimer(holdLen(ex), 'hold', ex.name); toggleTimer(); }
function holdAdd(d){ const ex = activeEx(); if(mine(ex, 'hold')) return adjustTimer(d); timerLen[timerKey(ex)] = Math.max(5, holdLen(ex) + d); refreshHold(); }
// how long I've held so far, when I stop before the end. With two sides it's the shorter one
function holdLeft(ex){ if(!mine(ex, 'hold')) return 0; const got = Math.round(timer.total - timeLeft()); return timer.side === 2 ? got ? Math.min(timer.first, got) : timer.first : got; }
// The hold ran out (tick, app.js), maybe while I was in another tab: the other side next, or the set is done
function holdOver(){
  const at = list().findIndex((b, i) => onCard(i, () => timerKey(activeEx())) === timer.key); if(at < 0) return dropTimer();
  idx = at; const ex = activeEx(), first = timer.first ?? timer.total;
  if(sidesOf(ex) === 2 && timer.side !== 2){ Object.assign(timer, { side:2, first:timer.total, remaining:timer.total }); storeTimer(); return refreshCard(); }
  const held = Math.min(first, timer.total), s = ex.log && setsFor(ex)[openSet(ex)]; dropTimer();
  if(s && !s.ok){ s.r = String(held); setDone(); } else { refreshCard(); toast('Hold done'); }
}
// Every quarter of a second while it runs. The buttons are only drawn again when they change, so a tap or something half typed isn't lost
function deckTimer(done){
  const ex = cur && list()[idx] && activeEx();
  if(done && timer.mode === 'rest' && !(view === 'workout' && ex && timer.key === timerKey(ex))) toast('Rest over: ' + timer.label);
  if(view !== 'workout' || !ex || !$deck('.xf')) return;
  if(timerLook() !== deckState){ refreshHold(); refreshFoot(); } else paintTimer();
}
const timerLook = () => [timer.key, timer.mode, timer.running, timer.remaining <= 0, timer.total, timer.side, !!timer.hid].join();
function paintTimer(){
  const left = timeLeft(), at = timer.total ? left / timer.total : 0;
  document.querySelectorAll('.xc [data-rest]').forEach(x => { x.textContent = restOver() ? 'Rest over' : 'Rest ' + clock(left); });
  document.querySelectorAll('.xc [data-ring]').forEach(x => {
    if(x.closest('.xt') && timer.mode !== 'hold' || x.closest('.xf') && timer.mode !== 'rest' || x.closest('.pk') && !x.closest('.xf')) return;
    const on = x.closest('.xf') || mine(activeEx(), 'hold'); if(!on) return;
    x.querySelector('[data-clock]').textContent = left ? clock(left) : 'Go'; x.querySelector('.fg').style.strokeDashoffset = 339.3 * (1 - at); x.querySelector('.fg').style.opacity = left ? 1 : 0; });
}

// ---------------------------------------------------------------- a card, for whichever exercise idx is on
function cardHead(){
  const b = list()[idx], ex = activeEx(), sw = cur.swaps[b.id] || {}, T = inUnit(cardUnit(ex)), stage = ex.stage && ex.stage !== 'main' ? `<span class="stage-badge stage-${esc(ex.stage)}">${esc(STAGE_LABEL[ex.stage] || ex.stage)}</span>` : '';
  return `<h2 class="ex-name" tabindex="-1">${esc(ex.name)}</h2>${!ex.log && ex.detail && !isOut(b) ? `<p class="xc-sub">${esc(T(ex.detail))}</p>` : ''}
    <div class="xc-tags"><div>${stage}${ex.target ? `<span class="target-pill">${esc(ex.target)}</span>` : ''}</div>${canSwap(b) && !handled(b) ? `<button class="xc-swap" onclick="openSwap()">${SWAP_ICON}Swap exercise</button>` : ''}</div>
    ${sw.to ? `<div class="xc-was"><span>Swapped for today, from ${esc(b.name)}</span><button class="st-lk" onclick="resetSwap()">Go back</button></div>` : ''}`;
}
function cardHold(){
  const b = list()[idx], ex = activeEx(); if(isOut(b) || !isHold(ex) || handled(b)) return '';
  const on = mine(ex, 'hold'), total = on ? timer.total : holdLen(ex), left = on ? timeLeft() : total, part = on && left < total, two = sidesOf(ex) === 2, side = on && timer.side === 2 ? 2 : 1;
  const title = on && timer.running ? 'Hold' : on && side === 2 && !part ? 'Swap sides' : total >= 120 && total % 60 === 0 ? `${total / 60} minutes` : `Hold for ${total} sec`, sub = on && (timer.running || side === 2) ? two ? `side ${side} of 2` : '' : part ? 'paused' : two ? 'each side' : '';
  return `${ring(clock(left))}<div><h3>${title}</h3><p>${sub}</p><div class="xt-ctl"><button aria-label="5 seconds less" onclick="holdAdd(-5)">&minus;5</button><button onclick="holdGo()">${on && timer.running ? 'Pause' : part ? 'Resume' : side === 2 ? 'Side 2' : 'Start'}</button><button aria-label="5 seconds more" onclick="holdAdd(5)">+5</button></div></div>`;
}
function cardGuide(key){
  const b = list()[idx], ex = activeEx(), u = cardUnit(ex), T = inUnit(u); if(isOut(b)) return '<div class="xc-note"><b>Left out for today</b><p>The coach will look at it after your session.</p></div>';
  const tips = cueList(ex.tips).map(T), last = ex.log ? suggestion(ex, u)?.text : '', coach = [ex.startW && `<b>${esc(T(ex.startW))}</b>`, ex.prog && `<p>${esc(T(ex.prog))}</p>`].filter(Boolean).join('');
  return howTo({ ...ex, cues:T(cueList(ex.cues)), tips:[] }, key, key === 'card' && videoView)
    + (tips.length ? `<div class="xc-you"><b>For you</b>${tips.map(t => `<p>${esc(t)}</p>`).join('')}</div>` : '')
    + (coach || last ? `<div class="xc-note">${coach ? `<b>Coach's note</b>${coach}` : ''}${last ? `<p class="last">${esc(last)}</p>` : ''}</div>` : '')
    + (b.activity ? '' : `<button class="xc-swap xc-ask" aria-label="Ask about this exercise" onclick="askAboutEx()">${CHAT_ICON}Ask</button>`);
}
function cardSets(){
  const b = list()[idx], ex = activeEx(); if(b.activity || isOut(b)) return '';
  return ex.log ? setList(ex) + `<input class="xc-felt" type="text" placeholder="How it felt" aria-label="How it felt" value="${esc(cur.notes[b.id] || '')}" oninput="setN(this.value)">` : '';
}
const row = (main, call, alt, altCall) => `<div class="xf-row">${alt ? `<button class="alt" onclick="${altCall}">${alt}</button>` : ''}<button class="pf-btn go" onclick="${call}">${main}</button></div>`;
// what's after this set, or after this exercise
function upNext(){
  const say = () => { const ex = activeEx(), at = ex.log ? openSet(ex) : -1, u = cardUnit(ex); return at < 0 ? '' : inUnit(u)(nextLine(ex, at, u)); };
  if(!handled(list()[idx])) return say(); const n = nextCard(); return n < 0 ? 'the end' : onCard(n, () => [activeEx().name, say()].filter(Boolean).join(', '));
}
function goLabel(){ const b = list()[idx], ex = activeEx(), n = nextCard(); return !handled(b) ? ex.log ? `Go: set ${openSet(ex) + 1}` : 'Go' : n < 0 ? 'Next' : `Go: ${esc(onCard(n, () => activeEx().name))}`; }
// What I can do next: text at the end of the card. Only a rest that's open, and finishing an activity, stay fixed at its bottom edge (.xf)
function cardFoot(){
  const b = list()[idx], ex = activeEx(), done = handled(b), r = canRest(b, ex) && resting(ex);
  if(r && !timer.hid){
    const over = restOver(), undo = ex.log && lastDone?.id === ex.id && setsFor(ex)[lastDone.i]?.ok ? `<button class="st-lk" onclick="undoSet(${lastDone.i})">Undo set ${lastDone.i + 1}</button>` : '<span></span>', next = upNext();
    return `<section class="rest" aria-label="Rest timer"><div class="rest-top">${undo}<button class="st-lk" onclick="hideRest()">Hide timer</button></div><div class="xt-row">${ring(over ? 'Go' : clock(timeLeft()))}<div><h3 role="status">${over ? 'Rest over' : 'Rest'}</h3>${next ? `<p>Next: ${esc(next)}</p>` : ''}
      <div class="xt-ctl">${over ? '<button onclick="moreRest(30)">+30 sec</button><button onclick="moreRest(60)">+1 min</button>' : `<button aria-label="15 seconds less" onclick="adjustTimer(-15)">&minus;15</button><button onclick="toggleTimer()">${timer.running ? 'Pause' : 'Resume'}</button><button aria-label="15 seconds more" onclick="adjustTimer(15)">+15</button>`}</div></div></div>
      ${row(goLabel(), 'goOn()')}</section>`;
  }
  // the rest timer when it isn't open: one link beside the others, showing the time left while it counts
  const mini = r || !done && canRest(b, ex) ? `<button class="xf-rest" aria-label="${r ? 'Show' : 'Start'} rest timer" onclick="openRest()">${CLOCK_ICON}<span${r ? ' data-rest' : ''}>${r ? restOver() ? 'Rest over' : 'Rest ' + clock(timeLeft()) : 'Rest ' + clock(restOf(ex))}</span></button>` : '';
  const foot = (main, call, alt, altCall) => `<div class="xl-row">${mini}${alt ? `<button onclick="${altCall}">${alt}</button>` : ''}<button class="go" onclick="${call}">${main}</button></div>`;
  if(isOut(b)) return foot('Next', 'onward()', 'Put it back in', 'resetSwap()');
  if(b.activity && !done && list().every(x => x === b || handled(x))) return row('Finish &amp; save', 'finishSession()');
  const on = done && !cur.skips?.[b.id];
  return `<div class="xl-row">${mini}${done || ex.log || b.activity ? '' : '<button onclick="tickOff(true)">Skip</button>'}${done ? '<button class="go" onclick="onward()">Next</button>' : ''}<label class="done-toggle${on ? ' checked' : ''}"><input type="checkbox" ${on ? 'checked ' : ''}onchange="markDone(this.checked)"><span>${on ? 'Done' : 'Mark as done'}</span></label></div>`;
}
// The tick box: ticked, only the tick changes and then the next card comes; unticked, it's open again. Either way the box stays where I tapped it
function markDone(on){
  const b = list()[idx], ex = activeEx(), at = idx;
  const box = $deck('.done-toggle'), y = box?.getBoundingClientRect().top;
  if(!on){ const sets = ex.log ? setsFor(ex) : []; sets.length && sets.every(s => s.ok) ? undoSet(sets.length - 1) : redo(); const now = $deck('.done-toggle'); if(now && y != null) $deck('.bd').scrollTop += now.getBoundingClientRect().top - y; return; }
  if(ex.log) finishSets(); cur.checked[b.id] = true; if(cur.skips) delete cur.skips[b.id]; if(mine(ex, 'hold')) dropTimer(); saveState(); if(box){ box.classList.add('checked'); box.querySelector('span').textContent = 'Done'; }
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
const cardInner = key => { const f = cardFoot(); return `<div class="bd"><div class="xh">${cardHead()}</div><div class="xt">${cardHold()}</div><div class="xg">${cardGuide(key)}</div><div class="xs">${cardSets()}</div><div class="xl">${inText(f) ? f : ''}</div></div><div class="xf">${inText(f) ? '' : f}</div>`; };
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
  if(deckFor !== cur.started_at){ deckFor = cur.started_at; deckAt = null; if(!idx){ const t = timer.key ? list().findIndex((b, i) => onCard(i, () => timerKey(activeEx())) === timer.key) : -1; idx = t >= 0 ? t : Math.max(0, nextCard()); } }
  const root = document.getElementById('root'), old = root.querySelector('.xc.now'), y = old?.querySelector('.bd').scrollTop || 0, from = deckAt, dx = letGo, b = list()[idx], end = isEnding(); letGo = 0;
  if(editSet && editSet.id !== b.id) editSet = null; if(from?.id !== b.id) setErr = '';
  root.innerHTML = `<div class="dk"><div class="dk-bar">${barHtml()}</div><div class="deck"><div class="xc now">${end ? endHtml() : cardInner('card')}</div></div></div>`;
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
function refreshFoot(){ const x = $deck('.xf'); if(!x) return; const was = !!x.querySelector('.rest'); const f = cardFoot(), l = $deck('.xl'); x.innerHTML = inText(f) ? '' : f; if(l) l.innerHTML = inText(f) ? f : ''; deckState = timerLook(); paintTimer(); const r = x.querySelector('.rest'); if(r && !was && !calm()) r.animate([{ transform:'translateY(40%)', opacity:0 }, { transform:'none', opacity:1 }], { duration:220, easing:'ease-out' }); }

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
