// The Train page: what's on today with one Start button, then the week: my split's sessions and the weekdays, with everything I've done
// and planned, gym or not. Tapping a session or a day shows it underneath: the coach's review once it's done, what's in it before that.
/* global db, esc, view:writable, cur, PLAN, PLAN_META, SPLIT, MY_ACTS, SESSION_LABEL, SCHED, RECENT, STAR, WAITING, doneThisWeek, setTabs, chatDot, refreshHome, watchActs, actDetail, trEdit, actCount, actBusy,
   activityName, comingUp, planName, planKind, planFor, planBar, skippedNow, forThisWeek, whenOf, about, fitOf, fitSlots, fmtMins, fmtDay, soon, cap, addButton, trBuild, trNext, watchBuild, pdSummary, setLines, todayISO, mondayISO, addDays */
const trFresh = () => ({ day:null, item:null, key:null, brk:null, choose:false, kind:'gym' });
let TR = trFresh();      // the day and the item I've opened, today's breakdown, and whether I'm choosing what to start
function setTr(x){ Object.assign(TR, x); showStart(true); }
const TR_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const TR_MORE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>';
const trName = a => a.type === 'gym' ? a.session_key === 'custom' ? 'Gym, built as I go' : SESSION_LABEL[a.session_key] || a.title || 'Gym' : activityName(a.type);
// the coach reviews the gym, and activities I do that have a goal (nudge.py, reviewed)
const trReviewed = a => a.type === 'gym' || MY_ACTS.some(x => x.key === a.type && x.status === 'active' && x.goal);
const trStart = (type, key) => type !== 'gym' ? `startSession('activity','${esc(type)}')` : PLAN[key] ? `startSession('plan','${esc(key)}')` : "startSession('custom')";
const trPlay = (name, call) => `<button class="sess-play" aria-label="Start ${esc(name)}" onclick="${call}">${TR_PLAY}</button>`;
const trDone = () => RECENT.filter(a => a.day >= mondayISO() && a.day <= todayISO());
const trFit = r => { const f = r && r.day === todayISO() ? fitOf(r) : null; return f && !f.failed && f.keep ? f : null; };
function trFacts(a){
  const m = Number(a.duration_min) || 0, km = Number(a.distance_km) || 0, pace = a.type === 'run' && m && km ? Math.round(m / km * 60) : 0;
  return [m && fmtMins(Math.max(1, Math.round(m))), km && `${Math.round(km * 10) / 10} km`, pace && `${Math.floor(pace / 60)}:${String(pace % 60).padStart(2, '0')}/km`].filter(Boolean).join(', ');
}
// what's in it: a line, and the breakdown
function trLine(type, key, r){
  const f = trFit(r), mins = about(r || { type, session_key:key }).toLowerCase();
  if(type !== 'gym'){ const a = MY_ACTS.find(x => x.key === type); return [a && actBusy(a) ? 'The coach is building a warm-up' : cap(a ? actCount(a) : '') || 'No warm-up yet', mins].filter(Boolean).join(', '); }
  if(!PLAN[key]) return 'Pick exercises as you do them';
  const n = f ? fitSlots(PLAN[key], f.keep).length : PLAN[key].length;
  return `${n} exercise${n === 1 ? '' : 's'}${f ? `, fitted to ${fmtMins(f.mins)}` : mins ? ', ' + mins : ''}`;
}
function trBreakdown(type, key, r){
  const why = r?.details ? `<p>${esc(r.details)}</p>` : '', f = trFit(r);
  if(type !== 'gym'){ const a = MY_ACTS.find(x => x.key === type); return why + (a ? actDetail(a) : ''); }
  if(!PLAN[key]) return why || '<p>Pick exercises as you do them.</p>';
  return (f ? `<p>${esc(f.note)}</p>${pdSummary({ ...PLAN_META, days:{ ...PLAN_META.days, [key]:fitSlots(PLAN_META.days[key], f.keep) } }, key)}` : pdSummary(PLAN_META, key)) + trEdit(`editLive('${esc(key)}')`);
}

