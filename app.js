// Gym planner — app logic. Data lives in Supabase (see db/schema.sql); the plan is loaded from the `plans` table.
/* global supabase, GYM_CONFIG */
const IMG_BASE = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/';   // jsDelivr refuses this repo (over its 50 MB package limit)
function imgSrc(path){ return path ? IMG_BASE + path : ''; }
const db = supabase.createClient(GYM_CONFIG.url, GYM_CONFIG.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

let PLAN = {}, PLAN_META = {}, PLAN_ID = null;
let STAGE_LABEL = { warmup:'Warm-up', main:'Main session', cooldown:'Cool-down', mobility:'Mobility' };
let SESSION_LABEL = { morning:'Morning', lower:'Lower', upperH:'Upper H', upperV:'Upper V', full:'Home / Stability' };
let MY_ACTS = [];         // my activities from the profile: [{key, name, status}], what I can log
// Names for the standard types. Other activities go by my own name for them, or by the type itself ('kayaking').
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
let idx=0, dir=1, loaded=false, view='workout';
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
  const [{ data:plans, error:e1 }, { data:open, error:e2 }, { data:sets, error:e3 }, { data:exs, error:e4 }, { data:week, error:e5 }, { data:acts, error:e6 }, { data:goals, error:e7 }, sched] = await Promise.all([
    db.from('plans').select('id,version,plan').eq('active', true).limit(1),
    db.from('activities').select('id,day,session_key,started_at,data').eq('type','gym').eq('status','in_progress').order('started_at',{ascending:false}).limit(1),
    db.from('last_sets').select('exercise_id,exercise,weight_kg,reps,seconds,set_no,day'),
    db.from('exercises').select('id,name,target,groups,imgs,caps,cues,vid,yt,svgs,aliases,source,measure,per,load'),
    db.from('activities').select('session_key,day').eq('type','gym').eq('status','done').gte('day', mondayISO()),
    db.from('profile_activities').select('id,key,name,status,often,days,months').order('created_at').order('id'),
    db.from('profile_goals').select('activity_id,goal,due').order('position').order('id'),
    fetchSched(),
  ]);
  const err = e1||e2||e3||e4||e5||e6||e7;
  if(err){ document.getElementById('root').innerHTML = `<div class="empty">Couldn't load your data.<br>${esc(err.message)}</div>`; return; }
  MY_ACTS = ['active','occasional','wanted','thinking','inactive'].flatMap(s => withGoals(acts, goals).filter(a => a.status === s));      // in my life first (occasional, thinking: older rows)
  EXERCISES = {}; for(const e of exs) EXERCISES[e.id] = e;
  if(!plans.length){ PLAN_META = { days:{} }; PLAN = {}; return showProfile(); }      // a new user: the profile comes before a plan
  PLAN_ID = plans[0].id; PLAN_META = plans[0].plan; PLAN = hydrate(PLAN_META.days);
  SPLIT = PLAN_META.split || null;
  doneThisWeek = {}; for(const a of week) if(a.session_key && a.day > (doneThisWeek[a.session_key]||'')) doneThisWeek[a.session_key] = a.day;
  if(PLAN_META.stage_labels) STAGE_LABEL = PLAN_META.stage_labels;
  if(PLAN_META.day_labels) SESSION_LABEL = PLAN_META.day_labels;
  document.getElementById('tools').style.display = ''; chatDot();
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
  applySched(sched);
  loaded = true; goHome();
}
// Plan slots point at the catalogue: { id, stage, detail, log, prog, tips, startW, exercise, ...day-specific overrides,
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
// Preview: a draft session shown on the real workout cards, with logging off. { items, state, head, foot, back }
// While it's set, the cards read from it instead of the open session, and nothing is saved. Leaving the screen ends it.
let preview = null;
function startPreview(p){ endPreview(); preview = Object.assign({ state:emptyDraft(), back:idx }, p); idx = 0; dir = 1; videoView = false; renderSlide(); }
function endPreview(){ if(preview){ idx = preview.back; preview = null; stopTick(); Object.assign(timer, { running:false, key:'', remaining:0, total:0 }); } }   // the session's own timer comes back from localStorage
function draft(){ return preview ? preview.state : cur; }
// the exercises in the open session: the plan day's cards (if any) followed by anything added on the go
function list(){ if(preview) return preview.items; if(!cur) return []; return (cur.mode==='plan' ? (PLAN[cur.session_key]||[]) : []).concat(cur.items||[]); }
function sessTitle(){ return !cur ? '' : cur.mode==='plan' ? (SPLIT?.days.includes(cur.session_key) ? `${SPLIT.name}: ${SESSION_LABEL[cur.session_key]||cur.session_key}` : (SESSION_LABEL[cur.session_key]||cur.session_key)+' day') : 'Built as I go'; }
function readLocal(day){ try { return JSON.parse(localStorage.getItem('gym-draft-'+day) || 'null'); } catch(e){ return null; } }
function writeLocal(day, d){ try { localStorage.setItem('gym-draft-'+day, JSON.stringify(d)); } catch(e){} }
function clearLocal(day){ try { localStorage.removeItem('gym-draft-'+day); } catch(e){} }

