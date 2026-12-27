// The Coach tab: a home page (my week, goals, injuries, sessions, exercises, splits), and a separate conversation for each.
// Every message has a topic (messages.topic): 'week' (nudges and the weekly review land here too), 'goals', 'goal:<id>', 'injuries', 'injury:<id>',
// 'act:<activity row id>', 'session:<activity id>', 'exercise:<id>', 'splits', 'split:<id>', or 'other'. The coach reads the conversation it's in, plus a little of the rest
// (bot/topics.py). Goals and injuries are edited here, by hand, with the forms in profile.js; only I set the order of my goals.
// A message leaves a coach_jobs row (kind 'chat') that the coach on my Mac answers (bot.py, app_chat): the reply fills in as
// it's written, then lands in messages. A change it wants my OK for comes back as output.suggest, with buttons; a tap leaves a
// kind 'approve' row.
/* global db, esc, toast, view:writable, cur, loaded, setTabs, goHome, fmtDay, fmtKg, activityName, setLines, setsFor, activeEx, unitOf, fmtW, num, todayISO, addDays, comingUp, planName, soon, SCHED, RECENT,
   loadSched, planOffer, offerParts, isWaiting, WAITING, SESSION_LABEL, PLAN, SPLIT, EXERCISES, lastSets, exKey, DRAFTS, loadDrafts, isSession, stateOf, dName, viewDraft, showDrafts, backIcon, ICON, REVIEW_RE, reviewAsked, shortReview,
   PF, pfName, pfMeasure, pfKnownTrigger, pfOtherTrigger, pf, loadProfile, pfBar, pfNow, pfEx, pfRound, pfGoalFor, pfDate, pfGoalForm, pfNewGoal, pfEditGoal, pfIssueForm, pfNewIssue, pfEditIssue, pfIssueName, pfIssueLine, pfHealed, pfFacts, pfStar, pfWait, pfHint, pfBtn, renderProfile,
   loadGuides, guideNew, guideBusy, watchGuide, actsPage, actPage, openAct */
let chatMsgs = [], chatJobs = [], chatReviews = [], chatPoll = null, chatAll = false;
let chatAbout = null;                                   // { title, detail }: what the next message is about, when the topic doesn't say it all
let chatDetail = '';                                    // facts only this screen knows (today's sets so far), sent to the coach with each message
let coachAt = { page:'home', topic:null };              // home, goals, injuries, sessions, exercises, splits, or chat
let coachMine = new Set();                              // topics I've said something in: a review I haven't answered isn't a conversation yet
let coachLast = {}, coachActs = [], coachOpen = [], coachLoad = 0;      // latest message per topic, recent sessions, answers waiting for my OK
const chatBusy = j => j.status === 'pending' || j.status === 'working';
const jobTopic = j => j.input?.topic || 'week';
const CI = {
  week:ICON('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'), goals:ICON('<path d="M5 21V4h13l-3 4.5L18 13H5"/>'), injuries:ICON('<circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v9M7.5 12h9"/>'),
  sessions:ICON('<path d="M4 12.5l5 5L20 6.5"/>'), exercises:ICON('<path d="M3 9v6M6.5 6v12M17.5 6v12M21 9v6M6.5 12h11"/>'), splits:ICON('<rect x="4" y="4" width="16" height="4.5" rx="1.5"/><rect x="4" y="10" width="16" height="4.5" rx="1.5"/><rect x="4" y="16" width="16" height="4.5" rx="1.5"/>'),
  acts:ICON('<path d="M3 19l6-11 4 7 2.5-4L21 19z"/>'), other:ICON('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/>'), grip:ICON('<circle cx="9" cy="6" r=".6"/><circle cx="15" cy="6" r=".6"/><circle cx="9" cy="12" r=".6"/><circle cx="15" cy="12" r=".6"/><circle cx="9" cy="18" r=".6"/><circle cx="15" cy="18" r=".6"/>'),
};
// what kind of thing a topic is, its row's id, and the page it belongs under
const topicOf = t => { const [kind, id] = [t.split(':')[0], t.slice(t.indexOf(':') + 1)]; return { kind, id:t.includes(':') ? id : null }; };
const PAGE_OF = { goal:'goals', goals:'goals', injury:'injuries', injuries:'injuries', session:'sessions', exercise:'exercises', split:'splits', splits:'splits', act:'acts' };
const onChat = () => view === 'coach' && coachAt.page === 'chat';

// ---------------------------------------------------------------- what's new
// When I last read each conversation, on this device. `chatSeen` is from when there was one chat: everything before it counts as read.
const SEEN_KEY = 'chatSeen', SEEN_BY = 'chatSeenBy';
const seenBy = () => { try { return JSON.parse(localStorage.getItem(SEEN_BY)) || {}; } catch(e){ return {}; } };
function isNew(topic){
  const m = coachLast[topic]; if(m?.role !== 'agent') return false;
  if(!localStorage.getItem(SEEN_KEY)) localStorage.setItem(SEEN_KEY, new Date().toISOString());      // a new device: start from now
  return new Date(m.created_at) > new Date(seenBy()[topic] || localStorage.getItem(SEEN_KEY));
}
const newIn = page => Object.keys(coachLast).filter(t => PAGE_OF[topicOf(t).kind] === page && isNew(t)).length;
function drawDot(){ const dot = document.querySelector('#btn-coach i'); if(dot) dot.hidden = !Object.keys(coachLast).some(isNew); }
function takeLast(rows){ coachMine = new Set((rows || []).filter(m => m.role === 'me').map(m => m.topic)); coachLast = {}; for(const m of rows || []) if(!coachLast[m.topic]) coachLast[m.topic] = m; }       // newest first
const lastRows = () => db.from('messages').select('topic,role,text,created_at').order('created_at', { ascending:false }).limit(200);
async function chatDot(){ const { data, error } = await lastRows(); if(!error){ takeLast(data); drawDot(); } }