// ---------------------------------------------------------------- one row: done, planned, or just something I could start
function trRow({ id, name, dot, sub, tag, bar, body, play, act, off }){
  const open = TR.item === id;
  return `<div class="sess-item"${act ? ` data-act="${act}"` : ''}><div class="sess-top"><${body == null ? 'span' : 'button'} class="sess${off ? ' off' : ''}"${body == null ? '' : ` data-f="${esc(id)}" aria-expanded="${open}" onclick="setTr({ item:${open ? 'null' : `'${esc(id)}'`} })"`}><span>${dot || ''}${esc(name)}<small>${sub}</small></span>${body == null ? '' : `<span class="sess-more">${tag || ''}${TR_MORE}</span>`}</${body == null ? 'span' : 'button'}>${play || ''}</div>${bar || ''}<div class="pd-sum"${open ? '' : ' hidden'}>${open && body || ''}</div></div>`;
}
const trDot = (a, plan) => `<i class="cal-dot ${plan ? 'plan ' : ''}${planKind(a)}"></i>`;
function trDoneRow(a){
  const rv = trReviewed(a), name = trName(a);
  return trRow({ id:'a:' + a.id, act:a.id, name, dot:trDot(a), sub:'&#10003; ' + (esc(trFacts(a)) || 'done'), tag:rv ? '<b class="tr-rv">Review</b>' : '', body:rv ? '' : null, play:a.type === 'gym' ? trPlay(name + ' again', trStart('gym', a.session_key)) : '' });
}
const trPlanRow = r => trRow({ id:'p:' + r.id, name:planName(r), dot:trDot(r, true), sub:esc(trLine(r.type, r.session_key, r)), bar:planBar(r), body:trBreakdown(r.type, r.session_key, r), play:trPlay(planName(r), trStart(r.type, r.session_key)) });
const trLoose = (key, sub, off) => trRow({ id:'s:' + key, name:SESSION_LABEL[key] || key, sub, off, body:trBreakdown('gym', key), play:trPlay(SESSION_LABEL[key] || key, trStart('gym', key)) });      // no day of its own: skipped, or not planned

// ---------------------------------------------------------------- today
function trToday(){
  const rows = comingUp().filter(r => r.day === todayISO()), done = trDone().filter(a => a.day === todayISO() && (a.source === 'app' || trReviewed(a)));      // a ride to the shops doesn't count
  const next = [...done, ...rows].some(x => x.type === 'gym') ? '' : trNext();      // one gym session a day is enough to offer
  if(rows.length) return next + rows.map(r => `<div class="slide"><p class="home-eyebrow">Today, ${esc(whenOf(r))}</p><div class="home-split"><h2 class="ex-name">${esc(planName(r))}</h2><button onclick="setTr({ choose:true })">Change</button></div>
    <details class="pd-rest tr-brk"${TR.brk === r.id ? ' open' : ''} ontoggle="TR.brk = this.open ? '${r.id}' : TR.brk === '${r.id}' ? null : TR.brk"><summary>${esc(trLine(r.type, r.session_key, r))}</summary><div class="pd-sum">${trBreakdown(r.type, r.session_key, r)}</div></details>
    <button class="tr-go" onclick="${trStart(r.type, r.session_key)}">${TR_PLAY}Start</button></div>`).join('');
  const any = `<button class="tr-go" onclick="setTr({ choose:true })">${TR_PLAY}Start</button>`;
  if(next) return next;
  if(done.length) return `<div class="slide"><p class="home-eyebrow">Today</p><h2 class="ex-name">${done.length === 1 ? esc(trName(done[0])) : 'All'} <span class="tr-tick">&#10003; done</span></h2>
    ${done.length === 1 ? trReviewed(done[0]) ? `<div data-act="${done[0].id}"><div class="pd-sum tr-now"></div></div>` : `<p class="ex-detail">${esc(trFacts(done[0]))}</p>` : `<div class="pick-list tr-now">${done.map(trDoneRow).join('')}</div>`}<p class="ex-detail">Pick another session or activity.</p>${any}</div>`;
  const [title, text] = !SCHED ? ['Today', 'Couldn\'t load what\'s planned. Pick any session or activity.'] : SPLIT?.no_days ? ['This week\'s sessions are done', 'Rest, or pick any session or activity.'] : SPLIT ? ['Rest day', 'Nothing planned. Pick any session or activity.'] : ['Start a session', 'Pick any session or activity.'];
  return `<div class="slide">${title === 'Today' ? '' : '<p class="home-eyebrow">Today</p>'}<h2 class="ex-name">${title}</h2><p class="ex-detail">${text}</p>${any}</div>`;
}
// everything I could start instead
function trChoose(){
  const order = (PLAN_META.day_order || Object.keys(PLAN)).filter(k => PLAN[k]), mine = SPLIT ? order.filter(k => SPLIT.days.includes(k)) : order, extra = order.filter(k => !mine.includes(k));
  const session = k => trLoose(k, doneThisWeek[k] ? `&#10003; done ${esc(fmtDay(doneThisWeek[k]))}` : esc(trLine('gym', k))), acts = MY_ACTS.filter(a => a.key !== 'gym' && a.status !== 'inactive');
  const list = TR.kind === 'gym' ? mine.map(session).join('') + (extra.length ? `<h3>Additional sessions</h3>${extra.map(session).join('')}` : '') + trRow({ id:'custom', name:'Build as I go', sub:'Pick exercises as you do them', play:trPlay('and build as I go', trStart('gym')) })
    : acts.map(a => trRow({ id:'x:' + a.key, name:a.name, sub:esc(trLine(a.key)), body:actDetail(a), play:trPlay(a.name, trStart(a.key)) })).join('') || '<p class="ex-detail">Add the activities you do in your profile, and start them from here.</p>';
  return `<div class="slide"><div class="home-split"><h2 class="ex-name">What are you doing?</h2><button onclick="setTr({ choose:false, item:null })">Cancel</button></div>
    <div class="sesswitch tr-kind" role="group" aria-label="What to start">${[['gym', 'Session'], ['act', 'Activity']].map(([k, t]) => `<button class="${TR.kind === k ? 'active' : ''}" data-f="k:${k}" aria-pressed="${TR.kind === k}" onclick="setTr({ kind:'${k}', item:null })">${t}</button>`).join('')}</div>
    <div class="pick-list">${list}</div></div>`;
}