let saveTimer = null;
function saveState(){
  if(preview || !cur) return;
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
function goHome(){ endPreview(); if(cur) { view='workout'; list().length ? renderSlide() : showPicker(); } else showStart(); }
let startKey = null;
function pickStart(d){
  startKey = d; document.getElementById('start-btn').textContent = 'Start ' + (SESSION_LABEL[d]||d);
  document.querySelectorAll('.sess-item').forEach(el => { const on = el.dataset.day === d; el.classList.toggle('on', on); el.querySelector('.sess').setAttribute('aria-pressed', on); });
}
function openSess(d){                                  // one summary open at a time; again to close
  clearTimeout(reviewPoll);
  document.querySelectorAll('.sess-item').forEach(el => {
    const b = el.querySelector('.sess-more'), open = el.dataset.day === d && b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', open); el.querySelector('.pd-sum').hidden = !open;
    if(open && doneThisWeek[d]) loadReview(d);
  });
}
// ---------------------------------------------------------------- a done session's review, on the home page
// The coach reviews a session a few minutes after it's saved (bot.py, review_sessions) and keeps the state on the
// session: data.review = { status: working → done | failed | skipped, partial while it writes, text, suggest, decided }.
// Reviews from before that are found by their text in messages ("[review of 2026-12-22 gym lower] …").
let reviewPoll = null, reviewAsked = new Set();
const REVIEW_RE = /^\[review of (\d{4}-\d\d-\d\d) ([a-z0-9-]+)(?: ([A-Za-z0-9_-]+))?\] /;
async function loadReview(d){
  clearTimeout(reviewPoll);
  const day = doneThisWeek[d], box = () => document.querySelector(`.sess-item[data-day="${d}"] .pd-sum`);
  if(!box()) return;
  if(!box().dataset.loaded) box().innerHTML = '<div class="loading">Loading&hellip;</div>';
  const [{ data:acts }, { data:msgs }] = await Promise.all([
    db.from('activities').select('id,day,started_at,duration_min,data,sets(exercise,set_no,weight_kg,reps,seconds,done,note)')
      .eq('type','gym').eq('status','done').eq('session_key', d).eq('day', day).order('started_at', { ascending:false }).limit(1),
    db.from('messages').select('text,created_at').like('text', `[review of ${day} gym%`).order('created_at', { ascending:false }).limit(5)]);
  const el = box(); if(!el || el.hidden || view !== 'start') return;
  const a = acts?.[0], rv = a?.data?.review || {};
  const old = (msgs||[]).map(m => m.text.match(REVIEW_RE) && { key:m.text.match(REVIEW_RE)[3], text:m.text.replace(REVIEW_RE, '') }).filter(Boolean);
  const legacy = (old.find(m => m.key === d) || old.find(m => !m.key))?.text;
  const name = SESSION_LABEL[d] || d, ended = a?.started_at ? new Date(a.started_at).getTime() + (a.duration_min||0)*60000 : 0;
  let body, poll = 0;
  if(rv.status === 'done' || (!rv.status && legacy)){
    // the coach's short summary; a review from before summaries: its opening sentence or two
    body = `<p>${esc(rv.summary || shortReview(rv.text || legacy))}</p>`
      + (rv.suggest?.length && !rv.decided ? `<p class="rv-note">It suggested a change to your plan. <a class="rv-inline" onclick="showCoach()">Answer it in chat &rsaquo;</a></p>` : '');
  } else if(rv.status === 'working'){
    body = `<p class="rv-working">${rv.partial ? esc(rv.partial) : 'Your coach is reviewing this session&hellip;'}</p>`; poll = 2500;
  } else if(rv.status === 'failed') body = '<p class="rv-note">The coach couldn\'t review this session. Ask about it in chat instead.</p>';
  else if(rv.status === 'skipped') body = '<p class="rv-note">Nothing with numbers to review in this session.</p>';
  else if(a && Date.now() - ended < 45*60000){ body = `<p class="rv-working">Waiting for your coach to review this session. ${esc(WAITING.replace('Waiting for the coach. ', ''))}</p>`; poll = 5000; }
  else body = '<p class="rv-note">No review for this session.</p>';
  const lines = a ? setLines(a.sets) : [], logged = lines.filter(x => x.logged), ticked = lines.length - logged.length;
  const did = a && lines.length ? `<details class="rv-did"><summary>What you did <span>${[a.duration_min && a.duration_min + ' min', lines.length + ' exercise' + (lines.length === 1 ? '' : 's')].filter(Boolean).map(esc).join(' &middot; ')}</span></summary>
      <div class="rv-grid">${logged.map(x => `<span>${esc(x.name)}</span><span>${esc(x.text)}</span>`).join('')}${ticked ? `<span class="rv-mute">Warm-up and stretches</span><span class="rv-mute">${ticked} ticked</span>` : ''}</div>
      <a class="rv-link" onclick="showHistory('${a.id}')">See in Plan &rsaquo;</a></details>` : '';
  const open = el.querySelector('.rv-did')?.open;
  el.innerHTML = `<div class="rv-box"><span class="rv-label">${'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>'} Coach's review</span>${body}
    ${rv.status === 'done' || (!rv.status && legacy) ? `<a class="rv-link" onclick="showCoach('${day} ${d}')">Read the full review &rsaquo;</a>` : ''}</div>${did}`;
  if(open) el.querySelector('.rv-did').open = true;
  el.dataset.loaded = '1';
  if(poll) reviewPoll = setTimeout(() => loadReview(d), poll);
}
function shortReview(t){
  const first = String(t||'').trim().split(/\n\s*\n/)[0];
  let out = '';
  for(const s of first.split(/(?<=[.!?])\s+/)){ if(out && out.length + s.length > 200) break; out = (out + ' ' + s).trim(); }
  return out;
}
// A change a session review suggested: answered in the Coach tab (Telegram has the same buttons; the first answer counts)
async function reviewDecide(activity, ok){
  const { error } = await db.from('coach_jobs').insert({ kind:'approve', input:{ activity, ok } });
  if(error) return toast(error.message, true);
  reviewAsked.add(activity); loadChat();
}
function showStart(){
  view='start'; setTabs('start');
  const order = (PLAN_META.day_order || Object.keys(PLAN)).filter(d => PLAN[d]);
  const mine = SPLIT ? order.filter(d => SPLIT.days.includes(d)) : order, extra = order.filter(d => !mine.includes(d));
  const done = mine.filter(d => doneThisWeek[d]).length;
  const due = comingUp().filter(r => r.type === 'gym' && mine.includes(r.session_key) && !doneThisWeek[r.session_key]);
  startKey = due[0]?.session_key || mine.find(d => !doneThisWeek[d] && !skippedNow(d)) || mine.find(d => !doneThisWeek[d]) || mine[0];      // the next one planned, or the next I haven't done this week
  // the name picks the session for Start; the count and chevron open its summary
  const row = d => `<div class="sess-item ${d===startKey ? 'on' : ''}" data-day="${d}"><div class="sess-top"><button class="sess" aria-pressed="${d===startKey}" onclick="pickStart('${d}')">${esc(SESSION_LABEL[d]||d)}
      ${doneThisWeek[d] ? `<b>&#10003; done ${esc(fmtDay(doneThisWeek[d]))}</b>` : ''}</button>
      <button class="sess-more" aria-expanded="false" aria-label="${doneThisWeek[d] ? `Coach's review of ${esc(SESSION_LABEL[d]||d)}` : `${PLAN[d].length} exercises in ${esc(SESSION_LABEL[d]||d)}`}" onclick="openSess('${d}')">${doneThisWeek[d] ? 'Review' : PLAN[d].length + ' exercises'}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg></button></div>${mine.includes(d) && SPLIT && !doneThisWeek[d] ? planBar(d) : ''}
    <div class="pd-sum" hidden>${doneThisWeek[d] ? '' : pdSummary(PLAN_META, d)}</div></div>`;
  document.getElementById('root').innerHTML = `
    <div class="slide">
      ${SPLIT ? `<p class="home-eyebrow">You're on &middot; week of ${esc(fmtDay(mondayISO()))}</p>
      <div class="home-split"><h2 class="ex-name">${esc(SPLIT.name)}</h2><button id="switch-btn" aria-expanded="false" aria-controls="switch" onclick="toggleSwitch()">Switch</button></div>
      <div id="switch" hidden></div>
      ${SPLIT.goal ? `<p class="ex-detail">${esc(SPLIT.goal)}</p>` : ''}
      <div class="week-bar" aria-hidden="true">${mine.map(d => `<i class="${doneThisWeek[d] ? 'on' : ''}"></i>`).join('')}</div>
      <p class="week-text">${done === mine.length ? `All ${done} sessions done this week` : `${done} of ${mine.length} sessions done this week`}</p>`
      : `<h2 class="ex-name">Start a session</h2>`}
      <div class="pick-list">${mine.map(row).join('')}</div>
    </div>
    ${homeComing()}
    ${SPLIT ? `<div class="slide home-more">
      <h2 class="ex-name">Additional sessions</h2>
      <p class="ex-detail">Do these any time, whichever split you're on.</p>
      <div class="pick-list">${extra.map(row).join('')}</div>
    </div>` : ''}
    <div class="home-bar"><button class="go" id="start-btn" onclick="startSession('plan', startKey)">Start ${esc(SESSION_LABEL[startKey]||startKey)}</button>
      <button onclick="startSession('custom')">Build as I go</button></div>`;
  chatDot(); refreshHome();
}
// ---------------------------------------------------------------- the Coach tab: chat with the coach
// One conversation with Telegram (the messages table). A message here leaves a coach_jobs row (kind 'chat') that the
// coach on my Mac answers (bot.py, app_chat): the reply fills in as it's written, then lands in messages. A change it
// wants my OK for comes back as output.suggest, with buttons; a tap leaves a kind 'approve' row.
let chatMsgs = [], chatJobs = [], chatPoll = null;
const chatBusy = j => j.status === 'pending' || j.status === 'working';
// "Ask about this exercise", a split or an injury: the next message carries it, as "[about: Title | detail] question",
// so the coach (and the history) knows what it was about.
let chatAbout = null, chatAll = false;
function askAbout(title, detail, hint, quick){ chatAbout = { title, detail, hint, quick }; showCoach(); document.getElementById('chat-in')?.focus(); }
function askAboutEx(){
  const ex = activeEx(), u = unitOf(ex);
  const done = setsFor(ex).filter(s => num(s.w) != null || num(s.r) != null).map(s => (num(s.w) != null ? fmtW(num(s.w), u) + ' × ' : '') + (s.r || '–'));
  askAbout(ex.name, [ex.detail && 'plan ' + ex.detail, ex.startW && 'current progression ' + ex.startW, done.length ? 'today so far ' + done.join(', ') : 'nothing logged yet today'].filter(Boolean).join(' · '));
}
let chatFocus = null, chatReviews = [];
function showCoach(focus){
  view = 'coach'; setTabs('coach'); chatMsgs = []; chatAll = false; chatLoad++; chatFocus = typeof focus === 'string' ? focus : null;
  const about = chatAbout ? `<div class="chat-about"><div><b>About: ${esc(chatAbout.title)}</b>${chatAbout.detail ? `<span>${esc(chatAbout.detail)}</span>` : ''}</div><button type="button" aria-label="Don't attach this" onclick="chatAbout=null; this.parentNode.remove(); document.querySelector('.chat-quick')?.remove()">&times;</button></div>${chatAbout.quick ? `<div class="chat-quick">${chatAbout.quick.map(q => `<button type="button" onclick="document.getElementById('chat-in').value=this.textContent; sendChat()">${esc(q)}</button>`).join('')}</div>` : ''}` : '';
  document.getElementById('root').innerHTML = `<div class="slide coach-page"><div class="coach-head"><h2 class="ex-name">Your coach</h2>${cur ? '<a class="extra-link" onclick="goHome()">&lsaquo; Back to your workout</a>' : ''}</div>
    <div class="chat-log" id="chat-log" aria-live="polite"><div class="loading">Loading&hellip;</div></div>
    <button type="button" class="chat-new" id="chat-new" onclick="chatToEnd()" hidden>New messages &darr;</button>
    ${about}<form class="chat-send" onsubmit="sendChat(event)"><textarea id="chat-in" rows="2" aria-label="Message to your coach" placeholder="${esc(chatAbout?.hint || (chatAbout ? 'Ask about this' : 'e.g. legs are heavy, what should I do today?'))}" onkeydown="if(event.key==='Enter' && !event.shiftKey && !('ontouchstart' in window)){ event.preventDefault(); sendChat(event); }"></textarea><button>Send</button></form></div>`;
  document.getElementById('chat-log').addEventListener('scroll', () => { if(chatMsgs.length && chatAtEnd()) chatSeen(); }, { passive:true });
  loadChat();
}
// "Read the full review": scroll to it (going back further if it's older than what's loaded) and mark it
async function focusReview(){
  const [day, key] = chatFocus.split(' '), find = () => [...document.querySelectorAll('.chat-msg[data-review]')].reverse()
    .find(el => el.dataset.review.trim() === `${day} ${key}` ) || [...document.querySelectorAll('.chat-msg[data-review]')].reverse().find(el => el.dataset.review.trim() === day);
  for(let i = 0; !find() && !chatAll && i < 4; i++) await chatEarlier();
  const el = find(); chatFocus = null; if(!el) return;
  el.classList.add('focus'); el.scrollIntoView({ block:'start' });
}
async function chatEarlier(){
  const first = chatMsgs[0]; if(!first) return;
  const { data, error } = await db.from('messages').select('id,role,text,channel,created_at').lt('created_at', first.created_at).order('created_at', { ascending:false }).limit(30);
  if(error) return toast(error.message, true);
  if(chatMsgs[0] !== first) return;                            // the chat was reopened meanwhile
  const older = (data||[]).slice().reverse(); if(older.length < 30) chatAll = true;
  const el = document.getElementById('chat-log'), below = el.scrollHeight - el.scrollTop;
  chatMsgs = [...older, ...chatMsgs];
  drawChat(); el.scrollTop = el.scrollHeight - below;          // stay where I was reading
}
// a dot on the Coach tab when the coach has said something since I last looked (here or on Telegram)
const SEEN_KEY = 'chatSeen';
async function chatDot(last){
  const { data } = last ? { data:[last] } : await db.from('messages').select('role,created_at').order('created_at', { ascending:false }).limit(1);
  const dot = document.querySelector('#btn-coach i'); if(!dot) return;
  dot.hidden = !(data?.[0]?.role === 'agent' && data[0].created_at > (localStorage.getItem(SEEN_KEY) || ''));
}
// Kept in step while it's open and on screen: every 2s while the coach is answering, otherwise every 15s, and straight
// away on coming back to the app (messages also arrive from Telegram, session reviews and Garmin nudges).
let chatLoad = 0;                                       // only the newest load counts, a slow older one is dropped
const chatAtEnd = () => { const el = document.getElementById('chat-log'); return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 60; };
function chatSeen(){
  const last = chatMsgs[chatMsgs.length-1]; if(!last || document.hidden) return;
  const btn = document.getElementById('chat-new'); if(btn) btn.hidden = true;
  if(localStorage.getItem(SEEN_KEY) === last.created_at) return;
  localStorage.setItem(SEEN_KEY, last.created_at); chatDot(last);
}
function chatToEnd(){ const el = document.getElementById('chat-log'); if(el) el.scrollTop = el.scrollHeight; chatSeen(); }
async function loadChat(toEnd){
  const load = ++chatLoad; clearTimeout(chatPoll);
  const since = new Date(Date.now() - 14*864e5).toISOString().slice(0,10);
  const [{ data:m, error }, { data:j, error:e2 }, { data:acts, error:e3 }] = await Promise.all([
    db.from('messages').select('id,role,text,channel,created_at').order('created_at', { ascending:false }).limit(30),
    db.from('coach_jobs').select('id,kind,status,input,output,created_at').in('kind', ['chat','approve']).neq('status', 'closed').order('created_at', { ascending:false }).limit(10),
    db.from('activities').select('id,day,session_key,data').eq('type','gym').eq('status','done').gte('day', since).order('day', { ascending:false }).limit(20)]);
  const el = document.getElementById('chat-log'); if(view !== 'coach' || !el || load !== chatLoad) return;
  const again = ms => { if(!document.hidden) chatPoll = setTimeout(loadChat, ms); };
  if(error){                                            // a dropped connection: keep what's on screen and try again
    if(!chatMsgs.length) el.innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    if(toEnd) chatToEnd();
    return again(15000);
  }
  const latest = (m||[]).reverse(), before = chatMsgs[chatMsgs.length-1], end = toEnd || !before || chatAtEnd();
  if(latest.length < 30) chatAll = true;
  // keep the earlier messages already loaded, unless so many are new that there'd be a gap
  const joins = chatMsgs.some(x => latest.some(y => y.id === x.id));
  if(before && !joins && latest.length === 30) chatAll = false;
  chatMsgs = [...(joins ? chatMsgs.filter(x => x.created_at <= latest[0].created_at && !latest.some(y => y.id === x.id)) : []), ...latest];
  if(!e2) chatJobs = j||[];
  if(!e3) chatReviews = (acts||[]).filter(a => a.data?.review?.suggest?.length && !a.data.review.decided).reverse();
  const last = chatMsgs[chatMsgs.length-1];
  // answered and nothing left to decide: done with
  const over = chatJobs.filter(x => !chatBusy(x) && !(x.kind === 'chat' && x.status === 'done' && x.output?.suggest && !x.output?.decided)).map(x => x.id);
  if(chatJobs.some(x => over.includes(x.id) && x.kind === 'approve')) loadSched();      // it may have moved something
  if(over.length) db.from('coach_jobs').update({ status:'closed' }).in('id', over).then(() => {});
  drawChat();
  if(end) chatToEnd();
  else if(last && last.id !== before.id) document.getElementById('chat-new').hidden = false;      // reading further up: say so, don't jump
  if(last) chatDot(last);
  if(chatFocus) focusReview();
  again(chatJobs.some(chatBusy) || chatReviews.some(a => reviewAsked.has(a.id)) ? 2000 : 15000);
}
document.addEventListener('visibilitychange', () => {
  if(document.hidden) return clearTimeout(chatPoll);
  if(loaded) view === 'coach' ? loadChat() : chatDot();
});
function drawChat(){
  const el = document.getElementById('chat-log'); if(!el) return;
  const time = iso => new Date(iso).toLocaleString([], { weekday:'short', hour:'2-digit', minute:'2-digit' });
  // a session review is saved as "[review of 2026-12-22 gym lower] …" for the coach; here it gets a heading.
  // A question about something is "[about: Title | detail] …": a small label says what it was about.
  const words = t => t.replace(REVIEW_RE, (_, d, k, key) => `Review of your ${key && SESSION_LABEL[key] || (k === 'gym' ? 'gym session' : activityName(k))} on ${fmtDay(d)}\n\n`);
  const ABOUT = /^\[about: ([^|\]]*)(?: \|[^\]]*)?\] ?/;
  const tag = t => { const r = t.match(REVIEW_RE); return r ? ` data-review="${r[1]} ${r[3]||''}"` : ''; };
  const bubble = m => `<div class="chat-msg ${m.role === 'me' ? 'me' : 'coach'}"${tag(m.text)}>${ABOUT.test(m.text) ? `<span class="chat-about-tag">About ${esc(m.text.match(ABOUT)[1])}</span>` : ''}<p>${esc(words(m.text.replace(ABOUT, '')))}</p><small>${esc(time(m.created_at))}${m.channel === 'telegram' ? ' &middot; Telegram' : ''}</small></div>`;
  const asked = new Set(chatJobs.filter(x => x.kind === 'approve').map(x => x.input?.chat));
  const offers = chatJobs.filter(x => x.kind === 'chat' && x.status === 'done' && x.output?.suggest && !x.output?.decided).reverse().map(x => planOffer(x, asked.has(x.id)) ||
    `<div class="chat-offer"><b>Suggested change</b><ul>${x.output.suggest.map(t => `<li>${esc(t)}</li>`).join('')}</ul>${asked.has(x.id) ? '<p class="chat-wait">Sent, the coach is on it…</p>'
      : `<div><button class="go" onclick="chatDecide('${x.id}', true)">Do it</button><button onclick="chatDecide('${x.id}', false)">No</button></div>`}</div>`).join('');
  const fromReviews = chatReviews.map(a => `<div class="chat-offer"><b>Suggested after your ${esc(SESSION_LABEL[a.session_key] || 'gym session')} on ${esc(fmtDay(a.day))}</b><ul>${a.data.review.suggest.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`
    + (reviewAsked.has(a.id) ? '<p class="chat-wait">Sent, the coach is on it…</p>' : `<div><button class="go" onclick="reviewDecide('${a.id}', true)">Do it</button><button onclick="reviewDecide('${a.id}', false)">No</button></div>`) + '</div>').join('');
  const busy = chatJobs.filter(chatBusy).reverse().map(x => `<div class="chat-msg coach typing"><p>${x.output?.partial ? esc(x.output.partial) : isWaiting(x) ? esc(WAITING) : 'Thinking&hellip;'}</p></div>`).join('');
  const earlier = chatMsgs.length && !chatAll ? '<button class="chat-earlier" onclick="chatEarlier()">Show earlier messages</button>' : '';
  const html = earlier + (chatMsgs.length || busy ? chatMsgs.map(bubble).join('') : '<p class="ex-detail">Ask about today\'s session, a niggle, or a change to your plan. Same coach as on Telegram.</p>') + fromReviews + offers + busy;
  if(el.drawn === html) return;                          // nothing new: leave the page (and any selected text) alone
  const top = el.scrollTop; el.innerHTML = el.drawn = html; el.scrollTop = top;
}
async function sendChat(e){
  e?.preventDefault();
  const box = document.getElementById('chat-in'), typed = box.value.trim(); if(!typed) return;
  const text = chatAbout ? `[about: ${chatAbout.title.replace(/[|\]]/g, ' ')}${chatAbout.detail ? ' | ' + chatAbout.detail.replace(/\]/g, ' ') : ''}] ${typed}` : typed;
  box.value = '';
  const { error } = await db.from('messages').insert({ role:'me', text, channel:'app' });
  if(error){ box.value = typed; return toast('Couldn\'t send: ' + error.message, true); }
  chatAbout = null; document.querySelector('.chat-about')?.remove(); document.querySelector('.chat-quick')?.remove(); box.placeholder = 'e.g. legs are heavy, what should I do today?';
  const { error:e2 } = await db.from('coach_jobs').insert({ kind:'chat', input:{ text } });
  if(e2) toast('Saved, but the coach wasn\'t asked: ' + e2.message, true);
  loadChat(true);
}
async function chatDecide(id, ok){
  const { error } = await db.from('coach_jobs').insert({ kind:'approve', input:{ chat:id, ok, ...(ok && Object.keys(offerParts[id] || {}).length ? { parts:offerParts[id] } : {}) } });
  if(error) return toast(error.message, true);
  loadChat();
}

async function startSession(mode, key){
  endPreview();
  cur = Object.assign(emptyDraft(), { mode, session_key: mode==='plan' ? key : 'custom', day: todayISO(), started_at: new Date().toISOString() });
  cur.saved_at = Date.now(); writeLocal(CUR_KEY, cur);
  idx=0; dir=1; pickGroups=[];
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
      (base.alts||[]).forEach(a => add({ stage:base.stage, detail:base.detail, log:base.log, tips:base.tips, ...a }, base.id));      // its own progression note, never the main one's weights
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
  ['lats',      'Lats',       /\blats?\b|pulldown|pull-?up|chin-?up/],
  ['upper-back','Upper back', /upper[- ]back|mid-back|\brow\b|face pull|pull-apart/],
  ['lower-back','Lower back', /lower[- ]back|good morning|back extension/],
  ['biceps',    'Biceps',     /bicep|(hammer|ez|barbell|dumbbell) curl/],
  ['triceps',   'Triceps',    /tricep|skull|\bdips?\b/],
  ['grip',      'Forearms & grip', /grip|farmer|dead hang|wrist|forearm/],
  ['traps',     'Traps',      /\btraps?\b|shrug|farmer/],
  ['upper-chest','Upper chest', /upper chest|incline.*(press|fly)/],
  ['mid-chest', 'Mid chest',  /bench|chest press|push-?up|\bfly|flye/],
  ['lower-chest','Lower chest', /lower chest|decline|incline push-?up/],
  ['front-shoulders','Front shoulders', /shoulder press|overhead press|front raise/],
  ['side-shoulders','Side shoulders', /lateral raise|side shoulder/],
  ['rear-shoulders','Rear shoulders', /rear|face pull|pull-apart|reverse fly/],
  ['abs',       'Abs',        /\babs\b|crunch|sit-?up|curl-?up|plank|dead bug|leg raise/],
  ['obliques',  'Obliques',   /oblique|side plank|wood ?chop|twist/],
  ['rotation',  'Rotation control', /rotation core|anti-rotation|pallof|wood ?chop|bird dog/],
  ['rotator-cuff','Rotator cuff', /rotator|external rotation|internal rotation/],
  ['quads',     'Quads',      /quad|squat|lunge|leg press|step-?up|split/],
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
// Muscle-group filters: any number at once, an exercise in any of them shows. Tap the chips, or type \ (or /) in the
// search box and the start of a group: "\chest" then Enter, a space or a tap. Backspace in an empty box takes off the last one.
// Some groups are parents: \legs, then quads, glutes, hamstrings… A parent covers all of its subgroups and the broad tag
// (last in its row); choosing a subgroup narrows it down. TOP is the order of the first row.
const PARENTS = [['p-chest','Chest',['upper-chest','mid-chest','lower-chest'],['chest']], ['p-back','Back',['lats','upper-back','traps','lower-back'],['back']],
                 ['p-shoulders','Shoulders',['front-shoulders','side-shoulders','rear-shoulders','rotator-cuff'],['shoulders']], ['p-arms','Arms',['biceps','triceps','grip'],['arms']],
                 ['p-legs','Legs',['quads','glutes','hamstrings','calves','hips'],['legs']],
                 ['p-core','Core',['abs','obliques','rotation'],['core']]];
const TOP = ['p-chest','p-back','p-shoulders','p-arms','p-legs','p-core','mobility'];
const parentOf = k => PARENTS.find(p => p[2].includes(k) || p[3].includes(k)), subsOf = k => PARENTS.find(p => p[0] === k)?.[2] || [];
const groupName = k => (PARENTS.find(p => p[0] === k) || GROUPS.find(g => g[0] === k))[1];
const pickWanted = () => new Set(pickGroups.flatMap(k => { const p = PARENTS.find(p => p[0] === k); return p ? [...p[2], ...p[3]] : [k]; }));
let pickGroups = [], pickHi = 0;
// every parent that's on, itself or through one of its subgroups, in the order I chose them: each shows its own row
const openParents = () => [...new Set(pickGroups.map(k => subsOf(k).length ? k : parentOf(k)?.[0]).filter(Boolean))];
const FILTER = /(^|\s)[\\/]([a-z]*)$/i;
const pickText = () => document.getElementById('pick-q').value.replace(FILTER, '').trim();       // the search without a half-typed filter
// every filter with something in it, in order, each parent followed by its subgroups
function pickHave(){
  const has = new Set([...library().values()].flatMap(x => groupsOf(x.ex)));
  return TOP.flatMap(k => { const p = PARENTS.find(p => p[0] === k); if(!p) return has.has(k) ? [k] : []; return [...p[2], ...p[3]].some(x => has.has(x)) ? [k, ...p[2].filter(x => has.has(x))] : []; });
}
function pickOptions(){
  const m = FILTER.exec(document.getElementById('pick-q').value); if(!m) return null;
  const t = m[2].toLowerCase(), hit = k => groupName(k).toLowerCase().startsWith(t) ? 0 : groupName(k).toLowerCase().split(/[^a-z]+/).some(w => w.startsWith(t)) ? 1 : 2;
  const last = openParents().at(-1), near = k => last && parentOf(k)?.[0] === last ? 0 : 1;            // after \legs, its muscles lead the menu
  return pickHave().filter(k => !pickGroups.includes(k) && hit(k) < 2).sort((a,b) => hit(a) - hit(b) || near(a) - near(b));
}
function togglePickGroup(k){
  if(!k) pickGroups = [];
  else if(pickGroups.includes(k)) pickGroups = pickGroups.filter(x => x !== k);
  else pickGroups = [...pickGroups.filter(x => x !== parentOf(k)?.[0] && !subsOf(k).includes(x)), k];      // a subgroup takes over from its parent, a parent from its subgroups
  renderChips(); renderPicks();
}
function choosePick(g){                                // from the typed menu: the filter goes on, the typed part goes away
  const q = document.getElementById('pick-q'); q.value = q.value.replace(FILTER, '$1'); if(!q.value.trim()) q.value = '';
  pickHi = 0; togglePickGroup(g); renderPickMenu(); q.focus();
}
function renderPickMenu(){
  const opts = pickOptions(), box = document.getElementById('pick-menu'), q = document.getElementById('pick-q');
  box.hidden = !opts; q.setAttribute('aria-expanded', !!opts); if(!opts){ q.removeAttribute('aria-activedescendant'); return; }
  pickHi = Math.max(0, Math.min(pickHi, opts.length - 1));
  box.innerHTML = opts.map((g,i) => `<div role="option" id="pick-opt-${i}" class="${i===pickHi?'on':''}" aria-selected="${i===pickHi}" onclick="choosePick('${g}')">${esc(groupName(g))}${parentOf(g) ? `<small>${esc(parentOf(g)[1])}</small>` : ''}</div>`).join('') || '<p>No muscle group like that.</p>';
  if(opts.length){ q.setAttribute('aria-activedescendant', 'pick-opt-' + pickHi); const on = box.children[pickHi]; box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - box.clientHeight + on.offsetHeight); }
}
function pickInput(q){
  const m = /(^|\s)[\\/]([a-z]+)\s$/i.exec(q.value);   // a space finishes a filter, so several can be typed in a row
  if(m){ q.value = q.value.slice(0, -1); const o = pickOptions(); if(o.length) return choosePick(o[0]); q.value += ' '; }
  pickHi = 0; renderPickMenu(); renderPicks();
}
function pickKeydown(e){
  const q = e.target, opts = pickOptions();
  if(e.key === 'Backspace' && !q.value && pickGroups.length){ e.preventDefault(); return togglePickGroup(pickGroups.at(-1)); }
  if(!opts) return;
  if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){ e.preventDefault(); pickHi += e.key === 'ArrowDown' ? 1 : -1; renderPickMenu(); }
  else if(e.key === 'Enter' && opts.length){ e.preventDefault(); choosePick(opts[pickHi]); }
  else if(e.key === 'Escape'){ e.preventDefault(); q.value = q.value.replace(FILTER, '$1'); renderPickMenu(); renderPicks(); }
}
function renderChips(){                                // filters that are on sit in the search box as tags; the rows below offer the rest
  const have = pickHave(), chip = k => `<button class="chip" onclick="togglePickGroup('${k}')">${esc(groupName(k))}</button>`;
  document.getElementById('pick-tags').innerHTML = pickGroups.map(k => `<button class="tag" aria-label="Remove filter ${esc(groupName(k))}" onclick="event.stopPropagation(); togglePickGroup('${k}'); document.getElementById('pick-q').focus()">${esc(groupName(k))} <span aria-hidden="true">&times;</span></button>`).join('');
  document.getElementById('pick-q').placeholder = pickGroups.length ? '' : 'Search, or \\ to filter';
  // top row: the groups. One that's open stays there, outlined, with its own row of muscles underneath.
  const top = have.filter(k => !parentOf(k)), open = openParents();
  document.getElementById('pick-chips').innerHTML = `<button class="chip ${pickGroups.length ? '' : 'on'}" onclick="togglePickGroup('')">All</button>`
    + top.map(k => open.includes(k) ? chip(k).replace('class="chip"', 'class="chip open" aria-expanded="true"') : pickGroups.includes(k) ? '' : chip(k)).join('');
  document.getElementById('pick-subs').innerHTML = open.map(p => {
    const subs = subsOf(p).filter(k => have.includes(k) && !pickGroups.includes(k));
    return subs.length ? `<div class="chips subs" role="group" aria-label="${esc(groupName(p))} muscles">${open.length > 1 ? `<span>${esc(groupName(p))}</span>` : ''}${subs.map(chip).join('')}</div>` : '';
  }).join('');
}
let pickTo = null;       // where a pick goes: null = the open session, or { add(ex, slot), back, title } for a draft plan
function showPicker(to){
  pickTo = to || null; pickPage = 0; pickKey = ''; pickHi = 0; if(pickTo) pickGroups = [];
  view='pick'; setTabs('pick');
  const n = list().length;
  document.getElementById('root').innerHTML = `
    ${pickTo ? `<span class="backlink" onclick="${pickTo.back}">${backIcon} ${pickTo.backLabel || 'Back to the draft'}</span>` : n ? `<span class="backlink" onclick="renderSlide()">${backIcon} Back to the session</span>` : ''}
    <div class="slide">
      <h2 class="ex-name">${pickTo ? pickTo.title : n ? 'Add an exercise' : 'What are you doing first?'}</h2>
      <p class="ex-detail">${pickTo?.hint || "Search the plan and everything you've done before, or type a new one."}</p>
      <div class="pick-box" onclick="document.getElementById('pick-q').focus()"><span id="pick-tags"></span><input id="pick-q" type="search" placeholder="Search, or \\ to filter" autocomplete="off" autocapitalize="off" role="combobox" aria-expanded="false" aria-controls="pick-menu" aria-label="Search exercises. Type a backslash to filter by muscle group" oninput="pickInput(this)" onkeydown="pickKeydown(event)"></div>
      <div id="pick-menu" class="pick-menu" role="listbox" aria-label="Muscle groups" hidden></div>
      <div id="pick-chips" class="chips"></div>
      <div id="pick-subs"></div>
      <div id="pick-list" class="pick-list"></div>
      <div id="pick-pages" class="pages"></div>
    </div>${pickTo?.has ? `<div class="pick-done"><button class="pf-btn go" id="pick-done" onclick="${pickTo.back}">Done</button></div>` : ''}`;
  renderChips(); renderPicks();
  document.getElementById('pick-q').focus();
}
const PER_PAGE = 10;
let pickPage = 0, pickKey = '';
function pickTurn(d){ pickPage += d; renderPicks(); document.getElementById('pick-chips').scrollIntoView({ block:'start' }); }
function renderPicks(){
  const q = pickText(), ql = q.toLowerCase(), wanted = pickWanted();
  const all = [...library().values()];
  const hits = all.filter(x => (!ql || x.ex.name.toLowerCase().includes(ql) || (x.ex.target||'').toLowerCase().includes(ql))
                           && (!pickGroups.length || groupsOf(x.ex).some(g => wanted.has(g))));
  // things I've done before first (most recent), then the rest of the plan alphabetically
  // with a muscle group picked, the lifts come before the stretches and warm-ups for it
  const soft = x => pickGroups.length && !pickGroups.includes('mobility') && groupsOf(x.ex).includes('mobility') ? 1 : 0;
  const first = x => pickTo?.first?.(x) ? 0 : 1;          // adding to a draft's section: its usual exercises lead
  hits.sort((a,b) => (first(a) - first(b)) || (soft(a) - soft(b)) || ((lastSets[exKey(b.ex)]?.day||'').localeCompare(lastSets[exKey(a.ex)]?.day||'')) || a.ex.name.localeCompare(b.ex.name));
  const key = ql + '|' + pickGroups; if(key !== pickKey){ pickKey = key; pickPage = 0; }        // a new search starts at the first page
  const pages = Math.max(1, Math.ceil(hits.length / PER_PAGE)); pickPage = Math.min(pickPage, pages - 1);
  const from = pickPage * PER_PAGE, shown = hits.slice(from, from + PER_PAGE);
  PICKS = shown;
  let html = shown.map((x,i) => {
    const last = lastSets[exKey(x.ex)];
    const sub = [x.ex.target, last ? 'last ' + fmtDay(last.day) : ''].filter(Boolean).join(' · ');
    const on = pickTo?.has?.(exKey(x.ex));               // choosing several: tapping again takes it off
    const pick = `<button class="pick${on ? ' on' : ''}" ${pickTo?.has ? `aria-pressed="${on}"` : ''} onclick="addItem(${i})"><span>${esc(x.ex.name)}${on ? ' <em>Added</em>' : ''}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
    return pickTo ? `<div class="pick-pic">${exEye(exKey(x.ex))}${pick}</div>` : pick;
  }).join('');
  if(!pickTo?.has && q && slugify(q) && !all.some(x => exKey(x.ex) === slugify(q))) html += `<button class="pick new" onclick="addNew()"><span>+ Add “${esc(q)}”</span><small>New exercise</small></button>`;
  if(!html) html = `<div class="empty">${pickGroups.length ? 'Nothing matches those filters.' : pickTo?.has ? 'Nothing matches that search.' : 'Type an exercise name to add it.'}</div>`;
  document.getElementById('pick-list').innerHTML = html;
  if(pickTo?.has) document.getElementById('pick-done').textContent = pickTo.count() ? `Done, ${pickTo.count()} chosen` : 'Done';
  document.getElementById('pick-pages').innerHTML = pages < 2 ? '' : `<button onclick="pickTurn(-1)" ${pickPage ? '' : 'disabled'}>Previous</button>
    <span role="status">${from+1}&ndash;${from+shown.length} of ${hits.length}</span><button onclick="pickTurn(1)" ${pickPage < pages-1 ? '' : 'disabled'}>Next</button>`;
}
let PICKS = [];
function addItem(i){ const x = PICKS[i]; if(x) pushItem(x.ex, x.slot); }
// a new exercise: the database adds it to the catalogue when its first set is saved (sets_fill_exercise)
function addNew(){ const name = pickText(); if(slugify(name)) pushItem({ name, exercise:slugify(name), detail:'', log:true }, null); }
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
function activeEx(){
  const base = list()[idx];
  const v = draft().swaps[base.id];
  if(!v || !base.alts || !base.alts[v-1]) return base;
  const a = base.alts[v-1];
  return { id:base.id, stage:base.stage, detail:(a.detail||base.detail), log:(a.log ?? base.log), rest:(a.rest||base.rest), prog:a.prog, tips:(a.tips||base.tips),
           exercise:exKey(a), name:a.name, target:a.target, startW:a.startW, imgs:a.imgs, svgs:a.svgs, caps:a.caps, cues:a.cues, vid:a.vid, yt:a.yt, alts:base.alts };
}
function cycleSwap(){
  const base = list()[idx];
  if(!base.alts || !base.alts.length) return;
  const cur = draft().swaps[base.id]||0;
  draft().swaps[base.id] = (cur+1) % (base.alts.length+1);
  delete draft().sets[base.id];                  // a different exercise: start its sets fresh
  saveState(); renderSlide();
}
function resetSwap(){ draft().swaps[exId()]=0; delete draft().sets[exId()]; saveState(); renderSlide(); }

