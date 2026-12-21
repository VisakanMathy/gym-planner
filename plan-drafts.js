// Draft splits: build a plan in the app, save it, come back to it. A draft is a `plans` row that is never active:
// version 'draft', created_by 'me' or 'agent' (the coach), and `plan` in the same format as the live plan plus
// { name, goal, edited_at }. A draft is one split: a named set of sessions that together serve one goal.
// Sessions outside the live plan's split (Morning, Home) are never part of a draft and stay put when one is published.
// Only publishDraft() changes the live plan. Loaded before app.js; uses its globals at run time.
/* global db, imgSrc, PLAN_META, EXERCISES, STAGE_LABEL, esc, slugify, exKey, toast, setTabs, back, backIcon, showPicker */
let DRAFTS = [], pd = null;            // pd = the open draft row: { id, note, created_by, plan }
let pdDay = null, pdOpen = null;       // the day on screen, and the exercise (slot id) opened for more detail
let pdTimer = null, pdPushing = null, pdDirty = false;
const PD_LOCAL = 'gym-plandraft-';
const STAGES = ['mobility', 'warmup', 'main', 'cooldown'];
const clone = x => JSON.parse(JSON.stringify(x));

function readPdLocal(id){ try { return JSON.parse(localStorage.getItem(PD_LOCAL+id) || 'null'); } catch(e){ return null; } }

async function showDrafts(){
  if(pd) await flushDraft();
  view = 'drafts'; setTabs('drafts'); pd = null;
  const root = document.getElementById('root');
  root.innerHTML = back() + '<div class="loading">Loading&hellip;</div>';
  const { data, error } = await db.from('plans').select('id,note,created_by,created_at,plan').eq('version','draft').eq('active',false).order('created_at',{ascending:false});
  if(view !== 'drafts' || pd) return;                  // I've moved on while it loaded
  if(error){ root.innerHTML = back() + `<div class="empty">Couldn't load your drafts.<br>${esc(error.message)}</div>`; return; }
  DRAFTS = data;
  for(const d of DRAFTS){                              // edits that never reached the server (offline) win if newer
    const l = readPdLocal(d.id);
    if(l && (l.plan.edited_at||'') > (d.plan.edited_at||'')) Object.assign(d, { plan:l.plan, note:l.note, unsaved:true });
  }
  DRAFTS.sort((a,b) => (b.plan.edited_at||b.created_at).localeCompare(a.plan.edited_at||a.created_at));
  const rows = DRAFTS.map((d,i) => {
    const days = pdDays(d.plan), n = days.reduce((t,k) => t + d.plan.days[k].length, 0);
    const sub = [`${days.length} session${days.length===1?'':'s'}`, `${n} exercise${n===1?'':'s'}`, d.created_by==='agent' ? 'from the coach' : '',
                 d.plan.published ? 'published as ' + d.plan.published.version : '', d.unsaved ? 'not saved yet' : ''].filter(Boolean).join(' · ');
    return `<div class="pd-item"><button class="pick" onclick="viewDraft(DRAFTS[${i}])"><span>${esc(d.plan.name||'Untitled')}</span><small>${esc(sub)}</small><small>Last modified ${esc(pdWhen(d))}</small></button>
      <div class="pd-acts"><button onclick="viewDraft(DRAFTS[${i}])">View</button><button onclick="openDraft(${i})">Edit</button><button class="pub" onclick="publishDraft(DRAFTS[${i}])">Publish</button>
      <button class="icon-btn" aria-label="Delete ${esc(d.plan.name||'Untitled')}" title="Delete" onclick="deleteDraft(DRAFTS[${i}])"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 7 20 7"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/></svg></button></div></div>`;
  }).join('');
  root.innerHTML = back() + `
    <div class="slide">
      <h2 class="ex-name">Draft splits</h2>
      <p class="ex-detail">Splits you're working on. Your live one only changes when you publish.</p>
      <div class="pick-list">${rows || '<div class="empty">No drafts yet.</div>'}</div>
      <div class="or"><span>new draft</span></div>
      <div class="finish"><button class="go" onclick="newDraft(false)">Start empty</button></div>
      <div class="finish"><button class="alt" onclick="newDraft(true)">Copy my current split</button></div>
    </div>`;
}

