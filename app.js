// Gym planner — app logic. Data lives in Supabase (see db/schema.sql); the plan is loaded from the `plans` table.
/* global supabase, GYM_CONFIG */
const IMG_BASE = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/';   // jsDelivr refuses this repo (over its 50 MB package limit)
function imgSrc(path){ return path ? IMG_BASE + path : ''; }
const db = supabase.createClient(GYM_CONFIG.url, GYM_CONFIG.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

let PLAN = {}, PLAN_META = {}, PLAN_ID = null;
let STAGE_LABEL = { warmup:'Warm-up', main:'Main session', cooldown:'Cool-down', mobility:'Mobility' };
let SESSION_LABEL = { morning:'Morning', lower:'Lower', upperH:'Upper H', upperV:'Upper V', full:'Home / Stability' };
const SPORTS = [['run','Run'],['cycle','Cycle'],['swim','Swim'],['football','Football'],['climb','Climb'],['tennis','Tennis'],
                ['snowboard','Snowboard'],['surf','Surf'],['walk','Walk'],['mobility','Mobility'],['gym','Gym (other)'],['other','Other']];

// cur = the one open session (null when none), saved to Supabase as an activity with status 'in_progress'.
// Nothing exists until I press Start; that's when the date and the clock are set.
// { id, mode:'plan'|'custom', session_key, day, started_at, items:[exercise added on the go],
//   checked:{exId:true}, sets:{exId:[{w,r}]}, notes:{exId}, swaps:{exId:n} }
let cur = null;
let SPLIT = null;         // the live plan's split: { name, goal, days:[session keys] }, sessions that belong together
let doneThisWeek = {};    // session key -> the day I last did it, this week (Mon-Sun)
let lastSets = {};        // exercise id -> {day, name, sets:[{weight_kg,reps,seconds}]}
let EXERCISES = {};       // the catalogue: exercise id -> row from the exercises table
let idx=0, dir=1, pos=0, loaded=false, view='workout';
let videoView = false;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const slugify = t => String(t||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');   // same rule as schema.sql
const exKey = ex => ex.exercise || slugify(ex.name);       // an exercise's catalogue id
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
const mondayISO = () => { const d = new Date(); d.setDate(d.getDate() - (d.getDay()+6)%7); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
function toast(msg, bad){ const t=document.getElementById('toast'); t.textContent=msg; t.className='toast show'+(bad?' bad':''); clearTimeout(toast.id); toast.id=setTimeout(()=>t.className='toast',2600); }

// ---------------------------------------------------------------- sign in
async function start(){
  const { data:{ session:s } } = await db.auth.getSession();
  if(!s){ return showLogin(); }
  await loadAll();
}
db.auth.onAuthStateChange((ev) => { if(ev === 'SIGNED_IN' && !loaded) loadAll(); });

function showLogin(sentTo){
  setTabs(null);
  document.getElementById('root').innerHTML = `
    <div class="slide login">
      <h2 class="ex-name">Sign in</h2>
      ${sentTo ? `<p class="ex-detail">Check <b>${esc(sentTo)}</b> and tap <b>Sign in</b> in the email. Open it on this device, in this browser.</p>
        <a class="videolink" onclick="showLogin()">Use a different email</a>`
      : `<p class="ex-detail">Your sessions are saved to your own account, on any device.</p>
        <div class="log-row"><input id="email" type="email" autocomplete="email" placeholder="Email"><button class="small-btn" onclick="sendLink()">Send link</button></div>`}
    </div>`;
}
async function sendLink(){
  const email = document.getElementById('email').value.trim();
  if(!email) return;
  const { error } = await db.auth.signInWithOtp({ email, options:{ shouldCreateUser:false, emailRedirectTo: location.origin + location.pathname } });
  if(error) return toast(error.message, true);
  showLogin(email);
}
async function verifyCode(email){
  const token = document.getElementById('otp').value.trim();
  const { error } = await db.auth.verifyOtp({ email, token, type:'email' });
  if(error) return toast(error.message, true);
  await loadAll();
}
async function signOut(){ await db.auth.signOut(); loaded=false; showLogin(); }

// ---------------------------------------------------------------- load + save
async function loadAll(){
  const [{ data:plans, error:e1 }, { data:open, error:e2 }, { data:sets, error:e3 }, { data:exs, error:e4 }, { data:week, error:e5 }] = await Promise.all([
    db.from('plans').select('id,version,plan').eq('active', true).limit(1),
    db.from('activities').select('id,day,session_key,started_at,data').eq('type','gym').eq('status','in_progress').order('started_at',{ascending:false}).limit(1),
    db.from('last_sets').select('exercise_id,exercise,weight_kg,reps,seconds,set_no,day'),
    db.from('exercises').select('id,name,target,groups,imgs,caps,cues,vid,yt,svgs,aliases,source'),
    db.from('activities').select('session_key,day').eq('type','gym').eq('status','done').gte('day', mondayISO()),
  ]);
  const err = e1||e2||e3||e4||e5;
  if(err){ document.getElementById('root').innerHTML = `<div class="empty">Couldn't load your data.<br>${esc(err.message)}</div>`; return; }
  EXERCISES = {}; for(const e of exs) EXERCISES[e.id] = e;
  if(!plans.length){ document.getElementById('root').innerHTML = '<div class="empty">No active plan yet.</div>'; return; }
  PLAN_ID = plans[0].id; PLAN_META = plans[0].plan; PLAN = hydrate(PLAN_META.days);
  SPLIT = PLAN_META.split || null;
  doneThisWeek = {}; for(const a of week) if(a.session_key && a.day > (doneThisWeek[a.session_key]||'')) doneThisWeek[a.session_key] = a.day;
  if(PLAN_META.stage_labels) STAGE_LABEL = PLAN_META.stage_labels;
  if(PLAN_META.day_labels) SESSION_LABEL = PLAN_META.day_labels;
  document.getElementById('tools').style.display = '';
  // per-day drafts from the old version of the app: gone, there's only ever one session now
  for(const day of Object.keys(PLAN)) clearLocal(day);
  const remote = open[0] ? Object.assign(emptyDraft(), { mode: PLAN[open[0].session_key] ? 'plan' : 'custom' }, open[0].data||{},
                                         { id:open[0].id, day:open[0].day, session_key:open[0].session_key, started_at:open[0].started_at }) : null;
  const local = readLocal(CUR_KEY);                     // unsaved edits from a dropped connection
  if(local && local.id && (!remote || remote.id !== local.id)) clearLocal(CUR_KEY);   // finished or discarded elsewhere
  else if(local && (!remote || (local.saved_at||0) > (remote.saved_at||0))) { cur = Object.assign(emptyDraft(), remote||{}, local); }
  if(!cur || (remote && cur.id !== remote.id)) cur = remote;
  if(cur && !cur.id) pushDraft();
  lastSets = {};
  for(const s of sets){                                // last_sets: only the latest finished session of each exercise
    const k = s.exercise_id || slugify(s.exercise);
    if(!lastSets[k]) lastSets[k] = { day:s.day, name:s.exercise, sets:[] };
    lastSets[k].sets.push(s);
  }
  for(const k in lastSets) lastSets[k].sets.sort((a,b)=>a.set_no-b.set_no);
  loaded = true; goHome();
}
// Plan slots point at the catalogue: { id, stage, detail, log, prog, startW, exercise, ...day-specific overrides,
// alts:[{ exercise, ...overrides }] }. Rebuild the full card the rest of the app uses: catalogue fields first,
// then whatever the slot says for that day. Older plans with the exercise written out inline pass straight through.
const EX_FIELDS = ['name','target','imgs','caps','cues','vid','yt','svgs'];
function exBase(id){
  const e = EXERCISES[id], out = {};
  if(!e) return { name:id };
  for(const f of EX_FIELDS) if(e[f] != null) out[f] = e[f];
  return out;
}
function fromRef(ref){ return ref.exercise && !ref.name ? Object.assign(exBase(ref.exercise), ref) : Object.assign({ exercise:slugify(ref.name) }, ref); }
function hydrate(days){
  const out = {};
  for(const [day, slots] of Object.entries(days||{})) out[day] = slots.map(s => Object.assign(fromRef(s), { alts:(s.alts||[]).map(fromRef) }));
  return out;
}

const CUR_KEY = 'current';
function emptyDraft(){ return { checked:{}, sets:{}, notes:{}, swaps:{}, items:[] }; }
function draft(){ return cur; }
// the exercises in the open session: the plan day's cards (if any) followed by anything added on the go
function list(){ if(!cur) return []; return (cur.mode==='plan' ? (PLAN[cur.session_key]||[]) : []).concat(cur.items||[]); }
function sessTitle(){ return !cur ? '' : cur.mode==='plan' ? (SPLIT?.days.includes(cur.session_key) ? `${SPLIT.name}: ${SESSION_LABEL[cur.session_key]||cur.session_key}` : (SESSION_LABEL[cur.session_key]||cur.session_key)+' day') : 'Built as I go'; }
function readLocal(day){ try { return JSON.parse(localStorage.getItem('gym-draft-'+day) || 'null'); } catch(e){ return null; } }
function writeLocal(day, d){ try { localStorage.setItem('gym-draft-'+day, JSON.stringify(d)); } catch(e){} }
function clearLocal(day){ try { localStorage.removeItem('gym-draft-'+day); } catch(e){} }

let saveTimer = null;
function saveState(){
  if(!cur) return;
  cur.saved_at = Date.now();
  writeLocal(CUR_KEY, cur);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(pushDraft, 700);
}
let pushing = null;
async function pushDraft(){
  if(pushing) await pushing;                             // never insert the same session twice
  const d = cur; if(!d) return;
  pushing = (async () => {
    const { id, ...data } = d;
    let res;
    if(id){ res = await db.from('activities').update({ data }).eq('id', id); }
    else {
      res = await db.from('activities').insert({ day:d.day, type:'gym', session_key:d.session_key, title:sessTitle(), status:'in_progress',
                                                started_at:d.started_at, plan_id:PLAN_ID, source:'app', data }).select('id').single();
      if(!res.error) d.id = res.data.id;
    }
    if(res.error) toast('Not saved yet — will retry when you\'re back online', true);
    else if(cur === d) writeLocal(CUR_KEY, d);
  })();
  await pushing; pushing = null;
}
window.addEventListener('online', () => { if(cur) pushDraft(); });

// ---------------------------------------------------------------- start / resume / discard
function goHome(){ if(cur) { view='workout'; list().length ? renderSlide() : showPicker(); } else showStart(); }
let startKey = null;
function pickStart(d){ startKey = d; document.getElementById('start-btn').textContent = 'Start ' + (SESSION_LABEL[d]||d); document.querySelectorAll('.pick.sess').forEach(b => b.setAttribute('aria-pressed', b.dataset.day === d)); }
function showStart(){
  view='start'; setTabs('start');
  const order = (PLAN_META.day_order || Object.keys(PLAN)).filter(d => PLAN[d]);
  const mine = SPLIT ? order.filter(d => SPLIT.days.includes(d)) : order, extra = order.filter(d => !mine.includes(d));
  const done = mine.filter(d => doneThisWeek[d]).length;
  startKey = mine.find(d => !doneThisWeek[d]) || mine[0] || extra[0];          // the next one I haven't done this week
  const row = d => `<button class="pick sess" data-day="${d}" aria-pressed="${d===startKey}" onclick="pickStart('${d}')"><span>${esc(SESSION_LABEL[d]||d)}</span>
    <small>${PLAN[d].length} exercises${doneThisWeek[d] ? ` &middot; <b>&#10003; done ${esc(fmtDay(doneThisWeek[d]))}</b>` : ''}</small></button>`;
  document.getElementById('root').innerHTML = `
    <div class="slide">
      ${SPLIT ? `<p class="home-eyebrow">You're on &middot; week of ${esc(fmtDay(mondayISO()))}</p>
      <h2 class="ex-name">${esc(SPLIT.name)}</h2>
      ${SPLIT.goal ? `<p class="ex-detail">${esc(SPLIT.goal)}</p>` : ''}
      <div class="week-bar" aria-hidden="true">${mine.map(d => `<i class="${doneThisWeek[d] ? 'on' : ''}"></i>`).join('')}</div>
      <p class="week-text">${done === mine.length ? `All ${done} sessions done this week` : `${done} of ${mine.length} sessions done this week`}</p>`
      : `<h2 class="ex-name">Start a session</h2>`}
      <div class="form">
        <div class="split"><div class="pick-list">${mine.map(row).join('')}</div>
          ${extra.length ? `<div class="split-head"><b>Alongside it</b></div><div class="pick-list">${extra.map(row).join('')}</div>` : ''}</div>
        <div class="finish"><button class="go" id="start-btn" onclick="startSession('plan', startKey)">Start ${esc(SESSION_LABEL[startKey]||startKey)}</button></div>
      </div>
      <div class="or"><span>or</span></div>
      <p class="ex-detail">Off-plan day? Start empty and add each exercise as you get to it.</p>
      <div class="finish"><button class="alt" onclick="startSession('custom')">Build as I go</button></div>
      <a class="extra-link" onclick="showDrafts()">Draft splits</a>
    </div>`;
}
async function startSession(mode, key){
  cur = Object.assign(emptyDraft(), { mode, session_key: mode==='plan' ? key : 'custom', day: todayISO(), started_at: new Date().toISOString() });
  cur.saved_at = Date.now(); writeLocal(CUR_KEY, cur);
  idx=0; dir=1; pos=0; pickGroup='';
  pushDraft();
  goHome();
}
async function discardSession(){
  if(!cur) return;
  if(!confirm(`Discard this ${sessTitle()} session? Nothing from it will be saved.`)) return;
  clearTimeout(saveTimer);
  if(pushing) await pushing;
  if(cur.id){ const { error } = await db.from('activities').delete().eq('id', cur.id).eq('status','in_progress'); if(error) return toast(error.message, true); }
  clearLocal(CUR_KEY); cur = null; showStart();
}

// ---------------------------------------------------------------- adding exercises on the go
// Everything I could add: the whole exercise catalogue (plan exercises, swaps, and anything I've typed in before),
// keyed by catalogue id. Exercises in the plan come with their first plan slot's sets/reps, stage and progression.
function library(){
  const out = new Map();
  for(const day of (PLAN_META.day_order || Object.keys(PLAN))){
    for(const base of (PLAN[day]||[])){
      const add = (ex, slot) => { const k = exKey(ex); if(!out.has(k)) out.set(k, { ex, slot, from:'plan' }); };
      add(base, base.id);
      (base.alts||[]).forEach(a => add({ stage:base.stage, detail:base.detail, log:base.log, prog:(a.prog||base.prog), ...a }, base.id));
    }
  }
  for(const id of Object.keys(EXERCISES)) if(!out.has(id)) out.set(id, { ex:{ ...exBase(id), exercise:id, detail:'', log:true }, slot:null, from:'catalogue' });
  for(const [id, last] of Object.entries(lastSets)) if(!out.has(id)) out.set(id, { ex:{ name:last.name, exercise:id, detail:'', log:true }, slot:null, from:'history' });
  return out;
}
// Muscle groups: stored on each catalogue exercise. For one with none stored (typed in myself), guess from its
// target or name with these patterns, which also seeded the catalogue (db/split_exercises.py reads this table).
// An exercise can sit in more than one group, e.g. "Glutes & hamstrings".
const GROUPS = [
  ['chest',     'Chest',      /chest|bench|push-?up|\bfly|flye/],
  ['back',      'Back',       /\bback\b|upper-back|lower-back|\blats?\b|\brow\b|rowing|pull-?up|pulldown|chin-?up/],
  ['shoulders', 'Shoulders',  /shoulder|rotator|overhead press|lateral raise|face pull/],
  ['arms',      'Arms',       /bicep|tricep|grip|(hammer|bicep|ez|barbell|dumbbell) curl|skull|\bdips?\b/],
  ['core',      'Core',       /core|\babs\b|oblique|anti-rotation|plank|dead bug|pallof|crunch|carry/],
  ['glutes',    'Glutes',     /glute|hip thrust|bridge/],
  ['legs',      'Legs',       /quad|\blegs?\b|squat|lunge|step-?up|leg press|split/],
  ['hamstrings','Hamstrings', /hamstring|hinge|deadlift|\brdl\b|nordic|good morning/],
  ['calves',    'Calves & ankles', /calf|calves|ankle|\bfoot\b|pogo/],
  ['hips',      'Hips',       /\bhips?\b|adductor|groin|hip flexor/],
  ['mobility',  'Mobility & warm-up', /release|mobility|warm-?up|\bprep\b|rehearsal|\bspine\b|thoracic|stretch/],
];
function groupsOf(ex){
  const e = EXERCISES[exKey(ex)];
  if(e && e.groups && e.groups.length) return e.groups;
  const s = (ex.target || ex.name).toLowerCase(); return GROUPS.filter(g => g[2].test(s)).map(g => g[0]);
}
let pickGroup = '';
function setPickGroup(g){ pickGroup = pickGroup === g ? '' : g; renderChips(); renderPicks(); }
function renderChips(){
  const all = [...library().values()];
  const have = GROUPS.filter(g => all.some(x => groupsOf(x.ex).includes(g[0])));
  document.getElementById('pick-chips').innerHTML = `<button class="chip ${pickGroup ? '' : 'on'}" onclick="setPickGroup('')">All</button>` +
    have.map(g => `<button class="chip ${pickGroup === g[0] ? 'on' : ''}" onclick="setPickGroup('${g[0]}')">${esc(g[1])}</button>`).join('');
}
let pickTo = null;       // where a pick goes: null = the open session, or { add(ex, slot), back, title } for a draft plan
function showPicker(to){
  pickTo = to || null; pickGroup = pickTo ? '' : pickGroup;
  view='pick'; setTabs('pick');
  const n = list().length;
  document.getElementById('root').innerHTML = `
    ${pickTo ? `<span class="backlink" onclick="${pickTo.back}">${backIcon} Back to the draft</span>` : n ? `<span class="backlink" onclick="renderSlide()">${backIcon} Back to the session</span>` : ''}
    <div class="slide">
      <h2 class="ex-name">${pickTo ? pickTo.title : n ? 'Add an exercise' : 'What are you doing first?'}</h2>
      <p class="ex-detail">Search the plan and everything you've done before, or type a new one.</p>
      <div class="log-row"><input id="pick-q" type="search" placeholder="e.g. row, squat, plank" autocomplete="off" oninput="renderPicks()"></div>
      <div id="pick-chips" class="chips"></div>
      <div id="pick-list" class="pick-list"></div>
    </div>`;
  renderChips(); renderPicks();
  document.getElementById('pick-q').focus();
}
function renderPicks(){
  const q = document.getElementById('pick-q').value.trim(), ql = q.toLowerCase();
  const all = [...library().values()];
  const hits = all.filter(x => (!ql || x.ex.name.toLowerCase().includes(ql) || (x.ex.target||'').toLowerCase().includes(ql))
                           && (!pickGroup || groupsOf(x.ex).includes(pickGroup)));
  // things I've done before first (most recent), then the rest of the plan alphabetically
  // with a muscle group picked, the lifts come before the stretches and warm-ups for it
  const soft = x => pickGroup && pickGroup !== 'mobility' && groupsOf(x.ex).includes('mobility') ? 1 : 0;
  const first = x => pickTo?.first?.(x) ? 0 : 1;          // adding to a draft's section: its usual exercises lead
  hits.sort((a,b) => (first(a) - first(b)) || (soft(a) - soft(b)) || ((lastSets[exKey(b.ex)]?.day||'').localeCompare(lastSets[exKey(a.ex)]?.day||'')) || a.ex.name.localeCompare(b.ex.name));
  const shown = hits.slice(0, 60);
  PICKS = shown;
  let html = shown.map((x,i) => {
    const last = lastSets[exKey(x.ex)];
    const sub = [x.ex.target, last ? 'last ' + fmtDay(last.day) : ''].filter(Boolean).join(' · ');
    return `<button class="pick${pickTo ? ' with-pic' : ''}" onclick="addItem(${i})">${pickTo ? exThumb(exKey(x.ex)) : ''}<span>${esc(x.ex.name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
  }).join('');
  if(q && slugify(q) && !all.some(x => exKey(x.ex) === slugify(q))) html += `<button class="pick new" onclick="addNew()"><span>+ Add “${esc(q)}”</span><small>New exercise</small></button>`;
  if(!html) html = `<div class="empty">${pickGroup ? 'Nothing in this group yet.' : 'Type an exercise name to add it.'}</div>`;
  document.getElementById('pick-list').innerHTML = html;
}
let PICKS = [];
function addItem(i){ const x = PICKS[i]; if(x) pushItem(x.ex, x.slot); }
// a new exercise: the database adds it to the catalogue when its first set is saved (sets_fill_exercise)
function addNew(){ const name = document.getElementById('pick-q').value.trim(); if(slugify(name)) pushItem({ name, exercise:slugify(name), detail:'', log:true }, null); }
function pushItem(src, slot){
  if(pickTo) return pickTo.add(src, slot);
  const { alts, id, ...ex } = src;                       // an added exercise is exactly what I picked: no swapping
  const item = Object.assign({ stage:'main', detail:'', cues:[], log:true }, ex,
                             { id:'add:' + Date.now().toString(36) + Math.random().toString(36).slice(2,6), slot, added:true });
  cur.items.push(item); saveState();
  dir=1; idx = list().length - 1; renderSlide();
}
function removeItem(){
  const base = list()[idx]; if(!base || !base.added) return;
  if(!confirm(`Remove ${base.name} from this session?`)) return;
  cur.items = cur.items.filter(x => x.id !== base.id);
  delete cur.sets[base.id]; delete cur.checked[base.id]; delete cur.notes[base.id];
  saveState(); idx = Math.max(0, Math.min(idx, list().length - 1)); goHome();
}

// ---------------------------------------------------------------- the workout cards
function exId(){ return list()[idx].id; }
function toggleVideoView(){ videoView=!videoView; renderSlide(); }
function activeEx(){
  const base = list()[idx];
  const v = draft().swaps[base.id];
  if(!v || !base.alts || !base.alts[v-1]) return base;
  const a = base.alts[v-1];
  return { id:base.id, stage:base.stage, detail:base.detail, log:base.log, rest:(a.rest||base.rest), prog:(a.prog||base.prog),
           exercise:exKey(a), name:a.name, target:a.target, startW:a.startW, imgs:a.imgs, svgs:a.svgs, caps:a.caps, cues:a.cues, vid:a.vid, yt:a.yt, alts:base.alts };
}
function cycleSwap(){
  const base = list()[idx];
  if(!base.alts || !base.alts.length) return;
  const cur = draft().swaps[base.id]||0;
  draft().swaps[base.id] = (cur+1) % (base.alts.length+1);
  delete draft().sets[base.id];                  // a different exercise: start its sets fresh
  saveState(); pos=0; renderSlide();
}
function resetSwap(){ draft().swaps[exId()]=0; delete draft().sets[exId()]; saveState(); pos=0; renderSlide(); }

function go(d){ const n=idx+d; if(n<0||n>=list().length) return; dir=d; idx=n; pos=0; renderSlide(); }
// Ticking done moves on to the next card (after a beat, so the tick registers); unticking stays put.
function toggleDone(){
  const d=draft(), id=exId(); d.checked[id]=!d.checked[id]; saveState();
  if(!d.checked[id] || idx >= list().length-1) return renderSlide();
  refreshDone(id);
  const at = idx; setTimeout(() => { if(view==='workout' && idx===at && cur && cur.checked[id]){ flyOut(document.querySelector('.slide'), 1); } }, 300);
}
function setN(v){ draft().notes[exId()]=v; saveState(); }

function setPlan(detail){
  const m = detail.match(/(\d+)\s*x\s*(\d+)(?:\s*-\s*(\d+))?/i);
  return m ? { n:parseInt(m[1]), lo:parseInt(m[2]), hi:parseInt(m[3]||m[2]) } : { n:3, lo:null, hi:null };
}
function setsFor(ex){
  const d = draft(); const sp = setPlan(ex.detail);
  if(!d.sets[ex.id]) d.sets[ex.id] = Array.from({length: sp.n}, () => ({ w:'', r:'' }));
  return d.sets[ex.id];
}
// Sets with numbers count as done when I save (unless I've unticked the exercise), without ticking the box:
// the tick stays mine, so tapping it always means "done, next card".
function setVal(i, field, v){ const ex=activeEx(); setsFor(ex)[i][field]=v; saveState(); }
function hasNumbers(id){ return (cur.sets[id]||[]).some(s => String(s.w||'').trim() || String(s.r||'').trim()); }
function exDone(id){ return cur.checked[id] === true || (cur.checked[id] !== false && hasNumbers(id)); }
function refreshDone(id){
  const on = !!cur.checked[id], el = document.querySelector('.done-toggle');
  if(el){ el.className = 'done-toggle' + (on?' checked':''); el.querySelector('input').checked = on; el.lastChild.textContent = on ? 'Done' : 'Mark as done'; }
}
function addSet(){ const ex=activeEx(); const s=setsFor(ex); const last=s[s.length-1]||{w:'',r:''}; s.push({ w:last.w, r:'' }); saveState(); renderSlide(); }
function removeSet(){ const ex=activeEx(); const s=setsFor(ex); if(s.length>1){ s.pop(); saveState(); renderSlide(); } }
function applyWeight(w){ const ex=activeEx(); setsFor(ex).forEach(s=>{ if(!s.w) s.w=w; }); saveState(); renderSlide(); }

const num = v => { const m = String(v||'').replace(',', '.').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };
function fmtKg(x){ return x==null ? '' : (Math.round(x*10)/10)+'kg'; }

function suggestion(ex){
  const last = lastSets[exKey(ex)];
  if(!last || !last.sets.length) return null;
  const sp = setPlan(ex.detail), hold = parseHold(ex.detail) !== null;
  const ws = last.sets.map(s=>s.weight_kg).filter(x=>x!=null);
  const w = ws.length ? Math.max(...ws) : null;
  const what = last.sets.map(s => hold ? (s.seconds!=null ? s.seconds+'s' : '–') : (s.reps ?? '–')).join(', ');
  const dayTxt = new Date(last.day+'T12:00').toLocaleDateString(undefined,{day:'numeric',month:'short'});
  let next = null;
  if(!hold && w!=null && sp.hi && last.sets.length >= sp.n && last.sets.every(s => (s.reps||0) >= sp.hi)){
    next = w + 2;     // double progression: every set at the top of the range -> move up (2kg is the smallest dumbbell step)
  }
  return { text:`Last time (${dayTxt}): ${w!=null?fmtKg(w)+' × ':''}${what}`, w, next };
}

async function finishSession(){
  const d = cur, items = list();
  if(!d) return;
  if(!confirm(`Finish and save your ${sessTitle()} session?`)) return;
  clearTimeout(saveTimer);
  await pushDraft();
  if(!d.id) return toast('Couldn\'t save — check your connection and try again', true);
  const rows = [], keepIdx = idx;
  items.forEach((base, i) => {
    idx = i; const ex = activeEx();
    const sets = d.sets[base.id] || [];
    const hold = parseHold(ex.detail||'') !== null;
    const slot = base.added ? (base.slot||null) : base.id;
    const before = rows.length;
    sets.forEach((s, k) => {
      const w = num(s.w), r = num(s.r);
      if(w==null && r==null) return;
      rows.push({ activity_id:d.id, exercise:ex.name, exercise_id:exKey(ex), slot, set_no:k+1, weight_kg:w,
                  reps: hold ? null : (r==null?null:Math.round(r)), seconds: hold ? (r==null?null:Math.round(r)) : null,
                  reps_in_tank: hold || num(s.rir)==null ? null : Math.max(0, Math.round(num(s.rir))),
                  done: d.checked[base.id] !== false, note: k===0 ? (d.notes[base.id]||null) : null });
    });
    // ticked with no numbers (warm-ups, mobility, or a lift not written down): still a record of what I did
    if(rows.length === before && d.checked[base.id]){
      rows.push({ activity_id:d.id, exercise:ex.name, exercise_id:exKey(ex), slot, set_no:1, done:true, note: d.notes[base.id]||null });
    }
  });
  idx = keepIdx;
  // clear anything a half-finished earlier attempt wrote, so a retry never doubles the sets
  { const { error } = await db.from('sets').delete().eq('activity_id', d.id); if(error) return toast(error.message, true); }
  if(rows.length){ const { error } = await db.from('sets').insert(rows); if(error) return toast(error.message, true); }
  const mins = d.started_at ? Math.round((Date.now() - new Date(d.started_at)) / 60000) : null;
  const { id, ...data } = d;
  const { error } = await db.from('activities').update({ status:'done', duration_min: (mins!=null && mins < 300) ? Math.max(mins,1) : null, data }).eq('id', d.id);
  if(error) return toast(error.message, true);
  clearLocal(CUR_KEY); cur = null;
  toast('Saved'); await loadAll(); showHistory();
}

function videoUrl(term){ return 'https://www.youtube.com/results?search_query='+encodeURIComponent(/form/i.test(term) ? term : term+' form'); }
function openVideo(e){ return true; }

// ---- Timer feature (unchanged from the original app) ----
let timer = { running:false, remaining:0, total:0, id:null, mode:'hold', label:'' };
const timerLen = {};   // card -> timer length I set with -/+ or a preset, kept while the app is open
function timerKey(ex){ return (ex.id||'')+'|'+(ex.exercise||ex.name||''); }
function parseHold(detail){
  const d = detail.toLowerCase();
  let m = d.match(/(\d+)\s*min/);
  if(m) return parseInt(m[1])*60;
  let s = d.match(/(\d+)\s*-\s*(\d+)\s*sec/);
  if(s) return parseInt(s[2]);
  s = d.match(/(\d+)\s*sec/);
  if(s) return parseInt(s[1]);
  return null;
}
function timerInfo(ex){
  const ti = baseTimerInfo(ex);
  if(ti.mode!=='none' && timerLen[timerKey(ex)]) ti.seconds = timerLen[timerKey(ex)];
  return ti;
}
function baseTimerInfo(ex){
  const hold = parseHold(ex.detail);
  if(hold!==null){
    const perSide = /each side|each leg/i.test(ex.detail);
    return { mode:'hold', seconds:hold, label: perSide ? 'Hold each side' : 'Hold' };
  }
  const sets = ex.detail.match(/\d+\s*x\s*(\d+)(?:\s*-\s*(\d+))?/i);
  if(sets){
    const topReps = parseInt(sets[2]||sets[1]);
    return { mode:'rest', seconds: ex.rest || (topReps<=8 ? 90 : 60), label:'Rest between sets' };   // a slot can set its own rest (seconds)
  }
  return { mode:'none', seconds:0, label:'' };
}
function fmtTime(s){ const m=Math.floor(s/60), ss=s%60; return m>0 ? (m+':'+String(ss).padStart(2,'0')) : (ss+'s'); }
function stopTick(){ if(timer.id){ clearInterval(timer.id); timer.id=null; } }
function resetTimer(secs, mode, label){ stopTick(); timer.running=false; timer.total=secs; timer.remaining=secs; timer.mode=mode; timer.label=label; updateTimerUI(); }
function toggleTimer(){
  if(timer.running){ stopTick(); timer.running=false; updateTimerUI(); return; }
  if(timer.remaining<=0) timer.remaining=timer.total;
  timer.running=true;
  timer.id=setInterval(()=>{
    timer.remaining--;
    if(timer.remaining<=0){ timer.remaining=0; stopTick(); timer.running=false; updateTimerUI(true); if(navigator.vibrate) navigator.vibrate([200,100,200]); }
    else { updateTimerUI(); }
  },1000);
  updateTimerUI();
}
function setRest(secs){ timerLen[timerKey(activeEx())]=secs; resetTimer(secs,'rest','Rest between sets'); }
// -/+ buttons: change the timer's length (and the time left, if it's running or paused part-way)
function adjustTimer(d){
  const total = Math.max(5, timer.total + d), fresh = !timer.running && (timer.remaining===timer.total || timer.remaining<=0);
  timer.remaining = fresh ? total : Math.max(1, Math.min(total, timer.remaining + d));
  timer.total = total; timerLen[timerKey(activeEx())] = total;
  updateTimerUI();
}
function resetCardTimer(){ const ti=timerInfo(activeEx()); resetTimer(ti.seconds, ti.mode, ti.label); }
function updateTimerUI(done){
  const disp=document.getElementById('timer-display'), btn=document.getElementById('timer-btn'), ring=document.getElementById('timer-ring');
  if(!disp) return;
  disp.textContent = done ? 'Done!' : fmtTime(timer.remaining);
  disp.className = 'timer-display' + (done?' done':'') + (timer.running?' running':'');
  if(btn) btn.textContent = timer.running ? 'Pause' : (timer.remaining<timer.total && timer.remaining>0 ? 'Resume' : 'Start');
  if(ring){ const frac = timer.total? (timer.remaining/timer.total):0; ring.style.strokeDashoffset = 2*Math.PI*52*(1-frac); }
}

function setPos(p){
  pos=p;
  const ex=activeEx();
  const imgEl=document.getElementById('ex-img'), capEl=document.getElementById('pos-pill'), svgStage=document.getElementById('svg-stage');
  if(imgEl && ex.imgs){ imgEl.src=imgSrc(ex.imgs[p]); }
  if(svgStage && ex.svgs){ svgStage.innerHTML = ex.svgs[p] + `<span class="pos-pill" id="pos-pill">${ex.caps[p]||ex.caps[0]}</span>`; }
  if(capEl && !svgStage){ capEl.textContent=ex.caps[p]||ex.caps[0]; }
  document.querySelectorAll('.pos-toggle button').forEach((b,i)=>b.className = i===p?'active':'');
}

// ---------------------------------------------------------------- top bar
function setTabs(active){
  const bar = document.getElementById('tabs');
  if(cur && active && active !== 'start'){
    const at = cur.started_at ? new Date(cur.started_at).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) : '';
    bar.innerHTML = `<span class="sess-name" onclick="goHome()">${esc(sessTitle())}</span><span class="sess-at">${at ? 'started ' + at : ''}</span>
      <button class="sess-discard" onclick="discardSession()">Discard</button>`;
    bar.style.display = '';
  } else { bar.innerHTML = ''; bar.style.display = 'none'; }
  document.getElementById('btn-history').className = 'icon-btn' + (active==='history'?' active':'');
  document.getElementById('btn-drafts').className = 'icon-btn' + (active==='drafts'?' active':'');
  document.getElementById('btn-log').className = 'icon-btn' + (active==='log'?' active':'');
}

function renderSlide(){
  if(!loaded) return;
  if(!cur) return showStart();
  const list=window.list(); if(!list.length) return showPicker();
  if(idx >= list.length) idx = list.length - 1;
  view='workout'; setTabs('workout');
  const baseEx=list[idx], ex=activeEx(), d=draft();
  pos=0;
  const isDone=!!d.checked[baseEx.id];
  const enter = dir>=0?'24px':'-24px';

  let dots='<div class="dots">';
  list.forEach((e,i)=>{ let c='dot'; if(i===idx)c+=' active'; else if(exDone(e.id))c+=' done'; dots+=`<span class="${c}"></span>`; });
  dots+='</div>';

  const playIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  const aL='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
  const aR='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';

  let mediaStage;
  if(ex.svgs){ mediaStage = `<div class="photo-stage" id="svg-stage">${ex.svgs[0]}<span class="pos-pill" id="pos-pill">${ex.caps[0]}</span></div>`; }
  else if(ex.svg){ mediaStage = `<div class="photo-stage">${ex.svg}<span class="pos-pill" id="pos-pill">${ex.caps[0]}</span></div>`; }
  else if(ex.imgs){
    mediaStage = `<div class="photo-stage">
        <img id="ex-img" src="${imgSrc(ex.imgs[0])}" alt="${esc(ex.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
        <div class="photo-fallback">Image couldn't load — tap "Watch a real demo" below</div>
        <span class="pos-pill" id="pos-pill">${ex.caps[0]}</span>
      </div>`;
  } else { mediaStage = ''; }
  const hasPic = !!mediaStage;                         // no photo or drawing: show the video straight away
  if(videoView || (!hasPic && ex.yt)){
    mediaStage = ex.yt
      ? `<div class="photo-stage"><iframe src="https://www.youtube-nocookie.com/embed/${ex.yt}?rel=0&playsinline=1" title="${esc(ex.name)} demo" referrerpolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy"></iframe></div>`
      : `<div class="photo-stage"><div class="video-missing">No video picked for this one yet<a href="${videoUrl(ex.vid)}" target="_blank" rel="noopener">Search YouTube</a></div></div>`;
  }
  if(mediaStage){ mediaStage = `<div class="media-wrap">${hasPic ? `<button class="view-switch" onclick="toggleVideoView()">${videoView ? 'Picture' : '&#9654; Video'}</button>` : ''}${mediaStage}</div>`; }

  let posToggle='';
  if(!videoView && ((ex.imgs && ex.imgs.length>1) || (ex.svgs && ex.svgs.length>1)) && ex.caps.length>1){
    posToggle = `<div class="pos-toggle"><button class="active" onclick="setPos(0)">${ex.caps[0]}</button><button onclick="setPos(1)">${ex.caps[1]}</button></div>`;
  }

  let cues='<ul class="cues">';
  (ex.cues||[]).forEach(c=>{ const cls = c.toLowerCase().includes('video')||c.toLowerCase().includes('no photo') ? ' class="watch"' : ''; cues+=`<li${cls}>${c}</li>`; });
  cues+='</ul>';

  const doneToggle = `<label class="done-toggle ${isDone?'checked':''}"><input type="checkbox" ${isDone?'checked':''} onchange="toggleDone()">${isDone?'Done':'Mark as done'}</label>`;
  let logBlock;
  if(ex.log){
    const sets = setsFor(ex), sp = setPlan(ex.detail), hold = parseHold(ex.detail) !== null;
    const n = esc(d.notes[baseEx.id]||'');
    const sug = suggestion(ex);
    const anyW = sets.some(s=>s.w);
    let hint='';
    if(sug){
      hint = `<div class="wt-hint suggest">${esc(sug.text)}</div>`;
      if(!anyW && sug.next!=null) hint += `<div class="wt-hint" onclick="applyWeight('${sug.next}')">Every set hit ${sp.hi} last time — try ${fmtKg(sug.next)} &middot; tap to use</div>`;
      else if(!anyW && sug.w!=null) hint += `<div class="wt-hint" onclick="applyWeight('${sug.w}')">Use ${fmtKg(sug.w)} again &middot; tap to fill</div>`;
    } else if(ex.startW && !anyW){
      hint=`<div class="wt-hint suggest">Suggested start: ${esc(ex.startW)}<span class="wt-note"> — adjust to how it feels</span></div>`;
    }
    const repPh = hold ? 'secs' : (sp.lo ? (sp.lo===sp.hi ? String(sp.lo) : sp.lo+'-'+sp.hi) : 'reps');
    const rows = sets.map((s,i)=>`<div class="set-row"><span class="set-no">${i+1}</span>
        <input inputmode="decimal" placeholder="kg" value="${esc(s.w)}" oninput="setVal(${i},'w',this.value)">
        <span class="x">×</span>
        <input inputmode="numeric" placeholder="${repPh}" value="${esc(s.r)}" oninput="setVal(${i},'r',this.value)">${hold?'':`
        <input class="rir" inputmode="numeric" placeholder="RIR" title="Reps left in the tank" value="${esc(s.rir||'')}" oninput="setVal(${i},'rir',this.value)">`}</div>`).join('');
    logBlock=`<div class="log-block">
      <div class="sets${hold?'':' with-rir'}"><div class="set-head"><span>Set</span><span>Weight</span><span></span><span>${hold?'Seconds':'Reps'}</span>${hold?'':'<span title="Reps left in the tank">In tank</span>'}</div>
      ${rows}</div>
      <div class="set-tools"><button onclick="addSet()">+ set</button>${sets.length>1?'<button onclick="removeSet()">− set</button>':''}</div>
      ${hint}
      <div class="log-row"><input type="text" placeholder="How it felt" value="${n}" oninput="setN(this.value)"></div>
      ${doneToggle}</div>`;
  } else {
    logBlock=`<div class="log-block">${doneToggle}</div>`;
  }

  const atStart=idx===0, atEnd=idx===list.length-1;
  const nav=`<div class="nav"><button class="prev" onclick="go(-1)" ${atStart?'disabled':''}>${aL} Prev</button><button class="next" onclick="go(1)" ${atEnd?'disabled':''}>Next ${aR}</button></div>`;
  const nAdded = (d.items||[]).length;
  const finish = atEnd ? `<div class="finish"><button class="alt" onclick="showPicker()">+ Add another exercise</button></div>
                          <div class="finish"><button onclick="finishSession()">Finish &amp; save</button></div>`
                       : `<a class="extra-link" onclick="showPicker()">+ Add an exercise${d.mode==='plan' && nAdded ? ` (${nAdded} added)` : ''}</a>`;
  const removeLink = baseEx.added ? `<a class="extra-link" onclick="removeItem()">Remove from this session</a>` : '';

  let swapControl='';
  if(baseEx.alts && baseEx.alts.length){
    const cur = d.swaps[baseEx.id]||0, total = baseEx.alts.length+1, isAlt = cur>0;
    const label = isAlt ? ('Swapped &middot; '+cur+' of '+(total-1)+' &mdash; tap to change') : 'Swap this exercise';
    const swapIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
    swapControl = `<button class="swap-btn ${isAlt?'swapped':''}" onclick="cycleSwap()">${swapIcon}<span>${label}</span></button>` +
      (isAlt ? `<button class="swap-reset" onclick="resetSwap()">Back to original</button>` : '');
  }

  const ti = timerInfo(ex), circ = 2*Math.PI*52;
  let timerBlock = '', restPresets = '';
  if(ti.mode!=='none'){
    if(ti.mode==='rest'){ restPresets = `<div class="rest-presets"><button onclick="setRest(30)">30s</button><button onclick="setRest(60)">60s</button><button onclick="setRest(90)">90s</button><button onclick="setRest(120)">2m</button><button onclick="setRest(150)">2:30</button></div>`; }
    timerBlock = `<div class="timer-wrap">
      <div class="timer-head">${ti.mode==='hold'? 'Hold timer':'Rest timer'} &middot; <span class="timer-label">${ti.label}</span></div>
      <div class="timer-body">
        <div class="timer-ring-wrap">
          <svg viewBox="0 0 120 120" class="timer-svg"><circle cx="60" cy="60" r="52" class="ring-bg"/><circle cx="60" cy="60" r="52" class="ring-fg" id="timer-ring" style="stroke-dasharray:${circ};stroke-dashoffset:0"/></svg>
          <div class="timer-display" id="timer-display">${fmtTime(ti.seconds)}</div>
        </div>
        <div class="timer-controls">
          <button class="timer-btn" id="timer-btn" onclick="toggleTimer()">Start</button>
          <button class="timer-reset" onclick="resetCardTimer()">Reset</button>
        </div>
      </div>
      <div class="timer-adjust"><button onclick="adjustTimer(-10)">&minus;10s</button><button onclick="adjustTimer(-5)">&minus;5s</button><button onclick="adjustTimer(5)">+5s</button><button onclick="adjustTimer(10)">+10s</button></div>
      ${restPresets}
    </div>`;
  }

  document.getElementById('root').innerHTML = `
    <div class="counter">${STAGE_LABEL[ex.stage]||''} &middot; ${idx+1} of ${list.length}</div>
    ${dots}
    <div class="slide" style="--enter:${enter}">
      <span class="stage-badge stage-${ex.stage}">${STAGE_LABEL[ex.stage]||''}</span>
      <h2 class="ex-name">${esc(ex.name)}</h2>
      ${ex.detail ? `<p class="ex-detail">${ex.detail}</p>` : ''}
      ${ex.target ? `<div class="target-pill">${ex.target}</div>` : ''}
      ${swapControl}
      ${mediaStage}
      ${posToggle}
      ${cues}
      ${ex.prog ? `<div class="prog-note"><span class="prog-label">Progression</span>${ex.prog}</div>` : ''}
      <a class="videolink" href="${ex.yt ? 'https://www.youtube.com/watch?v='+ex.yt : videoUrl(ex.vid||ex.name)}" target="_blank" rel="noopener">${playIcon} ${ex.yt ? 'Open on YouTube' : 'Watch a real demo'}</a>
      ${logBlock}
      ${timerBlock}
      ${nav}
      ${finish}
      ${removeLink}
    </div>
    <p class="credit">Exercise photos from the public-domain free-exercise-db. Equipment may differ slightly from your plan — the movement is what matters.</p>`;
  const _ti = timerInfo(ex); stopTick(); timer.running=false; timer.total=_ti.seconds; timer.remaining=_ti.seconds; timer.mode=_ti.mode; timer.label=_ti.label; updateTimerUI();
}

// ---------------------------------------------------------------- history
function fmtDay(iso){ return new Date(iso+'T12:00').toLocaleDateString(undefined,{weekday:'short', day:'numeric', month:'short'}); }
const backIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
const back = () => `<span class="backlink" onclick="goHome()">${backIcon} ${cur ? 'Back to the session' : 'Back'}</span>`;

async function showHistory(){
  view='history'; setTabs('history');
  document.getElementById('root').innerHTML = back() + '<div class="loading">Loading&hellip;</div>';
  const { data, error } = await db.from('activities')
    .select('id,day,type,session_key,title,duration_min,distance_km,effort,notes,source,sets(exercise,set_no,weight_kg,reps,seconds,done,note)')
    .eq('status','done').order('day',{ascending:false}).order('created_at',{ascending:false}).limit(40);
  if(error){ document.getElementById('root').innerHTML = back() + `<div class="empty">${esc(error.message)}</div>`; return; }
  let html = back();
  if(!data.length){ html += '<div class="empty">Nothing saved yet.<br>Finish a gym session, or log a run or other sport with <b>+</b>.</div>'; }
  html += '<div class="history-wrap">';
  for(const a of data){
    const tag = a.type==='gym' ? (a.session_key==='custom' ? 'Gym' : SESSION_LABEL[a.session_key]||'Gym') : (SPORTS.find(s=>s[0]===a.type)||[0,a.type])[1];
    const bits = [a.duration_min?a.duration_min+' min':'', a.distance_km?a.distance_km+' km':'', a.effort?'effort '+a.effort+'/10':''].filter(Boolean).join(' · ');
    html += `<div class="history-entry"><div class="history-date-row"><span class="history-date">${fmtDay(a.day)}</span><span class="history-tag">${esc(tag)}</span></div>`;
    if(bits) html += `<div class="history-item"><span class="n">${esc(bits)}</span><span class="w">${a.source==='garmin'?'Garmin':''}</span></div>`;
    const byEx = {};
    (a.sets||[]).sort((x,y)=>x.set_no-y.set_no).forEach(s => (byEx[s.exercise] = byEx[s.exercise] || []).push(s));
    for(const [name, ss] of Object.entries(byEx)){
      const w = ss.map(s=>s.weight_kg).filter(x=>x!=null);
      const reps = ss.map(s => s.seconds!=null ? s.seconds+'s' : (s.reps ?? '–')).join(', ');
      html += `<div class="history-item"><span class="n">${esc(name)}${ss[0].done?'':' (not ticked)'}</span><span class="w">${w.length?fmtKg(Math.max(...w))+' × ':''}${esc(reps)}</span></div>`;
      if(ss[0].note) html += `<div class="history-note">${esc(ss[0].note)}</div>`;
    }
    if(a.notes) html += `<div class="history-note">${esc(a.notes)}</div>`;
    html += `<div class="history-actions"><button onclick="deleteActivity('${a.id}')">Delete</button></div></div>`;
  }
  html += `</div><p class="credit"><a onclick="signOut()">Sign out</a></p>`;
  document.getElementById('root').innerHTML = html;
}
async function deleteActivity(id){
  if(!confirm('Delete this entry? This can\'t be undone.')) return;
  const { error } = await db.from('activities').delete().eq('id', id);
  if(error) return toast(error.message, true);
  await loadAll(); showHistory();
}

// ---------------------------------------------------------------- log another sport
function showLog(){
  view='log'; setTabs('log');
  const opts = SPORTS.map(([k,l]) => `<option value="${k}">${l}</option>`).join('');
  document.getElementById('root').innerHTML = back() + `
    <div class="slide">
      <h2 class="ex-name">Log an activity</h2>
      <p class="ex-detail">Runs, football, swims, climbs, anything outside the gym cards. Garmin will fill runs in automatically later.</p>
      <div class="form">
        <label>Type<select id="lg-type">${opts}</select></label>
        <label>Date<input id="lg-day" type="date" value="${todayISO()}"></label>
        <div class="form-row">
          <label>Minutes<input id="lg-min" inputmode="numeric" placeholder="45"></label>
          <label>Distance (km)<input id="lg-km" inputmode="decimal" placeholder="optional"></label>
        </div>
        <label>How hard (1–10)<input id="lg-effort" type="range" min="1" max="10" value="5" oninput="document.getElementById('lg-eff-v').textContent=this.value"><span class="range-v" id="lg-eff-v">5</span></label>
        <label>Notes<textarea id="lg-notes" rows="3" placeholder="e.g. intervals 6×800m, legs heavy after football"></textarea></label>
      </div>
      <div class="finish"><button onclick="saveLog()">Save</button></div>
    </div>`;
}
async function saveLog(){
  const v = id => document.getElementById(id).value.trim();
  const row = { type:v('lg-type'), day:v('lg-day')||todayISO(), duration_min:num(v('lg-min')), distance_km:num(v('lg-km')),
                effort:parseInt(v('lg-effort')), notes:v('lg-notes')||null, source:'manual', status:'done',
                title:(SPORTS.find(s=>s[0]===v('lg-type'))||[0,'Activity'])[1] };
  const { error } = await db.from('activities').insert(row);
  if(error) return toast(error.message, true);
  toast('Saved'); showHistory();
}

// ---------------------------------------------------------------- swipe between cards
// Tinder-style: the card follows my finger and tilts; a flick or a drag of about 70px throws it
// off and brings in the next one, anything less springs back. Left = next, right = previous.
// Up-and-down drags scroll the page as usual, and drags that start in a text box (or a video) are left alone.
let drag = null;
function flyOut(card, d){
  if(!card){ go(d); return; }
  card.style.animation = 'none';
  card.style.transition = 'transform .22s ease-in, opacity .22s ease-in';
  card.style.transform = `translateX(${-d*120}%) rotate(${-d*14}deg)`;
  card.style.opacity = '0';
  setTimeout(() => { go(d); window.scrollTo({ top:0, behavior:'smooth' }); }, 200);
}
function snapBack(card){
  card.style.transition = 'transform .25s cubic-bezier(.2,1.4,.4,1)';
  card.style.transform = '';
}
document.addEventListener('touchstart', e => {
  drag = null;
  if(view !== 'workout' || e.touches.length !== 1 || e.target.closest('input, textarea, select, iframe')) return;
  const card = e.target.closest('.slide'); if(!card) return;
  const t = e.touches[0];
  drag = { card, x:t.clientX, y:t.clientY, dx:0, vx:0, lastX:t.clientX, lastT:performance.now(), lock:null };
}, { passive:true });
document.addEventListener('touchmove', e => {
  if(!drag) return;
  const t = e.touches[0], dx = t.clientX - drag.x, dy = t.clientY - drag.y;
  if(!drag.lock){
    if(Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    drag.lock = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if(drag.lock === 'y'){ drag = null; return; }                  // scrolling: leave it to the browser
    drag.card.style.animation = 'none'; drag.card.style.transition = 'none';
  }
  e.preventDefault();                                              // sideways: the card moves, not the page
  const now = performance.now();
  drag.vx = (t.clientX - drag.lastX) / Math.max(1, now - drag.lastT); drag.lastX = t.clientX; drag.lastT = now;
  drag.dx = dx;
  const blocked = (dx < 0 && idx >= list().length-1) || (dx > 0 && idx <= 0);
  const shown = blocked ? dx * 0.25 : dx;                          // nothing that way: it gives a little, then springs back
  drag.card.style.transform = `translateX(${shown}px) rotate(${shown/22}deg)`;
}, { passive:false });
function endDrag(){
  if(!drag || drag.lock !== 'x'){ drag = null; return; }
  const { card, dx, vx } = drag; drag = null;
  const d = dx < 0 ? 1 : -1, can = idx + d >= 0 && idx + d < list().length;
  const far = Math.abs(dx) > Math.min(window.innerWidth * 0.18, 70);
  const flick = Math.abs(dx) > 20 && Math.abs(vx) > 0.25 && Math.sign(vx) === Math.sign(dx);
  if(can && (far || flick)) flyOut(card, d); else snapBack(card);
}
document.addEventListener('touchend', endDrag, { passive:true });
document.addEventListener('touchcancel', endDrag, { passive:true });

start();
