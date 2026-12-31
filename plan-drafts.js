// My splits: build a split in the app, save it, switch to it when it's finished. Each one is a `plans` row that is never
// active itself: version 'draft', created_by 'me' or 'agent' (the coach), and `plan` in the same format as the live plan plus
// { name, goal, edited_at } and its state. A split is a named set of sessions that together serve one goal.
//   Draft   still being worked on. Never offered under Switch.
//   Ready   plan.ready: it passed the checks in missing(), so I can switch to it.
//   Active  the live plan's split. Its row is my editable copy: `base` is the live version it last matched, so my edits and
//           the coach's changes are combined (split-sync.js) and only go live when I press Update.
// A row with kind 'session' is one additional session (Morning, Home, or a new one): the same states, but any number can be
// on the Train page. Sessions outside the split are never part of a split's row and stay put when I switch.
// Only useDraft(), updateLive() and takeOff() change the live plan. Loaded before app.js; uses its globals at run time.
/* global MY_ACTS, actDraft, isAct, editAct, saveAct, actItems, routineOf, actList, actCount, actCard, actTop, askAboutAct, loadActs, db, imgSrc, PLAN_META, EXERCISES, STAGE_LABEL, fmtDay, esc, slugify, exKey, toast, setTabs, backIcon, showPicker */
let DRAFTS = [], pd = null;            // pd = the open draft row: { id, note, created_by, plan }
let pdDay = null, pdOpen = null;       // the day on screen, and the exercise (slot id) opened for more detail
let pdTimer = null, pdPushing = null, pdDirty = false;
const PD_LOCAL = 'gym-plandraft-';
const STAGES = ['mobility', 'warmup', 'main', 'cooldown'];
const clone = x => JSON.parse(JSON.stringify(x));

function readPdLocal(id){ try { return JSON.parse(localStorage.getItem(PD_LOCAL+id) || 'null'); } catch(e){ return null; } }

async function loadDrafts(){
  const [{ data, error }, stale] = await Promise.all([
    db.from('plans').select('id,note,created_by,created_at,plan').eq('version','draft').eq('active',false).order('created_at',{ascending:false}), refreshPlan()]);
  if(error || stale) return error || stale;
  DRAFTS = data;
  for(const d of DRAFTS){                              // edits that never reached the server (offline) win if newer
    const l = readPdLocal(d.id);
    if(l && (l.plan.edited_at||'') > (d.plan.edited_at||'')) Object.assign(d, { plan:l.plan, note:l.note, unsaved:true });
  }
  if(!cur) for(const d of DRAFTS.filter(isLive)) await syncLive(d);        // mid-session the plan on this page may be an older one
  // what's live but has no row of its own yet: shown like the rest, saved once I edit it
  const virtual = plan => DRAFTS.push({ id:null, virtual:true, created_by:'me', plan });
  if(SPLIT && !DRAFTS.some(d => !isSession(d) && isLive(d))) virtual(liveSplit());
  for(const k of liveExtras()) if(!DRAFTS.some(d => isSession(d) && dayOf(d) === k)) virtual(liveSession(k));
  // left the editor without the check (closed the app, say): what isn't complete can't stay ready
  for(const d of DRAFTS) if(d.plan.ready && !isLive(d) && gaps(d).length){ d.plan.ready = false; await putRow(d); }
  DRAFTS.sort((a,b) => (b.plan.edited_at||b.created_at||'').localeCompare(a.plan.edited_at||a.created_at||''));
}
// ---------------------------------------------------------------- the three states
const dayOf = d => pdDays(d.plan)[0];
const isLive = d => isSession(d) ? liveExtras().includes(dayOf(d)) : !!SPLIT && (!!d.virtual || SPLIT.draft === d.id || !!d.plan.live_copy);
const stateOf = d => isLive(d) ? 'live' : d.plan.ready ? 'ready' : 'draft';
const editedSince = d => (d.plan.edited_at||'') > (d.plan.published?.at||'');         // rows from before `base`
const pending = d => !d.virtual && isLive(d) && (d.plan.base ? !sameBody(d.plan, d.plan.base) : editedSince(d));
const gaps = d => missing(d.plan, k => pdLabel(d.plan, k), pdName);
const dName = d => (d.plan.name||'').trim() || (isSession(d) ? 'New session' : 'Untitled');
function liveSession(k){ return { kind:'session', name:pdLabel(PLAN_META,k), days:{ [k]:clone(PLAN_META.days[k]) }, day_order:[k], day_labels:{}, stage_labels:clone(PLAN_META.stage_labels || STAGE_LABEL) }; }
const liveBody = d => bodyOf(isSession(d) ? liveSession(dayOf(d)) : liveSplit());
async function putRow(d){ return (await db.from('plans').update({ plan:d.plan }).eq('id', d.id).eq('version','draft').eq('active',false)).error; }

// Bring my copy of something live up to date with the coach's changes, keeping my edits. Where we both changed the same
// thing it returns those and leaves the copy alone, until it's called with my picks.
async function syncLive(d, picks){
  if(d.virtual) return [];
  const live = liveBody(d), base = d.plan.base || (editedSince(d) ? live : bodyOf(d.plan));
  const { body, conflicts } = mergeBody(base, bodyOf(d.plan), live, picks);
  if(conflicts.length && !picks) return conflicts;
  const next = { ...d.plan, ...body, base:live };
  if(!same(next, d.plan)){ d.plan = next; await putRow(d); }
  return [];
}
// the same, asking me about each one. False: I closed it without choosing.
async function settle(d){
  const c = await syncLive(d); if(!c.length) return true;
  const FIELD = { startW:'Current progression', detail:'Set/rep', prog:'Progression note', tips:'Your tips', stage:'Part of the session', exercise:'Exercise', cues:'Cues', rest:'Rest', log:'Logged' };
  const show = (f, v) => f === 'exercise' ? pdName({ exercise:v }) : f === 'stage' ? STAGE_LABEL[v] || v : f === 'log' ? (v === false ? 'No' : 'Yes') : Array.isArray(v) ? v.join(' · ') : v ?? 'Nothing';
  const opt = (x, i, who, label, v) => `<label><input type="radio" name="c${i}" value="${who}" ${who === 'mine' ? 'checked' : ''}><span><small>${label}</small>${esc(show(x.field, v))}</span></label>`;
  const r = await ask('You and the coach both changed these', `<p>Pick which to keep. Everything else has been combined.</p>` + c.map((x,i) =>
    `<fieldset><legend>${esc(pdName(x.slot))}: ${esc((FIELD[x.field] || x.field).toLowerCase())}</legend>${opt(x, i, 'mine', 'Yours', x.mine)}${opt(x, i, 'live', 'Coach\'s', x.live)}</fieldset>`).join(''), [['', 'Cancel'], ['ok', 'Continue', 'go']]);
  if(r !== 'ok') return false;
  await syncLive(d, Object.fromEntries(c.map((x,i) => [x.key, document.querySelector(`#ask [name="c${i}"]:checked`).value])));
  return true;
}
// A question over the page. Resolves to the button's value, '' for Esc.
function ask(title, html, buttons){
  const box = document.getElementById('ask');
  box.innerHTML = `<form method="dialog"><h2 class="ex-name" id="ask-title">${esc(title)}</h2>${html}<div class="ask-acts">${buttons.map(([v,l,cls]) => `<button value="${v}" class="${cls||''}">${esc(l)}</button>`).join('')}</div></form>`;
  box.returnValue = '';
  return new Promise(done => { box.addEventListener('close', () => done(box.returnValue), { once:true }); box.showModal(); box.scrollTop = 0; });
}
const gapList = g => `<ul>${g.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
// a ready one that no longer passes: back to drafts, or keep working on it. True: it moved.
async function askDemote(d){
  const what = isSession(d) ? 'session' : 'split';
  const r = await ask(`${dName(d)} isn't ready any more`, `<p>This ${what} will move back to drafts and can't be ${isSession(d) ? 'added to your Train page' : 'made active'} until it's fixed. What's missing:</p>${gapList(gaps(d))}`,
    [['', 'Keep editing', 'go'], ['move', 'Move to drafts']]);
  if(r !== 'move') return false;
  d.plan.ready = false; const e = await putRow(d); if(e) toast('Not saved yet: ' + e.message, true);
  return true;
}
// Every way out of a draft goes through here, so the check runs once, when I leave.
async function leaveDraft(go){
  const d = pd;
  if(d){
    await flushDraft();
    if(pd === d){
      if(stateOf(d) === 'ready' && gaps(d).length && !(await askDemote(d))) return editDraft(d, pdDay);
      pd = null;
    }
  }
  return go();
}
async function markReady(d){
  if(pd === d) await flushDraft();
  if(d.unsaved || (pd === d && pdDirty)) return toast('This isn\'t saved yet. Try again when you\'re online', true);
  const g = gaps(d);
  if(g.length){ const r = await ask('Not ready yet', `<p>It stays in drafts. What's missing:</p>${gapList(g)}`, [['', 'Close'], ['edit', pd === d ? 'Keep editing' : 'Edit', 'go']]); if(r === 'edit' && !(pd === d && view === 'drafts')) editDraft(d); return; }
  d.plan.ready = true; const e = await putRow(d);
  if(e){ d.plan.ready = false; return toast(e.message, true); }
  toast(isSession(d) ? `${dName(d)} is ready. Add it to your Train page when you like` : `${dName(d)} is ready. You'll find it under Switch`); pd = null; listDrafts();
}
async function backToDraft(d){
  if(pd === d) await flushDraft();
  d.plan.ready = false; const e = await putRow(d); if(e){ d.plan.ready = true; return toast(e.message, true); }
  toast(`${dName(d)} is back in drafts`); pd = null; listDrafts();
}
// the main button for the state it's in, and the quieter links under it
function mainAct(d, ref, always){
  const one = isSession(d), st = stateOf(d);
  const [label, act] = st === 'draft' ? ['Mark as ready', 'markReady'] : st === 'ready' ? [one ? 'Add to Train page' : 'Switch to this split', 'useDraft'] : [one ? 'Update this session' : 'Update my split', 'updateLive'];
  return st === 'live' && !always && !pending(d) ? '' : `<button class="${ref === 'pd' ? 'go' : 'pub'}" onclick="${act}(${ref})">${label}</button>`;
}
function pdFoot(always){
  if(isAct(pd)) return `<button class="ask-coach" onclick="askAboutAct()">Ask the coach about this session</button>`;
  const st = stateOf(pd), btn = mainAct(pd, 'pd', always), link = (l, act) => `<a class="extra-link" onclick="${act}">${l}</a>`;
  return (btn ? `<div class="pd-foot">${btn}</div>` : '') + (st === 'ready' ? link('Move back to draft', 'backToDraft(pd)') : '')
    + (st === 'live' ? (always || pending(pd) ? link('Discard my edits', 'discardEdits(pd)') : '') : link(`Delete this ${isSession(pd) ? 'session' : 'split'}`, 'deleteDraft()'))
    + (st === 'live' && isSession(pd) ? link('Take off Train page', 'takeOff(pd)') : '') + `<button class="ask-coach" onclick="askAboutDraft()">Ask the coach about this ${isSession(pd) ? 'session' : 'split'}</button>`;
}
// the chat, with this split attached: its name, goal, state and sessions
function askAboutDraft(){
  const p = pd.plan, days = pdDays(p), st = { draft:'draft', ready:'ready', live:'active' }[stateOf(pd)] || stateOf(pd);
  const title = p.name || (isSession(pd) ? 'This session' : 'This split');
  const detail = [`${st} ${isSession(pd) ? 'session' : 'split'}`, p.goal, days.map(k => `${p.day_labels?.[k] || k} (${p.days[k].length} exercises)`).join(', ')].filter(Boolean).join(' · ');
  const topic = stateOf(pd) === 'live' && !isSession(pd) ? 'split:active' : 'split:' + pd.id;
  leaveDraft(() => askAbout(title, detail, '', null, topic));
}
async function discardEdits(d){
  if(pd === d) await flushDraft();
  if(!pending(d)) return toast('There are no edits to discard');
  if(!confirm(`Discard your edits to ${dName(d)}?\n\nIt goes back to what's on your Train page.`)) return;
  const live = liveBody(d); d.plan = { ...d.plan, ...live, base:clone(live) };
  const e = await putRow(d); if(e) return toast(e.message, true);
  toast('Edits discarded'); if(pd === d) editDraft(d, pdDay); else listDrafts();
}