// ---------------------------------------------------------------- the week
const trSkipped = () => (SCHED || []).filter(r => r.type === 'gym' && r.status === 'skipped' && PLAN[r.session_key] && skippedNow(r.session_key) && r.slot === `${mondayISO()}|gym|${r.session_key}` && !doneThisWeek[r.session_key]);
// where one of my split's sessions is this week
function trState(k){
  const a = doneThisWeek[k] && trDone().filter(x => x.type === 'gym' && x.session_key === k).pop(); if(a) return { on:'done', day:a.day, item:'a:' + a.id, text:'&#10003; ' + trWday(a.day) };
  const r = planFor(k); if(r && (forThisWeek(r) || !skippedNow(k))) return { on:r.day === todayISO() ? 'now' : '', day:r.day, item:'p:' + r.id, text:r.day === todayISO() ? 'Today' : trWday(r.day) };
  return skippedNow(k) ? { on:'skip', item:'s:' + k, text:'Skipped' } : { on:'', item:'s:' + k, text:SPLIT?.no_days ? 'To do' : 'Not planned' };
}
const trWday = d => new Date(d + 'T12:00').toLocaleDateString(undefined, d > addDays(mondayISO(), 6) ? { weekday:'short', day:'numeric' } : { weekday:'short' });
function trPickKey(k){ const s = trState(k), same = TR.key === k; setTr(same ? { key:null, day:null, item:null } : { key:k, day:s.day || null, item:s.item }); }
function trPanel(){
  const { day, key } = TR; if(!day && !key) return '';
  if(!day) return `<div class="pick-list">${trLoose(key, trState(key).on === 'skip' ? 'Skipped this week' : SPLIT?.no_days ? 'Do it on whichever day suits you' : 'Not planned this week')}</div>`;
  const done = trDone().filter(a => a.day === day), plan = comingUp().filter(r => r.day === day), skip = trSkipped().filter(r => r.day === day);
  return `<h3 class="tr-day">${esc(day === todayISO() ? 'Today' : fmtDay(day))}</h3><div class="pick-list">${done.map(trDoneRow).join('')}${plan.map(trPlanRow).join('')}${skip.map(r => trLoose(r.session_key, 'Skipped this week', true)).join('')}${done.length || plan.length || skip.length ? '' : `<p class="ex-detail">Nothing ${day < todayISO() ? 'logged' : 'planned'} this day.</p>`}</div>${SCHED && day >= todayISO() ? addButton(day) : ''}`;
}
function trWeek(){
  const keys = SPLIT ? SPLIT.days.filter(k => PLAN[k]) : [], n = keys.filter(k => doneThisWeek[k]).length, states = keys.map(k => [k, trState(k)]), skipped = states.filter(([, s]) => s.on === 'skip').length;
  const up = comingUp(), done = trDone();
  const days = [0,1,2,3,4,5,6].map(i => { const d = addDays(mondayISO(), i), at = new Date(d + 'T12:00'), did = done.filter(a => a.day === d), plan = up.filter(r => r.day === d);
    const say = [...did.map(a => trName(a) + ' done'), ...plan.map(r => planName(r) + ' planned')].join(', ') || 'nothing';
    return `<button data-f="d:${d}" class="${d === todayISO() ? 'tod' : ''}"${d === todayISO() ? ' aria-current="date"' : ''} aria-pressed="${TR.day === d}" aria-label="${esc(at.toLocaleDateString(undefined, { weekday:'long', day:'numeric', month:'long' }) + ': ' + say)}" onclick="setTr(${TR.day === d ? '{ day:null, key:null, item:null }' : `{ day:'${d}', key:null, item:null }`})"><small>${esc(at.toLocaleDateString(undefined, { weekday:'narrow' }))}</small>${at.getDate()}<span>${[...did.map(a => trDot(a)), ...plan.map(r => trDot(r, true))].slice(0, 3).join('')}</span></button>`; }).join('');
  return `<div class="slide">${SPLIT ? `<div class="home-split"><h2 class="ex-name">${esc(SPLIT.name)}</h2><button id="switch-btn" aria-expanded="false" aria-controls="switch" onclick="toggleSwitch()">Switch</button></div>
      <div id="switch" hidden></div>
      <div class="tr-prog"><div class="week-bar" aria-hidden="true">${[...states].sort((a, b) => (b[1].on === 'done') - (a[1].on === 'done')).map(([, s]) => `<i class="${s.on === 'done' ? 'on' : ''}"></i>`).join('')}</div><span>${n} of ${keys.length} done${skipped ? `, ${skipped} skipped` : ''}</span></div>
      <div class="tr-keys">${states.map(([k, s]) => `<button data-f="k:${esc(k)}" class="${s.on}" aria-pressed="${TR.key === k}" onclick="trPickKey('${esc(k)}')">${esc(SESSION_LABEL[k] || k)}<small>${s.text}</small></button>`).join('')}</div>` : '<h2 class="ex-name">This week</h2>'}
    <div class="tr-days">${days}</div>${trPanel()}${SPLIT ? '<button class="login-alt" onclick="showBuild()">Rebuild my split</button>' : ''}</div>`;
}
function showStart(still){
  const at = still && document.activeElement?.dataset.f; if(!still) TR = trFresh();
  for(const id in reviewPolls){ clearTimeout(reviewPolls[id]); delete reviewPolls[id]; }
  view = 'start'; setTabs('start');
  document.getElementById('root').innerHTML = `<div class="tr${still ? ' still' : ''}">${TR.choose ? trChoose() : trBuild() + trToday() + trWeek()}</div>`;
  if(at) document.querySelector(`[data-f="${CSS.escape(at)}"]`)?.focus({ preventScroll:true });
  for(const el of document.querySelectorAll('.tr [data-act]')) if(el.querySelector('.pd-sum:not([hidden])') && !reviewPolls[el.dataset.act]) loadReview(el.dataset.act);
  chatDot(); refreshHome(); watchActs(); watchBuild();
}