// ---------------------------------------------------------------- is it there
// The coach checks in every 30 seconds (bot.py, here). Not knowing isn't offline: then nothing is said.
const OFF_AFTER = 120; let coachAway = null, awayPoll = null;
const coachOff = () => coachAway > OFF_AFTER;
async function lookForCoach(){
  clearTimeout(awayPoll); if(document.hidden) return;
  const { data, error } = await db.rpc('coach_away');
  coachAway = error ? null : data; drawOff();
  clearTimeout(awayPoll); awayPoll = setTimeout(lookForCoach, 30000);
}
function drawOff(){
  const el = document.getElementById('coach-off'), on = loaded && coachOff() && ['coach','drafts'].includes(view); el.hidden = !on; if(!on) return;
  const at = new Date(Date.now() - coachAway*1000), today = at.toDateString() === new Date().toDateString();
  const text = `Last online ${at.toLocaleString([], { ...(!today && { weekday:'short', day:'numeric', month:'short' }), hour:'2-digit', minute:'2-digit' })}. You can still ask, and it will answer when it's back.`;
  if(el.lastChild.textContent !== text) el.lastChild.textContent = text;
}

// ---------------------------------------------------------------- the pages
function showCoach(){ return coachPage('home'); }
async function coachPage(page, id = null){
  view = 'coach'; clearTimeout(chatPoll); chatAbout = null; chatDetail = ''; coachAt = { page, topic:null, id }; setTabs('coach');
  const load = ++coachLoad, root = document.getElementById('root');
  root.innerHTML = '<div class="loading">Loading&hellip;</div>'; window.scrollTo(0, 0);
  const err = await loadCoach(page); if(view !== 'coach' || load !== coachLoad) return;
  if(err){ root.innerHTML = `<div class="empty">Couldn't load your coach.<br>${esc(err.message)}</div>`; return; }
  renderProfile(); drawDot(); if(page === 'injuries') pfWait(); if(page === 'act') watchGuide();
}
async function loadCoach(page){
  const since = addDays(todayISO(), -60);
  const [m, j, a, p, d, g] = await Promise.all([lastRows(),
    db.from('coach_jobs').select('id,kind,status,input,output,created_at').eq('kind', 'chat').eq('status', 'done').order('created_at', { ascending:false }).limit(20),
    db.from('activities').select('id,day,type,session_key,title,data').eq('status', 'done').gte('day', since).order('day', { ascending:false }).order('started_at', { ascending:false }).limit(30),
    loadProfile(), ['splits','home','recent'].includes(page) ? loadDrafts() : null, ['home','acts','act'].includes(page) ? loadGuides() : null]);
  const err = m.error || j.error || a.error || p || d || g; if(err) return err;
  takeLast(m.data); coachActs = a.data; coachOpen = j.data.filter(x => x.output?.suggest && !x.output.decided);
}
const reviewOpen = a => a.data?.review?.suggest?.length && !a.data.review.decided;
const coachHead = (title, sub, back, right = '') => `<div class="cc-head">${back ? `<button class="cc-back" aria-label="Back" onclick="${back}">${backIcon}</button>` : ''}<div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>${right}</div>`;
const toWorkout = () => cur ? '<a class="extra-link" onclick="goHome()">Back to your workout</a>' : '';
const askBar = (topic, hint) => `<form class="chat-send cc-ask" onsubmit="askFrom(event,'${topic}')"><textarea id="cc-in" rows="1" aria-label="${esc(hint)}" placeholder="${esc(hint)}" onkeydown="chatKey(event)"></textarea><button>Send</button></form>`;
const chatKey = e => { if(e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)){ e.preventDefault(); e.target.form.requestSubmit(); } };
const ccRow = (icon, title, sub, js, { hot, on } = {}) => `<button class="cc-row${on ? ' on' : ''}" onclick="${js}">${icon}<span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${hot ? '<i class="cc-new" role="img" aria-label="New"></i>' : ''}</button>`;
const talk = topic => `openTopic('${esc(topic)}')`;