// last modified: stored as plan.edited_at on every change, shown in my local time
function pdWhen(d){
  const t = new Date(d.plan.edited_at || d.created_at);
  return t.toLocaleDateString(undefined,{ day:'numeric', month:'short', year:'numeric' }) + ', ' + t.toLocaleTimeString([],{ hour:'2-digit', minute:'2-digit' });
}
// a session's name is optional: without one it's Session 1, 2, 3 by its place in the split
const pdLabel = (plan, k) => (plan.day_labels?.[k]||'').trim() || 'Session ' + (pdDays(plan).indexOf(k)+1);
const pdDays = plan => (plan.day_order || Object.keys(plan.days)).filter(k => plan.days[k]);

// Day keys end up on saved sessions (session_key), so every new day gets its own: "last time" never mixes two plans.
const pdDayKey = () => 'day-' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
function liveSplit(){                                  // just the live plan's split, without what runs alongside it
  const p = clone(PLAN_META), keep = p.split ? p.split.days : pdDays(p), pick = o => Object.fromEntries(keep.filter(k => o?.[k]).map(k => [k, o[k]]));
  return { name:p.split?.name, goal:p.split?.goal, days:pick(p.days), day_order:pdDays(p).filter(k => keep.includes(k)), day_labels:pick(p.day_labels), stage_labels:p.stage_labels };
}
let pdCreating = false;
async function newDraft(copy){
  if(pdCreating) return; pdCreating = true;            // a double tap makes one draft, not two
  const k = pdDayKey();
  const plan = copy ? liveSplit() : { days:{ [k]:[] }, day_order:[k], day_labels:{}, stage_labels:clone(STAGE_LABEL) };
  plan.name = copy ? `${plan.name || 'My plan'} (copy)` : 'New split'; plan.edited_at = new Date().toISOString();
  const { data, error } = await db.from('plans').insert({ version:'draft', active:false, created_by:'me', plan }).select('id,note,created_by,created_at,plan').single();
  pdCreating = false;
  if(error) return toast(error.message, true);
  pd = data; pdDay = pdDays(pd.plan)[0]; pdOpen = null; renderDraft();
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
function pdSlots(){ return pd.plan.days[pdDay] || []; }
// small picture: the photo, else my drawing, else the video's still, else a blank tile
function exThumb(id){
  const e = EXERCISES[id] || {}, hide = `onerror="this.style.visibility='hidden'"`;
  const src = e.imgs?.length ? imgSrc(e.imgs[0]) : !e.svgs?.length && e.yt ? `https://i.ytimg.com/vi/${encodeURIComponent(e.yt)}/mqdefault.jpg` : '';
  return `<span class="thumb">${src ? `<img src="${esc(src)}" alt="" loading="lazy" ${hide}>` : e.svgs?.length ? e.svgs[0] : ''}</span>`;
}
// opened exercise: both positions side by side, with their captions
function exPics(id){
  const e = EXERCISES[id] || {}, pics = e.svgs?.length ? e.svgs : (e.imgs||[]).map(p => `<img src="${esc(imgSrc(p))}" alt="" loading="lazy" onerror="this.parentNode.style.display='none'">`);
  return pics.length ? `<div class="pd-pics">${pics.slice(0,2).map((p,i) => `<figure>${p}<figcaption>${esc(e.caps?.[i]||'')}</figcaption></figure>`).join('')}</div>` : '';
}
function pdName(s){ return s.name || EXERCISES[s.exercise]?.name || s.exercise; }
function renderDraft(){
  view = 'drafts'; setTabs('drafts');
  const p = pd.plan, days = pdDays(p), slots = pdDay ? pdSlots() : [];
  const icon = pts => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${pts}</svg>`;
  const card = (s,i) => {
    const open = pdOpen === s.id;
    return `<div class="pd-ex" data-i="${i}">
      <div class="pd-top"><button class="pd-grip" aria-label="Move ${esc(pdName(s))}: drag, or use the arrow keys" onpointerdown="pdGrab(event)" onkeydown="pdKey(event,${i})">${icon('<line x1="5" y1="9" x2="19" y2="9"/><line x1="5" y1="15" x2="19" y2="15"/>')}</button>
        <span onclick="pdToggle(${i})">${exThumb(s.exercise)}</span><button class="pd-name" aria-expanded="${open}" onclick="pdToggle(${i})">${esc(pdName(s))}</button>
        <button class="icon-btn" aria-label="Remove ${esc(pdName(s))}" onclick="pdRemove(${i})">${icon('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>')}</button></div>
      <div class="pd-fields"><input aria-label="Sets and reps" placeholder="${s.stage==='main' ? 'Sets x reps, e.g. 3 x 8-10' : 'e.g. x 10 or 45 sec'}" value="${esc(s.detail)}" oninput="pdSet(${i},'detail',this.value)">
        ${s.log===false ? '' : `<input aria-label="Weight" placeholder="Weight" value="${esc(s.startW)}" oninput="pdSet(${i},'startW',this.value)">`}</div>
      ${open ? `${exPics(s.exercise)}<div class="form pd-more"><label>Part of the session<select onchange="pdStage(${i},this.value)">${STAGES.map(k => `<option value="${k}" ${k===s.stage?'selected':''}>${esc(pdStageName(k))}</option>`).join('')}</select></label>
        <label>Tip<textarea rows="3" placeholder="e.g. superset with the row" oninput="pdSet(${i},'prog',this.value)">${esc(s.prog)}</textarea></label></div>` : ''}
    </div>`;
  };
  // every day has a warm-up, main and cool-down section, even when empty; mobility only shows when it's used
  const rows = pdSections().map(k => {
    const cards = slots.map((s,i) => s.stage===k ? card(s,i) : '').join('');
    return `<section class="pd-sec" data-stage="${k}"><div class="pd-stage">${esc(pdStageName(k))}</div><div class="pd-list">${cards}</div>
      <button class="pd-add" onclick="pdPick('${k}')">+ Add to ${esc(pdStageName(k).toLowerCase())}</button></section>`;
  }).join('');
  document.getElementById('root').innerHTML = `
    <span class="backlink" onclick="showDrafts()">${backIcon} Draft splits</span>
    <div class="slide" style="animation:none">
      <div class="pd-status" id="pd-status" role="status">${pdDirty ? 'Saving…' : 'Saved · last modified ' + esc(pdWhen(pd))}</div>
      <div class="form">
        <label>Split name<input placeholder="e.g. Upper/Lower split" value="${esc(p.name)}" oninput="pd.plan.name=this.value; pdSave()"></label>
        <label>Goal<textarea rows="2" placeholder="What doing all these sessions gets you" oninput="pd.plan.goal=this.value; pdSave()">${esc(p.goal)}</textarea></label>
      </div>
      <div class="chips pd-days">${days.map((k,i) => `<button class="chip ${k===pdDay?'on':''}" onclick="pdPickDay(${i})">${esc(pdLabel(p,k))}</button>`).join('')}<button class="chip" onclick="pdAddDay()">+ Session</button></div>
      ${pdDay ? `<div class="form"><label>Session name (optional)<input placeholder="Session ${days.indexOf(pdDay)+1}" value="${esc(p.day_labels?.[pdDay])}" oninput="pdRenameDay(this.value)"></label></div>
        ${rows}
        <a class="extra-link" onclick="pdRemoveDay()">Remove this session</a>` : '<div class="empty">Add a session to get going.</div>'}
      <div class="pd-foot"><button class="alt" onclick="viewDraft(pd, pdDay)">View draft</button><button class="go" onclick="publishDraft(pd)">Publish</button></div>
      <a class="extra-link" onclick="deleteDraft()">Delete this draft</a>
    </div>`;
}
function pdSet(i, field, v){ const s = pdSlots()[i]; if(v.trim() || field==='detail') s[field] = v; else delete s[field]; pdSave(); }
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

// ---------------------------------------------------------------- view: the whole draft, read only
async function viewDraft(d, day){
  if(pd) await flushDraft();
  pd = d; pdDay = day && d.plan.days[day] ? day : pdDays(d.plan)[0] || null; pdOpen = null; renderView();
}
function renderView(){
  view = 'drafts'; setTabs('drafts');
  const p = pd.plan, days = pdDays(p);
  const row = s => `<div class="pd-view">${exThumb(s.exercise)}<div><b>${esc(pdName(s))}</b>
    <span>${esc([s.detail, s.log===false ? '' : s.startW].filter(Boolean).join(' · ')) || 'No sets or reps yet'}</span>${s.prog ? `<small>${esc(s.prog)}</small>` : ''}</div></div>`;
  const body = !pdDay ? '' : pdSections().map(k => {
    const ss = pdSlots().filter(s => s.stage === k);
    return `<div class="pd-stage">${esc(pdStageName(k))}</div>${ss.map(row).join('') || '<p class="pd-none">Nothing here yet</p>'}`;
  }).join('');
  document.getElementById('root').innerHTML = `
    <span class="backlink" onclick="showDrafts()">${backIcon} Draft splits</span>
    <div class="slide" style="animation:none">
      <h2 class="ex-name">${esc(p.name||'Untitled')}</h2>
      <p class="ex-detail">Last modified ${esc(pdWhen(pd))}${p.published ? ` · published as ${esc(p.published.version)}` : ''}</p>
      ${p.goal ? `<p class="ex-detail"><b>Goal:</b> ${esc(p.goal)}</p>` : ''}
      <div class="chips">${days.map((k,i) => `<button class="chip ${k===pdDay?'on':''}" onclick="pdDay=pdDays(pd.plan)[${i}]; renderView()">${esc(pdLabel(p,k))}</button>`).join('')}</div>
      ${body || '<div class="empty">No sessions yet.</div>'}
      <div class="pd-foot"><button class="alt" onclick="editDraft(pd, pdDay)">Edit</button><button class="go" onclick="publishDraft(pd)">Publish</button></div>
    </div>`;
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
  if(empty.length) return toast(`Nothing on ${empty.map(k => label(p,k)).join(', ')} yet`, true);
  const blank = days.flatMap(k => p.days[k]).filter(s => s.stage === 'main' && !String(s.detail||'').trim());
  const was = SPLIT ? SPLIT.days : pdDays(PLAN_META), stay = pdDays(PLAN_META).filter(k => !was.includes(k) && !p.days[k]);
  const names = (q,ks) => ks.map(k => label(q,k)).join(', ');
  if(!confirm([`Make “${p.name||'Untitled'}” your live split?`, `Sessions: ${names(p,days)}.`,
               `It replaces ${SPLIT ? `“${SPLIT.name}” (${names(PLAN_META,was)})` : names(PLAN_META,was)}.`,
               stay.length ? `These stay: ${names(PLAN_META,stay)}.` : '',
               blank.length ? `No sets or reps yet: ${blank.map(pdName).join(', ')}.` : ''].filter(Boolean).join('\n\n'))) return;
  pdPublishing = true;
  try { await pdPublish(d); } catch(e){ toast('Not published: ' + e.message, true); } finally { pdPublishing = false; }
}
function withExtras(p){                                // the new split, plus the live sessions that aren't part of the old one
  const live = clone(PLAN_META), order = pdDays(live), days = pdDays(p), old = SPLIT ? SPLIT.days : order;
  const extra = order.filter(k => !old.includes(k) && !p.days[k]), at = order.findIndex(k => old.includes(k));
  const before = extra.filter(k => order.indexOf(k) < at), after = extra.filter(k => !before.includes(k));
  const labels = Object.fromEntries(days.map(k => [k, pdLabel(p,k)])), kept = {};
  for(const k of extra){ kept[k] = live.days[k]; labels[k] = live.day_labels?.[k] || k; }
  return { name:p.name, split:{ name:p.name||'Untitled', goal:p.goal||'', days }, days:{ ...p.days, ...kept },
           day_order:[...before, ...days, ...after], day_labels:labels, stage_labels:p.stage_labels || live.stage_labels };
}
async function pdPublish(d){
  const must = r => { if(r.error) throw new Error(r.error.message); return r.data; };
  const all = must(await db.from('plans').select('id,version,active'));
  const old = all.find(x => x.active), major = Math.max(0, ...all.map(x => parseInt((/^v(\d+)/.exec(x.version)||[])[1]||0)));
  const version = `v${major+1}.0.0`, plan = withExtras(clone(d.plan));
  const typed = new Map();                             // exercises I typed in join the catalogue
  for(const s of Object.values(plan.days).flat()) if(s.name){ if(!EXERCISES[s.exercise]) typed.set(s.exercise, { id:s.exercise, name:s.name, source:'me' }); delete s.name; }
  if(typed.size) must(await db.from('exercises').upsert([...typed.values()], { onConflict:'user_id,id', ignoreDuplicates:true }));
  const row = must(await db.from('plans').insert({ version, active:false, created_by:'me', note:`Published from the draft “${plan.name}”`, plan }).select('id').single());
  // only one plan can be active: switch the old one off, the new one on, and put the old one back if that fails
  if(old) must(await db.from('plans').update({ active:false }).eq('id', old.id));
  const on = await db.from('plans').update({ active:true }).eq('id', row.id);
  if(on.error){
    const undo = old ? await db.from('plans').update({ active:true }).eq('id', old.id) : {};
    if(!undo.error) await db.from('plans').delete().eq('id', row.id);
    throw new Error(undo.error ? 'your plan was left switched off. Publish again when you\'re online' : on.error.message);
  }
  d.plan.published = { version, at:new Date().toISOString() };
  await db.from('plans').update({ plan:d.plan }).eq('id', d.id).eq('version','draft');   // just the label in the list
  pd = null; await loadAll(); toast(`${plan.name} is now your live split (${version})`);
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