function go(d){ const n=idx+d; if(n<0||n>=list().length) return; dir=d; idx=n; renderSlide(); }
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
function setVal(i, field, v){ const ex=activeEx(); setsFor(ex)[i][field] = field === 'w' ? fromBox(v, unitOf(ex)) : v; saveState(); }
function hasNumbers(id){ return (draft().sets[id]||[]).some(s => String(s.w||'').trim() || String(s.r||'').trim()); }
function exDone(id){ return draft().checked[id] === true || (draft().checked[id] !== false && hasNumbers(id)); }
function refreshDone(id){
  const on = !!cur.checked[id], el = document.querySelector('.done-toggle');
  if(el){ el.className = 'done-toggle' + (on?' checked':''); el.querySelector('input').checked = on; el.lastChild.textContent = on ? 'Done' : 'Mark as done'; }
}
function addSet(){ const ex=activeEx(); const s=setsFor(ex); const last=s[s.length-1]||{w:'',r:''}; s.push({ w:last.w, r:'' }); saveState(); renderSlide(); }
function removeSet(){ const ex=activeEx(); const s=setsFor(ex); if(s.length>1){ s.pop(); saveState(); renderSlide(); } }
function applyWeight(w){ const ex=activeEx(); setsFor(ex).forEach(s=>{ if(!s.w) s.w=w; }); saveState(); renderSlide(); }