// what the Coach tab shows, for whichever page I'm on (profile.js calls this too, after a goal or injury changes)
function coachBody(){
  const page = coachAt.page, home = "coachPage('home')", wrap = html => `<div class="cc pf">${html}</div>`;
  if(page === 'goals'){
    if(pf.forms.goals) return wrap(coachHead('Goals', '', "pfCancel('goals')") + pfGoalForm());
    return wrap(coachHead('Goals', pf.goals.length > 1 ? 'When two clash, the higher one wins' : '', home) + goalRows() + `<button class="cc-add" onclick="pfNewGoal()">${pf.goals.length ? 'Add a goal' : 'Add your first goal'}</button>${describe('goals')}${coachLast.goals ? `<button class="extra-link" onclick="${talk('goals')}">See what you've asked about your goals</button>` : ''}`) + askBar('goals', 'Ask about your goals');
  }
  if(page === 'injuries'){
    if(pf.forms.issues) return wrap(coachHead('Injuries and improvements', '', "pfCancel('issues')") + pfIssueForm());
    const row = x => ccRow(CI.injuries, pfIssueName(x), pfIssueLine(x), talk('injury:' + x.id), { hot:isNew('injury:' + x.id) });
    const group = (t, rows) => rows.length ? `<h2>${t}</h2>${rows.map(row).join('')}` : '';
    return wrap(coachHead('Injuries and improvements', '', home) + (pf.issues.length ? '' : pfHint('Something that hurts, or something you want to improve, like a weaker side. The coach plans around it.'))
      + group('To protect', pf.issues.filter(x => x.kind === 'injury' && !pfHealed(x))) + group('Working on', pf.issues.filter(x => x.kind !== 'injury')) + group('Settled', pf.issues.filter(x => x.kind === 'injury' && pfHealed(x)))
      + '<button class="cc-add" onclick="pfNewIssue()">Add an injury or improvement</button>' + describe('injuries') + (coachLast.injuries ? `<button class="extra-link" onclick="${talk('injuries')}">See what you've asked before</button>` : '')) + askBar('injuries', 'e.g. my knee is sore today');
  }
  if(page === 'acts') return wrap(actsPage());
  if(page === 'act') return wrap(actPage(coachAt.id)) + askBar('act:' + coachAt.id, `Ask about ${(pf.acts.find(a => a.id === coachAt.id)?.name || 'this').toLowerCase()}`);
  if(page === 'recent') return wrap(coachHead('Conversations', 'Newest first', home) + ccRow(CI.week, 'My week', 'Planning, nudges and your weekly review', talk('week'), { on:true, hot:isNew('week') }) + recentTopics().map(recentRow).join(''));
  if(page === 'sessions') return wrap(coachHead('Sessions', "The coach's reviews, and your replies", home) + (coachActs.map(a => {
    const t = 'session:' + a.id, rv = a.data?.review || {}, m = coachLast[t];
    const sub = reviewOpen(a) ? 'A suggestion to answer' : rv.summary || (m ? shortReview(m.text.replace(REVIEW_RE, '')) : rv.status === 'working' ? 'Being reviewed' : 'No review');
    return ccRow(CI.sessions, `${sessName(a)}, ${fmtDay(a.day)}`, sub, talk(t), { hot:isNew(t) || reviewOpen(a) });
  }).join('') || pfHint('Sessions you finish show up here.')));
  if(page === 'exercises'){
    const had = Object.keys(coachLast).filter(t => t.startsWith('exercise:')), row = id => ccRow(CI.exercises, pfEx(id), exNow(id), talk('exercise:' + id), { hot:isNew('exercise:' + id) });
    const days = Object.keys(PLAN).map(d => [d, PLAN[d].filter(x => x.stage === 'main').map(exKey)]).filter(x => x[1].length).sort((a, b) => (SPLIT?.days.includes(b[0]) || 0) - (SPLIT?.days.includes(a[0]) || 0));
    return wrap(coachHead('Exercises', 'One conversation for each', home) + (had.length ? '<h2>Asked about</h2>' + had.map(t => row(topicOf(t).id)).join('') : '') + days.map(([d, ids]) => `<h2>${esc(SESSION_LABEL[d] || d)}</h2>${ids.map(row).join('')}`).join(''));
  }
  if(page === 'splits'){
    const live = SPLIT ? ccRow(CI.splits, SPLIT.name || 'Your split', 'Your active split', talk('split:active'), { hot:isNew('split:active') }) : '';
    return wrap(coachHead('Splits', '', home) + live + draftRows().map(d => ccRow(CI.splits, dName(d), `${stateOf(d) === 'ready' ? 'Ready' : 'Draft'} ${isSession(d) ? 'session' : 'split'}`, talk('split:' + d.id), { hot:isNew('split:' + d.id) })).join('')
      + (coachLast.splits ? ccRow(CI.other, 'New splits', shortReview(coachLast.splits.text), talk('splits'), { hot:isNew('splits') }) : '')) + askBar('splits', 'e.g. draft me a 3-day split');
  }
  const recent = recentTopics(), next = comingUp()[0], asks = coachActs.filter(reviewOpen).length, fresh = newIn('sessions'), hurt = pf.issues.filter(x => x.kind === 'injury' && !pfHealed(x)).length, up = pf.issues.filter(x => x.kind !== 'injury').length, ok = pf.issues.length - hurt - up;
  const waits = p => coachOpen.some(j => (PAGE_OF[topicOf(jobTopic(j)).kind] || jobTopic(j)) === p), n = draftRows().length;
  const big = (page, title, text) => `<button class="cc-big" onclick="coachPage('${page}')"><b>${CI[page]}${title}${newIn(page) || waits(page) ? '<i class="cc-new" role="img" aria-label="New"></i>' : ''}</b>${text}</button>`;
  const tile = (icon, title, sub, js, hot) => `<button class="cc-tile" onclick="${js}">${icon}<b>${title}${hot ? '<i class="cc-new" role="img" aria-label="New"></i>' : ''}</b><small>${esc(sub)}</small></button>`;
  return wrap(coachHead('Your coach', '', '', toWorkout())
    + ccRow(CI.week, 'My week', waits('week') ? 'A suggestion to answer' : next ? `${soon(next.day)}, ${next.part}: ${planName(next)}` : 'Plan this week and next', talk('week'), { on:true, hot:isNew('week') || waits('week') })
    + (recent.length ? `<h2>Recent conversations</h2>${recent.slice(0, 3).map(recentRow).join('')}${recent.length > 3 ? `<button class="extra-link" onclick="coachPage('recent')">See all ${recent.length}</button>` : ''}<h2>Topics</h2>` : '')
    + big('goals', 'Goals', pf.goals.length ? `<ol>${pf.goals.slice(0, 3).map(g => `<li>${esc(goalWords(g).join(': '))}</li>`).join('')}</ol>${pf.goals.length > 3 ? `<small>and ${pf.goals.length - 3} more</small>` : ''}` : '<small>What you want from training</small>')
    + big('injuries', 'Injuries and improvements', `<small>${[hurt && `${hurt} to protect`, up && `${up} to build up`, ok && `${ok} settled`].filter(Boolean).join(', ') || 'Anything to protect or build up'}</small>`)
    + `<div class="cc-tiles">${tile(CI.acts, 'Activities', actsNow(), "coachPage('acts')", newIn('acts'))}${tile(CI.sessions, 'Sessions', asks ? `${asks} suggestion${asks === 1 ? '' : 's'} to answer` : fresh ? `${fresh} new review${fresh === 1 ? '' : 's'}` : 'Reviews and replies', "coachPage('sessions')", asks || fresh)}
      ${tile(CI.exercises, 'Exercises', 'Form, weight, swaps', "coachPage('exercises')", newIn('exercises') || waits('exercises'))}${tile(CI.splits, 'Splits', n ? `${n} draft${n === 1 ? '' : 's'}` : 'Ideas and drafts', "coachPage('splits')", newIn('splits') || waits('splits'))}
      ${tile(CI.other, 'Anything else', 'General questions', talk('other'), isNew('other') || waits('other'))}</div>`) + askBar('other', 'Ask anything');
}
// the other way to add one: say it in chat, and the coach fills in the form for me to check
const describe = page => `<button class="extra-link" onclick="openTopic('${page}', { hint:'${page === 'goals' ? 'e.g. I want to do 10 pull-ups by summer' : 'e.g. my left Achilles is stiff in the mornings'}', quick:[] })">Or describe it to the coach</button>`;
// A goal or injury the coach filled in from what I said: it only ever opens the form, and I save it
const filledIn = j => { const o = j.output?.ops || []; return o.length === 1 && o[0].op === 'profile' && ['goals','injuries'].includes(o[0].path) && o[0].value && typeof o[0].value === 'object' && !Array.isArray(o[0].value) ? o[0] : null; };
function fillOffer(j){
  const o = filledIn(j); if(!o) return '';
  const v = o.value, goal = o.path === 'goals', list = x => Array.isArray(x) ? x : [];
  const rows = goal ? [['Goal', v.goal], ['For', !v.activity || v.activity === 'gym' ? 'Gym' : activityName(v.activity)], ['By', isDay(v.due) && pfDate(v.due)], ['Tracks', list(v.lifts).map(l => pfEx(String(l.exercise)) + (l.target ? ` ${l.target} ${l.unit || ''}` : '')).join(', ')]]
    : [['Type', pfName('issue', v.kind)], ['Name', v.name], ['Side', v.side && pfName('side', v.side)], ['How bad', v.severity && pfName('severity', v.severity)], ['Flares up', v.flares && pfName('flares', v.flares)], ['Set off by', list(v.triggers).join(', ')]];
  return `<div class="chat-offer fill"><b>${goal ? 'New goal' : 'New injury or improvement'}</b>${pfFacts(rows)}<div><button class="go" onclick="fillForm('${j.id}')">Check and add</button><button onclick="chatDecide('${j.id}', false)">No</button></div></div>`;
}
const isDay = d => /^\d{4}-\d\d-\d\d$/.test(d || '');
async function fillForm(id){
  const o = filledIn(chatJobs.find(j => j.id === id) || {}); if(!o) return;
  const v = o.value, has = (list, x) => PF[list].some(p => p[0] === x) ? x : null, ids = x => (Array.isArray(x) ? x : []).map(String), page = o.path;
  await coachPage(page); if(view !== 'coach' || coachAt.page !== page) return;
  if(page === 'goals'){
    pfNewGoal(); const act = pf.acts.find(a => a.key === v.activity);
    Object.assign(pf.forms.goals, { job:id, who:act?.id || 'gym', goal:String(v.goal || ''), when:isDay(v.due) ? 'date' : 'none', due:isDay(v.due) ? v.due : '',
      lifts:act ? [] : (Array.isArray(v.lifts) ? v.lifts : []).filter(l => EXERCISES[l?.exercise]).map(l => ({ exercise:l.exercise, target:l.target ?? '', unit:pfMeasure(l.exercise) })) });
  } else {
    pfNewIssue(); const kind = has('issue', v.kind) || 'injury';
    Object.assign(pf.forms.issues, { job:id, kind, name:String(v.name || ''), side:has(kind === 'weaker_side' ? 'weak' : 'side', v.side), since:isDay(v.since) ? v.since.slice(0,7) : '', severity:has('severity', v.severity), flares:has('flares', v.flares),
      triggers:ids(v.triggers).filter(pfKnownTrigger), otherTrigger:pfOtherTrigger(ids(v.triggers)), exercises:ids(v.exercises).filter(e => EXERCISES[e]), gap:has('gap', v.gap) });
  }
  renderProfile(); window.scrollTo(0, 0);
}
// ---- every conversation, newest first, by what it's about. My week has its own place at the top of the home page.
const actsNow = () => { const n = pf.acts.filter(a => guideNew(a) && !guideBusy(a)).length, busy = pf.acts.find(guideBusy); return n ? `${n} guide${n === 1 ? '' : 's'} to read` : busy ? `Researching ${busy.name.toLowerCase()}` : 'Guides and suggestions'; };
const KIND = { goal:'Goal', goals:'Goals', injury:'Injury or improvement', injuries:'Injuries', session:'Session', exercise:'Exercise', split:'Split', splits:'New splits', act:'Activity', other:'Anything else' };
function topicName(t){                                  // null when what it was about is gone
  const { kind, id } = topicOf(t), find = (rows, name) => { const x = rows.find(r => r.id === id); return x ? name(x) : null; };
  return kind === 'goal' ? find(pf.goals, g => goalWords(g)[0]) : kind === 'injury' ? find(pf.issues, pfIssueName) : kind === 'act' ? find(pf.acts, a => a.name) : kind === 'session' ? find(coachActs, a => `${sessName(a)}, ${fmtDay(a.day)}`)
    : kind === 'exercise' ? pfEx(id) : kind === 'split' ? (id === 'active' ? SPLIT?.name || 'Your split' : find(DRAFTS, dName)) : { goals:'All your goals', injuries:'Injuries in general', splits:'Ideas for a new split', other:'General questions' }[kind] || null;
}
const recentTopics = () => Object.keys(coachLast).filter(t => t !== 'week' && coachMine.has(t) && topicName(t));       // coachLast is newest first
function recentRow(t){
  const m = coachLast[t], kind = topicOf(t).kind, text = m.text.replace(/^\[about: [^\]]*\] ?/, '').replace(REVIEW_RE, '').replace(/\s+/g, ' ');
  return ccRow(CI[PAGE_OF[kind] || 'other'], topicName(t), `${KIND[kind]} · ${m.role === 'me' ? 'You: ' : ''}${text}`, talk(t), { hot:isNew(t) });
}
const draftRows = () => DRAFTS.filter(d => stateOf(d) !== 'live');
const sessName = a => a.type === 'gym' ? SESSION_LABEL[a.session_key] || a.title || 'Gym session' : activityName(a.type);

