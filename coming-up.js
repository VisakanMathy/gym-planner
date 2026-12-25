// What's coming up: planned sessions, runs and sports on Home and in the Plan calendar. The rules are in schedule.js;
// the rows live in the schedule table, so the coach reads the same plan and can suggest moving things (bot/weekplan.py).
/* global db, esc, toast, todayISO, mondayISO, view, cur, PLAN, PLAN_META, SPLIT, EXERCISES, MY_ACTS, SESSION_LABEL, fmtDay, askAbout, showStart, renderHistory, leaveDraft,
   PARTS, addDays, dayGap, suggest, openRows, clash, legDays, usual, partOf, byTime */
let SCHED = null, RECENT = [];          // planned rows (null: couldn't be loaded, so nothing planned is shown) and what I've done lately
let schedAt = 0, schedSaving = Promise.resolve(), moving = null;

async function fetchSched(){
  await schedSaving;                    // never read halfway through saving
  const [a, b] = await Promise.all([
    db.from('schedule').select('id,day,part,type,session_key,title,details,status,source,slot,created_at').gte('day', addDays(mondayISO(), -7)).order('day'),
    db.from('activities').select('type,session_key,day,started_at,created_at,duration_min').eq('status','done').gte('day', addDays(todayISO(), -70)).order('day')]);
  return a.error || b.error ? null : { rows:a.data || [], acts:b.data || [] };
}
function schedCtx(){
  const h = new Date().getHours();
  return { today:todayISO(), now:h >= 20 ? 4 : PARTS.indexOf(partOf(h)), rows:SCHED || [], acts:RECENT, split:(SPLIT?.days || []).filter(k => PLAN[k]), sessions:Object.keys(PLAN),
    legs:legDays(PLAN, s => EXERCISES[s.exercise]?.groups), names:SESSION_LABEL, sports:MY_ACTS.filter(a => a.status === 'active'), open:cur?.session_key || null };
}
// Take what was loaded and fill in whatever this week and next are missing
function applySched(got){
  schedAt = Date.now(); SCHED = got && got.rows; RECENT = got ? got.acts : []; if(!got) return;
  const { add, move } = suggest(schedCtx()); if(!add.length && !move.length) return;
  const rows = add.map(r => ({ ...r, id:crypto.randomUUID() }));
  SCHED = [...SCHED.map(r => ({ ...r, ...(move.find(m => m.id === r.id) || {}) })), ...rows.map(r => ({ ...r, created_at:new Date().toISOString() }))];
  schedSaving = (async () => {
    const all = await Promise.all([rows.length ? db.from('schedule').insert(rows) : {}, ...move.map(({ id, ...at }) => db.from('schedule').update(at).eq('id', id))]);
    if(all.some(r => r.error)) schedAt = 0;      // e.g. another tab got there first: read it again next time
  })().catch(() => { schedAt = 0; });
}
async function loadSched(){ applySched(await fetchSched()); }
// Home was opened a while after loading: the coach may have moved something on Telegram, or it's a new day
async function refreshHome(){
  if(!SCHED && schedAt || Date.now() - schedAt < 60000) return;
  const was = JSON.stringify(SCHED); await loadSched();
  if(view === 'start' && JSON.stringify(SCHED) !== was && !document.querySelector('.sess-more[aria-expanded=true], #switch:not([hidden])') && !document.getElementById('move').open) showStart();
}
const comingUp = () => SCHED ? openRows(schedCtx()) : [];
const planKind = r => r.type === 'gym' ? 'gym' : r.type === 'run' ? 'run' : 'other';
const planName = r => r.type === 'gym' ? SESSION_LABEL[r.session_key] || r.title : r.title;
const soon = d => d === todayISO() ? 'Today' : d === addDays(todayISO(), 1) ? 'Tomorrow' : fmtDay(d);
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
function about(r){ const m = usual(RECENT, r).mins; if(!m) return ''; const n = Math.max(5, Math.round(m / 5) * 5), h = Math.floor(n / 60); return 'About ' + [h && h + 'h', n % 60 && n % 60 + 'm'].filter(Boolean).join(' '); }

// ---------------------------------------------------------------- on Home
// this week's planned one of a session, on its card
const planFor = key => { const mine = comingUp().filter(r => r.type === 'gym' && r.session_key === key); return mine.find(r => r.slot?.startsWith(mondayISO())) || mine[0]; };
const skippedNow = key => !!SCHED?.some(r => r.slot === `${mondayISO()}|gym|${key}` && r.status === 'skipped');
function planBar(key){
  const r = planFor(key);
  if(skippedNow(key) && !r?.slot?.startsWith(mondayISO())) return '<p class="sess-when off">Skipped this week</p>';
  return !r ? '' : `<button class="sess-when" onclick="openMove('${r.id}')" aria-label="${esc(`${planName(r)} is planned for ${soon(r.day)}, ${r.part}. Move it`)}"><span><i class="cal-dot plan gym"></i>${esc(soon(r.day))}, ${esc(r.part)}</span><b>Move</b></button>`;
}
function planList(rows){
  return `<div class="up-list">${rows.map(r => { const far = r.day > addDays(todayISO(), 1), d = new Date(r.day + 'T12:00'), sub = about(r);
    return `<button onclick="openMove('${r.id}')" aria-label="${esc(`${planName(r)}, ${soon(r.day)}, ${r.part}. Move it`)}"><span class="up-day"><b>${far ? esc(d.toLocaleDateString(undefined, { weekday:'short' })) : soon(r.day)}</b>${esc(d.toLocaleDateString(undefined, far ? { day:'numeric', month:'short' } : { weekday:'short', day:'numeric' }))}</span>
      <span class="up-what"><i class="cal-dot plan ${planKind(r)}"></i>${esc(planName(r))}${sub ? `<small>${sub}</small>` : ''}</span><span class="up-part">${cap(esc(r.part))}</span><span class="up-go" aria-hidden="true">&rsaquo;</span></button>`; }).join('')}</div>`;
}
function homeComing(){
  const rows = comingUp().filter(r => r.type !== 'gym' && r.day < addDays(todayISO(), 7)).slice(0, 3);
  return rows.length ? `<div class="up-head"><h3>Also coming up</h3><button onclick="leaveDraft(showHistory)">See the calendar</button></div>${planList(rows)}` : '';
}

