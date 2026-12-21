// Draft splits: build a plan in the app, save it, come back to it. A draft is a `plans` row that is never active:
// version 'draft', created_by 'me' or 'agent' (the coach), and `plan` in the same format as the live plan plus
// { name, goal, edited_at }. A draft is one split: a named set of sessions that together serve one goal.
// A draft with kind 'session' is one additional session (Morning, Home, or a new one) instead: publishing it adds or updates
// just that session. Sessions outside the split are never part of a split's draft and stay put when one is published.
// Only publishDraft() changes the live plan. Loaded before app.js; uses its globals at run time.
/* global db, imgSrc, PLAN_META, EXERCISES, STAGE_LABEL, fmtDay, esc, slugify, exKey, toast, setTabs, backIcon, showPicker */
let DRAFTS = [], pd = null;            // pd = the open draft row: { id, note, created_by, plan }
let pdDay = null, pdOpen = null;       // the day on screen, and the exercise (slot id) opened for more detail
let pdTimer = null, pdPushing = null, pdDirty = false;
const PD_LOCAL = 'gym-plandraft-';
const STAGES = ['mobility', 'warmup', 'main', 'cooldown'];
const clone = x => JSON.parse(JSON.stringify(x));

function readPdLocal(id){ try { return JSON.parse(localStorage.getItem(PD_LOCAL+id) || 'null'); } catch(e){ return null; } }

async function loadDrafts(){
  const { data, error } = await db.from('plans').select('id,note,created_by,created_at,plan').eq('version','draft').eq('active',false).order('created_at',{ascending:false});
  if(error) return error;
  DRAFTS = data;
  for(const d of DRAFTS){                              // edits that never reached the server (offline) win if newer
    const l = readPdLocal(d.id);
    if(l && (l.plan.edited_at||'') > (d.plan.edited_at||'')) Object.assign(d, { plan:l.plan, note:l.note, unsaved:true });
  }
  DRAFTS.sort((a,b) => (b.plan.edited_at||b.created_at).localeCompare(a.plan.edited_at||a.created_at));
}
// the draft my live split came from, and whether I've changed it since
const isLive = d => isSession(d) ? !!d.plan.published && !!PLAN_META.days[pdDays(d.plan)[0]] : !!SPLIT?.draft && SPLIT.draft === d.id;
const editedSince = d => (d.plan.edited_at||'') > (d.plan.published?.at||'');