// Train page: switch to another split. Opens under the split's name.
async function toggleSwitch(){
  const box = document.getElementById('switch'), btn = document.getElementById('switch-btn'), open = box.hidden;
  box.hidden = !open; btn.setAttribute('aria-expanded', open); btn.textContent = open ? 'Close' : 'Switch';
  if(!open) return;
  box.innerHTML = '<p>Loading&hellip;</p>';
  const error = await loadDrafts(); if(!box.isConnected) return;
  if(error){ box.innerHTML = `<p>Couldn't load your splits. ${esc(error.message)}</p>`; return; }
  const rows = DRAFTS.map((d,i) => isSession(d) || stateOf(d) !== 'ready' ? '' : `<button class="pick" onclick="useDraft(DRAFTS[${i}])">${coachTag(d)}<span>${esc(dName(d))}</span>
    <small>${esc(pdDays(d.plan).map(k => pdLabel(d.plan,k)).join(', '))}</small></button>`).join('');
  box.innerHTML = `<div class="pick-list">${rows || '<p>No other splits are ready yet. Finish one in Build and mark it as ready.</p>'}</div>`;
}
const showDrafts = () => leaveDraft(listDrafts);
// Build has three lists, splits, additional sessions and activities, one on show at a time. Opening a draft remembers which, for the way back.
let pdTab = 'splits';
function pdSetTab(k){
  pdTab = k;
  for(const t of ['splits','sessions','acts']){
    const on = t === k, b = document.getElementById('pd-tab-' + t);
    document.getElementById('pd-sec-' + t)?.toggleAttribute('hidden', !on);
    if(b){ b.classList.toggle('active', on); b.setAttribute('aria-selected', on); }
  }
}
async function listDrafts(){
  view = 'drafts'; setTabs('drafts');
  const root = document.getElementById('root');
  root.innerHTML = '<div class="loading">Loading&hellip;</div>';
  const [error] = await Promise.all([loadDrafts(), loadActs()]);
  if(view !== 'drafts' || pd) return;                  // I've moved on while it loaded
  if(error){ root.innerHTML = `<div class="empty">Couldn't load your splits.<br>${esc(error.message)}</div>`; return; }
  const chev = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  const row = (d, i, k, name, end = '') => { const what = [pdWorks(d.plan, k), k === dayOf(d) && isSession(d) ? note(d) : ''].filter(Boolean).join('. ');
    return `<button class="sp-row" onclick="editDraft(DRAFTS[${i}], '${esc(k)}')"><span><b>${esc(name)}</b>${what ? `<small>${esc(what)}</small>` : ''}</span>${end}${chev}</button>`; };
  const note = d => [pending(d) && 'Edits not applied yet', d.unsaved && 'Not saved yet'].filter(Boolean).join('. ');
  const badge = d => { const st = stateOf(d); return `<em class="sp-state ${st}">${st === 'live' ? (isSession(d) ? 'On Train page' : 'Active') : st === 'ready' ? 'Ready' : 'Draft'}</em>`; };
  const item = (d, i) => {
    const name = dName(d), cls = `sp${isLive(d) ? ' live' : ''}`;
    if(isSession(d)) return `<div class="${cls}">${row(d, i, dayOf(d), name, badge(d))}</div>`;       // one session: straight to its page
    const open = pdUnfolded === pdKeyOf(d), days = pdDays(d.plan);
    const acts = (days.length ? '' : `<button onclick="editDraft(DRAFTS[${i}])">Edit</button>`) + mainAct(d, `DRAFTS[${i}]`) + (isLive(d) ? '' : `<button class="bin" onclick="deleteDraft(DRAFTS[${i}])">Delete</button>`);
    return `<div class="${cls}"><button class="sp-row" aria-expanded="${open}" aria-controls="sp-in-${i}" data-split="${i}" onclick="pdUnfold(${i})"><span><b>${esc(name)}</b>${note(d) ? `<small class="pd-pend">${esc(note(d))}</small>` : ''}</span>${badge(d)}${chev}</button>
      <div class="sp-in" id="sp-in-${i}" ${open ? '' : 'hidden'}>${days.map(k => row(d, i, k, pdLabel(d.plan, k))).join('')}
      ${acts ? `<div class="sp-acts">${acts}</div>` : ''}</div></div>`;
  };
  const list = one => ['live', 'ready', 'draft'].map(st => DRAFTS.map((d, i) => isSession(d) === one && stateOf(d) === st ? item(d, i) : '').join('')).join('');
  checkJobs();                                         // answers that came in while I was away
  const acts = actList(), tabs = ['splits', ...(SPLIT ? ['sessions'] : []), ...(acts.length ? ['acts'] : [])], tab = tabs.includes(pdTab) ? pdTab : 'splits', sw = k => `<button role="tab" id="pd-tab-${k}" aria-selected="${tab === k}" aria-controls="pd-sec-${k}" class="${tab === k ? 'active' : ''}" onclick="pdSetTab('${k}')">${{ splits:'Splits', sessions:'Sessions', acts:'Activities' }[k]}</button>`;
  const actRow = a => { const n = actCount(a); return `<div class="sp"><button class="sp-row" onclick="editAct('${a.id}')"><span><b>${esc(a.name)}</b><small>${n ? esc(n[0].toUpperCase() + n.slice(1)) : 'Nothing around it yet'}</small></span>${chev}</button></div>`; };
  root.innerHTML = `
    ${tabs.length > 1 ? `<div class="sesswitch build-switch" role="tablist" aria-label="Build">${tabs.map(sw).join('')}</div>` : ''}
    <div class="slide" id="pd-sec-splits" role="tabpanel" ${tab === 'splits' ? '' : 'hidden'}>
      <div class="pd-title"><h2 class="ex-name">Your splits</h2>${pdNew('split')}</div>
      <div class="sp-list">${list(false)}</div>
    </div>
    ${SPLIT ? `<div class="slide" id="pd-sec-sessions" role="tabpanel" ${tab === 'sessions' ? '' : 'hidden'}>
      <div class="pd-title"><h2 class="ex-name">Additional sessions</h2>${pdNew('session')}</div>
      ${DRAFTS.some(isSession) ? `<div class="sp-list">${list(true)}</div>` : '<p class="ex-detail">Sessions that work alongside whichever split you\'re on, like a morning routine.</p>'}
    </div>` : ''}
    ${acts.length ? `<div class="slide" id="pd-sec-acts" role="tabpanel" ${tab === 'acts' ? '' : 'hidden'}>
      <div class="pd-title"><h2 class="ex-name">Around your activities</h2></div>
      <div class="sp-list">${acts.map(actRow).join('')}</div>
    </div>` : ''}`;
}

// Two names used everywhere: an exercise's "Set/rep" is `detail` ("3 x 6-10"); its "current progression" is `startW`, the
// weight now and the aim ("16kg → aim 18kg each hand"). `progression` = { why, from:{day,sets}, at } says how the coach got it.
function splitProg(s){ const [now, ...aim] = String(s.startW||'').split(/\s*→\s*/); return { now, aim:aim.join(' → ').replace(/^aim\s*/i, '') }; }