// ---- goals: my own words lead, unless they only say why ("Just for fun"), when the activity does
const goalWords = g => /^\W*(just |only |mainly )?(for )?(fun|enjoy)/i.test(g.goal) ? [pfGoalFor(g), g.goal] : [g.goal];
function goalSub(g){
  const l = g.lifts[0], to = Number(l?.target) || 0, more = g.lifts.length - 1;
  const track = !l ? '' : to ? `${pfEx(l.exercise)} ${pfRound(pfNow(l.exercise, l.unit))} of ${to} ${l.unit}${more ? `, and ${more} more` : ''}` : `${pfEx(l.exercise)}, target to come`;
  return [goalWords(g)[1] || track || pfGoalFor(g), g.due && 'by ' + pfDate(g.due)].filter(Boolean).join(', ');
}
function goalRows(){
  if(!pf.goals.length) return pfHint('What you want, in your own words, for an activity or for the gym.');
  const n = pf.goals.length;
  return `<ol class="cc-goals" id="pf-goals">${pf.goals.map((g, i) => `<li class="pf-goal cc-goal" data-id="${g.id}"><button class="cc-open" onclick="${talk('goal:' + g.id)}"><i>${i+1}</i><span><b>${esc(goalWords(g)[0])}</b><small>${esc(goalSub(g))}</small></span>${isNew('goal:' + g.id) ? '<i class="cc-new" role="img" aria-label="New"></i>' : ''}</button>
    ${n > 1 ? `<button type="button" class="cc-grip" id="pf-grip-${g.id}" aria-label="${esc(goalWords(g)[0])}, priority ${i+1} of ${n}. Drag to move, or use the arrow keys" onpointerdown="pfGrab(event)" onkeydown="pfGoalKey(event,'${g.id}')">${CI.grip}</button>` : ''}</li>`).join('')}</ol>`;
}
async function coachEdit(page, id){ await coachPage(page); if(view === 'coach' && coachAt.page === page) page === 'goals' ? pfEditGoal(id) : pfEditIssue(id); }