// Home page: switch to another split. Opens under the split's name.
async function toggleSwitch(){
  const box = document.getElementById('switch'), btn = document.getElementById('switch-btn'), open = box.hidden;
  box.hidden = !open; btn.setAttribute('aria-expanded', open); btn.textContent = open ? 'Close' : 'Switch';
  if(!open) return;
  box.innerHTML = '<p>Loading&hellip;</p>';
  const error = await loadDrafts(); if(!box.isConnected) return;
  if(error){ box.innerHTML = `<p>Couldn't load your splits. ${esc(error.message)}</p>`; return; }
  const row = (d,i) => isSession(d) || (isLive(d) && !editedSince(d)) ? '' : `<button class="pick" onclick="publishDraft(DRAFTS[${i}])">${coachTag(d)}<span>${esc(d.plan.name||'Untitled')}</span>
    <small>${esc(isLive(d) ? 'The split you\'re on, with your newer edits' : pdDays(d.plan).map(k => pdLabel(d.plan,k)).join(', '))}</small></button>`;
  const rows = DRAFTS.map(row).join('');
  box.innerHTML = `<div class="pick-list">${rows || '<p>No other splits yet.</p>'}</div>`;
}
async function showDrafts(){
  if(pd) await flushDraft();
  view = 'drafts'; setTabs('drafts'); pd = null;
  const root = document.getElementById('root');
  root.innerHTML = '<div class="loading">Loading&hellip;</div>';
  const error = await loadDrafts();
  if(view !== 'drafts' || pd) return;                  // I've moved on while it loaded
  if(error){ root.innerHTML = `<div class="empty">Couldn't load your drafts.<br>${esc(error.message)}</div>`; return; }
  const item = (d,i) => {
    const days = pdDays(d.plan), n = days.reduce((t,k) => t + d.plan.days[k].length, 0);
    const sub = [isSession(d) ? '' : `${days.length} session${days.length===1?'':'s'}`, `${n} exercise${n===1?'':'s'}`,
                 isLive(d) ? (editedSince(d) ? 'live now, edited since' : 'live now') : '', d.unsaved ? 'not saved yet' : ''].filter(Boolean).join(' · ');
    return `<div class="pd-item"><button class="pick" onclick="viewDraft(DRAFTS[${i}])">${coachTag(d)}<span>${esc(d.plan.name||(isSession(d) ? 'New session' : 'Untitled'))}</span><small>${esc(sub)}</small><small>Last modified ${esc(pdWhen(d))}</small></button>
      ${days.length ? `<div class="pd-subs">${days.map((k,j) => `<button aria-expanded="false" aria-controls="sum-${i}-${j}" data-i="${i}" data-day="${esc(k)}" onclick="pdExpand(this)"><span>${esc(pdLabel(d.plan,k))}</span><small>${d.plan.days[k].length} exercise${d.plan.days[k].length===1?'':'s'}</small><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg></button>
        <div class="pd-sum" id="sum-${i}-${j}" hidden>${pdSummary(d.plan,k)}</div>`).join('')}</div>` : ''}
      <div class="pd-acts">${icoBtn(EYE, 'View ' + (d.plan.name||'Untitled'), `viewDraft(DRAFTS[${i}], pdExpanded(${i}))`)}${icoBtn(PENCIL, 'Edit ' + (d.plan.name||'Untitled'), `editDraft(DRAFTS[${i}], pdExpanded(${i}))`)}<button class="pub" onclick="publishDraft(DRAFTS[${i}])">Publish</button>
      ${icoBtn(BIN, 'Delete ' + (d.plan.name||'Untitled'), `deleteDraft(DRAFTS[${i}])`, 'bin')}</div></div>`;
  };
  const list = f => DRAFTS.map((d,i) => f(d) ? item(d,i) : '').join('');
  const rows = list(d => !isSession(d)), sessions = list(d => isSession(d) && (!isLive(d) || editedSince(d)));
  const liveRow = k => `<div class="pd-live"><span>${esc(pdLabel(PLAN_META,k))}<small>${PLAN_META.days[k].length} exercises</small></span>${icoBtn(PENCIL, 'Edit ' + pdLabel(PLAN_META,k), `editLiveSession('${k}')`)}${icoBtn(BIN, 'Remove ' + pdLabel(PLAN_META,k), `removeLiveSession('${k}')`)}</div>`;
  checkJobs();                                         // answers that came in while I was away
  root.innerHTML = `
    <div class="slide">
      <h2 class="ex-name">Draft splits</h2>
      <p class="ex-detail">Splits you're working on. Your live one only changes when you publish.</p>
      <div class="pick-list">${rows || '<div class="empty">No drafts yet.</div>'}</div>
      <div class="or"><span>new draft</span></div>
      <div class="finish"><button class="go" onclick="newDraft(false)">Start empty</button></div>
      <div class="finish"><button class="alt" onclick="newDraft(true)">Copy my current split</button></div>
    </div>
    ${SPLIT ? `<div class="slide home-more">
      <h2 class="ex-name">Additional sessions</h2>
      <p class="ex-detail">These stay on your home page whichever split you're on.</p>
      ${sessions ? `<div class="pick-list" style="margin-bottom:12px">${sessions}</div>` : ''}
      ${liveExtras().map(liveRow).join('')}
      <div class="finish"><button class="alt" onclick="newSession()">Draft new session</button></div>
    </div>` : ''}`;
}