// An exercise's type decides what can be entered: measure (reps, sec, min), per (each leg, arm, side, way) and load.
// It lives on the catalogue row; one I've just typed in carries it on the slot (`type`) until the split goes live.
const BANDS = [['yellow','Yellow, 4.5kg'],['green','Green, 9.1kg'],['blue','Blue, 13.6kg'],['black','Black, 18.2kg'],['red','Red, 22.7kg']];
const range = (a, b, step=1) => Array.from({ length:Math.floor((b-a)/step)+1 }, (_,i) => a+i*step);
const AMOUNTS = { reps:[...range(1,20),25,30], sec:[...range(10,60,5),75,90,120], min:range(1,20) };
const UNITS = { reps:'reps', sec:'sec', min:'min' };
const hasType = s => !!EXERCISES[s.exercise]?.measure;
function typeOf(s){ const e = EXERCISES[s.exercise]; return e?.measure ? e : { measure:'reps', per:null, load:null, ...(s.type||{}) }; }
// "3 x 6-8 each leg", "x 10", "45 sec each side", "3 minutes" <-> { n, lo, hi }
function readSR(text, t){
  const m = /^\s*(?:(\d+)\s*(?:x|rounds of)\s*|x\s*)?(\d+)(?:\s*-\s*(\d+))?\s*(sec|min)?/i.exec(text||''); if(!m) return null;
  if((m[4]||'reps').toLowerCase() !== t.measure) return null;
  return { n:+(m[1]||1), lo:+m[2], hi:+(m[3]||m[2]) };
}
function writeSR(v, t, stage){
  const amt = v.lo === v.hi ? `${v.lo}` : `${v.lo}-${v.hi}`, unit = t.measure === 'sec' ? ' sec' : t.measure === 'min' ? (v.hi === 1 ? ' minute' : ' minutes') : '';
  const sets = v.n > 1 || (stage === 'main' && t.measure === 'reps') ? `${v.n} x ` : t.measure === 'reps' ? 'x ' : '';
  return sets + amt + unit + (t.per ? ` each ${t.per}` : '');
}
const cleanSR = (text, t, stage) => { const v = readSR(text, t); return v ? writeSR(v, t, stage) : text; };      // the coach's wording, made to match
// one value of a current progression, as stored: 16, 'bodyweight', '5' (added to bodyweight) or a band colour
function readLoad(text, load){
  text = String(text||'').toLowerCase();
  if(load === 'band') return (BANDS.find(b => text.includes(b[0]))||[''])[0];
  const m = /(\d+(?:\.\d+)?)/.exec(text);
  if(load === 'body') return m ? m[1] : /body|no equip/.test(text) ? '0' : '';
  return m ? m[1] : '';
}
function writeProg(now, aim, load){
  const one = v => v === '' ? '' : load === 'band' ? `${v} band` : load === 'body' ? (+v ? `bodyweight + ${+v}kg` : 'bodyweight') : `${+v}kg`;
  const a = one(now), b = one(aim) === a ? '' : one(aim), end = load === 'hands' && (a || b) ? ' each hand' : '';
  return (a + (b ? `${a ? ' ' : ''}→ aim ${b}` : '')) + end;
}
// a session in words: each part, then its exercises with sets x reps and weight
function pdSummary(plan, day){
  const slots = plan.days[day], parts = STAGES.map(k => [k, slots.filter(s => s.stage === k)]).filter(([,ss]) => ss.length);
  if(!parts.length) return '<p>Nothing in this session yet.</p>';
  const html = parts.map(([k,ss]) => {
    const pr = s => s.log === false ? { now:'', aim:'' } : splitProg(s);
    const prog = s => [pr(s).now, pr(s).aim && 'aim ' + pr(s).aim].filter(Boolean).join(' → ');      // on its own line, under the set/rep
    return `<h4>${esc(plan.stage_labels?.[k] || STAGE_LABEL[k] || k)}</h4>` + (k === 'main'
      ? `<ul>${ss.map(s => `<li><b>${esc(pdName(s))}</b>${s.detail ? ` ${esc(s.detail)}` : ''}${prog(s) ? `<span class="pd-aim">${esc(prog(s))}</span>` : ''}</li>`).join('')}</ul>`
      : `<p>${ss.map(s => esc(pdName(s) + (s.detail ? ` ${s.detail}` : ''))).join(', ')}</p>`);     // warm-ups and stretches: one running line
  });
  // the main lifts are what I look for: warm-up, cool-down and mobility stay folded behind one line
  const at = parts.findIndex(([k]) => k === 'main'), rest = parts.filter(([k]) => k !== 'main');
  if(at < 0 || !rest.length) return html.join('');
  const names = rest.map(([k]) => (plan.stage_labels?.[k] || STAGE_LABEL[k] || k).toLowerCase()).join(' and ');
  return html[at] + `<details class="pd-rest"><summary>${esc(names[0].toUpperCase() + names.slice(1))}</summary>${html.filter((_,i) => i !== at).join('')}</details>`;
}
// what a session trains, in a few words, from its main exercises' muscle groups, in the order they come up
const WORKS = { chest:'chest', back:'back', shoulders:'shoulders', legs:'legs', quads:'legs', hamstrings:'legs', calves:'calves', glutes:'glutes', hips:'hips', core:'core' };
function pdWorks(plan, day){
  const slots = plan.days[day] || [], main = slots.filter(s => s.stage === 'main'), out = [];
  for(const s of main.length ? main : slots){
    const g = EXERCISES[s.exercise]?.groups || [], arm = ['biceps', 'triceps', 'grip'].find(x => g.includes(x));
    const w = g.includes('legs') ? 'legs' : g[0] === 'arms' ? arm || 'arms' : WORKS[g.find(x => WORKS[x])] || (g.includes('mobility') ? 'mobility' : null);
    if(w && !out.includes(w)) out.push(w);
  }
  const text = out.slice(0, 5).join(', '); return text && text[0].toUpperCase() + text.slice(1);
}
// one split unfolded at a time, still open when I come back from one of its sessions
let pdUnfolded = null;
const pdKeyOf = d => isLive(d) ? 'live' : d.id;          // the live split only gets an id once it's edited
function pdUnfold(i){
  const key = pdKeyOf(DRAFTS[i]); pdUnfolded = pdUnfolded === key ? null : key;
  document.querySelectorAll('.sp-row[data-split]').forEach(b => { const on = pdKeyOf(DRAFTS[b.dataset.split]) === pdUnfolded; b.setAttribute('aria-expanded', on); b.nextElementSibling.hidden = !on; });
}
// last modified: stored as plan.edited_at on every change, shown in my local time
function pdWhen(d){
  const t = new Date(d.plan.edited_at || d.created_at);
  return t.toLocaleDateString(undefined,{ day:'numeric', month:'short', year:'numeric' }) + ', ' + t.toLocaleTimeString([],{ hour:'2-digit', minute:'2-digit' });
}
const STAR = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c.9 5.6 4.4 9.1 10 10-5.6.9-9.1 4.4-10 10-.9-5.6-4.4-9.1-10-10 5.6-.9 9.1-4.4 10-10z"/></svg>';
// drafts the coach wrote carry a star and their own colour
const coachTag = d => d.created_by !== 'agent' ? '' : `<em class="coach-tag">${STAR}Coach drafted</em>`;
// a session's name is optional: without one it's Session 1, 2, 3 by its place in the split
const isSession = d => d.plan.kind === 'session';
const pdLabel = (plan, k) => plan.kind === 'session' ? (plan.name||'').trim() || 'New session' : (plan.day_labels?.[k]||'').trim() || 'Session ' + (pdDays(plan).indexOf(k)+1);
const pdDays = plan => (plan.day_order || Object.keys(plan.days)).filter(k => plan.days[k]);

// Day keys end up on saved sessions (session_key), so every new day gets its own: "last time" never mixes two plans.
const pdDayKey = () => 'day-' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
const liveSplit = () => splitOf(PLAN_META);
function splitOf(plan){                                  // just the live plan's split, without what runs alongside it
  const p = clone(plan), keep = p.split ? p.split.days : pdDays(p), pick = o => Object.fromEntries(keep.filter(k => o?.[k]).map(k => [k, o[k]]));
  return { name:p.split?.name, goal:p.split?.goal, days:pick(p.days), day_order:pdDays(p).filter(k => keep.includes(k)), day_labels:pick(p.day_labels), stage_labels:p.stage_labels, ...(p.split?.no_days && { no_days:true }) };
}
let pdCreating = false;
async function newDraft(copy){
  const k = pdDayKey();
  const plan = copy ? liveSplit() : { days:{ [k]:[] }, day_order:[k], day_labels:{}, stage_labels:clone(STAGE_LABEL) };
  plan.name = copy ? `${plan.name || 'My plan'} (copy)` : 'New split';
  await createDraft(plan);
}
async function createDraft(plan){
  if(pdCreating) return; pdCreating = true;            // a double tap makes one draft, not two
  plan.edited_at = plan.published?.at || new Date().toISOString();
  const { data, error } = await db.from('plans').insert({ version:'draft', active:false, created_by:'me', plan }).select('id,note,created_by,created_at,plan').single();
  pdCreating = false;
  if(error) return toast(error.message, true);
  pd = data; pdDay = pdDays(pd.plan)[0]; pdOpen = null; renderDraft();
}
// ---- additional sessions
const liveExtras = () => SPLIT ? pdDays(PLAN_META).filter(k => !SPLIT.days.includes(k)) : [];
// "+ New" by each list's heading: a small pill that opens its choices underneath. Copy shows that list's splits or sessions
// to pick from; the copy starts as a draft of my own.
const pdNew = k => `<div class="pd-new"><button class="pd-pill" aria-expanded="false" aria-controls="pd-new-${k}" aria-label="Create a new ${k}" onclick="pdMenu('${k}')">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>New
    <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
    <div class="pd-new-menu" id="pd-new-${k}" hidden></div></div>`;
function pdChoices(k){
  const one = k === 'session', coach = one ? ['A new additional session', 'drafted by the coach and saved here in Build, under Sessions', 'e.g. 20 minutes, no kit, for hotel days']
    : ['A new split', 'drafted by the coach and saved here in Build', 'e.g. 3 days a week, more upper body, keep my legs fresh for football'];
  return `<button onclick="${one ? 'newSession()' : 'newDraft(false)'}"><b>Start empty</b><small>${one ? 'Pick its exercises yourself' : 'Build it day by day yourself'}</small></button>
    <button onclick="pdCopyList('${k}')"><b>Copy a${one ? ' session' : ' split'}</b><small>Pick one of yours to start from</small></button>
    ${one ? '' : `<button class="coach" onclick="leaveDraft(() => showBuild())"><b>${STAR} Build from my answers</b><small>The coach fits it to your activities and goals</small></button>`}
    <button class="coach" onclick="leaveDraft(() => askAbout(${esc(JSON.stringify(coach[0]))}, ${esc(JSON.stringify(coach[1]))}, ${esc(JSON.stringify(coach[2]))}, null, 'splits'))"><b>${STAR} Draft with the coach</b><small>Say what you want; it saves a draft here</small></button>`;
}
function pdMenu(k, open){
  const m = document.getElementById('pd-new-' + k), b = document.querySelector(`[aria-controls="pd-new-${k}"]`); if(!m) return;
  open = open ?? m.hidden;
  if(open) m.innerHTML = pdChoices(k);
  m.hidden = !open; b.setAttribute('aria-expanded', open);
}
function pdCopyList(k){
  const one = k === 'session', m = document.getElementById('pd-new-' + k), word = { live:one ? 'On your Train page' : 'Active', ready:'Ready', draft:'Draft' };
  const order = ['live','ready','draft'], rows = DRAFTS.map((d, i) => [d, i]).filter(([d]) => isSession(d) === one).sort((a, b) => order.indexOf(stateOf(a[0])) - order.indexOf(stateOf(b[0])))
    .map(([d, i]) => `<button onclick="pdCopy(${i})"><b>${esc(dName(d))}</b><small>${esc(word[stateOf(d)] || '')}</small></button>`).join('');
  m.innerHTML = `<button class="pd-back" onclick="pdMenu('${k}', true)">${backIcon} Copy which ${one ? 'session' : 'split'}?</button>${rows || `<p class="pd-none">No ${one ? 'sessions' : 'splits'} to copy yet.</p>`}`;
  m.querySelector('button:nth-child(2)')?.focus();
}
async function pdCopy(i){
  const d = DRAFTS[i], plan = clone(bodyOf(d.plan));
  if(isSession(d)){                                      // two sessions can both be on the Train page: the copy gets its own day key
    const old = dayOf(d), k = pdDayKey();
    plan.kind = 'session'; plan.days = { [k]:(plan.days[old] || []).map(x => ({ ...x, id:k + x.id.slice(old.length) })) }; plan.day_order = [k]; plan.day_labels = {};
  }
  plan.name = `${dName(d)} (copy)`;
  await createDraft(plan);
}
document.addEventListener('click', e => {                // a tap anywhere else closes an open menu
  if(!e.composedPath().some(n => n.classList?.contains('pd-new'))) for(const k of ['split','session']) if(document.getElementById('pd-new-' + k)?.hidden === false) pdMenu(k, false);
});
function newSession(){
  const k = pdDayKey();
  return createDraft({ kind:'session', name:'', days:{ [k]:[] }, day_order:[k], day_labels:{}, stage_labels:clone(PLAN_META.stage_labels || STAGE_LABEL) });
}
async function editDraft(d, day){
  if(isAct(d)) return editAct(d.id);
  pdTab = isSession(d) ? 'sessions' : 'splits';
  if(pd) await flushDraft();
  if(d.virtual){                                       // live, and edited for the first time: it gets a row of its own
    const plan = { ...d.plan, base:liveBody(d), ready:true, edited_at:new Date().toISOString() }; if(!isSession(d)) plan.live_copy = true;
    const { data, error } = await db.from('plans').insert({ version:'draft', active:false, created_by:'me', plan }).select('id,note,created_by,created_at,plan').single();
    if(error) return toast(error.message, true);
    delete d.virtual; Object.assign(d, data);
  } else if(isLive(d) && !cur && !(await settle(d))) return;
  pd = d; pdDay = day && d.plan.days[day] ? day : pdDays(pd.plan)[0] || null; pdOpen = null; renderDraft();
  if(pd.unsaved) pdSave(true);                         // resend it, keeping the time I actually edited it
}
// from Train: the session that's live, on its page in Build
async function editLive(k){
  const error = await loadDrafts(); if(error) return toast('Couldn\'t open it: ' + error.message, true);
  const d = DRAFTS.find(x => isLive(x) && x.plan.days[k]); if(!d) return toast('That session isn\'t in Build any more', true);
  checkJobs(); return editDraft(d, k);
}
async function deleteDraft(d = pd){
  if(!confirm(`Delete “${dName(d)}”? This can't be undone.`)) return;
  clearTimeout(pdTimer); if(pdPushing) await pdPushing;
  const { error } = await db.from('plans').delete().eq('id', d.id).eq('version','draft').eq('active',false);
  if(error) return toast(error.message, true);
  localStorage.removeItem(PD_LOCAL+d.id); pdDirty = false; pd = null; listDrafts();
}