// ---- exercises
const exSlot = id => Object.values(PLAN).flat().find(x => exKey(x) === id && x.startW) || Object.values(PLAN).flat().find(x => exKey(x) === id);
function exNow(id){ const s = exSlot(id), l = lastSets[id]; return s?.startW || (l ? 'Last done ' + fmtDay(l.day) : 'Not done yet'); }

// ---------------------------------------------------------------- one conversation
// "Ask the coach" elsewhere in the app comes here. The title and detail go with the next message when the topic doesn't say it all.
function askAbout(title, detail, hint, quick, topic = 'week'){
  openTopic(topic, { about:{ title, detail }, hint, quick }); document.getElementById('chat-in')?.focus();
}
function askAboutEx(){
  const ex = activeEx(), u = unitOf(ex);
  const done = setsFor(ex).filter(s => num(s.w) != null || num(s.r) != null).map(s => (num(s.w) != null ? fmtW(num(s.w), u) + ' × ' : '') + (s.r || '–'));
  openTopic('exercise:' + exKey(ex), { name:ex.name, detail:[ex.detail && 'plan ' + ex.detail, ex.startW && 'current progression ' + ex.startW, done.length ? 'today so far ' + done.join(', ') : 'nothing logged yet today'].filter(Boolean).join(' · ') });
  document.getElementById('chat-in')?.focus();
}
const QUICK = { week:['My legs are heavy', "I'm busy this weekend", 'I can only train in the evenings this week'], goal:['Am I on track?', 'What matters most for this?'], act:['How does this fit my week?', 'What should I do first?'], injury:['It hurts today', 'What should I avoid?'],
                exercise:['Is my weight right?', 'What could I do instead?'], split:['Is it balanced?', 'Will it leave my legs fresh?'], session:['What should I change next time?'] };