// Two names used everywhere: an exercise's "Set/rep" is `detail` ("3 x 6-10"); its "current progression" is `startW`, the
// weight now and the aim ("16kg → aim 18kg each hand"). `progression` = { why, from:{day,sets}, at } says how the coach got it.
function splitProg(s){ const [now, ...aim] = String(s.startW||'').split(/\s*→\s*/); return { now, aim:aim.join(' → ').replace(/^aim\s*/i, '') }; }

// An exercise's type decides what can be entered: measure (reps, sec, min), per (each leg, arm, side, way) and load.
// It lives on the catalogue row; one I've just typed in carries it on the slot (`type`) until the draft is published.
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
// one summary open at a time; View and Edit then go to the session that's open
function pdExpand(btn){
  const open = btn.getAttribute('aria-expanded') !== 'true';
  document.querySelectorAll('.pd-subs button').forEach(b => {
    const on = open && b === btn; b.setAttribute('aria-expanded', on); b.nextElementSibling.hidden = !on;
  });
}
const pdExpanded = i => document.querySelector(`.pd-subs button[aria-expanded="true"][data-i="${i}"]`)?.dataset.day;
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
function liveSplit(){                                  // just the live plan's split, without what runs alongside it
  const p = clone(PLAN_META), keep = p.split ? p.split.days : pdDays(p), pick = o => Object.fromEntries(keep.filter(k => o?.[k]).map(k => [k, o[k]]));
  return { name:p.split?.name, goal:p.split?.goal, days:pick(p.days), day_order:pdDays(p).filter(k => keep.includes(k)), day_labels:pick(p.day_labels), stage_labels:p.stage_labels };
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
function newSession(){
  const k = pdDayKey();
  return createDraft({ kind:'session', name:'', days:{ [k]:[] }, day_order:[k], day_labels:{}, stage_labels:clone(PLAN_META.stage_labels || STAGE_LABEL) });
}
// edit one that's on the home page: its draft follows the live version, unless it holds edits I haven't published
async function editLiveSession(k){
  const d = DRAFTS.find(x => isSession(x) && pdDays(x.plan)[0] === k), at = new Date().toISOString();
  if(d && editedSince(d)) return editDraft(d);
  const plan = { kind:'session', name:pdLabel(PLAN_META,k), days:{ [k]:clone(PLAN_META.days[k]) }, day_order:[k], day_labels:{}, stage_labels:clone(PLAN_META.stage_labels || STAGE_LABEL), published:{ at }, edited_at:at };
  if(!d) return createDraft(plan);
  d.plan = plan; editDraft(d);
}
async function removeLiveSession(k){
  if(pdPublishing) return;
  if(cur) return toast('Finish or discard your open session first', true);
  const name = pdLabel(PLAN_META,k);
  if(!confirm(`Remove ${name} from your home page?\n\nEverything you've logged for it stays in your history.`)) return;
  const plan = clone(PLAN_META); plan.day_order = pdDays(plan).filter(x => x !== k); delete plan.days[k]; if(plan.day_labels) delete plan.day_labels[k];
  pdPublishing = true;
  try { await goLive(plan, `Removed ${name}`, false); await loadAll(); toast(`${name} removed`); showDrafts(); }
  catch(e){ toast('Not removed: ' + e.message, true); } finally { pdPublishing = false; }
}
function openDraft(i){ editDraft(DRAFTS[i]); }
function editDraft(d, day){
  pd = d; pdDay = day && d.plan.days[day] ? day : pdDays(pd.plan)[0] || null; pdOpen = null; renderDraft();
  if(pd.unsaved) pdSave(true);                         // resend it, keeping the time I actually edited it
}
async function deleteDraft(d = pd){
  if(!confirm(`Delete the draft “${d.plan.name||'Untitled'}”? This can't be undone.`)) return;
  clearTimeout(pdTimer); if(pdPushing) await pdPushing;
  const { error } = await db.from('plans').delete().eq('id', d.id).eq('version','draft').eq('active',false);
  if(error) return toast(error.message, true);
  localStorage.removeItem(PD_LOCAL+d.id); pdDirty = false; pd = null; showDrafts();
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
    const { error } = await db.from('plans').update({ plan:d.plan, note:d.note||null }).eq('id', d.id).eq('version','draft').eq('active',false);
    if(error){ if(pd === d){ pdDirty = true; pdStatus('Not saved yet, kept on this device'); } return; }
    d.unsaved = false;
    if(d.plan.edited_at === stamp){ localStorage.removeItem(PD_LOCAL+d.id); if(pd === d) pdStatus('Saved · last modified ' + pdWhen(d)); }
  })();
  await pdPushing; pdPushing = null;
}
async function flushDraft(){ clearTimeout(pdTimer); await pushPd(); }
function pdStatus(t){ const el = document.getElementById('pd-status'); if(el) el.textContent = t; }
window.addEventListener('online', () => { if(pd && pdDirty) pushPd(); });