const num = v => { const m = String(v||'').replace(',', '.').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; };
function fmtKg(x){ return x==null ? '' : (Math.round(x*10)/10)+'kg'; }
// kg or lb on a workout card, chosen per exercise and remembered on this device. Weights are always stored in kg:
// in lb the boxes, last time, the progression and any "28kg" in the card's text are shown converted, and what I type
// is turned back into kg (to the gram, so 80lb comes back as 80).
const LB = 2.20462262;
const UNIT_KEY = 'units', units = () => { try { return JSON.parse(localStorage.getItem(UNIT_KEY) || '{}'); } catch(e){ return {}; } };
const unitOf = ex => units()[exKey(ex)] === 'lb' ? 'lb' : 'kg';
function setUnit(u){ const m = units(); if(u === 'lb') m[exKey(activeEx())] = 'lb'; else delete m[exKey(activeEx())]; localStorage.setItem(UNIT_KEY, JSON.stringify(m)); renderSlide(); }
const r1 = x => String(Math.round(x*10)/10);
const toUnit = (kg, u) => u === 'lb' ? kg * LB : kg;
const fmtW = (kg, u) => kg==null ? '' : r1(toUnit(kg, u)) + u;
const boxW = (w, u) => num(w) == null ? w : u === 'lb' ? r1(num(w) * LB) : /\.\d{3}/.test(w) ? String(Math.round(num(w)*100)/100) : w;   // a stored kg value, as the box shows it
const fromBox = (v, u) => u === 'lb' && num(v) != null ? String(Math.round(num(v) / LB * 1000) / 1000) : v;
const lbText = t => t == null ? t : Array.isArray(t) ? t.map(lbText) : String(t).replace(/(\d+(?:\.\d+)?)(\s?)kg\b/g, (_, n, sp) => r1(parseFloat(n) * LB) + sp + 'lb');

