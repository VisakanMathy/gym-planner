// What's coming up: planned sessions, runs and sports on Home and in the Plan calendar. The rules are in schedule.js;
// the rows live in the schedule table, so the coach reads the same plan and can suggest moving things (bot/weekplan.py).
/* global db, esc, toast, todayISO, mondayISO, view, cur, PLAN, PLAN_META, SPLIT, EXERCISES, MY_ACTS, SESSION_LABEL, fmtDay, askAbout, showStart, renderHistory, leaveDraft,
   PARTS, addDays, dayGap, suggest, openRows, clash, legDays, usual, partOf, byTime, sameKind, weekOf, hist, loadMonth, activityName, activityKey */
let SCHED = null, RECENT = [];          // planned rows (null: couldn't be loaded, so nothing planned is shown) and what I've done lately
let schedAt = 0, schedSaving = Promise.resolve(), moving = null, adding = null;

async function fetchSched(){
  const saving = schedSaving; await saving;      // never read halfway through saving
  const [a, b] = await Promise.all([
    db.from('schedule').select('id,day,part,type,session_key,title,details,status,source,slot,created_at').gte('day', addDays(mondayISO(), -7)).order('day'),
    db.from('activities').select('type,session_key,day,started_at,created_at,duration_min').eq('status','done').gte('day', addDays(todayISO(), -70)).order('day')]);
  if(saving !== schedSaving) return fetchSched();      // I added something while it loaded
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
// each activity with the first goal I have for it that isn't past its date: a goal is what gets it suggested (schedule.js)
const withGoals = (acts, goals) => acts.map(a => ({ ...a, goal:goals.find(g => g.activity_id === a.id && (!g.due || g.due >= todayISO()))?.goal || null }));
const comingUp = () => SCHED ? openRows(schedCtx()) : [];
const planKind = r => r.type === 'gym' ? 'gym' : r.type === 'run' ? 'run' : 'other';
const planName = r => r.type === 'gym' ? SESSION_LABEL[r.session_key] || r.title : r.title;
const soon = d => d === todayISO() ? 'Today' : d === addDays(todayISO(), 1) ? 'Tomorrow' : fmtDay(d);
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
function about(r){ const m = usual(RECENT, r).mins; if(!m) return ''; const n = Math.max(5, Math.round(m / 5) * 5), h = Math.floor(n / 60); return 'About ' + [h && h + 'h', n % 60 && n % 60 + 'm'].filter(Boolean).join(' '); }

// ---------------------------------------------------------------- on Home
// this week's planned one of a session, on its card
const forThisWeek = r => r.slot ? r.slot.startsWith(mondayISO()) : r.day < addDays(mondayISO(), 7);
const planFor = key => { const mine = comingUp().filter(r => r.type === 'gym' && r.session_key === key); return mine.find(forThisWeek) || mine[0]; };
const skippedNow = key => !!SCHED?.some(r => r.slot === `${mondayISO()}|gym|${key}` && r.status === 'skipped');
function planBar(key){
  const r = planFor(key);
  if(skippedNow(key) && !(r && forThisWeek(r))) return '<p class="sess-when off">Skipped this week</p>';
  return !r ? '' : `<button class="sess-when" onclick="openMove('${r.id}')" aria-label="${esc(`${planName(r)} is planned for ${soon(r.day)}, ${r.part}. Move it`)}"><span><i class="cal-dot plan gym"></i>${esc(soon(r.day))}, ${esc(r.part)}</span><b>Move</b></button>`;
}
function planList(rows){
  return `<div class="up-list">${rows.map(r => { const far = r.day > addDays(todayISO(), 1), d = new Date(r.day + 'T12:00'), sub = about(r);
    return `<button onclick="openMove('${r.id}')" aria-label="${esc(`${planName(r)}, ${soon(r.day)}, ${r.part}. Move it`)}"><span class="up-day"><b>${far ? esc(d.toLocaleDateString(undefined, { weekday:'short' })) : soon(r.day)}</b>${esc(d.toLocaleDateString(undefined, far ? { day:'numeric', month:'short' } : { weekday:'short', day:'numeric' }))}</span>
      <span class="up-what"><i class="cal-dot plan ${planKind(r)}"></i>${esc(planName(r))}${sub ? `<small>${sub}</small>` : ''}</span><span class="up-part">${cap(esc(r.part))}</span><span class="up-go" aria-hidden="true">&rsaquo;</span></button>`; }).join('')}</div>`;
}
function homeComing(){
  if(!SCHED) return '';
  const onCard = (SPLIT?.days || []).filter(k => PLAN[k] && !doneThisWeek[k]).map(k => planFor(k)?.id);
  const rows = comingUp().filter(r => r.day < addDays(todayISO(), 7) && (r.type !== 'gym' || ((!r.slot || forThisWeek(r)) && !onCard.includes(r.id)))).filter((r, i) => i < 3 || !r.slot);      // what I added always shows
  return `<div class="up-head"><h3>Also coming up</h3><button onclick="leaveDraft(showHistory)">See the calendar</button></div>${rows.length ? planList(rows) : ''}${addButton()}`;
}

// ---------------------------------------------------------------- move, skip or ask
function openMove(id){
  const r = SCHED?.find(x => x.id === id); if(!r) return;
  moving = { id, day:r.day, part:r.part }; drawMove(); document.getElementById('move').showModal();
}
function closeMove(){ moving = adding = null; document.getElementById('move').close(); }
function setMove(k, v){ moving[k] = v; drawMove(); document.querySelector(`#move [data-${k}="${v}"]`)?.focus(); }
function drawMove(){
  const r = SCHED.find(x => x.id === moving.id), today = todayISO(), from = r.day > addDays(today, 6) ? addDays(r.day, -3) : today;
  const warn = clash(r, moving, comingUp(), schedCtx().legs);
  document.getElementById('move').innerHTML = `<div class="mv-head"><h2 id="move-title">${esc(planName(r))}</h2><button class="mv-x" aria-label="Close" onclick="closeMove()">&times;</button></div>
    ${r.details ? `<p class="mv-why">${esc(r.details)}</p>` : ''}
    <h3>Day</h3>${dayPicker(from, moving.day, d => `setMove('day','${d}')`)}
    <h3>When</h3>${partPicker(moving.part, p => `setMove('part','${p}')`)}
    <div aria-live="polite">${warn ? `<p class="mv-warn">${esc(warn)}</p>` : ''}</div>
    <button class="ask-coach" onclick="askMove()">Ask the coach about this</button>
    <div class="mv-end">${r.slot ? '<button onclick="saveMove(true)">Skip it</button>' : '<button onclick="removePlanned()">Remove</button>'}<button class="go" onclick="saveMove()">Save</button></div>`;
}
function dayPicker(from, on, call){ return `<div class="mv-days">${[0,1,2,3,4,5,6].map(i => { const d = addDays(from, i), at = new Date(d + 'T12:00'); return `<button type="button" data-day="${d}" aria-pressed="${d === on}" aria-label="${esc(at.toLocaleDateString(undefined, { weekday:'long', day:'numeric', month:'long' }))}" onclick="${call(d)}"><small>${esc(at.toLocaleDateString(undefined, { weekday:'short' }))}</small>${at.getDate()}</button>`; }).join('')}</div>`; }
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
// Something I (or the coach) added: it goes for good, there's no suggestion to remember as skipped
async function removePlanned(){
  const r = SCHED.find(x => x.id === moving.id); closeMove();
  SCHED = SCHED.filter(x => x.id !== r.id); redrawPlan();
  await schedSaving;
  const { error } = await db.from('schedule').delete().eq('id', r.id);
  if(error){ SCHED = [...SCHED.filter(x => x.id !== r.id), r]; redrawPlan(); return toast('Not removed: ' + error.message, true); }
  toast(`${planName(r)} removed`);
}
function redrawPlan(){ if(view === 'start') showStart(); else if(view === 'history') renderHistory(); }
function askMove(){
  const r = SCHED.find(x => x.id === moving.id); closeMove();
  askAbout(planName(r), `planned for ${fmtDay(r.day)}, ${r.part}`, 'e.g. can this move to the weekend?');
}
function askWeek(){ askAbout('My next 7 days', 'your coach can see everything planned', 'Or say it in your own words', ['My legs are heavy', 'I\'m busy this weekend', 'I can only train in the evenings this week']); }

// ---------------------------------------------------------------- add my own
const addButton = day => `<button class="add-plan" onclick="openAdd(${day ? `'${day}'` : ''})">+ Add ${day ? 'to this day' : 'to my plan'}</button>`;
function openAdd(day){
  const at = day || (schedCtx().now > 3 ? addDays(todayISO(), 1) : todayISO());
  adding = { pick:'', name:'', day:at, from:at, part:null }; drawAdd(); document.getElementById('move').showModal();
}
// what's picked, as the start of a row; null until there's something to add
function addWhat(){
  const [kind, key] = adding.pick.split('|'), name = adding.name.trim();
  if(kind === 'gym') return { type:'gym', session_key:key, title:key === 'custom' ? 'Gym' : SESSION_LABEL[key] || key };
  if(kind === 'act') return { type:key, session_key:null, title:activityName(key) };
  return kind === 'else' && name ? { type:activityKey(name), session_key:null, title:name } : null;
}
// the part of the day I picked, or when I usually do it (not one that's already gone today)
function addPart(){
  if(adding.part) return adding.part;
  const c = schedCtx(), u = usual(RECENT, addWhat() || { type:'gym' }), at = u.known ? PARTS.indexOf(u.part) : 3;
  return PARTS[Math.min(3, adding.day === c.today ? Math.max(at, c.now) : at)];
}
function addWarning(){
  const what = addWhat(); if(!what) return '';
  const twin = comingUp().find(r => sameKind(r, what) && weekOf(r.day) === weekOf(adding.day));
  return [twin && `${planName(twin)} is already planned for ${soon(twin.day)}, ${twin.part}. This adds another.`, clash(what, { day:adding.day, part:addPart() }, comingUp(), schedCtx().legs)].filter(Boolean).map(w => `<p class="mv-warn">${esc(w)}</p>`).join('');
}
function setAdd(k, v){ adding[k] = v; drawAdd(); (k === 'pick' ? document.getElementById(v === 'else' ? 'add-name' : 'add-what') : document.querySelector(`#move [data-${k}="${v}"]`))?.focus(); }
function setAddDate(v){ if(!/^\d{4}-\d\d-\d\d$/.test(v) || v < todayISO()) return; const near = addDays(v, -3); adding.from = near < todayISO() ? todayISO() : near; adding.day = v; drawAdd(); document.getElementById('add-date').focus(); }
function typeAdd(v){ adding.name = v; document.getElementById('add-warn').innerHTML = addWarning(); document.getElementById('add-go').disabled = !addWhat(); }
function drawAdd(){
  const opt = (v, t) => `<option value="${esc(v)}"${v === adding.pick ? ' selected' : ''}>${esc(t)}</option>`, keys = Object.keys(PLAN), split = SPLIT?.days || [];
  const sessions = [...split.filter(k => PLAN[k]), ...keys.filter(k => !split.includes(k))], acts = MY_ACTS.filter(a => a.key !== 'gym');
  document.getElementById('move').innerHTML = `<div class="mv-head"><h2 id="move-title">Add to my plan</h2><button class="mv-x" aria-label="Close" onclick="closeMove()">&times;</button></div>
    <h3><label for="add-what">What</label></h3><select id="add-what" class="mv-field" onchange="setAdd('pick', this.value)">${opt('', 'Choose…')}
      <optgroup label="Gym sessions">${sessions.map(k => opt('gym|' + k, SESSION_LABEL[k] || k)).join('')}${opt('gym|custom', 'Gym, built as I go')}</optgroup>
      ${acts.length ? `<optgroup label="Activities">${acts.map(a => opt('act|' + a.key, a.name)).join('')}</optgroup>` : ''}${opt('else', 'Something else')}</select>
    ${adding.pick === 'else' ? `<input id="add-name" class="mv-field" maxlength="60" aria-label="What is it?" placeholder="e.g. Kayaking" value="${esc(adding.name)}" oninput="typeAdd(this.value)">` : ''}
    <h3>Day</h3>${dayPicker(adding.from, adding.day, d => `setAdd('day','${d}')`)}
    <label class="mv-date">Or another date<input id="add-date" class="mv-field" type="date" min="${todayISO()}" value="${adding.day}" onchange="setAddDate(this.value)"></label>
    <h3>When</h3>${partPicker(addPart(), p => `setAdd('part','${p}')`)}
    <div id="add-warn" aria-live="polite">${addWarning()}</div>
    <div class="mv-end"><button onclick="closeMove()">Cancel</button><button class="go" id="add-go"${addWhat() ? '' : ' disabled'} onclick="saveAdd()">Add</button></div>`;
}
async function saveAdd(){
  const what = addWhat(); if(!what || !SCHED) return;
  const row = { ...what, id:crypto.randomUUID(), day:adding.day, part:addPart(), details:null, status:'planned', source:'me', slot:null }, before = schedSaving; closeMove();
  SCHED = [...SCHED, { ...row, created_at:new Date().toISOString() }];
  if(view === 'history' && (hist.day || row.day >= addDays(todayISO(), 7) || hist.month !== row.day.slice(0,7))) loadMonth(row.day.slice(0,7), row.day); else redrawPlan();      // go to it when it wouldn't be on screen
  const saved = (async () => { await before; return (await db.from('schedule').insert(row)).error; })().catch(e => e);
  schedSaving = saved;
  const error = await saved;
  if(error){ SCHED = (SCHED || []).filter(r => r.id !== row.id); redrawPlan(); return toast('Not added: ' + error.message, true); }
  toast(`${row.title} added: ${soon(row.day)}, ${row.part}`);
}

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