const HINT = { week:'e.g. legs are heavy, what should I do today?', session:'Tell the coach how it felt', other:'Ask anything', splits:'e.g. draft me a 3-day split' };
let chatSay = null;                                     // typed on another page, sent once the conversation is open
function askFrom(e, topic){ e.preventDefault(); const t = document.getElementById('cc-in').value.trim(); if(t){ chatSay = t; openTopic(topic); } }
async function openTopic(topic, { about = null, detail = '', hint, quick, name } = {}){
  const { kind } = topicOf(topic), from = PAGE_OF[kind];
  view = 'coach'; coachLoad++; clearTimeout(chatPoll); coachAt = { page:'chat', topic, name }; setTabs('coach');
  chatMsgs = []; chatJobs = []; chatReviews = []; chatAll = false; chatAbout = about; chatDetail = detail;
  const chips = quick || QUICK[kind] || [], back = kind === 'act' ? `openAct('${topicOf(topic).id}')` : `coachPage('${from || 'home'}')`;
  document.getElementById('root').innerHTML = `<div class="slide coach-page"><div id="chat-top">${coachHead('…', '', back, toWorkout())}</div>
    <div class="chat-log" id="chat-log" aria-live="polite"><div class="loading">Loading&hellip;</div></div>
    <button type="button" class="chat-new" id="chat-new" onclick="chatToEnd()" hidden>New messages &darr;</button>
    ${about ? `<div class="chat-about"><div><b>About: ${esc(about.title)}</b>${about.detail ? `<span>${esc(about.detail)}</span>` : ''}</div><button type="button" aria-label="Don't attach this" onclick="chatAbout=null; this.parentNode.remove()">&times;</button></div>` : ''}
    ${chips.length ? `<div class="chat-quick">${chips.map(q => `<button type="button" onclick="sendChat(null, this.textContent)">${esc(q)}</button>`).join('')}</div>` : ''}
    <form class="chat-send" onsubmit="sendChat(event)"><textarea id="chat-in" rows="2" aria-label="Message to your coach" placeholder="${esc(hint || HINT[kind] || 'Ask about this')}" onkeydown="chatKey(event)"></textarea><button>Send</button></form></div>`;
  window.scrollTo(0, 0);
  document.getElementById('chat-log').addEventListener('scroll', () => { if(chatMsgs.length && chatAtEnd()) chatSeen(); }, { passive:true });
  const say = chatSay; chatSay = null;
  drawTop(topic, back); say ? sendChat(null, say) : loadChat();
}
// What the conversation is about, at the top of it
async function drawTop(topic, back){
  const { kind, id } = topicOf(topic), still = () => onChat() && coachAt.topic === topic;
  let title = 'Anything else', sub = '', pin = '', right = toWorkout();
  const edit = (page, label) => `<button class="cc-edit" aria-label="Edit ${esc(label)}" onclick="coachEdit('${page}','${id}')">Edit</button>`;
  if(kind === 'week'){ title = 'My week'; sub = 'This week and next'; pin = weekStrip(); }
  if(kind === 'act'){ const e = await loadProfile(); if(!still()) return; if(e) toast(e.message, true); const x = pf.acts.find(r => r.id === id); title = x ? x.name : 'An activity you removed'; sub = x ? 'Its guide, and your training for it' : ''; }
  if(kind === 'goals'){ title = 'Your goals'; sub = 'Questions about all of them'; }
  if(kind === 'injuries'){ title = 'Injuries and improvements'; sub = 'General questions'; }
  if(kind === 'splits'){ title = 'New splits'; sub = 'Drafts are saved in Build'; }
  if(kind === 'goal' || kind === 'injury'){
    const e = await loadProfile(); if(!still()) return; if(e) toast(e.message, true);
    const x = (kind === 'goal' ? pf.goals : pf.issues).find(r => r.id === id);
    if(!x) title = kind === 'goal' ? 'A goal you removed' : 'Something you removed';
    else if(kind === 'goal'){ title = goalWords(x)[0]; sub = [`Goal ${pf.goals.indexOf(x) + 1}`, goalWords(x)[1] || pfGoalFor(x), x.due && 'by ' + pfDate(x.due)].filter(Boolean).join(', '); pin = x.lifts.map(pfBar).join(''); right = edit('goals', title); }
    else { title = pfIssueName(x); sub = pfIssueLine(x); right = edit('injuries', title); const c = x.coach || {}, f = pfFacts([['Joints', c.joints], ['Muscles', c.muscles], ['In your plan', c.plan]]); pin = `<details class="cc-more"><summary>${f ? 'What the coach has noted' : 'The coach is working this out'}</summary>${f}</details>`; pfWait(); }
  }
  if(kind === 'exercise'){
    const s = exSlot(id), l = lastSets[id]; title = coachAt.name || pfEx(id); sub = [s?.detail, s?.startW].filter(Boolean).join(', ');
    if(l) pin = `<p><b>Last time, ${esc(fmtDay(l.day))}</b> ${esc(setLines(l.sets.map(x => ({ ...x, exercise:title })))[0]?.text || '')}</p>`;
  }
  if(kind === 'split'){
    title = SPLIT?.name || 'Your split'; sub = 'Your active split';
    if(id !== 'active'){
      const e = await loadDrafts(); if(!still()) return; const d = e ? null : DRAFTS.find(x => x.id === id);
      title = d ? dName(d) : 'A split you deleted'; sub = !d ? '' : stateOf(d) === 'live' ? 'Active' : `${stateOf(d) === 'ready' ? 'Ready' : 'Draft'}. Your active split won't change`;
      if(d) right = `<button class="cc-edit" onclick="openSplit('${id}')">Open</button>`;
    } else right = '<button class="cc-edit" onclick="showDrafts()">Open</button>';
  }
  if(kind === 'session'){
    const { data } = await db.from('activities').select('id,day,type,session_key,title,duration_min,distance_km,avg_hr,sets(exercise,set_no,weight_kg,reps,seconds,done,note)').eq('id', id).limit(1); if(!still()) return;
    const a = data?.[0]; title = a ? `${sessName(a)}, ${fmtDay(a.day)}` : 'A session you deleted';
    if(a){
      const lines = setLines(a.sets).filter(x => x.logged), pace = a.type === 'run' && a.distance_km && a.duration_min ? Math.round(a.duration_min * 60 / a.distance_km) : 0;
      const facts = [a.distance_km && [`${Number(a.distance_km).toFixed(1)} km`, 'distance'], pace && [`${Math.floor(pace/60)}:${String(pace%60).padStart(2,'0')}`, 'per km'], a.duration_min && [`${Math.round(a.duration_min)} min`, 'time'], a.avg_hr && [Math.round(a.avg_hr), 'average HR']].filter(Boolean).slice(0, 4);
      pin = a.type === 'gym' ? (lines.length ? `<details class="cc-more"><summary>What you did</summary><dl class="pf-facts">${lines.map(x => `<div><dt>${esc(x.name)}</dt><dd>${esc(x.text)}</dd></div>`).join('')}</dl></details>` : '') : facts.length ? `<div class="cc-stats">${facts.map(([v, l]) => `<div><b>${esc(v)}</b><span>${l}</span></div>`).join('')}</div>` : '';
    }
  }
  const el = document.getElementById('chat-top'); if(!el || !still()) return;
  const html = coachHead(title, sub, back, right) + (pin ? `<div class="cc-pin">${pin}</div>` : '');
  if(el.drawn === html) return;
  const open = el.querySelector('details')?.open; el.innerHTML = el.drawn = html; if(open && el.querySelector('details')) el.querySelector('details').open = true;
}
const redrawTop = () => { if(onChat()) drawTop(coachAt.topic, `coachPage('${PAGE_OF[topicOf(coachAt.topic).kind] || 'home'}')`); };
function openSplit(id){ const d = DRAFTS.find(x => x.id === id); if(d) viewDraft(d); }
// today and the next six days: what's planned, and what's already done today
function weekStrip(){
  if(!SCHED) return '';
  const rows = comingUp(), today = todayISO();
  return `<div class="cc-week">${[0,1,2,3,4,5,6].map(i => {
    const d = addDays(today, i), done = i ? [] : RECENT.filter(a => a.day === d).map(a => (a.type === 'gym' ? SESSION_LABEL[a.session_key] || 'Gym' : activityName(a.type)) + ' ✓'), plan = rows.filter(r => r.day === d).map(planName);
    return `<div class="${done.length || plan.length ? 'on' : ''}"><b>${i ? esc(new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday:'short' })) : 'Today'}</b>${esc([...done, ...plan].join(', ') || 'Rest')}</div>`; }).join('')}</div>`;
}