const loadOf = ex => LOADS[EXERCISES[exKey(ex)]?.load];      // what this exercise's weight number means (loads.js)
function suggestion(ex, u='kg'){
  const last = lastSets[exKey(ex)];
  if(!last || !last.sets.length) return null;
  const sp = setPlan(ex.detail), hold = parseHold(ex.detail) !== null;
  const ws = last.sets.map(s=>s.weight_kg).filter(x=>x!=null);
  const w = ws.length ? Math.max(...ws) : null;
  const what = last.sets.map(s => hold ? (s.seconds!=null ? s.seconds+'s' : '–') : (s.reps ?? '–')).join(', ');
  const dayTxt = new Date(last.day+'T12:00').toLocaleDateString(undefined,{day:'numeric',month:'short'});
  let next = null;
  const load = loadOf(ex), each = load === LOADS.hands ? ' each hand' : '';
  if(!hold && w!=null && sp.hi && (!load || load.step) && last.sets.length >= sp.n && last.sets.every(s => (s.reps||0) >= sp.hi)){
    next = w + (load ? load.step : 2);     // double progression: every set at the top of the range -> move up (2kg is the smallest dumbbell step)
  }
  return { text:`Last time (${dayTxt}): ${w!=null?fmtW(w,u)+each+' × ':''}${what}`, w, next, each };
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
  toast('Saved'); await loadAll(); showHistory(id);
}

function videoUrl(term){ return 'https://www.youtube.com/results?search_query='+encodeURIComponent(/form/i.test(term) ? term : term+' form'); }
function openVideo(e){ return true; }