// ---------------------------------------------------------------- the editor
// Edit and View are two sides of the same draft, on the same session
const ICON = pts => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pts}</svg>`;
const PENCIL = ICON('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'), EYE = ICON('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
      BIN = ICON('<polyline points="4 7 20 7"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>');
const icoBtn = (icon, label, act, cls='') => `<button class="icon-btn ${cls}" aria-label="${esc(label)}" title="${esc(label.split(' ')[0])}" onclick="${act}">${icon}</button>`;
// top line of a draft: back to the list, and Edit / View as icons
const pdHead = m => `<div class="pd-head"><span class="backlink" onclick="showDrafts()">${backIcon} Draft splits</span><div class="pd-mode">${icoBtn(PENCIL, 'Edit', 'editDraft(pd, pdDay)', m==='edit'?'active':'')}${icoBtn(EYE, 'View', 'viewDraft(pd, pdDay)', m==='view'?'active':'')}</div></div>`;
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
  const p = pd.plan, days = pdDays(p), slots = pdDay ? pdSlots() : [], one = isSession(pd);
  const icon = pts => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${pts}</svg>`;
  const busy = pdBusy();
  const card = (s,i) => {
    const open = pdOpen === s.id;
    return `<div class="pd-ex" data-i="${i}">
      <div class="pd-top"><button class="pd-grip" aria-label="Move ${esc(pdName(s))}: drag, or use the arrow keys" onpointerdown="pdGrab(event)" onkeydown="pdKey(event,${i})">${icon('<line x1="5" y1="9" x2="19" y2="9"/><line x1="5" y1="15" x2="19" y2="15"/>')}</button>
        ${exEye(s.exercise)}<button class="pd-name" aria-expanded="${open}" onclick="pdToggle(${i})">${esc(pdName(s))}</button>
        <button class="icon-btn" aria-label="Remove ${esc(pdName(s))}" onclick="pdRemove(${i})">${icon('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>')}</button></div>
      ${pdFields(s, i, busy.has(s.id))}
      ${open ? `<div class="form pd-more"><label>Part of the session<select onchange="pdStage(${i},this.value)">${STAGES.map(k => `<option value="${k}" ${k===s.stage?'selected':''}>${esc(pdStageName(k))}</option>`).join('')}</select></label>
        <label>Tip<textarea rows="3" placeholder="e.g. superset with the row" oninput="pdSet(${i},'prog',this.value)">${esc(s.prog)}</textarea></label></div>` : ''}
    </div>`;
  };
  // every day has a warm-up, main and cool-down section, even when empty; mobility only shows when it's used
  const rows = pdSections().map(k => {
    const cards = slots.map((s,i) => s.stage===k ? card(s,i) : '').join('');
    return `<section class="pd-sec" data-stage="${k}"><div class="pd-stage">${esc(pdStageName(k))}</div><div class="pd-list">${cards}</div>
      ${pdSuggested(k)}<div class="pd-adds"><button class="pd-add" onclick="pdPick('${k}')">+ Add to ${esc(pdStageName(k).toLowerCase())}</button>${k === 'warmup' || k === 'cooldown' ? `<button class="pd-suggest" ${pdRoutine(k) ? 'disabled' : ''} onclick="askRoutine('${k}')">${STAR} Suggest</button>` : ''}</div></section>`;
  }).join('');
  document.getElementById('root').innerHTML = `
    ${pdHead('edit')}
    <div class="pd-status" id="pd-status" role="status">${pdDirty ? 'Saving…' : 'Saved · last modified ' + esc(pdWhen(pd))}</div>
    <div class="slide" style="animation:none">
      ${coachTag(pd)}
      <div class="form">${one ? `<label>Session name<input placeholder="e.g. Pre-run warm-up" value="${esc(p.name)}" oninput="pd.plan.name=this.value; pdSave()"></label>`
        : `<label>Split name<input placeholder="e.g. Upper/Lower split" value="${esc(p.name)}" oninput="pd.plan.name=this.value; pdSave()"></label>
        <label>Goal<textarea rows="2" placeholder="What doing all these sessions gets you" oninput="pd.plan.goal=this.value; pdSave()">${esc(p.goal)}</textarea></label>`}</div>
      ${pdDay ? `<div class="pd-ask"><span>${STAR} Update current progressions</span><button onclick="askProg('session')">This session</button>${one ? '' : `<button onclick="askProg('split')">Whole split</button>`}</div>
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
    <div class="pd-foot"><button class="go" onclick="publishDraft(pd)">Publish</button></div>
    <a class="extra-link" onclick="deleteDraft()">Delete this draft</a>`;
}
function pdSet(i, field, v){ const s = pdSlots()[i]; if(v.trim() || field==='detail') s[field] = v; else delete s[field]; pdSave(); }
const pdOpts = (list, v, none) => (none != null ? `<option value="">${none}</option>` : '') + (v !== '' && v != null && !list.some(x => String(x) === String(v)) ? [...list, +v].sort((a,b) => a-b) : list)
  .map(x => `<option value="${x}" ${String(x) === String(v) ? 'selected' : ''}>${x}</option>`).join('');
const pdPick1 = (pairs, v) => pairs.map(([k,l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
function pdFields(s, i, busy){
  const t = typeOf(s), v = readSR(s.detail, t), name = esc(pdName(s)), p = splitProg(s), unit = UNITS[t.measure];
  const type = hasType(s) ? '' : `<div class="pd-type"><p>New exercise: how is it done?</p>
      <label>Counted in<select onchange="pdSetType(${i},'measure',this.value)">${pdPick1([['reps','Reps'],['sec','Seconds'],['min','Minutes']], t.measure)}</select></label>
      <label>Done on<select onchange="pdSetType(${i},'per',this.value)">${pdPick1([['','Both together'],['leg','Each leg'],['arm','Each arm'],['side','Each side'],['way','Each way']], t.per||'')}</select></label>
      <label>Weight<select onchange="pdSetType(${i},'load',this.value)">${pdPick1([['','None'],['hands','Dumbbell in each hand'],['one','One dumbbell'],['stack','Machine or cable'],['plates','Plates'],['bar','Barbell'],['body','Bodyweight'],['band','Band']], t.load||'')}</select></label></div>`;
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
const isWaiting = j => j.status === 'pending' && Date.now() - new Date(j.created_at) > 60000;
const WAITING = 'Waiting for the coach. It runs on your Mac, so that needs to be on.';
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
  const { data, error } = await db.from('coach_jobs').select('id,kind,status,input,output,error,created_at').in('status',['pending','working','done','failed']).order('created_at');
  if(error) return pollJobs();
  const was = new Map(pdJobs.map(j => [j.id, j.status]));
  pdJobs = data;
  for(const j of data.filter(x => x.status === 'failed' || (x.status === 'done' && x.kind !== 'routine'))) await finishJob(j);
  if(pd && view === 'drafts' && data.some(j => j.kind === 'routine' && j.input.draft === pd.id && (j.status === 'done' || isWaiting(j)) && (was.get(j.id) !== j.status || isWaiting(j)))) redrawDraft();
  const el = document.getElementById('pd-jobs'); if(el) el.textContent = pdJobText();
  pollJobs();
}
// the live plan changed underneath me: take the new one, without leaving the page
async function refreshPlan(){
  if(cur) return;                                      // finishing the session reloads it anyway
  const { data, error } = await db.from('plans').select('id,plan').eq('active', true).limit(1);
  if(!error && data.length && !cur){ PLAN_ID = data[0].id; PLAN_META = data[0].plan; PLAN = hydrate(PLAN_META.days); SPLIT = PLAN_META.split || null; }
}
async function finishJob(j){
  if(j.kind === 'alternates'){
    if(j.status === 'done') await refreshPlan();
    const { error } = await db.from('coach_jobs').update({ status:'closed' }).eq('id', j.id); if(error) return;
    pdJobs = pdJobs.filter(x => x.id !== j.id);
    return toast(j.status === 'done' ? `Alternates are ready for ${j.input.split}` : 'The coach couldn\'t add the alternates: ' + (j.error||'try again'), j.status !== 'done');
  }
  const d = pd?.id === j.input.draft ? pd : DRAFTS.find(x => x.id === j.input.draft);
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
async function askRoutine(k){
  if(pdRoutine(k)) return;
  const main = pdSlots().filter(s => s.stage === 'main'), what = pdStageName(k).toLowerCase();
  if(!main.length) return toast(`Add the main exercises first, so the ${what} can suit them`, true);
  const input = { draft:pd.id, day:pdDay, section:k, name:pdLabel(pd.plan, pdDay), have:pdSlots().map(s => s.exercise),
                  main:main.map(s => ({ exercise:s.exercise, name:pdName(s), set_rep:s.detail||'', current:s.startW||'' })) };
  const { data, error } = await db.from('coach_jobs').insert({ kind:'routine', input }).select('id,kind,status,input,output,error,created_at').single();
  if(error) return toast('Couldn\'t ask the coach: ' + error.message, true);
  pdJobs.push(data); renderDraft(); pollJobs();
}
const pdLeft = j => (j.output||[]).filter(x => !pdSlots().some(s => s.stage === j.input.section && s.exercise === x.exercise));
function pdSuggested(k){
  const j = pdRoutine(k); if(!j) return '';
  if(j.status !== 'done') return `<p class="pd-jobs" role="status">${isWaiting(j) ? WAITING : `The coach is choosing a ${esc(pdStageName(k).toLowerCase())} to suit this session…`}</p>`;
  return `<div class="pd-sug"><h4>${STAR} Suggested ${esc(pdStageName(k).toLowerCase())}</h4>${pdLeft(j).map(x => `<div class="pd-sugrow">${exEye(x.exercise)}<div><b>${esc(pdName(x))}</b> ${esc(x.detail)}<small>${esc(x.why)}</small></div>
      <button aria-label="Add ${esc(pdName(x))}" onclick="addSuggested('${k}','${esc(x.exercise)}')">Add</button>
      <button class="x" aria-label="Remove ${esc(pdName(x))} from the suggestions" title="Remove" onclick="dropSuggested('${k}','${esc(x.exercise)}')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button></div>`).join('')}
    <div class="pd-sugall"><button onclick="addSuggested('${k}')">${pdLeft(j).length < (j.input.count||j.output.length) ? (pdLeft(j).length === 1 ? 'Add this one' : `Add these ${pdLeft(j).length}`) : 'Add all'}</button><button class="no" onclick="closeSuggested('${k}')">Dismiss all</button></div></div>`;
}
function addSuggested(k, only){
  const j = pdRoutine(k); if(!j) return;
  for(const x of pdLeft(j).filter(x => !only || x.exercise === only)){
    const live = Object.values(PLAN_META.days).flat().find(s => s.stage === k && s.exercise === x.exercise);
    const s = { ...(live ? clone(live) : { log:false }), stage:k, exercise:x.exercise, detail:cleanSR(x.detail, typeOf(x), k) };
    let id = `${pdDay}:${x.exercise}`, n = 2; while(pdSlots().some(o => o.id === id)) id = `${pdDay}:${x.exercise}-${n++}`;
    s.id = id; pdInsert(s);
  }
  pdSave();
  if(pdLeft(j).length) renderDraft(); else closeSuggested(k);
}
async function dropSuggested(k, ex){                    // not this one: take it off the list, so the rest can be added together
  const j = pdRoutine(k); if(!j) return;
  j.input.count = j.input.count || j.output.length; j.output = j.output.filter(x => x.exercise !== ex);
  if(!pdLeft(j).length) return closeSuggested(k);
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
function pdSections(){ return STAGES.filter(k => k !== 'mobility' || pdSlots().some(s => s.stage === k)); }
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
  if(pd) await flushDraft();
  pd = d; pdDay = day && d.plan.days[day] ? day : pdDays(d.plan)[0] || null; pdOpen = null; renderView();
}
function pdViewDay(i){ pdDay = pdDays(pd.plan)[i]; renderView(); }
function renderView(){
  const p = pd.plan, days = pdDays(p);
  startPreview({
    items: pdDay ? hydrate({ x:STAGES.flatMap(k => pdSlots().filter(s => s.stage === k)) }).x : [],
    head: `${pdHead('view')}
      <div class="pv-head">${coachTag(pd)}<h2 class="ex-name">${esc(p.name||(isSession(pd) ? 'New session' : 'Untitled'))}</h2>${p.goal ? `<p class="ex-detail">${esc(p.goal)}</p>` : ''}
      ${isSession(pd) ? '' : `<div class="chips">${days.map((k,i) => `<button class="chip ${k===pdDay?'on':''}" onclick="pdViewDay(${i})">${esc(pdLabel(p,k))}</button>`).join('')}</div>`}</div>`,
    foot: `<div class="pd-foot"><button class="go" onclick="publishDraft(pd)">Publish</button></div>`,
  });
}

// ---------------------------------------------------------------- publish: a copy of the draft becomes the live plan's split
// The old live plan stays in `plans`, switched off. The draft stays too, so I can keep working on it.
let pdPublishing = false;
async function publishDraft(d){
  if(pdPublishing) return;
  if(cur) return toast('Finish or discard your open session first', true);     // its cards come from the live plan
  if(pd) await flushDraft();
  if(d.unsaved || (pd === d && pdDirty)) return toast('This draft isn\'t saved yet. Try again when you\'re online', true);
  const p = d.plan, days = pdDays(p), label = pdLabel;
  if(!days.length) return toast('Add a session first', true);
  const empty = days.filter(k => !p.days[k].length);
  if(isSession(d) && !(p.name||'').trim()) return toast('Give the session a name first', true);
  if(empty.length) return toast(`Nothing on ${empty.map(k => label(p,k)).join(', ')} yet`, true);
  const blank = days.flatMap(k => p.days[k]).filter(s => s.stage === 'main' && !String(s.detail||'').trim());
  const was = SPLIT ? SPLIT.days : pdDays(PLAN_META), stay = pdDays(PLAN_META).filter(k => !was.includes(k) && !p.days[k]);
  const names = (q,ks) => ks.map(k => label(q,k)).join(', ');
  const noAmount = blank.length ? `No sets or reps yet: ${blank.map(pdName).join(', ')}.` : '';
  if(!confirm((isSession(d) ? [PLAN_META.days[days[0]] ? `Update ${p.name} on your home page?` : `Add ${p.name} to your additional sessions?`, 'Your split stays as it is.', noAmount]
              : [`Switch to “${p.name||'Untitled'}”?`, `Sessions: ${names(p,days)}.`,
               isLive(d) ? 'This updates the split you\'re on with your edits.' : `It replaces ${SPLIT ? `“${SPLIT.name}” (${names(PLAN_META,was)})` : names(PLAN_META,was)}, which stays in your splits so you can switch back.`,
               stay.length ? `Your additional sessions stay: ${names(PLAN_META,stay)}.` : '',
               noAmount]).filter(Boolean).join('\n\n'))) return;
  pdPublishing = true;
  try { await pdPublish(d); } catch(e){ toast('Not published: ' + e.message, true); } finally { pdPublishing = false; }
}
function withExtras(p, draft){                               // the new split, plus the live sessions that aren't part of the old one
  const live = clone(PLAN_META), order = pdDays(live), days = pdDays(p), old = SPLIT ? SPLIT.days : order;
  const extra = order.filter(k => !old.includes(k) && !p.days[k]), at = order.findIndex(k => old.includes(k));
  const before = extra.filter(k => order.indexOf(k) < at), after = extra.filter(k => !before.includes(k));
  const labels = Object.fromEntries(days.map(k => [k, pdLabel(p,k)])), kept = {};
  for(const k of extra){ kept[k] = live.days[k]; labels[k] = live.day_labels?.[k] || k; }
  return { name:p.name, split:{ name:p.name||'Untitled', goal:p.goal||'', days, draft }, days:{ ...p.days, ...kept },
           day_order:[...before, ...days, ...after], day_labels:labels, stage_labels:p.stage_labels || live.stage_labels };
}
// Before switching: put the split I'm leaving back in my splits as it is now, with the weights I've reached.
// It goes back into the draft it came from, unless I've since edited that one; then it gets its own entry.
async function keepLiveSplit(must){
  const live = liveSplit(), at = new Date().toISOString();
  live.name = live.name || 'My plan'; live.edited_at = at; live.published = { at };
  const from = SPLIT?.draft ? must(await db.from('plans').select('id,created_by,plan').eq('id', SPLIT.draft).eq('version','draft'))[0] : null;
  if(from && !editedSince(from)){ must(await db.from('plans').update({ plan:live }).eq('id', from.id).eq('version','draft')); return null; }
  const kept = must(await db.from('plans').insert({ version:'draft', active:false, created_by:from?.created_by || 'me', plan:live }).select('id').single());
  return () => db.from('plans').delete().eq('id', kept.id).eq('version','draft');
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
async function pdPublish(d){
  const one = isSession(d), name = d.plan.name, plan = one ? withSession(clone(d.plan)) : withExtras(clone(d.plan), d.id);
  const version = await goLive(plan, `Published from the draft “${name}”`, !one, one || isLive(d) ? null : () => keepLiveSplit(must));
  for(const s of Object.values(d.plan.days).flat()) if(s.progression) delete s.progression.was;      // publishing keeps the coach's changes
  d.plan.published = { version, at:new Date().toISOString() };
  await db.from('plans').update({ plan:d.plan }).eq('id', d.id).eq('version','draft');   // just the label in the list
  // the coach writes the alternates (swaps) straight into the live plan, so it carries on if I close the app
  const input = one ? { split:name, session:pdDays(d.plan)[0] } : { split:name };
  const job = await db.from('coach_jobs').insert({ kind:'alternates', input }).select('id,kind,status,input,output,error,created_at').single();
  pd = null; await loadAll();
  toast(`${name} is ${one ? 'on your home page' : 'now your split'}. ${job.error ? 'The coach couldn\'t be asked for alternates.' : 'The coach is adding alternates.'}`, !!job.error);
  if(!job.error){ pdJobs.push(job.data); pollJobs(); }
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