const chatRows = () => db.from('messages').select('id,role,text,channel,topic,created_at').eq('topic', coachAt.topic);
async function chatEarlier(){
  const first = chatMsgs[0], topic = coachAt.topic; if(!first) return;
  const { data, error } = await chatRows().lt('created_at', first.created_at).order('created_at', { ascending:false }).limit(30);
  if(error) return toast(error.message, true);
  if(!onChat() || coachAt.topic !== topic || chatMsgs[0] !== first) return;      // the chat was reopened meanwhile
  const older = (data||[]).slice().reverse(); if(older.length < 30) chatAll = true;
  const el = document.getElementById('chat-log'), below = el.scrollHeight - el.scrollTop;
  chatMsgs = [...older, ...chatMsgs];
  drawChat(); el.scrollTop = el.scrollHeight - below;          // stay where I was reading
}
// Kept in step while it's open and on screen: every 2s while the coach is answering, otherwise every 15s, and straight
// away on coming back to the app (messages also arrive from session reviews and nudges).
let chatLoad = 0;                                       // only the newest load counts, a slow older one is dropped
const chatAtEnd = () => { const el = document.getElementById('chat-log'); return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 60; };
function chatSeen(){
  const last = chatMsgs[chatMsgs.length-1]; if(!last || document.hidden || !onChat()) return;
  const btn = document.getElementById('chat-new'); if(btn) btn.hidden = true;
  const by = seenBy(); if(by[coachAt.topic] === last.created_at) return;
  localStorage.setItem(SEEN_BY, JSON.stringify({ ...by, [coachAt.topic]:last.created_at })); drawDot();
}
function chatToEnd(){ const el = document.getElementById('chat-log'); if(el) el.scrollTop = el.scrollHeight; chatSeen(); }
async function loadChat(toEnd){
  if(!onChat()) return;
  const load = ++chatLoad, topic = coachAt.topic, { kind, id } = topicOf(topic); clearTimeout(chatPoll);
  const [{ data:m, error }, { data:j, error:e2 }, { data:acts, error:e3 }] = await Promise.all([
    chatRows().order('created_at', { ascending:false }).limit(30),
    db.from('coach_jobs').select('id,kind,status,input,output,created_at').in('kind', ['chat','approve']).neq('status', 'closed').order('created_at', { ascending:false }).limit(40),
    kind === 'session' ? db.from('activities').select('id,day,type,session_key,data').eq('id', id).limit(1) : { data:[] }]);
  const el = document.getElementById('chat-log'); if(!onChat() || !el || load !== chatLoad || coachAt.topic !== topic) return;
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
  if(!e2) chatJobs = (j||[]).filter(x => jobTopic(x) === topic);
  if(!e3) chatReviews = acts || [];
  const last = chatMsgs[chatMsgs.length-1];
  // answered and nothing left to decide: done with
  const over = chatJobs.filter(x => !chatBusy(x) && !(x.kind === 'chat' && x.status === 'done' && x.output?.suggest && !x.output?.decided)).map(x => x.id);
  if(chatJobs.some(x => over.includes(x.id) && x.kind === 'approve')) loadSched().then(redrawTop);      // it may have moved something
  if(over.length) db.from('coach_jobs').update({ status:'closed' }).in('id', over).then(() => {});
  drawChat();
  if(last) coachLast[topic] = last;
  if(kind === 'session' && !before && !toEnd) chatSeen();                                 // a review is read from its start
  else if(end) chatToEnd();
  else if(last && last.id !== before.id) document.getElementById('chat-new').hidden = false;      // reading further up: say so, don't jump
  drawDot();
  again(chatJobs.some(chatBusy) || chatReviews.some(a => a.data?.review?.status === 'working' || reviewOpen(a) && reviewAsked.has(a.id)) ? 2000 : 15000);
}
document.addEventListener('visibilitychange', () => {
  if(document.hidden) return clearTimeout(chatPoll);
  if(loaded){ lookForCoach(); onChat() ? loadChat() : chatDot(); }
});
const EMPTY = { week:'Ask about today, a busy week, or a change to your plan.', goal:'Ask how this goal is going, or what to do about it.', goals:'Ask about your goals together, e.g. whether they fit in one week.', injury:"Tell the coach how it feels, or ask what to avoid.", injuries:'Ask anything about training around an injury.',
  exercise:'Ask about form, your weight, or what to do instead.', split:'Ask about this split, or what to change in it.', splits:'Say what you want, and the coach saves a draft in Build.', session:'No review for this session. You can still ask about it.', other:'Ask the coach anything.' };