// ---- Timer: rest and hold countdowns on the workout cards ----
let timer = { running:false, remaining:0, total:0, endsAt:0, key:'', id:null, mode:'hold', label:'' };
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
// While running, the time left comes from the clock (endsAt), not from counting ticks: a phone pauses timers when the
// app is in the background, so counting would fall behind. The timer is kept in localStorage too, so it survives the
// phone reloading the page.
const TIMER_KEY = 'gym-timer';
function timeLeft(){ return timer.running ? Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000)) : timer.remaining; }
function storeTimer(){
  if(preview) return;
  try { const { id, ...t } = timer; localStorage.setItem(TIMER_KEY, JSON.stringify({ ...t, savedAt:Date.now() })); } catch(e){}
}
function tick(){
  if(!timer.running) return;
  timer.remaining = timeLeft();
  if(timer.remaining<=0){ timer.remaining=0; stopTick(); timer.running=false; storeTimer(); updateTimerUI(true); if(navigator.vibrate) navigator.vibrate([200,100,200]); }
  else updateTimerUI();
}
function startTick(){ stopTick(); timer.id = setInterval(tick, 250); }
function resetTimer(secs, mode, label){ stopTick(); timer.running=false; timer.key=timerKey(activeEx()); timer.total=secs; timer.remaining=secs; timer.mode=mode; timer.label=label; storeTimer(); updateTimerUI(); }
function toggleTimer(){
  if(timer.running){ timer.remaining=timeLeft(); stopTick(); timer.running=false; storeTimer(); updateTimerUI(); return; }
  if(timer.remaining<=0) timer.remaining=timer.total;
  timer.running=true; timer.endsAt = Date.now() + timer.remaining*1000;
  startTick(); storeTimer(); updateTimerUI();
}
function setRest(secs){ timerLen[timerKey(activeEx())]=secs; resetTimer(secs,'rest','Rest between sets'); }
// -/+ buttons: change the timer's length (and the time left, if it's running or paused part-way)
function adjustTimer(d){
  timer.remaining = timeLeft();
  const total = Math.max(5, timer.total + d), fresh = !timer.running && (timer.remaining===timer.total || timer.remaining<=0);
  timer.remaining = fresh ? total : Math.max(1, Math.min(total, timer.remaining + d));
  timer.total = total; timerLen[timer.key] = total;          // the length belongs to the card that started it
  if(timer.running) timer.endsAt = Date.now() + timer.remaining*1000;
  storeTimer(); updateTimerUI();
}
// Back in the app (another tab, another app, phone unlocked): catch up with the clock straight away.
document.addEventListener('visibilitychange', () => { if(!document.hidden) tick(); });
window.addEventListener('pageshow', tick);
function resetCardTimer(){ const ti=timerInfo(activeEx()); resetTimer(ti.seconds, ti.mode, ti.label); }
function updateTimerUI(done){
  const disp=document.getElementById('timer-display'), btn=document.getElementById('timer-btn'), ring=document.getElementById('timer-ring');
  if(!disp) return;
  const head=document.getElementById('timer-head');
  if(head) head.innerHTML = `${timer.mode==='hold' ? 'Hold timer' : 'Rest timer'} &middot; <span class="timer-label">${esc(timer.label)}</span>`;
  if(!done && timer.running) timer.remaining = timeLeft();
  disp.textContent = done ? 'Done!' : fmtTime(timer.remaining);
  disp.className = 'timer-display' + (done?' done':'') + (timer.running?' running':'');
  if(btn) btn.textContent = timer.running ? 'Pause' : (timer.remaining<timer.total && timer.remaining>0 ? 'Resume' : 'Start');
  if(ring){ const frac = timer.total? (timer.remaining/timer.total):0; ring.style.strokeDashoffset = 2*Math.PI*52*(1-frac); }
}

// How to do an exercise: picture or video with the switch, the position buttons and the cues. One component, used on the
// workout cards (key 'card') and in the how-to viewer (key 'viewer'). Switching redraws only this part of the page.
const HOWTO = {};
function howTo(ex, key, video){ HOWTO[key] = { ex, video:!!video, pos:0 }; return `<div data-howto="${key}">${howToInner(key)}</div>`; }
function howToSet(key, change){
  Object.assign(HOWTO[key], change); if(key === 'card') videoView = HOWTO[key].video;       // the next card opens the same way
  document.querySelector(`[data-howto="${key}"]`).innerHTML = howToInner(key);
}
// Cues and tips are lists; a plan written by hand or by the coach can hold one block of text instead, so split that into sentences.
// The card has one list of bullets: the exercise's cues (how to do it), then the slot's `tips` (mine: why it's in my plan,
// injuries, which side first, what to do on a football day). The weights and how to move up (`prog`) sit with the sets.
function cueList(c){ return Array.isArray(c) ? c : typeof c === 'string' ? c.split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean) : []; }
function howToInner(key){
  const { ex, video, pos } = HOWTO[key], caps = ex.caps || [], pics = ex.svgs || ex.imgs || [], hasPic = pics.length > 0;
  const showVideo = video || (!hasPic && ex.yt);       // no photo or drawing: show the video straight away
  let media = '';
  if(showVideo) media = ex.yt
    ? `<iframe src="https://www.youtube-nocookie.com/embed/${esc(ex.yt)}?rel=0&playsinline=1" title="${esc(ex.name)} demo" referrerpolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy"></iframe>`
    : `<div class="video-missing">No video picked for this one yet<a href="${videoUrl(ex.vid||ex.name)}" target="_blank" rel="noopener">Search YouTube</a></div>`;
  else if(hasPic) media = (ex.svgs ? ex.svgs[pos] : `<img src="${imgSrc(ex.imgs[pos])}" alt="${esc(ex.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
        <div class="photo-fallback">Image couldn't load. Try the video instead.</div>`) + (caps.length ? `<span class="pos-pill">${esc(caps[pos]||caps[0])}</span>` : '');
  if(media) media = `<div class="media-wrap">${hasPic ? `<button class="view-switch" onclick="howToSet('${key}',{video:${!video}})">${video ? 'Picture' : '&#9654; Video'}</button>` : ''}<div class="photo-stage">${media}</div></div>`;
  const toggle = !showVideo && pics.length > 1 && caps.length > 1
    ? `<div class="pos-toggle">${[0,1].map(i => `<button class="${i===pos?'active':''}" aria-pressed="${i===pos}" onclick="howToSet('${key}',{pos:${i}})">${esc(caps[i])}</button>`).join('')}</div>` : '';
  const mine = cueList(ex.tips).map(c => `<li class="mine">${esc(c)}</li>`).join('');
  const cues = cueList(ex.cues).map(c => `<li${/video|no photo/i.test(c) ? ' class="watch"' : ''}>${esc(c)}</li>`).join('')
             + (mine ? '<li class="mine-head">For you</li>' + mine : '');
  return media + toggle + (cues ? `<ul class="cues">${cues}</ul>` : '');
}

// ---------------------------------------------------------------- top bar
function setTabs(active){
  if(active !== 'preview') endPreview();
  const bar = document.getElementById('tabs');
  if(cur && active !== 'preview' && active && active !== 'start'){
    const at = cur.started_at ? new Date(cur.started_at).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) : '';
    bar.innerHTML = `<span class="sess-name" onclick="leaveDraft(goHome)">${esc(sessTitle())}</span><span class="sess-at">${at ? 'started ' + at : ''}</span>
      <button class="sess-discard" onclick="discardSession()">Discard</button>`;
    bar.style.display = '';
  } else { bar.innerHTML = ''; bar.style.display = 'none'; }
  // the icon for where I am is highlighted; home is the start page, or the session when one is open
  const at = { start:'home', workout:'home', pick:pickTo ? pickTo.tab || 'drafts' : 'home', drafts:'drafts', preview:'drafts', log:'history', history:'history', profile:'profile', coach:'coach' }[active];
  for(const k of ['home','drafts','coach','history','profile']){
    const b = document.getElementById('btn-'+k); b.classList.toggle('active', k === at); k === at ? b.setAttribute('aria-current','page') : b.removeAttribute('aria-current');
  }
}