// ---------------------------------------------------------------- a finished session's or activity's review
// The coach reviews it a few minutes after it's saved (bot.py, review_sessions) and keeps the state on it:
// data.review = { status: working → done | failed | skipped, partial while it writes, text, suggest, decided }.
// Reviews from before that are found by their text in messages ("[review of 2026-12-22 gym lower] …").
const reviewPolls = {}, reviewAsked = new Set();
const REVIEW_RE = /^\[review of (\d{4}-\d\d-\d\d) ([a-z0-9-]+)(?: ([A-Za-z0-9_-]+))?\] /;
async function loadReview(id){
  const was = RECENT.find(a => a.id === id), boxes = () => view === 'start' ? [...document.querySelectorAll(`.tr [data-act="${id}"] .pd-sum:not([hidden])`)] : [];
  if(!was || !boxes().length) return;
  clearTimeout(reviewPolls[id]); reviewPolls[id] = -1;
  for(const el of boxes()) if(!el.dataset.loaded) el.innerHTML = '<div class="loading">Loading&hellip;</div>';
  const [{ data:acts }, { data:msgs }] = await Promise.all([
    db.from('activities').select('id,day,type,session_key,source,external_id,started_at,duration_min,data,sets(exercise,set_no,weight_kg,reps,seconds,done,note)').eq('id', id).limit(1),
    db.from('messages').select('text,topic,created_at').like('text', `[review of ${was.day} ${was.type}%`).order('created_at', { ascending:false }).limit(5)]);
  if(!boxes().length) return;
  const a = acts?.[0], rv = a?.data?.review || {}, gym = was.type === 'gym';
  const old = (msgs||[]).map(m => ({ topic:m.topic, at:m.text.match(REVIEW_RE), text:m.text.replace(REVIEW_RE, '') })).filter(m => m.at && m.at[2] === was.type);
  const legacy = (old.find(m => m.topic === 'session:' + id) || (gym ? old.find(m => m.at[3] === was.session_key) || old.find(m => !m.at[3]) : null))?.text;
  const ended = a?.started_at ? new Date(a.started_at).getTime() + (a.duration_min||0)*60000 : 0;
  const watch = !gym && a?.source === 'app' && !a.external_id;                 // it waits for the recording (bot.py, waits_for_watch)
  let body, poll = 0;
  if(rv.status === 'done' || (!rv.status && legacy)){
    // the coach's short summary; a review from before summaries: its opening sentence or two
    body = `<p>${esc(rv.summary || shortReview(rv.text || legacy))}</p>`
      + (swapOffer(id, a || { data:{ review:rv } }) || (rv.suggest?.length && !rv.decided ? `<p class="rv-note">It suggested a change to your plan. <a class="rv-inline" onclick="openTopic('session:${id}')">Answer it in chat &rsaquo;</a></p>` : ''));
    if(rv.ops && !rv.decided && reviewAsked.has(id)) poll = 2500;
  } else if(rv.status === 'working'){
    body = `<p class="rv-working">${rv.partial ? esc(rv.partial) : 'Your coach is reviewing this session&hellip;'}</p>`; poll = 2500;
  } else if(rv.status === 'failed') body = '<p class="rv-note">The coach couldn\'t review this session. Ask about it in chat instead.</p>';
  else if(rv.status === 'skipped') body = '<p class="rv-note">Nothing with numbers to review in this session.</p>';
  else if(watch && Date.now() - ended < 3.5*3600000){ body = '<p class="rv-working">Your coach reviews this once the recording from your watch is in, or after 3 hours without one.</p>'; poll = 20000; }
  else if(a && Date.now() - ended < 45*60000){ body = `<p class="rv-working">Waiting for your coach to review this session. ${esc(WAITING.replace('Waiting for the coach. ', ''))}</p>`; poll = 5000; }
  else body = '<p class="rv-note">No review for this session.</p>';
  const lines = a ? setLines(a.sets) : [], logged = lines.filter(x => x.logged), ticked = lines.length - logged.length;
  const did = lines.length ? `<details class="rv-did"><summary>What you did <span>${[trFacts(was), lines.length + ' exercise' + (lines.length === 1 ? '' : 's')].filter(Boolean).map(esc).join(' &middot; ')}</span></summary>
      <div class="rv-grid">${logged.map(x => `<span>${esc(x.name)}</span><span>${esc(x.text)}</span>`).join('')}${ticked ? `<span class="rv-mute">Warm-up and stretches</span><span class="rv-mute">${ticked} ticked</span>` : ''}</div>
      <a class="rv-link" onclick="showHistory('${id}')">See in Plan &rsaquo;</a></details>` : `<a class="rv-link" onclick="showHistory('${id}')">See in Plan &rsaquo;</a>`;
  for(const el of boxes()){
    const open = el.querySelector('.rv-did')?.open;
    el.innerHTML = `<div class="rv-box"><span class="rv-label"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg> Coach's review</span>${body}
      ${rv.status === 'done' || (!rv.status && legacy) ? `<a class="rv-link" onclick="openTopic('session:${id}')">Read the full review &rsaquo;</a>` : ''}</div>${did}`;
    if(open && el.querySelector('.rv-did')) el.querySelector('.rv-did').open = true;
    el.dataset.loaded = '1';
  }
  if(poll) reviewPolls[id] = setTimeout(() => loadReview(id), poll);
}