// ---------------------------------------------------------------- saving: a moment after each change
function pdSave(keepTime){
  if(!keepTime) pd.plan.edited_at = new Date().toISOString();
  pdDirty = true;
  try { localStorage.setItem(PD_LOCAL+pd.id, JSON.stringify({ plan:pd.plan, note:pd.note })); } catch(e){}
  pdStatus('Saving…'); clearTimeout(pdTimer); pdTimer = setTimeout(pushPd, 700);
}
async function pushPd(){
  if(pdPushing) await pdPushing;
  const d = pd; if(!d || !pdDirty) return;
  pdDirty = false;
  const stamp = d.plan.edited_at;
  pdPushing = (async () => {
    const { error } = isAct(d) ? await saveAct(d) : await db.from('plans').update({ plan:d.plan, note:d.note||null }).eq('id', d.id).eq('version','draft').eq('active',false);
    if(error){ if(pd === d){ pdDirty = true; pdStatus('Not saved yet, kept on this device'); } return; }
    d.unsaved = false;
    if(d.plan.edited_at === stamp){ localStorage.removeItem(PD_LOCAL+d.id); if(pd === d) pdStatus(savedText(d)); }
  })();
  await pdPushing; pdPushing = null;
}
async function flushDraft(){ clearTimeout(pdTimer); await pushPd(); }
const savedText = d => isAct(d) && !d.plan.edited_at ? '' : pending(d) ? 'Saved · edits not applied yet' : 'Saved · last modified ' + pdWhen(d);
function pdStatus(t){ const el = document.getElementById('pd-status'); if(el) el.textContent = t; }
window.addEventListener('online', () => { if(pd && pdDirty) pushPd(); });