const openOffer = () => chatJobs.find(x => x.kind === 'chat' && x.status === 'done' && x.output?.suggest?.length && !x.output.decided);      // newest first
function drawChat(){
  const el = document.getElementById('chat-log'); if(!el || !onChat()) return;
  const time = iso => new Date(iso).toLocaleString([], { weekday:'short', hour:'2-digit', minute:'2-digit' });
  // a session review is saved as "[review of 2026-12-22 gym lower] …" for the coach; here it gets a heading.
  // A question about something is "[about: Title | detail] …": a small label says what it was about.
  const words = t => t.replace(REVIEW_RE, '');
  const ABOUT = /^\[about: ([^|\]]*)(?: \|[^\]]*)?\] ?/;
  const bubble = m => `<div class="chat-msg ${m.role === 'me' ? 'me' : 'coach'}">${ABOUT.test(m.text) ? `<span class="chat-about-tag">About ${esc(m.text.match(ABOUT)[1])}</span>` : REVIEW_RE.test(m.text) ? `<span class="chat-about-tag">${coachAt.topic.startsWith('session:') ? 'Review' : 'Session review'}</span>` : ''}<p>${esc(words(m.text.replace(ABOUT, '')))}</p><small>${esc(time(m.created_at))}${m.channel === 'telegram' && m.role === 'me' ? ' &middot; Telegram' : ''}</small></div>`;
  const asked = new Set(chatJobs.filter(x => x.kind === 'approve' && chatBusy(x)).map(x => x.input?.chat));
  // one set of suggested changes per conversation: the newest. While the coach is answering, it may still change, so it can't be accepted then
  const offers = [openOffer()].filter(Boolean).map(x => chatJobs.some(j => j.kind === 'chat' && chatBusy(j)) ? `<div class="chat-offer"><b>Suggested changes</b><ul>${x.output.suggest.map(t => `<li>${esc(t)}</li>`).join('')}</ul><p class="chat-wait">The coach is answering, so this may change&hellip;</p></div>` : (!asked.has(x.id) && fillOffer(x)) || planOffer(x, asked.has(x.id)) ||
    `<div class="chat-offer"><b>Suggested changes</b><ul>${x.output.suggest.map(t => `<li>${esc(t)}</li>`).join('')}</ul>${asked.has(x.id) ? '<p class="chat-wait">Sent, the coach is on it…</p>'
      : `<div><button class="go" onclick="chatDecide('${x.id}', true)">Accept</button><button onclick="chatDecide('${x.id}', false)">Discard</button></div>`}</div>`).join('');
  const fromReviews = chatReviews.filter(reviewOpen).map(a => `<div class="chat-offer"><b>Suggested after this session</b><ul>${a.data.review.suggest.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`
    + (reviewAsked.has(a.id) ? '<p class="chat-wait">Sent, the coach is on it…</p>' : `<div><button class="go" onclick="reviewDecide('${a.id}', true)">Do it</button><button onclick="reviewDecide('${a.id}', false)">No</button></div>`) + '</div>').join('');
  const busy = chatJobs.filter(chatBusy).reverse().map(x => `<div class="chat-msg coach typing"><p>${x.output?.partial ? esc(x.output.partial) : isWaiting(x) ? esc(WAITING) : 'Thinking&hellip;'}</p></div>`).join('')
    + (chatReviews.some(a => a.data?.review?.status === 'working') ? '<div class="chat-msg coach typing"><p>Reviewing this session&hellip;</p></div>' : '');
  const earlier = chatMsgs.length && !chatAll ? '<button class="chat-earlier" onclick="chatEarlier()">Show earlier messages</button>' : '';
  const html = earlier + (chatMsgs.length || busy ? chatMsgs.map(bubble).join('') : `<p class="ex-detail">${esc(EMPTY[topicOf(coachAt.topic).kind] || EMPTY.other)}</p>`) + fromReviews + offers + busy;
  if(el.drawn === html) return;                          // nothing new: leave the page (and any selected text) alone
  const top = el.scrollTop; el.innerHTML = el.drawn = html; el.scrollTop = top;
}
async function sendChat(e, quick){
  e?.preventDefault();
  const box = document.getElementById('chat-in'), typed = quick || box.value.trim(), topic = coachAt.topic; if(!typed) return;
  const about = chatAbout, text = about ? `[about: ${about.title.replace(/[|\]]/g, ' ')}${about.detail ? ' | ' + about.detail.replace(/\]/g, ' ') : ''}] ${typed}` : typed;
  const offer = openOffer(); if(!quick) box.value = '';
  const { error } = await db.from('messages').insert({ role:'me', text, channel:'app', topic });
  if(error){ if(!box.value) box.value = typed; return toast('Couldn\'t send: ' + error.message, true); }
  chatAbout = null; document.querySelector('.chat-about')?.remove();
  const { error:e2 } = await db.from('coach_jobs').insert({ kind:'chat', input:{ text, topic, ...(chatDetail && { detail:chatDetail }), ...(offer && Object.keys(offerParts[offer.id] || {}).length && { open:{ chat:offer.id, parts:offerParts[offer.id] } }) } });
  if(e2) toast('Saved, but the coach wasn\'t asked: ' + e2.message, true);
  if(coachAt.topic === topic) loadChat(true);
}
async function chatDecide(id, ok){
  const { error } = await db.from('coach_jobs').insert({ kind:'approve', input:{ chat:id, ok, topic:coachAt.topic, ...(ok && Object.keys(offerParts[id] || {}).length ? { parts:offerParts[id] } : {}) } });
  if(error) return toast(error.message, true);
  loadChat();
}