// ---------------------------------------------------------------- move, skip or ask
function openMove(id){
  const r = SCHED?.find(x => x.id === id); if(!r) return;
  moving = { id, day:r.day, part:r.part }; drawMove(); document.getElementById('move').showModal();
}
function closeMove(){ moving = null; document.getElementById('move').close(); }
function setMove(k, v){ moving[k] = v; drawMove(); document.querySelector(`#move [data-${k}="${v}"]`)?.focus(); }
function drawMove(){
  const r = SCHED.find(x => x.id === moving.id), today = todayISO(), from = r.day > addDays(today, 6) ? addDays(r.day, -3) : today;
  const warn = clash(r, moving, comingUp(), schedCtx().legs);
  document.getElementById('move').innerHTML = `<div class="mv-head"><h2 id="move-title">${esc(planName(r))}</h2><button class="mv-x" aria-label="Close" onclick="closeMove()">&times;</button></div>
    ${r.details ? `<p class="mv-why">${esc(r.details)}</p>` : ''}
    <h3>Day</h3><div class="mv-days">${[0,1,2,3,4,5,6].map(i => { const d = addDays(from, i), at = new Date(d + 'T12:00'); return `<button data-day="${d}" aria-pressed="${d === moving.day}" aria-label="${esc(at.toLocaleDateString(undefined, { weekday:'long', day:'numeric', month:'long' }))}" onclick="setMove('day','${d}')"><small>${esc(at.toLocaleDateString(undefined, { weekday:'short' }))}</small>${at.getDate()}</button>`; }).join('')}</div>
    <h3>When</h3>${partPicker(moving.part, p => `setMove('part','${p}')`)}
    <div aria-live="polite">${warn ? `<p class="mv-warn">${esc(warn)}</p>` : ''}</div>
    <button class="ask-coach" onclick="askMove()">Ask the coach about this</button>
    <div class="mv-end"><button onclick="saveMove(true)">Skip it</button><button class="go" onclick="saveMove()">Save</button></div>`;
}
function partPicker(on, call){ return `<div class="mv-parts">${PARTS.map(p => `<button type="button" data-part="${p}" aria-pressed="${p === on}" onclick="${call(p)}">${cap(p)}</button>`).join('')}</div>`; }
async function saveMove(skip){
  const r = SCHED.find(x => x.id === moving.id), at = { day:moving.day, part:moving.part }; closeMove();
  if(!skip && r.day === at.day && r.part === at.part) return;
  const now = skip ? { status:'skipped' } : { ...at, source:'me', details:null }, was = Object.fromEntries(Object.keys(now).map(k => [k, r[k]]));
  Object.assign(r, now); redrawPlan();
  await schedSaving;                    // it may only just have been suggested
  const { error } = await db.from('schedule').update(now).eq('id', r.id);
  if(error){ Object.assign(r, was); redrawPlan(); return toast('Not saved: ' + error.message, true); }
  toast(skip ? `${planName(r)} skipped` : `${planName(r)}: ${soon(r.day)}, ${r.part}`);
}
function redrawPlan(){ if(view === 'start') showStart(); else if(view === 'history') renderHistory(); }
function askMove(){
  const r = SCHED.find(x => x.id === moving.id); closeMove();
  askAbout(planName(r), `planned for ${fmtDay(r.day)}, ${r.part}`, 'e.g. can this move to the weekend?');
}
function askWeek(){ askAbout('My next 7 days', 'your coach can see everything planned', 'Or say it in your own words', ['My legs are heavy', 'I\'m busy this weekend', 'I can only train in the evenings this week']); }

// ---------------------------------------------------------------- the coach's suggested moves, in the chat
// Each has the part of the day to adjust before saying yes. The coach's own answer is what gets applied (bot.py,
// chat_approve); only the part of the day I pick here goes with it.
const offerParts = {};
function planOffer(job, asked){
  const ops = job.output.ops || [], picks = offerParts[job.id] = offerParts[job.id] || {};
  if(!ops.some(o => o.op === 'schedule')) return '';
  const line = (o, i) => o.op !== 'schedule' ? `<li>${esc(job.output.suggest[i])}</li>` : `<li><b>${esc(o.title)}</b> ${o.was ? `<s>${esc(soon(o.was.day))}, ${esc(o.was.part || '')}</s> ` : ''}${o.skip ? '&rarr; skip it' : `&rarr; ${esc(soon(o.day))}`}${o.why ? `<small>${esc(o.why)}</small>` : ''}
    ${o.skip || asked ? '' : partPicker(picks[i] || o.part, p => `offerParts['${job.id}'][${i}]='${p}';drawChat()`)}</li>`;
  return `<div class="chat-offer week"><b>Suggested changes</b><ul>${ops.map(line).join('')}</ul>${asked ? '<p class="chat-wait">Sent, the coach is on it…</p>'
    : `<div><button onclick="chatDecide('${job.id}', false)">No thanks</button><button class="go" onclick="chatDecide('${job.id}', true)">Use these</button></div>`}</div>`;
}