function renderSlide(){
  if(!loaded) return;
  if(!cur && !preview) return showStart();
  const list=window.list();
  if(!list.length && preview){ view='preview'; setTabs('preview'); document.getElementById('root').innerHTML = preview.head + '<div class="slide"><div class="empty">Nothing in this session yet.</div></div>' + preview.foot; return; }
  if(!list.length) return showPicker();
  if(idx >= list.length) idx = list.length - 1;
  view = preview ? 'preview' : 'workout'; setTabs(view);
  const baseEx=list[idx], ex=activeEx(), d=draft();
  const canLb = ex.log && loadOf(ex) !== LOADS.band, u = canLb ? unitOf(ex) : 'kg', T = u === 'lb' ? lbText : (t => t);   // the card's weight unit
  const switcher = canLb ? `<div class="unit-switch" role="group" aria-label="Weights in">${['kg','lb'].map(k => `<button class="${k===u?'active':''}" aria-pressed="${k===u}" onclick="setUnit('${k}')">${k}</button>`).join('')}</div>` : '';
 
  const isDone=!!d.checked[baseEx.id];
  const enter = dir>=0?'24px':'-24px';

  let dots='<div class="dots">';
  list.forEach((e,i)=>{ let c='dot'; if(i===idx)c+=' active'; else if(exDone(e.id))c+=' done'; dots+=`<span class="${c}"></span>`; });
  dots+='</div>';

  const playIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  const aL='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
  const aR='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';

  const doneToggle = preview ? '' : `<label class="done-toggle ${isDone?'checked':''}"><input type="checkbox" ${isDone?'checked':''} onchange="toggleDone()">${isDone?'Done':'Mark as done'}</label>`;
  let logBlock;
  if(ex.log){
    const sets = setsFor(ex), sp = setPlan(ex.detail), hold = parseHold(ex.detail) !== null;
    const n = esc(d.notes[baseEx.id]||'');
    const sug = suggestion(ex, u);
    const anyW = sets.some(s=>s.w);
    // the weight to tap in: the coach's current one when it has one, so it always matches the note; otherwise my own last
    // sets, moving up once every set hit the top of the range (double progression)
    const coachW = num(String(ex.startW||'').split('→')[0]), hands = loadOf(ex) === LOADS.hands ? ' each hand' : '';
    let fill = '';
    if(!preview && !anyW){
      if(coachW != null) fill = `<div class="wt-hint" onclick="applyWeight('${coachW}')">Use ${fmtW(coachW,u)}${hands} &middot; tap to fill</div>`;
      else if(sug?.next != null) fill = `<div class="wt-hint" onclick="applyWeight('${sug.next}')">Every set hit ${sp.hi} last time — try ${fmtW(sug.next,u)}${sug.each} &middot; tap to use</div>`;
      else if(sug?.w != null) fill = `<div class="wt-hint" onclick="applyWeight('${sug.w}')">Use ${fmtW(sug.w,u)}${sug.each} again &middot; tap to fill</div>`;
    }
    const last = sug ? `<div class="wt-hint suggest">${esc(sug.text)}</div>` : '';
    const hint = ex.startW || ex.prog
      ? `<div class="wt-plan"><span class="prog-label">Progression</span>${ex.startW ? `<b>${esc(T(ex.startW))}${hands && !/each hand/.test(ex.startW) ? hands : ''}</b>` : ''}${ex.prog ? `<p>${esc(T(ex.prog))}</p>` : ''}${last}${fill}</div>`
      : last + fill;
    const repPh = hold ? 'secs' : (sp.lo ? (sp.lo===sp.hi ? String(sp.lo) : sp.lo+'-'+sp.hi) : 'reps');
    const off = preview ? 'disabled' : '';
    const rows = sets.map((s,i)=>`<div class="set-row"><span class="set-no">${i+1}</span>
        <input ${off} inputmode="decimal" placeholder="${u}" value="${esc(boxW(s.w, u))}" oninput="setVal(${i},'w',this.value)">
        <span class="x">×</span>
        <input ${off} inputmode="numeric" placeholder="${repPh}" value="${esc(s.r)}" oninput="setVal(${i},'r',this.value)">${hold?'':`
        <input ${off} class="rir" inputmode="numeric" placeholder="RIR" title="Reps left in the tank" value="${esc(s.rir||'')}" oninput="setVal(${i},'rir',this.value)">`}</div>`).join('');
    logBlock=`<div class="log-block">
      ${hint}
      <div class="sets${hold?'':' with-rir'}"><div class="set-head"><span>Set</span><span>${esc(loadOf(ex)?.unit === 'band' ? 'Weight' : T(loadOf(ex)?.unit || 'Weight').replace(/^kg\b/, u))}</span><span></span><span>${hold?'Seconds':'Reps'}</span>${hold?'':'<span title="Reps left in the tank">In tank</span>'}</div>
      ${rows}</div>
      ${ex.log && loadOf(ex) === LOADS.hands && !preview ? '<p class="wt-each">Two dumbbells: write the weight of one.</p>' : ''}
      ${preview ? '' : `<div class="set-tools"><button onclick="addSet()">+ set</button>${sets.length>1?'<button onclick="removeSet()">− set</button>':''}</div>`}
      ${preview ? '' : `<div class="log-row"><input type="text" placeholder="How it felt" value="${n}" oninput="setN(this.value)"></div>`}
      ${doneToggle}</div>`;
  } else {
    const note = ex.prog ? `<div class="wt-plan"><span class="prog-label">Progression</span><p>${esc(T(ex.prog))}</p></div>` : '';
    logBlock = preview ? note : `<div class="log-block">${note}${doneToggle}</div>`;
  }

  const atStart=idx===0, atEnd=idx===list.length-1;
  const nav=`<div class="nav"><button class="prev" onclick="go(-1)" ${atStart?'disabled':''}>${aL} Prev</button><button class="next" onclick="go(1)" ${atEnd?'disabled':''}>Next ${aR}</button></div>`;
  const nAdded = (d.items||[]).length;
  const finish = preview ? '' : atEnd ? `<div class="finish"><button class="alt" onclick="showPicker()">+ Add another exercise</button></div>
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
      <div class="timer-head" id="timer-head">${ti.mode==='hold'? 'Hold timer':'Rest timer'} &middot; <span class="timer-label">${ti.label}</span></div>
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
    ${preview ? preview.head : ''}
    <div class="counter">${STAGE_LABEL[ex.stage]||''} &middot; ${idx+1} of ${list.length}</div>
    ${dots}
    <div class="slide" style="--enter:${enter}">
      ${switcher}
      <span class="stage-badge stage-${ex.stage}">${STAGE_LABEL[ex.stage]||''}</span>
      <h2 class="ex-name">${esc(ex.name)}</h2>
      ${ex.detail ? `<p class="ex-detail">${esc(T(ex.detail))}</p>` : ''}
      ${ex.target ? `<div class="target-pill">${esc(ex.target)}</div>` : ''}
      ${swapControl}
      ${howTo(u === 'lb' ? { ...ex, cues:T(cueList(ex.cues)), tips:T(cueList(ex.tips)) } : ex, 'card', videoView)}
      <a class="videolink" href="${ex.yt ? 'https://www.youtube.com/watch?v='+ex.yt : videoUrl(ex.vid||ex.name)}" target="_blank" rel="noopener">${playIcon} ${ex.yt ? 'Open on YouTube' : 'Watch a real demo'}</a>
      ${logBlock}
      ${timerBlock}
      ${preview ? '' : `<button class="ask-coach" onclick="askAboutEx()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg> Ask about this exercise</button>`}
      ${nav}
      ${finish}
      ${removeLink}
    </div>
    ${preview ? preview.foot : ''}
    <p class="credit">Exercise photos from the public-domain free-exercise-db. Equipment may differ slightly from your plan — the movement is what matters.</p>`;
  showCardTimer(ex);
}
// A timer that's running or paused part-way carries on across cards (and redraws); a finished one shows "Done!" on its
// own card, and any other card starts fresh. After the phone reloads the page, the timer comes back from localStorage.
function showCardTimer(ex){
  const key = timerKey(ex);
  if(!preview && !timer.key){ try { const t = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null'); if(t && t.key && Date.now() - Math.max(t.savedAt||0, t.endsAt||0) < 3*3600e3) Object.assign(timer, t); } catch(e){} }
  const going = timer.running || (timer.remaining > 0 && timer.remaining < timer.total);
  if(!preview && (going || (timer.key === key && timer.remaining <= 0))){
    if(timer.running){ startTick(); tick(); } else updateTimerUI(timer.remaining <= 0);
    return;
  }
  const ti = timerInfo(ex); stopTick(); timer.running=false; timer.key=key; timer.total=ti.seconds; timer.remaining=ti.seconds; timer.mode=ti.mode; timer.label=ti.label;
  storeTimer(); updateTimerUI();
}

// ---------------------------------------------------------------- the Plan tab: what's coming up and what I've done
function fmtDay(iso){ return new Date(iso+'T12:00').toLocaleDateString(undefined,{weekday:'short', day:'numeric', month:'short'}); }
const backIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';

// What I logged in one session, a line an exercise: History and a done session's "What you did" both use it
function setLines(sets){
  const byEx = {};
  (sets||[]).slice().sort((x,y)=>x.set_no-y.set_no).forEach(s => (byEx[s.exercise] = byEx[s.exercise] || []).push(s));
  return Object.entries(byEx).map(([name, ss]) => {
    const w = ss.map(s=>s.weight_kg).filter(x=>x!=null), reps = ss.map(s => s.seconds!=null ? s.seconds+'s' : (s.reps ?? '–')).join(', ');
    return { name, text:(w.length ? fmtKg(Math.max(...w))+' × ' : '') + reps, done:ss[0].done, note:ss[0].note, logged:ss.some(s => s.weight_kg!=null || s.reps!=null || s.seconds!=null) };
  });
}
// A month at a time: dots for what I did each day, and the tapped day's sessions underneath.
// hist = the month on screen: { month:'2026-12', day:the tapped day or null, first:the first month with anything in it, rows, focus }
let hist = null, histLoad = 0;
const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number), t = y*12 + mo - 1 + n; return `${Math.floor(t/12)}-${String(t%12+1).padStart(2,'0')}`; };
// focus: a session's id (opened from a done session) or a day; without one, what's coming up is under the calendar
async function showHistory(focus){
  view='history'; setTabs('history');
  const root = document.getElementById('root'), load = ++histLoad;
  root.innerHTML = '<div class="loading">Loading&hellip;</div>';
  const isDay = /^\d{4}-\d\d-\d\d$/.test(focus), id = typeof focus === 'string' && !isDay ? focus : null;
  const [first, at] = await Promise.all([
    db.from('activities').select('day').eq('status','done').order('day',{ascending:true}).limit(1),
    id ? db.from('activities').select('day').eq('id', id).limit(1) : null, loadSched()]);
  if(load !== histLoad || view !== 'history') return;
  const error = first.error || at?.error;
  if(error){ root.innerHTML = `<div class="empty">${esc(error.message)}</div>`; return; }
  const day = isDay ? focus : at?.data[0]?.day || null;
  hist = { first:first.data[0]?.day.slice(0,7) || null, focus:id };
  await loadMonth((day || todayISO()).slice(0,7), day, !SCHED);
}
async function loadMonth(month, day, pickLatest){
  const load = ++histLoad;
  const { data, error } = await db.from('activities')
    .select('id,day,type,session_key,title,duration_min,distance_km,effort,notes,source,sets(exercise,set_no,weight_kg,reps,seconds,done,note)')
    .eq('status','done').gte('day', month+'-01').lt('day', addMonths(month, 1)+'-01').order('day',{ascending:true}).order('created_at',{ascending:true});
  if(load !== histLoad || view !== 'history') return;      // I moved on while it loaded
  hist.going = null;
  if(error){ if(hist.rows) return toast(error.message, true); document.getElementById('root').innerHTML = `<div class="empty">${esc(error.message)}</div>`; return; }
  const upTo = data.filter(a => a.day <= todayISO());
  Object.assign(hist, { month, rows:data, day:day || (pickLatest && upTo.length ? upTo[upTo.length-1].day : null) });
  renderHistory();
  const el = hist.focus && data.filter(a => a.day === hist.day).length > 1 && document.querySelector('.history-entry.focus');      // several that day: go to the right one
  if(el) el.scrollIntoView({ block:'start' });
}
function histMonth(n){      // counts from the month being loaded, so quick taps add up
  const to = addMonths(hist.going || hist.month, n);
  if((n < 0 && to < hist.first) || (n > 0 && to > lastMonth())) return;
  hist.focus = null; hist.going = to; loadMonth(to, null);
}
const lastMonth = () => [SCHED ? addMonths(todayISO().slice(0,7), 1) : todayISO(), ...comingUp().map(r => r.day)].sort().pop().slice(0,7);      // next month, or as far ahead as anything is planned
function histPick(day){ hist.day = day; hist.focus = null; renderHistory(); document.querySelector('.cal-day.sel')?.focus({ preventScroll:true }); }
const histName = a => a.type==='gym' ? (a.session_key==='custom' ? 'Gym' : SESSION_LABEL[a.session_key]||'Gym') : activityName(a.type);
const histKind = a => a.type==='gym' ? 'gym' : a.type==='run' ? 'run' : 'other';
const longDay = d => new Date(d+'T12:00').toLocaleDateString(undefined,{ weekday:'long', day:'numeric', month:'long' });
function histSummary(rows){
  const gym = rows.filter(a => a.type==='gym').length, runs = rows.filter(a => a.type==='run'), other = rows.length - gym - runs.length;
  const km = Math.round(runs.reduce((t, a) => t + (Number(a.distance_km) || 0), 0) * 10) / 10;
  return [gym && gym + ' gym', runs.length && `${runs.length} run${runs.length===1?'':'s'}${km ? ` (${km} km)` : ''}`, other && other + ' other'].filter(Boolean).join(' · ');
}
function historyEntry(a){
  const bits = [a.duration_min?a.duration_min+' min':'', a.distance_km?a.distance_km+' km':'', a.effort?'effort '+a.effort+'/10':''].filter(Boolean).join(' · '), name = histName(a);
  let html = `<div class="history-entry${a.id===hist.focus ? ' focus' : ''}"><div class="history-date-row"><span class="history-date"><i class="cal-dot ${histKind(a)}"></i>${esc(name)}</span><span class="history-bits">${esc(bits)}</span></div>`;
  const sub = [a.title && a.title !== name ? a.title : '', a.source==='garmin' ? 'Garmin' : ''].filter(Boolean).join(' · ');
  if(sub) html += `<div class="history-sub">${esc(sub)}</div>`;
  for(const x of setLines(a.sets)){
    html += `<div class="history-item"><span class="n">${esc(x.name)}${x.done?'':' (not ticked)'}</span><span class="w">${esc(x.text)}</span></div>`;
    if(x.note) html += `<div class="history-note">${esc(x.note)}</div>`;
  }
  if(a.notes) html += `<div class="history-note">${esc(a.notes)}</div>`;
  return html + `<div class="history-actions"><button onclick="deleteActivity('${a.id}')">Delete</button></div></div>`;
}
function renderHistory(){
  const { month, day, rows, first } = hist, today = todayISO(), byDay = {}, up = comingUp(), planned = d => up.filter(r => r.day === d);
  for(const a of rows) (byDay[a.day] = byDay[a.day] || []).push(a);
  const start = new Date(month+'-01T12:00'), blanks = (start.getDay() + 6) % 7, days = new Date(start.getFullYear(), start.getMonth()+1, 0).getDate();
  let cells = '<span></span>'.repeat(blanks);
  for(let n = 1; n <= days; n++){
    const d = `${month}-${String(n).padStart(2,'0')}`, done = byDay[d] || [], next = planned(d);
    cells += `<button class="cal-day${d===today?' today':''}${d===day?' sel':''}" aria-pressed="${d===day}"${d===today?' aria-current="date"':''}${d>today && !SCHED && !done.length?' disabled':''}
      aria-label="${esc(longDay(d) + ': ' + ([...done.map(histName), ...next.map(r => planName(r) + ' planned')].join(', ') || (d > today ? 'nothing planned' : 'nothing logged')))}" onclick="histPick('${d}')">${n}<span>${done.slice(0,3).map(a => `<i class="cal-dot ${histKind(a)}"></i>`).join('')}${next.slice(0, Math.max(0, 4 - done.length)).map(r => `<i class="cal-dot plan ${planKind(r)}"></i>`).join('')}</span></button>`;
  }
  const arrow = (n, label, off, pts) => `<button class="cal-nav" aria-label="${label}"${off?' disabled':''} onclick="histMonth(${n})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${pts}"/></svg></button>`;
  const here = day ? planned(day) : month === today.slice(0,7) ? up.filter(r => r.day < addDays(today, 7)) : up.filter(r => r.day.startsWith(month));
  const nothing = !first ? 'Nothing saved yet. Finish a gym session, or log a run or other sport.' : rows.length ? esc(histSummary(rows)) + '. Tap a day to see it.' : here.length ? '' : 'Nothing logged this month.';
  const below = day ? `<div class="up-head"><h3>${esc(longDay(day))}</h3>${SCHED ? '<button onclick="histPick(null)">Coming up</button>' : ''}</div>${(byDay[day] || []).map(historyEntry).join('')}${here.length ? planList(here) : ''}
      ${byDay[day] || here.length ? '' : `<p class="cal-note">Nothing ${day > today ? 'planned' : 'logged'} this day.${day <= today ? ` <button class="cal-add" onclick="showLog('${day}')">Log something</button>` : ''}</p>`}${SCHED && day >= today ? addButton(day) : ''}`
    : SCHED && month === today.slice(0,7) ? `<div class="up-head"><h3>Coming up</h3><span>Next 7 days</span></div>${here.length ? planList(here) : '<p class="cal-note">Nothing planned.</p>'}${addButton()}${here.length ? '<button class="ask-coach" onclick="askWeek()">Talk through my week with the coach</button>' : ''}`
    : `${nothing ? `<p class="cal-note">${nothing}</p>` : ''}${here.length ? `<div class="up-head"><h3>Coming up</h3></div>${planList(here)}` : ''}`;
  document.getElementById('root').innerHTML = `
    <div class="cal-head"><h2 aria-live="polite">${esc(start.toLocaleDateString(undefined,{ month:'long', year:'numeric' }))}</h2>
      ${arrow(-1, 'Previous month', !first || month <= first, '15 18 9 12 15 6')}${arrow(1, 'Next month', month >= lastMonth(), '9 18 15 12 9 6')}
      <button class="cal-log" onclick="showLog()">+ Log</button></div>
    <div class="cal"><div class="cal-grid cal-dow" aria-hidden="true">${['M','T','W','T','F','S','S'].map(x => `<span>${x}</span>`).join('')}</div><div class="cal-grid">${cells}</div></div>
    <div class="cal-key"><span><i class="cal-dot gym"></i>Gym</span><span><i class="cal-dot run"></i>Run</span><span><i class="cal-dot other"></i>Other</span>${SCHED ? '<span><i class="cal-dot plan"></i>Ring = planned</span>' : ''}</div>
    ${below}<p class="credit"><a onclick="signOut()">Sign out</a></p>`;
}
async function deleteActivity(id){
  if(!confirm('Delete this entry? This can\'t be undone.')) return;
  const { error } = await db.from('activities').delete().eq('id', id);
  if(error) return toast(error.message, true);
  const day = hist.day; await loadAll(); showHistory(day);
}

// ---------------------------------------------------------------- log another sport
function activityName(type){
  return MY_ACTS.find(a => a.key === type)?.name || SPORTS.find(s => s[0] === type)?.[1] || type.charAt(0).toUpperCase() + type.slice(1).replace(/-/g,' ');
}
// The type to save for a name someone typed: their own activity, a standard one by its usual names, or the name itself.
const ALSO_CALLED = { running:'run', jog:'run', jogging:'run', cycling:'cycle', 'bike-ride':'cycle', swimming:'swim', soccer:'football', climbing:'climb',
                      bouldering:'climb', snowboarding:'snowboard', surfing:'surf', walking:'walk', hike:'walk', hiking:'walk', yoga:'mobility', stretching:'mobility' };
function activityKey(name){
  const k = slugify(name).slice(0,40).replace(/-+$/,''), mine = MY_ACTS.find(a => a.key === k || slugify(a.name) === k);
  return !k ? 'other' : mine ? mine.key : Object.hasOwn(ALSO_CALLED, k) ? ALSO_CALLED[k] : k;
}
function showLog(day){
  view='log'; setTabs('log');
  const opts = MY_ACTS.map(a => `<option value="${esc(a.key)}">${esc(a.name)}</option>`).join('') + '<option value="">Something else</option>';
  document.getElementById('root').innerHTML = `
    <div class="slide">
      <h2 class="ex-name">Log an activity</h2>
      <p class="ex-detail">Runs, football, swims, climbs, anything outside the gym cards. Garmin will fill runs in automatically later.</p>
      <div class="form">
        <label>Type<select id="lg-type" onchange="document.getElementById('lg-else').hidden = !!this.value">${opts}</select></label>
        <label id="lg-else"${MY_ACTS.length ? ' hidden' : ''}>What was it?<input id="lg-name" maxlength="60" placeholder="e.g. Kayaking"></label>
        <label>Date<input id="lg-day" type="date" value="${day || todayISO()}"></label>
        <div class="form-row">
          <label>Minutes<input id="lg-min" inputmode="numeric" placeholder="45"></label>
          <label>Distance (km)<input id="lg-km" inputmode="decimal" placeholder="optional"></label>
        </div>
        <label>How hard (1–10)<input id="lg-effort" type="range" min="1" max="10" value="5" oninput="document.getElementById('lg-eff-v').textContent=this.value"><span class="range-v" id="lg-eff-v">5</span></label>
        <label>Notes<textarea id="lg-notes" rows="3" placeholder="e.g. intervals 6×800m, legs heavy after football"></textarea></label>
      </div>
      <div class="finish"><button onclick="saveLog()">Save</button></div>
      <a class="extra-link" onclick="showHistory(${day ? `'${day}'` : ''})">Back to Plan</a>
    </div>`;
}
async function saveLog(){
  const v = id => document.getElementById(id).value.trim();
  const name = v('lg-type') ? activityName(v('lg-type')) : v('lg-name');
  if(!name) return toast('Say what the activity was', true);
  const row = { type:v('lg-type') || activityKey(name), day:v('lg-day')||todayISO(), duration_min:num(v('lg-min')), distance_km:num(v('lg-km')),
                effort:parseInt(v('lg-effort')), notes:v('lg-notes')||null, source:'manual', status:'done',
                title:name };
  const { error } = await db.from('activities').insert(row);
  if(error) return toast(error.message, true);
  toast('Saved'); showHistory(row.day);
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
  if((view !== 'workout' && view !== 'preview') || e.touches.length !== 1 || e.target.closest('input, textarea, select, iframe')) return;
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