// ---------------------------------------------------------------- the editor
// Edit and View are two sides of the same draft, on the same session
const ICON = pts => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pts}</svg>`;
const PENCIL = ICON('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'), EYE = ICON('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
      BIN = ICON('<polyline points="4 7 20 7"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>');
const icoBtn = (icon, label, act, cls='') => `<button class="icon-btn ${cls}" aria-label="${esc(label)}" title="${esc(label.split(' ')[0])}" onclick="${act}">${icon}</button>`;
// top line of a draft: back to the list, and Edit / View as icons
const pdHead = m => `<div class="pd-head"><span class="backlink" onclick="showDrafts()">${backIcon} Build</span><div class="pd-mode">${icoBtn(PENCIL, 'Edit', 'editDraft(pd, pdDay)', m==='edit'?'active':'')}${icoBtn(EYE, 'View', 'viewDraft(pd, pdDay)', m==='view'?'active':'')}</div></div>`;
function pdSlots(){ return pd.plan.days[pdDay] || []; }
// small picture: the photo, else my drawing, else the video's still, else a blank tile
function exThumb(id){
  const e = EXERCISES[id] || {}, hide = `onerror="this.style.visibility='hidden'"`;
  const src = e.imgs?.length ? imgSrc(e.imgs[0]) : !e.svgs?.length && e.yt ? `https://i.ytimg.com/vi/${encodeURIComponent(e.yt)}/mqdefault.jpg` : '';
  return `<span class="thumb">${src ? `<img src="${esc(src)}" alt="" loading="lazy" ${hide}>` : e.svgs?.length ? e.svgs[0] : ''}</span>`;
}
// the same picture with an eye on it: tap for the how-to viewer. Nothing to show (an exercise I typed in): just the tile.
function exEye(id){
  const e = EXERCISES[id]; if(!e || !(e.yt || e.imgs?.length || e.svgs?.length || e.cues?.length)) return exThumb(id);
  return `<button class="pd-eye" aria-haspopup="dialog" aria-label="How to do ${esc(e.name)}" onclick="showHow('${esc(id)}')">${exThumb(id)}<i>${EYE}</i></button>`;
}
// The how-to part of a workout card, over the page. ✕, a tap outside or Esc closes it, and I'm back exactly where I was.
function showHow(id){
  const box = document.getElementById('how'), e = exBase(id);
  box.innerHTML = `<div class="how-in"><div class="how-top"><h2 class="ex-name" id="how-name">${esc(e.name)}</h2><button class="icon-btn" aria-label="Close" onclick="closeHow()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button></div>
    ${e.target ? `<div class="target-pill">${esc(e.target)}</div>` : ''}${howTo(e, 'viewer')}</div>`;
  box.showModal(); box.scrollTop = 0;
}
function closeHow(){ const box = document.getElementById('how'); box.innerHTML = ''; if(box.open) box.close(); }      // emptied first, so a video stops at once
function pdName(s){ return s.name || EXERCISES[s.exercise]?.name || s.exercise; }
function renderDraft(){
  view = 'drafts'; setTabs('drafts');
  const p = pd.plan, days = pdDays(p), slots = pdDay ? pdSlots() : [], act = isAct(pd), one = act || isSession(pd);
  const icon = pts => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${pts}</svg>`;
  const busy = pdBusy();
  const card = (s,i) => {
    const open = pdOpen === s.id;
    return `<div class="pd-ex" data-i="${i}">
      <div class="pd-top"><button class="pd-grip" aria-label="Move ${esc(pdName(s))}: drag, or use the arrow keys" onpointerdown="pdGrab(event)" onkeydown="pdKey(event,${i})">${icon('<line x1="5" y1="9" x2="19" y2="9"/><line x1="5" y1="15" x2="19" y2="15"/>')}</button>
        ${exEye(s.exercise)}<button class="pd-name" aria-expanded="${open}" onclick="pdToggle(${i})">${esc(pdName(s))}</button>
        <button class="icon-btn" aria-label="Remove ${esc(pdName(s))}" onclick="pdRemove(${i})">${icon('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>')}</button></div>
      ${act && s.why ? `<p class="pd-from">${esc(s.why)}</p>` : ''}${pdFields(s, i, busy.has(s.id))}
      ${open ? `<div class="form pd-more"><label>Part of the session<select onchange="pdStage(${i},this.value)">${(act ? pdSections() : STAGES).map(k => `<option value="${k}" ${k===s.stage?'selected':''}>${esc(pdStageName(k))}</option>`).join('')}</select></label>
        ${act && s.stage !== 'main' ? '' : `<label>Progression note<textarea rows="2" placeholder="e.g. build every set to 8 with 2 left, then the next dumbbell" oninput="pdSet(${i},'prog',this.value)">${esc(s.prog)}</textarea></label>`}
        <label>Your tips <em>one per line, shown under the form cues</em><textarea rows="3" placeholder="e.g. right leg first&#10;superset with the row" oninput="pdSetTips(${i},this.value)">${esc(cueList(s.tips).join('\n'))}</textarea></label></div>` : ''}
    </div>`;
  };
  // every day has a warm-up, main and cool-down section, even when empty; mobility only shows when it's used
  const quiet = k => act && k === 'main' && !slots.some(s => s.stage === k) && !pdRoutine(k);      // the activity is normally all there is, so adding to it stays folded
  const rows = pdSections().map(k => {
    const cards = slots.map((s,i) => s.stage===k ? card(s,i) : '').join('');
    return `<section class="pd-sec" data-stage="${k}"><div class="pd-stage">${esc(pdStageName(k))}</div>${act && k === 'main' ? actCard() : ''}${act ? pdSuggested(k) : ''}<div class="pd-list">${cards}</div>
      ${act ? '' : pdSuggested(k)}${quiet(k) ? '<details class="pd-rest"><summary>Add something else</summary>' : ''}<div class="pd-adds"><button class="pd-add" onclick="pdPick('${k}')">+ Add to ${esc(pdStageName(k).toLowerCase())}</button>${act || k === 'warmup' || k === 'cooldown' ? `<button class="pd-suggest" ${pdRoutine(k) ? 'disabled' : ''} onclick="askRoutine('${k}')">${STAR} Suggest</button>` : ''}</div>${quiet(k) ? '</details>' : ''}</section>`;
  }).join('');
  document.getElementById('root').innerHTML = `
    ${pdHead('edit')}
    <div class="pd-status" id="pd-status" role="status">${pdDirty ? 'Saving…' : esc(savedText(pd))}</div>
    <div class="slide" style="animation:none">
      ${coachTag(pd)}
      ${act ? `<h2 class="ex-name">${esc(p.name)}</h2>${actTop()}` : `<div class="form">${one ? `<label>Session name<input placeholder="e.g. Pre-run warm-up" value="${esc(p.name)}" oninput="pd.plan.name=this.value; pdSave()"></label>`
        : `<label>Split name<input placeholder="e.g. Upper/Lower split" value="${esc(p.name)}" oninput="pd.plan.name=this.value; pdSave()"></label>
        <label>Goal<textarea rows="2" placeholder="What doing all these sessions gets you" oninput="pd.plan.goal=this.value; pdSave()">${esc(p.goal)}</textarea></label>`}</div>`}
      ${pdDay && (!act || slots.some(s => s.stage === 'main')) ? `<div class="pd-ask"><span>${STAR} Update current progressions</span><button onclick="askProg('session')">This session</button>${one ? '' : `<button onclick="askProg('split')">Whole split</button>`}</div>
        <p class="pd-jobs" id="pd-jobs" role="status">${esc(pdJobText())}</p>
        ${pdChangedBar()}` : ''}
    </div>
    <div class="slide pd-session" style="animation:none">
      ${one ? '' : `<div class="chips pd-days">${days.map((k,i) => `<button class="chip ${k===pdDay?'on':''}" onclick="pdPickDay(${i})">${esc(pdLabel(p,k))}</button>`).join('')}<button class="chip" onclick="pdAddDay()">+ Session</button></div>`}
      ${pdDay ? `
      ${one ? '' : `<div class="form"><label>Session name (optional)<input placeholder="Session ${days.indexOf(pdDay)+1}" value="${esc(p.day_labels?.[pdDay])}" oninput="pdRenameDay(this.value)"></label></div>`}
      ${rows}
      ${one ? '' : `<a class="extra-link" onclick="pdRemoveDay()">Remove this session</a>`}` : '<div class="empty">Add a session to get going.</div>'}
    </div>
    ${pdFoot(true)}`;
}
function pdSet(i, field, v){ const s = pdSlots()[i]; if(v.trim() || field==='detail') s[field] = v; else delete s[field]; pdSave(); }
function pdSetTips(i, v){ const s = pdSlots()[i], t = v.split('\n').map(x => x.trim()).filter(Boolean); if(t.length) s.tips = t; else delete s.tips; pdSave(); }
const pdOpts = (list, v, none) => (none != null ? `<option value="">${none}</option>` : '') + (v !== '' && v != null && !list.some(x => String(x) === String(v)) ? [...list, +v].sort((a,b) => a-b) : list)
  .map(x => `<option value="${x}" ${String(x) === String(v) ? 'selected' : ''}>${x}</option>`).join('');
const pdPick1 = (pairs, v) => pairs.map(([k,l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
function pdFields(s, i, busy){
  const t = typeOf(s), v = readSR(s.detail, t), name = esc(pdName(s)), p = splitProg(s), unit = UNITS[t.measure];
  const type = hasType(s) ? '' : `<div class="pd-type"><p>New exercise: how is it done?</p>
      <label>Counted in<select onchange="pdSetType(${i},'measure',this.value)">${pdPick1([['reps','Reps'],['sec','Seconds'],['min','Minutes']], t.measure)}</select></label>
      <label>Done on<select onchange="pdSetType(${i},'per',this.value)">${pdPick1([['','Both together'],['leg','Each leg'],['arm','Each arm'],['side','Each side'],['way','Each way']], t.per||'')}</select></label>
      <label>Weight<select onchange="pdSetType(${i},'load',this.value)">${pdPick1([['','None'],['hands','Dumbbell in each hand'],['one','One dumbbell'],['stack','Machine or cable'],['plates','Plates'],['bar','Barbell'],['body','Bodyweight'],['band','Band'],['bag','Backpack']], t.load||'')}</select></label></div>`;
  const sr = `<div class="pd-f"><span>Set/rep</span><div class="pd-sr" role="group" aria-label="Set/rep for ${name}">
      <select aria-label="Sets" data-f="n" onchange="pdSetSR(${i})">${pdOpts(range(1,8), v?.n ?? '', '–')}</select><i>${v?.n === 1 ? 'set of' : 'sets of'}</i>
      <select aria-label="${unit}, from" data-f="lo" onchange="pdSetSR(${i})">${pdOpts(AMOUNTS[t.measure], v?.lo ?? '', '–')}</select><i>to</i>
      <select aria-label="${unit}, to" data-f="hi" onchange="pdSetSR(${i})">${pdOpts(AMOUNTS[t.measure].filter(x => !v || x >= v.lo), v?.hi ?? '', '–')}</select>
      <i>${unit}${t.per ? ` <b>each ${t.per}</b>` : ''}</i></div>${s.detail && !v ? `<p class="pd-was">Was “${esc(s.detail)}”</p>` : ''}</div>`;
  if(s.log === false || !t.load) return type + sr;
  const box = (k, label) => {
    const x = readLoad(p[k], t.load);
    if(t.load === 'band') return `<select aria-label="${label}" data-f="${k}" onchange="pdSetProg(${i})">${pdPick1([['',label], ...BANDS], x)}</select>`;
    if(t.load === 'body') return `<select aria-label="${label}" data-f="${k}" onchange="pdSetProg(${i})">${pdPick1([['',label],['0','Bodyweight'], ...[...new Set([2,4,5,6,8,10,12,15,20,25,30, ...(+x ? [+x] : [])])].sort((a,b) => a-b).map(n => [String(n), `+ ${n}kg`])], x)}</select>`;
    return `<input aria-label="${label}, ${LOADS[t.load].unit}" data-f="${k}" type="number" inputmode="decimal" min="0" max="400" step="any" placeholder="${label}" value="${esc(x)}" oninput="pdSetProg(${i})">`;
  };
  const { unit:u, info } = LOADS[t.load], kg = t.load !== 'band' && t.load !== 'body', tidy = writeProg(readLoad(p.now, t.load), readLoad(p.aim, t.load), t.load);
  return type + sr + `<div class="pd-f"><span>Current progression${kg ? ` <em>${u}${info && t.load !== 'hands' ? `, ${info}` : ''}</em>` : ''}</span><div class="pd-prog" role="group" aria-label="Current progression for ${name}">
      ${box('now','Now')}<span aria-hidden="true">→</span>${box('aim','Aim')}
      ${s.stage==='main' ? `<button class="pd-star" aria-label="Ask the coach for ${name}'s current progression" title="Ask the coach" ${busy?'disabled':''} onclick="askProg('exercise',${i})">${STAR}</button>` : ''}</div>
      ${s.startW && tidy.replace(/ (each|per) hand/g,'') !== s.startW.replace(/ (each|per) hand/g,'') ? `<p class="pd-was">Written as “${esc(s.startW)}”</p>` : ''}
      ${busy ? '<p class="pd-from">The coach is working on this one…</p>' : pdFrom(s, i)}</div>`;
}
const pdVal = (i, f) => document.querySelector(`.pd-ex[data-i="${i}"] [data-f="${f}"]`).value;
function pdSetSR(i){
  const s = pdSlots()[i], t = typeOf(s), lo = pdVal(i,'lo') || pdVal(i,'hi'); if(!lo) return;       // sets alone say nothing yet
  const hi = Math.max(+lo, +(pdVal(i,'hi')||lo));
  s.detail = writeSR({ n:+(pdVal(i,'n') || (s.stage === 'main' ? 3 : 1)), lo:+lo, hi }, t, s.stage); pdSave(); renderDraft();
}
function pdSetProg(i){                                  // changed by hand: the coach's reasons no longer apply
  const s = pdSlots()[i], t = typeOf(s), box = document.querySelector(`.pd-ex[data-i="${i}"]`), v = writeProg(pdVal(i,'now'), pdVal(i,'aim'), t.load);
  if(v) s.startW = v; else delete s.startW;
  delete s.progression; box.querySelectorAll('.pd-from, .pd-chg').forEach(e => e.remove()); box.querySelector('.pd-prog').parentNode.querySelector('.pd-was')?.remove(); pdSave();
}
function pdSetType(i, k, v){                           // the same new exercise can sit in several sessions: keep them alike
  const me = pdSlots()[i], type = { ...typeOf(me), [k]:v || null };
  for(const s of Object.values(pd.plan.days).flat().filter(x => x.exercise === me.exercise)){
    const was = readSR(s.detail, typeOf(s)); s.type = { measure:type.measure, per:type.per, load:type.load };
    if(k === 'load'){ delete s.startW; delete s.progression; }
    if(k === 'measure') s.detail = ''; else if(was) s.detail = writeSR(was, type, s.stage);
  }
  pdSave(); renderDraft();
}
function pdFrom(s, i){
  const g = s.progression; if(!g) return '';
  const why = `<p class="pd-from">${esc(g.why || (g.from ? `From ${fmtDay(g.from.day)}: ${g.from.sets}.` : 'No logged sets yet.'))}</p>`;
  return (g.was ? `<div class="pd-chg"><div><s>${esc(g.was.startW || 'nothing set')}</s><b>${esc(s.startW)}</b></div><button onclick="pdRevert(${i})" aria-label="Revert ${esc(pdName(s))} to ${esc(g.was.startW || 'nothing set')}">Revert</button></div>` : '') + why;
}
// ---- what the coach changed: keep it or put it back
const pdChanged = () => Object.values(pd.plan.days).flat().filter(s => s.progression?.was);
function unchange(s){
  const w = s.progression.was;
  if(w.startW) s.startW = w.startW; else delete s.startW;
  if(w.progression) s.progression = w.progression; else delete s.progression;
}
function pdRevert(i){ unchange(pdSlots()[i]); pdSave(); renderDraft(); }
function pdRevertAll(){ const c = pdChanged(); c.forEach(unchange); pdSave(); renderDraft(); toast(`Put back ${c.length} progression${c.length===1?'':'s'}`); }
function pdKeepAll(){ pdChanged().forEach(s => delete s.progression.was); pdSave(); renderDraft(); }
function pdChangedBar(){
  const n = pdChanged().length, here = pdSlots().filter(s => s.progression?.was).length; if(!n) return '';
  return `<div class="pd-chgbar"><span>The coach changed ${n} progression${n===1?'':'s'}${n > here ? `, ${here} in this session` : ''}</span><button onclick="pdKeepAll()">Keep all</button><button class="no" onclick="pdRevertAll()">Revert all</button></div>`;
}

// ---------------------------------------------------------------- current progressions, worked out by the coach
// The coach runs on my Mac, so this leaves it a job (coach_jobs) and copies the answer into the draft when it's ready,
// even if I've left the page in between. An exercise I've changed since asking keeps my version.
let pdJobs = [], pdPollId = null;
const jobsOpen = () => pdJobs.filter(j => j.status === 'pending' || j.status === 'working');
function pdBusy(){ return new Set(jobsOpen().filter(j => j.kind === 'progression' && j.input.draft === pd?.id).flatMap(j => j.input.items.map(x => x.slot))); }
// the coach is offline, or it's not started after a minute, or started but not done after five: the Mac may have gone to sleep halfway
const isWaiting = j => coachOff() && ['pending', 'working'].includes(j.status) || Date.now() - new Date(j.created_at) > ({ pending:60000, working:5*60000 }[j.status] ?? Infinity);
const WAITING = 'Waiting for the coach. It can be offline at times. You can leave this page: your answer will show here when it\'s back.';
function pdJobText(){
  const mine = jobsOpen().filter(j => j.kind === 'progression' && j.input.draft === pd?.id); if(!mine.length) return '';
  const n = pdBusy().size, waiting = mine.every(isWaiting);
  return waiting ? WAITING : `The coach is working out ${n} exercise${n===1?'':'s'} from your logged sets. You can carry on.`;
}
async function askProg(scope, i){
  const busy = pdBusy(), all = scope === 'exercise' ? [pdSlots()[i]] : scope === 'session' ? pdSlots() : pdDays(pd.plan).flatMap(k => pd.plan.days[k]);
  const items = all.filter(s => s.stage === 'main' && s.log !== false && typeOf(s).load && !busy.has(s.id))
    .map(s => ({ slot:s.id, exercise:s.exercise, name:pdName(s), set_rep:s.detail||'', current:s.startW||'', tip:s.prog||'', measure:typeOf(s).measure, per:typeOf(s).per, load:typeOf(s).load }));
  if(!items.length) return toast(busy.size ? 'The coach is already on it' : 'No exercises with a weight to work out', true);
  const { data, error } = await db.from('coach_jobs').insert({ kind:'progression', input:{ draft:pd.id, items } }).select('id,kind,status,input,output,error,created_at').single();
  if(error) return toast('Couldn\'t ask the coach: ' + error.message, true);
  pdJobs.push(data); renderDraft(); pollJobs();
}
function pollJobs(){ clearTimeout(pdPollId); if(jobsOpen().length) pdPollId = setTimeout(checkJobs, 4000); }
async function checkJobs(){
  const had = new Set(pdJobs.map(j => j.id));
  const { data, error } = await db.from('coach_jobs').select('id,kind,status,input,output,error,created_at').in('kind',['progression','routine','alternates']).in('status',['pending','working','done','failed']).order('created_at');      // chat and research look after their own
  if(error) return pollJobs();
  const was = new Map(pdJobs.map(j => [j.id, j.status]));
  if(pdJobs.some(j => j.kind === 'alternates' && !data.some(x => x.id === j.id))) await refreshPlan();      // the bot closed it itself: they're in the live plan
  pdJobs = [...data, ...pdJobs.filter(j => !had.has(j.id) && !data.some(x => x.id === j.id))];      // one asked for while this was loading stays
  for(const j of pdJobs.filter(x => x.status === 'failed' || (x.status === 'done' && x.kind !== 'routine'))) await finishJob(j);
  if(pd && view === 'drafts' && pdJobs.some(j => j.kind === 'routine' && j.input.draft === pd.id && (j.status === 'done' || isWaiting(j)) && (was.get(j.id) !== j.status || isWaiting(j)))) redrawDraft();
  const el = document.getElementById('pd-jobs'); if(el) el.textContent = pdJobText();
  pollJobs();
}
// the live plan changed underneath me: take the new one, without leaving the page. Returns the error, if any.
async function refreshPlan(){
  if(cur) return null;                                 // finishing the session reloads it anyway
  const { data, error } = await db.from('plans').select('id,plan').eq('active', true).limit(1);
  if(error || !data.length || cur) return error || null;
  PLAN_ID = data[0].id; PLAN_META = data[0].plan; PLAN = hydrate(PLAN_META.days); SPLIT = PLAN_META.split || null;
  if(PLAN_META.day_labels) SESSION_LABEL = PLAN_META.day_labels;
  return null;
}
async function finishJob(j){
  if(j.kind === 'alternates'){
    if(j.status === 'done') await refreshPlan();
    const { error } = await db.from('coach_jobs').update({ status:'closed' }).eq('id', j.id); if(error) return;
    pdJobs = pdJobs.filter(x => x.id !== j.id);
    return toast(j.status === 'done' ? `Alternates are ready for ${j.input.split}` : 'The coach couldn\'t add the alternates: ' + (j.error||'try again'), j.status !== 'done');
  }
  const d = pd?.id === j.input.draft ? pd : DRAFTS.find(x => x.id === j.input.draft) || actFor(j.input.draft);
  let n = 0;
  if(j.status === 'done' && d){
    const slots = new Map(Object.values(d.plan.days).flat().map(s => [s.id, s])), asked = new Map(j.input.items.map(x => [x.slot, x]));
    for(const a of j.output||[]){
      const s = slots.get(a.slot), q = asked.get(a.slot);
      if(!s || !q || s.exercise !== q.exercise || (s.detail||'') !== q.set_rep || (s.startW||'') !== q.current) continue;
      const was = { startW:s.startW||'', progression:s.progression||null }; delete was.progression?.was;
      if(a.text) s.startW = a.text;                 // nothing to go on: keep what was there
      s.progression = { why:a.why||'', from:a.from||null, at:new Date().toISOString() }; n++;
      if((s.startW||'') !== was.startW) s.progression.was = was;                   // what it replaced, until I keep or revert it
    }
    if(n && !(await saveOther(d))) return;               // offline: leave the job open and try again later
  }
  const { error } = await db.from('coach_jobs').update({ status:'closed' }).eq('id', j.id);
  if(error) return;
  pdJobs = pdJobs.filter(x => x.id !== j.id);
  if(j.status === 'failed') toast('The coach couldn\'t work that out: ' + (j.error||'try again'), true);
  else if(n) toast(`Updated ${n} current progression${n===1?'':'s'} in ${d.plan.name||'your draft'}`);
  if(pd === d && view === 'drafts') redrawDraft();
}

// ---------------------------------------------------------------- suggested warm-ups and cool-downs
// The coach proposes exercises to suit the session's main lifts. They wait in the section until I add or dismiss them.
const pdRoutine = k => pdJobs.find(j => j.kind === 'routine' && j.input.draft === pd?.id && j.input.day === pdDay && j.input.section === k && j.status !== 'closed' && j.status !== 'failed');
// fresh: a different one from what's there now, so it may use some of the same exercises (an activity's, activity-sessions.js)
async function askRoutine(k, fresh){
  if(pdRoutine(k)) return;
  const act = isAct(pd), main = act ? [{ exercise:pdDay.slice(4), name:pd.plan.name }] : pdSlots().filter(s => s.stage === 'main'), what = pdStageName(k).toLowerCase();
  if(!main.length) return toast(`Add the main exercises first, so the ${what} can suit them`, true);
  const input = { draft:pd.id, day:pdDay, section:k, ...(act && { around:pd.id }), name:act ? pd.plan.name : pdLabel(pd.plan, pdDay), have:pdSlots().filter(s => !fresh || s.stage !== k).map(s => s.exercise), ...(fresh && { replaces:pdSlots().filter(s => s.stage === k).map(s => s.exercise) }),
                  main:main.map(s => ({ exercise:s.exercise, name:pdName(s), set_rep:s.detail||'', current:s.startW||'' })) };
  const { data, error } = await db.from('coach_jobs').insert({ kind:'routine', input }).select('id,kind,status,input,output,error,created_at').single();
  if(error) return toast('Couldn\'t ask the coach: ' + error.message, true);
  pdJobs.push(data); renderDraft(); pollJobs();
}
const pdLeft = j => (j.output||[]).filter(x => !pdSlots().some(s => s.stage === j.input.section && s.exercise === x.exercise));
function pdSuggested(k){
  const j = pdRoutine(k); if(!j) return '';
  if(j.status !== 'done') return `<p class="pd-jobs" role="status">${isWaiting(j) ? WAITING : `The coach is choosing a ${esc(pdStageName(k).toLowerCase())} to suit this session…`}</p>`;
  const left = pdLeft(j), swap = !!j.input.replaces && pdSlots().some(s => s.stage === k);
  return `<div class="pd-sug"><h4>${STAR} Suggested ${esc(pdStageName(k).toLowerCase())}</h4>${(swap ? j.output : left).map(x => `<div class="pd-sugrow">${exEye(x.exercise)}<div><b>${esc(pdName(x))}</b> ${esc(x.detail)}<small>${esc(x.why)}</small></div>
      ${left.includes(x) ? `<button aria-label="Add ${esc(pdName(x))}" onclick="addSuggested('${k}','${esc(x.exercise)}')">Add</button>` : '<em class="pd-have">In yours</em>'}
      <button class="x" aria-label="Remove ${esc(pdName(x))} from the suggestions" title="Remove" onclick="dropSuggested('${k}','${esc(x.exercise)}')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button></div>`).join('')}
    <div class="pd-sugall">${swap ? `<button onclick="useSuggested('${k}')">Replace mine</button>` : ''}${swap && !left.length ? '' : `<button ${swap ? 'class="no" ' : ''}onclick="addSuggested('${k}')">${pdLeft(j).length < (j.input.count||j.output.length) ? (pdLeft(j).length === 1 ? 'Add this one' : `Add these ${pdLeft(j).length}`) : 'Add all'}</button>`}<button class="no" onclick="closeSuggested('${k}')">${swap ? 'Dismiss' : 'Dismiss all'}</button></div></div>`;
}
const actFor = id => { const a = MY_ACTS.find(x => x.id === id); return a && actDraft(a); };      // an activity's weights, when I've left its page
function addSuggested(k, only){
  const j = pdRoutine(k); if(!j) return;
  for(const x of pdLeft(j).filter(x => !only || x.exercise === only)){
    const live = Object.values(PLAN_META.days).flat().find(s => s.stage === k && s.exercise === x.exercise);
    const s = { ...(live ? clone(live) : { log:false }), stage:k, exercise:x.exercise, detail:cleanSR(x.detail, typeOf(x), k), ...(isAct(pd) && { log:k === 'main', why:x.why }) };
    let id = `${pdDay}:${x.exercise}`, n = 2; while(pdSlots().some(o => o.id === id)) id = `${pdDay}:${x.exercise}-${n++}`;
    s.id = id; pdInsert(s);
  }
  pdSave();
  if(pdLeft(j).length) renderDraft(); else closeSuggested(k);
}
// the suggested ones in place of mine; one that's in both keeps my tips
function useSuggested(k){
  const mine = pdSlots().filter(s => s.stage === k); if(!pdRoutine(k) || !confirm(`Replace your ${pdStageName(k).toLowerCase()} (${mine.length} exercise${mine.length === 1 ? '' : 's'}) with this one?`)) return;
  pd.plan.days[pdDay] = pdSlots().filter(s => s.stage !== k); pdOpen = null; addSuggested(k);
  for(const s of pdSlots()){ const was = s.stage === k && mine.find(x => x.exercise === s.exercise); if(was?.tips) s.tips = was.tips; }
  pdSave(); renderDraft();
}
async function dropSuggested(k, ex){                    // not this one: take it off the list, so the rest can be added together
  const j = pdRoutine(k); if(!j) return;
  j.input.count = j.input.count || j.output.length; j.output = j.output.filter(x => x.exercise !== ex);
  if(!(j.input.replaces ? j.output : pdLeft(j)).length) return closeSuggested(k);
  renderDraft();
  await db.from('coach_jobs').update({ output:j.output, input:j.input }).eq('id', j.id);
}
async function closeSuggested(k){
  const j = pdRoutine(k); if(!j) return;
  pdJobs = pdJobs.filter(x => x !== j); renderDraft();
  await db.from('coach_jobs').update({ status:'closed' }).eq('id', j.id);
}
async function saveOther(d){
  if(pd === d){ pdSave(); await flushDraft(); return !pdDirty; }
  d.plan.edited_at = new Date().toISOString();
  if(isAct(d)) return !(await saveAct(d)).error;
  return !(await db.from('plans').update({ plan:d.plan }).eq('id', d.id).eq('version','draft').eq('active',false)).error;
}
function redrawDraft(){                                // never pull a box out from under my typing: wait until I leave it
  const a = document.activeElement;
  if(a && a.matches('#root input, #root textarea')) a.addEventListener('blur', () => setTimeout(() => { if(pd && view === 'drafts') redrawDraft(); }, 150), { once:true });
  else renderDraft();
}

function pdToggle(i){ const id = pdSlots()[i].id; pdOpen = pdOpen === id ? null : id; renderDraft(); }
function pdRemove(i){ const s = pdSlots()[i]; if(!confirm(`Remove ${pdName(s)} from this session?`)) return; pdSlots().splice(i,1); pdSave(); renderDraft(); }
function pdStageName(k){ return pd.plan.stage_labels?.[k] || STAGE_LABEL[k] || k; }
function pdSections(){ return isAct(pd) ? ['warmup', 'main', 'cooldown'] : STAGES.filter(k => k !== 'mobility' || pdSlots().some(s => s.stage === k)); }
function pdSetStage(s, stage){ if(stage === 'main' && s.stage !== 'main') s.log = true; s.stage = stage; }   // main exercises get logged
function pdStage(i, stage){ const [s] = pdSlots().splice(i,1); pdSetStage(s, stage); pdInsert(s); pdSave(); renderDraft(); }
// put exercise i into a section, before the exercise at index `before` (null = at the end of the section)
function pdPlace(i, stage, before){
  const a = pdSlots(), s = a[i], was = a.map(x => x.id + x.stage).join(), next = before==null ? null : a[before];
  const groups = Object.fromEntries(STAGES.map(k => [k, a.filter(x => x !== s && x.stage === k)]));
  pdSetStage(s, stage);
  const g = groups[stage]; g.splice(next ? g.indexOf(next) : g.length, 0, s);
  pd.plan.days[pdDay] = STAGES.flatMap(k => groups[k]);
  if(pdSlots().map(x => x.id + x.stage).join() !== was) pdSave();
  renderDraft();
}
function pdKey(e, i){                                  // the same move from a keyboard
  const d = e.key==='ArrowUp' ? -1 : e.key==='ArrowDown' ? 1 : 0; if(!d) return; e.preventDefault();
  const a = pdSlots(), s = a[i], idx = a.map((x,n) => n).filter(n => a[n].stage === s.stage), at = idx.indexOf(i), secs = pdSections();
  if(at+d >= 0 && at+d < idx.length) pdPlace(i, s.stage, d<0 ? idx[at-1] : idx[at+2] ?? null);
  else {
    const to = secs[secs.indexOf(s.stage)+d]; if(!to) return;
    const first = a.findIndex(x => x.stage === to); pdPlace(i, to, d>0 && first>=0 ? first : null);
  }
  document.querySelector(`.pd-ex[data-i="${pdSlots().indexOf(s)}"] .pd-grip`)?.focus();
}

// Dragging by the handle: the card floats under my finger and a gap shows where it will land, in any section.
// The card itself stays put in the page until I let go, so the browser never loses track of the touch.
let pdDrag = null;
function pdGrab(e){
  if(pdDrag || (e.pointerType === 'mouse' && e.button)) return;
  e.preventDefault();
  const card = e.target.closest('.pd-ex');
  card.classList.add('dragging');                      // folds the opened details away first
  const r = card.getBoundingClientRect(), gap = document.createElement('div');
  gap.className = 'pd-gap'; gap.style.height = r.height+'px'; card.after(gap);
  Object.assign(card.style, { position:'fixed', left:r.left+'px', width:r.width+'px', top:r.top+'px' });
  pdDrag = { card, gap, id:e.pointerId, y:e.clientY, grab:e.clientY - r.top };
  window.addEventListener('pointermove', pdDragMove); window.addEventListener('pointerup', pdDrop); window.addEventListener('pointercancel', pdDrop);
  requestAnimationFrame(pdDragScroll);
}
function pdDragMove(e){ if(pdDrag && e.pointerId === pdDrag.id){ pdDrag.y = e.clientY; pdDragPlace(); } }
function pdDragPlace(){
  const { card, gap, y, grab } = pdDrag;
  card.style.top = (y - grab)+'px';
  const secs = [...document.querySelectorAll('.pd-sec')];
  const sec = secs.filter(s => s.getBoundingClientRect().top <= y).pop() || secs[0], ul = sec.querySelector('.pd-list');
  const next = [...ul.querySelectorAll('.pd-ex')].find(c => { if(c === card) return false; const r = c.getBoundingClientRect(); return y < r.top + r.height/2; });
  if(next ? gap.nextElementSibling !== next : gap.parentNode !== ul || gap !== ul.lastElementChild) ul.insertBefore(gap, next || null);
}
function pdDragScroll(){                               // near the top or bottom edge, the page scrolls along
  if(!pdDrag) return;
  const y = pdDrag.y, edge = 90, by = y < edge ? y - edge : y > innerHeight - edge ? y - innerHeight + edge : 0;
  if(by){ window.scrollBy(0, by/6); pdDragPlace(); }
  requestAnimationFrame(pdDragScroll);
}
function pdDrop(e){
  if(!pdDrag || e.pointerId !== pdDrag.id) return;
  const { card, gap } = pdDrag; pdDrag = null;
  window.removeEventListener('pointermove', pdDragMove); window.removeEventListener('pointerup', pdDrop); window.removeEventListener('pointercancel', pdDrop);
  if(e.type === 'pointercancel' || !gap.isConnected) return pd && view === 'drafts' ? renderDraft() : null;    // interrupted: back where it was
  let next = gap.nextElementSibling; if(next === card) next = card.nextElementSibling;
  pdPlace(+card.dataset.i, gap.closest('.pd-sec').dataset.stage, next ? +next.dataset.i : null);
}
// goes in with the rest of its part of the session, e.g. a new main lift lands before the cool-down
function pdInsert(s){
  const a = pdSlots(), rank = x => STAGES.indexOf(x.stage);
  let at = a.length; while(at > 0 && rank(a[at-1]) > rank(s)) at--;
  a.splice(at, 0, s);
}

function pdPickDay(i){ pdDay = pdDays(pd.plan)[i]; pdOpen = null; renderDraft(); }
function pdAddDay(){
  const p = pd.plan, order = pdDays(p), k = pdDayKey(); p.days[k] = []; p.day_order = order.concat(k);
  pdDay = k; pdOpen = null; pdSave(); renderDraft();
}
function pdRenameDay(v){
  (pd.plan.day_labels = pd.plan.day_labels||{})[pdDay] = v;
  const chip = document.querySelector('.pd-days .chip.on'); if(chip) chip.textContent = pdLabel(pd.plan, pdDay);   // not a re-render: I'm typing
  pdSave();
}
function pdRemoveDay(){
  const p = pd.plan, label = pdLabel(p, pdDay);
  if(!confirm(`Remove ${label} and its ${pdSlots().length} exercises from this draft?`)) return;
  p.day_order = pdDays(p).filter(k => k !== pdDay); delete p.days[pdDay]; if(p.day_labels) delete p.day_labels[pdDay];
  pdDay = p.day_order[0] || null; pdOpen = null; pdSave(); renderDraft();
}

// ---------------------------------------------------------------- view: the draft on the real session cards, nothing logged
async function viewDraft(d, day){
  pdTab = isAct(d) ? 'acts' : isSession(d) ? 'sessions' : 'splits';
  if(pd) await flushDraft();
  pd = d; pdDay = day && d.plan.days[day] ? day : pdDays(d.plan)[0] || null; pdOpen = null; renderView();
}
function pdViewDay(i){ pdDay = pdDays(pd.plan)[i]; renderView(); }
function renderView(){
  const p = pd.plan, days = pdDays(p);
  startPreview({
    items: isAct(pd) ? actItems(pdDay.slice(4), routineOf(pd)) : pdDay ? hydrate({ x:STAGES.flatMap(k => pdSlots().filter(s => s.stage === k)) }).x : [],
    head: `${pdHead('view')}
      <div class="pv-head">${coachTag(pd)}<h2 class="ex-name">${esc(p.name||(isSession(pd) ? 'New session' : 'Untitled'))}</h2>${p.goal ? `<p class="ex-detail">${esc(p.goal)}</p>` : ''}
      ${isSession(pd) || isAct(pd) ? '' : `<div class="chips">${days.map((k,i) => `<button class="chip ${k===pdDay?'on':''}" onclick="pdViewDay(${i})">${esc(pdLabel(p,k))}</button>`).join('')}</div>`}</div>`,
    foot: pdFoot(false),
  });
}

// ---------------------------------------------------------------- going live: switch, update, add to or take off the Train page
// Each makes a new version of the live plan; the old one stays in `plans`, switched off.
let pdBusyLive = false;
async function withLive(d, fn){
  if(pdBusyLive) return;
  if(cur) return toast('Finish or discard your open session first', true);     // its cards come from the live plan
  if(pd) await flushDraft();
  if(d.unsaved || (pd === d && pdDirty)) return toast('This isn\'t saved yet. Try again when you\'re online', true);
  pdBusyLive = true;
  try { const e = await refreshPlan(); if(e) throw e; await fn(); }            // start from what's live now, the coach may have changed it
  catch(e){ toast('Nothing was changed: ' + e.message, true); } finally { pdBusyLive = false; }
}
const names = (p, ks) => ks.map(k => pdLabel(p,k)).join(', ');
// after going live my copy is exactly what's live, ready to be edited again
async function matchLive(d, plan){
  const body = bodyOf(isSession(d) ? { ...d.plan, name:d.plan.name.trim(), days:{ [dayOf(d)]:plan.days[dayOf(d)] } } : splitOf(plan));
  const p = { ...d.plan, ...clone(body), base:clone(body), ready:true }; delete p.live_copy; delete p.published;
  d.plan = p; await putRow(d);
}
async function askAlts(inputs){                         // the coach writes them straight into the live plan, so it carries on if I close the app
  let bad = null;
  for(const input of inputs){
    const { data, error } = await db.from('coach_jobs').insert({ kind:'alternates', input }).select('id,kind,status,input,output,error,created_at').single();
    if(error) bad = error; else pdJobs.push(data);
  }
  if(inputs.length > (bad ? 1 : 0)) pollJobs();
  return !inputs.length ? '' : bad ? ' The coach couldn\'t be asked for alternates.' : ' The coach is updating the alternates.';
}
// Ready → Active, or a ready session onto the Train page
// sure: I've just looked at it and said yes (build-split.js)
const useDraft = (d, sure) => withLive(d, async () => {
  if(gaps(d).length){ if(await askDemote(d)){ pd = null; listDrafts(); } else editDraft(d); return; }
  if(isSession(d) && !SPLIT) return toast('Make a split first. Additional sessions go beside it', true);
  const one = isSession(d), name = dName(d), act = DRAFTS.find(x => !isSession(x) && !x.virtual && isLive(x)), was = SPLIT ? SPLIT.days : pdDays(PLAN_META);
  const stay = pdDays(PLAN_META).filter(k => !was.includes(k) && !d.plan.days[k]);
  if(!sure && !confirm((one ? [`Add ${name} to your Train page?`, 'Your split stays as it is.']
    : [`Switch to “${name}”?`, `Sessions: ${names(d.plan, pdDays(d.plan))}.`, was.length ? `“${SPLIT?.name || 'My plan'}” (${names(PLAN_META, was)}) goes back to Ready with the weights you've reached, so you can switch back.` : '',
       act && pending(act) ? 'Your edits to it that aren\'t applied yet are kept as a separate draft.' : '',
       stay.length ? `Your additional sessions stay: ${names(PLAN_META, stay)}.` : '']).filter(Boolean).join('\n\n'))) return;
  const plan = one ? withSession(clone(d.plan)) : withExtras(clone(d.plan), d.id);
  await goLive(plan, one ? `Added ${name} to the Train page` : `Switched to “${name}”`, !one, one || !was.length ? null : () => keepLiveSplit());      // a first split has nothing to keep
  await matchLive(d, plan);
  const alts = await askAlts([one ? { split:name, session:dayOf(d) } : { split:name }]);
  pd = null; await loadAll(); toast(`${name} is ${one ? 'on your Train page' : 'now your split'}.${alts}`);
});
// my edits to what's live now
const updateLive = d => withLive(d, async () => {
  const one = isSession(d), name = dName(d);
  if(!(await settle(d))) return;
  if(!pending(d)){ toast('There are no edits to apply'); return pd === d && view === 'drafts' ? renderDraft() : null; }
  const g = gaps(d);
  if(g.length){ const r = await ask('Can\'t update yet', `<p>What's on your Train page carries on unchanged. What's missing from your edits:</p>${gapList(g)}`, [['', 'Close'], ['edit', 'Edit', 'go']]); if(r === 'edit' && !(pd === d && view === 'drafts')) editDraft(d); return; }
  if(!confirm(`Update ${name} with your edits?`)) return;
  const plan = one ? withSession(clone(d.plan)) : withExtras(clone(d.plan), d.id), need = altsNeeded(PLAN_META, plan);
  await goLive(plan, `Updated “${name}”`, false);
  await matchLive(d, plan);
  const alts = await askAlts([need.keep.length && { slots:need.keep, keep:true }, need.fresh.length && { slots:need.fresh, keep:false }].filter(Boolean));
  pd = null; await loadAll(); toast(`${name} is updated.${alts}`);
});
// an additional session off the Train page: it waits under Ready
const takeOff = d => withLive(d, async () => {
  const k = dayOf(d), name = pdLabel(PLAN_META,k);
  if(!confirm(`Take ${name} off your Train page?\n\nIt stays in Build, under Sessions, so you can put it back.`)) return;
  if(!(await settle(d))) return;
  const p = { ...clone(d.plan), ...(d.virtual ? liveBody(d) : {}), edited_at:new Date().toISOString() }; delete p.base; delete p.published;
  p.ready = !missing(p, () => name, pdName).length;
  if(d.virtual) must(await db.from('plans').insert({ version:'draft', active:false, created_by:'me', plan:p }));
  else must(await db.from('plans').update({ plan:p }).eq('id', d.id).eq('version','draft'));
  const plan = clone(PLAN_META); plan.day_order = pdDays(plan).filter(x => x !== k); delete plan.days[k]; if(plan.day_labels) delete plan.day_labels[k];
  await goLive(plan, `Took ${name} off the Train page`, false);
  pd = null; await loadAll(); toast(`${name} is off your Train page`); listDrafts();
});
function withExtras(p, draft){                               // the new split, plus the live sessions that aren't part of the old one
  const live = clone(PLAN_META), order = pdDays(live), days = pdDays(p), old = SPLIT ? SPLIT.days : order;
  const extra = order.filter(k => !old.includes(k) && !p.days[k]), at = order.findIndex(k => old.includes(k));
  const before = extra.filter(k => order.indexOf(k) < at), after = extra.filter(k => !before.includes(k));
  const labels = Object.fromEntries(days.map(k => [k, pdLabel(p,k)])), kept = {};
  for(const k of extra){ kept[k] = live.days[k]; labels[k] = live.day_labels?.[k] || k; }
  return { name:p.name, split:{ name:p.name||'Untitled', goal:p.goal||'', days, draft, ...(p.no_days && { no_days:true }) }, days:{ ...p.days, ...kept },
           day_order:[...before, ...days, ...after], day_labels:labels, stage_labels:p.stage_labels || live.stage_labels };
}
// Before switching: the split I'm leaving goes back to Ready as it is now, with the weights I've reached. Edits I never
// applied stay behind as a draft of their own. Returns how to undo it.
async function keepLiveSplit(){
  const act = DRAFTS.find(x => !isSession(x) && !x.virtual && isLive(x)), live = { ...liveSplit(), ready:true, edited_at:new Date().toISOString() };
  live.name = live.name || 'My plan';
  const undo = [], put = async (d, plan) => { const old = d.plan; must(await db.from('plans').update({ plan }).eq('id', d.id).eq('version','draft')); undo.push(() => db.from('plans').update({ plan:old }).eq('id', d.id).eq('version','draft')); };
  const back = async () => { for(const u of undo) await u(); };
  try {
    if(act && !pending(act)) await put(act, live);
    else {
      const kept = must(await db.from('plans').insert({ version:'draft', active:false, created_by:'me', plan:live }).select('id').single());
      undo.push(() => db.from('plans').delete().eq('id', kept.id).eq('version','draft'));
      if(act){ await syncLive(act, {}); const p = clone(act.plan); delete p.base; delete p.live_copy; delete p.published; await put(act, { ...p, name:`${dName(act)} (my edits)`, ready:false }); }
    }
  } catch(e){ await back(); throw e; }
  return back;
}
function withSession(p){                               // the live plan with this one additional session added or replaced
  const live = clone(PLAN_META), k = pdDays(p)[0];
  live.day_order = pdDays(live); if(!live.days[k]) live.day_order.push(k);
  live.days[k] = p.days[k]; (live.day_labels = live.day_labels||{})[k] = p.name.trim();
  return live;
}
const must = r => { if(r.error) throw new Error(r.error.message); return r.data; };
// Make `plan` the live one as a new version. A new split is a new major version, a changed additional session a minor one.
async function goLive(plan, note, major, keep){
  const all = must(await db.from('plans').select('id,version,active')), old = all.find(x => x.active);
  const vs = all.map(x => (/^v(\d+)\.(\d+)/.exec(x.version)||[]).slice(1).map(Number)).filter(v => v.length), top = Math.max(0, ...vs.map(v => v[0]));
  if(old && old.id !== PLAN_ID) throw new Error('the coach has just updated your plan. Try again');
  const version = major ? `v${top+1}.0.0` : `v${top}.${Math.max(0, ...vs.filter(v => v[0] === top).map(v => v[1])) + 1}.0`;
  const typed = new Map();                             // exercises I typed in join the catalogue
  for(const s of Object.values(plan.days).flat()){
    const t = typeOf(s), kind = { measure:t.measure, per:t.per, load:t.load };
    if(!EXERCISES[s.exercise]) typed.set(s.exercise, { id:s.exercise, name:s.name || s.exercise, source:'me', ...kind });
    else if(s.type && !hasType(s)) must(await db.from('exercises').update(kind).eq('id', s.exercise));                 // an older one of mine, now typed
    delete s.name; delete s.type; if(s.progression) delete s.progression.was;
  }
  if(typed.size) must(await db.from('exercises').upsert([...typed.values()], { onConflict:'user_id,id', ignoreDuplicates:true }));
  const row = must(await db.from('plans').insert({ version, active:false, created_by:'me', note, plan }).select('id').single());
  const undoKeep = keep ? await keep() : null;
  // only one plan can be active: switch the old one off, the new one on, and put the old one back if that fails
  if(old) must(await db.from('plans').update({ active:false }).eq('id', old.id));
  const on = await db.from('plans').update({ active:true }).eq('id', row.id);
  if(on.error){
    const undo = old ? await db.from('plans').update({ active:true }).eq('id', old.id) : {};
    if(!undo.error){ await db.from('plans').delete().eq('id', row.id); if(undoKeep) await undoKeep(); }
    throw new Error(undo.error ? 'your plan was left switched off. Publish again when you\'re online' : on.error.message);
  }
  return version;
}
// ---------------------------------------------------------------- adding exercises, through the app's picker
function pdPick(stage){
  const used = new Set(Object.values(PLAN_META.days).flat().filter(s => s.stage === stage).map(s => s.exercise));
  showPicker({ add:(ex, slot) => pdAdd(ex, slot, stage), back:'renderDraft()', title:`Add to ${pdStageName(stage).toLowerCase()}`,
               first:x => used.has(exKey(x.ex)) });    // what my live plan uses in this section comes up first
}
function pdAdd(ex, slotId, stage){
  // already in this part of my live plan: bring its sets, weight, tips and swaps along. Otherwise it starts blank.
  const k = exKey(ex), live = Object.values(PLAN_META.days).flat().filter(s => s.stage === stage);
  const same = live.find(s => s.exercise === k && s.id === slotId) || live.find(s => s.exercise === k);
  const s = same ? clone(same) : { stage, detail:'', log:stage === 'main', exercise:k };
  if(!EXERCISES[k]) s.name = ex.name;                  // a new one I typed in: not in the catalogue yet
  let id = `${pdDay}:${k}`, n = 2; while(pdSlots().some(x => x.id === id)) id = `${pdDay}:${k}-${n++}`;
  s.id = id; pdInsert(s); pdSave(); renderDraft(); toast(`Added ${ex.name}`);
}
