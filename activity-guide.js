// Activities in the Coach tab. Each has a page: the coach's suggestions for me (from my goals and everything I do), then the guide: research on
// the activity, the same for everyone at that level (or only mine, when my own subscription wrote it), and only about exercises, exercise types and muscle groups. A guide is written on my Mac
// (bot/research.py) from a coach_jobs row of kind 'research', whose output.steps show here as it works. Using one sets profile_activities.guide_id:
// from then on the coach plans with it (bot/context.py) and writes the suggestions (bot/suggest.py).
/* global db, esc, toast, ask, view, coachAt:writable, coachPage, coachHead, coachLast, ccRow, CI, CC_WRAP, askBar, talk, openTopic, chatSay:writable, isNew, seenBy, SEEN_BY, drawDot, renderProfile, showProfile, pf, PF, pfName, pfActLine, pfStatus, pfEditAct, EXERCISES, showHow, fmtDay */
let GUIDES = [], guideJobs = [], guidePoll = null, guideTag = null;            // my own first, then the shared ones, newest version first; guideTag: the muscle or type I tapped
const STEP = { search:'Searched', open:'Opened', check:'Checking', fix:'To fix', done:'Done' };
async function loadGuides(){
  const [g, j] = await Promise.all([db.from('guides').select('id,user_id,activity,level,version,guide,sources,checked_on').order('version', { ascending:false }),
    db.from('coach_jobs').select('id,kind,status,input,output,error,created_at').eq('kind', 'research').in('status', ['pending', 'working', 'failed']).order('created_at', { ascending:false }).limit(20)]);
  if(g.error || j.error) return g.error || j.error;
  GUIDES = [...g.data.filter(x => x.user_id), ...g.data.filter(x => !x.user_id)]; guideJobs = j.data;
}
const guideUsed = a => GUIDES.find(g => g.id === a.guide_id);
const guideNew = a => { const g = GUIDES.find(g => g.activity === a.key && g.level === a.level); return g && g.id !== a.guide_id ? g : null; };       // the newest for my level, when I'm not on it
const guideJob = a => guideJobs.find(j => j.input?.activity === a.id);
const guideBusy = a => ['pending', 'working'].includes(guideJob(a)?.status);
const actHot = a => isNew('act:' + a.id);
const actSub = a => guideBusy(a) ? 'Research under way' : guideNew(a) ? (a.guide_id ? 'A newer guide is ready' : 'Guide ready to read') : guideUsed(a) ? 'Guide in use' : 'No guide yet';
function actsPage(){
  return coachHead('Activities', '', "coachPage('home')") + PF.status.map(([s, title]) => { const rows = pf.acts.filter(a => pfStatus(a) === s);
    return rows.length ? `<h2>${title}</h2>` + rows.map(a => ccRow(CI.acts, a.name, actSub(a), `openAct('${a.id}')`, { hot:actHot(a) })).join('') : ''; }).join('')
    + '<button class="extra-link" onclick="showProfile()">Add or change activities in Profile</button>';
}
async function openAct(id){
  clearTimeout(guidePoll); guideTag = null; await coachPage('act', id);
  const m = coachLast['act:' + id]; if(m && view === 'coach'){ localStorage.setItem(SEEN_BY, JSON.stringify({ ...seenBy(), ['act:' + id]:m.created_at })); drawDot(); }
}
async function editAct(id){ await showProfile(); if(view === 'profile') pfEditAct(id); }

const gCard = (title, body, note) => `<section class="g-card"><h2>${title}</h2>${note ? `<p class="g-note">${note}</p>` : ''}${body}</section>`;
const gFold = (key, title, body, note) => `<details class="g-card" data-k="${key}"><summary>${title}</summary>${note ? `<p class="g-note">${note}</p>` : ''}${body}</details>`;
const gUrl = u => /^https:\/\//.test(u || '') ? esc(u) : '';
const gLink = (u, text) => gUrl(u) ? `<a href="${gUrl(u)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text);
const gCap = t => t ? t[0].toUpperCase() + t.slice(1) : '';
const gTag = x => x.basis !== 'studies' ? '<span class="g-tag">Judgement</span>' : `<span class="g-tag ${x.strength === 'weak' ? 'wk' : 'st'}">${esc(cap(x.strength))} evidence</span><small class="g-ev">${esc(cap(x.evidence))}</small>`;
const gHost = u => { try { const x = new URL(u); return /webservices|eutils/.test(u) ? 'A paper summary on ' + x.hostname.replace('www.', '') : x.hostname.replace('www.', '') + (x.pathname.length > 1 ? x.pathname.slice(0, 40) : ''); } catch(e){ return u; } };
const gSteps = steps => `<ol class="g-log">${steps.map(s => `<li class="${esc(s.kind)}"><b>${STEP[s.kind] || ''}</b><span>${s.kind === 'open' ? gLink(s.text, gHost(s.text)) : esc(s.text)}</span></li>`).join('')}</ol>`;
// my exercises for a muscle group or a type ("Rows" -> every exercise with row in its name)
function gMatches([kind, to]){
  const word = new RegExp('\\b' + to.toLowerCase().replace(/[^a-z ]/g, '').replace(/s$/, '') + '(e?s)?\\b');
  return Object.keys(EXERCISES).filter(id => kind === 'muscle' ? (EXERCISES[id].groups || []).includes(to) && !EXERCISES[id].groups.includes('mobility') : word.test(EXERCISES[id].name.toLowerCase()));
}
function gLinks(links, at){
  const ok = (links || []).filter(l => l[0] === 'exercise' ? EXERCISES[l[1]] : gMatches(l).length), on = guideTag && guideTag.at === at && ok[guideTag.n];
  return ok.length ? `<div class="g-links">${ok.map((l, n) => l[0] === 'exercise' ? `<button class="g-link" onclick="showHow('${esc(l[1])}')">${esc(EXERCISES[l[1]].name)}</button>`
    : `<button class="g-link grp" aria-expanded="${!!on && guideTag.n === n}" onclick="tapTag('${at}',${n})">${esc(cap(l[1].replace(/-/g, ' ')))}</button>`).join('')}</div>${on ? `<div class="g-links in" role="group" aria-label="My exercises for ${esc(on[1])}">${gMatches(on).map(id => `<button class="g-link" onclick="showHow('${esc(id)}')">${esc(EXERCISES[id].name)}</button>`).join('')}</div>` : ''}` : '';
}
function tapTag(at, n){ guideTag = guideTag?.at === at && guideTag.n === n ? null : { at, n }; drawAct(); }
function guideHtml(row){
  const g = row.guide, S = row.sources || [];
  return (g.enough_research === false ? '<p class="g-state">There isn\'t much research on this, so this is only a careful way to start.</p>' : '')
    + gCard('What changes in the gym', (g.changes || []).map((c, i) => `<div class="g-point"><b>${esc(c.title)}</b><p>${esc(c.text)}</p>${gTag(c)}${gLinks(c.links, 'c' + i)}</div>`).join(''))
    + gFold('points', `What matters (${(g.points || []).length})`, (g.points || []).map(p => `<div class="g-point"><b>${esc(p.do)}</b><p>${esc(p.use)}</p>${gTag(p)}</div>`).join(''), esc(g.summary || ''))
    + (g.injuries?.length ? gFold('injuries', `Injuries to watch (${g.injuries.length})`, g.injuries.map(x => `<div class="g-point"><b>${esc(x.name)}</b><small>${esc(x.risk)} risk</small><p>${esc(x.action)}</p></div>`).join('')) : '')
    + (g.gaps?.length ? gFold('gaps', "What studies can't say yet", `<ul>${g.gaps.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`) : '')
    + gFold('sources', `Sources (${S.length})`, `<ol>${S.map(s => `<li value="${Number(s.n) || 1}">${gLink(s.url, s.title)}<small>${esc([s.year, s.type].filter(Boolean).join(', '))}. ${esc(s.who || '')}</small></li>`).join('')}</ol>`)
    + (g.steps?.length ? gFold('steps', 'How it was built', gSteps(g.steps)) : '');
}
function actPage(id){
  const a = pf.acts.find(x => x.id === id), back = "coachPage('acts')"; if(!a) return coachHead('An activity you removed', '', back);
  const job = guideJob(a), used = guideUsed(a), next = guideNew(a), show = next || used, tips = used && a.coach?.suggestions?.items || [], low = esc(a.name), chat = coachLast['act:' + id];
  const two = html => `<div class="g-two">${html}</div>`, go = (label, js, main) => `<button class="${main ? 'go' : ''}" onclick="${js}">${label}</button>`;
  let h = coachHead(a.name, [a.level && pfName('level', a.level), pfActLine(a)].filter(Boolean).join(', '), back, `<button class="cc-edit" aria-label="Edit ${low}" onclick="editAct('${id}')">Edit</button>`);
  if(tips.length) h += `<section class="g-card forme"><h2>Suggestions for you</h2><p class="g-note">From your goals and everything you do</p>${tips.map(t => `<div class="g-point"><b>${esc(t.title)}</b><p>${esc(t.text)}</p><p>${esc(t.why)}</p></div>`).join('')}${two(go('Apply suggestions to ongoing split', `applyTips('${id}')`))}</section>`;
  else if(used) h += '<p class="g-note">The coach is writing your suggestions. They\'ll show here.</p>';
  if(guideBusy(a)) h += `<section class="g-card" aria-live="polite"><h2><i class="g-pulse"></i>${job.status === 'pending' ? 'Research queued' : 'Reviewing the research'}</h2><p class="g-note">It takes about 5 minutes. You can leave this page.</p>${gSteps((job.output?.steps || []).slice().reverse())}${two(go('Stop', `stopGuide('${job.id}')`))}</section>`;
  else if(job?.status === 'failed') h += gCard("The research didn't finish", `<p>${esc(job.error || '')}</p>${two(go('Try again', `askGuide('${id}')`, 1))}`);
  if(show) h += `<h2>${next && used ? 'A newer guide' : 'The guide'}</h2>` + (next ? `<section class="g-card"><p>${used ? 'New research changed the guide. Yours stays as it is until you switch.' : 'Built from published studies and checked against them. Anything that\'s judgement is marked. Your coach only plans with it once you use it.'}</p>${two(go(used ? 'Use the newer one' : 'Use this guide', `useGuide('${id}','${next.id}')`, 1))}</section>` : '') + guideHtml(show)
    + (guideBusy(a) ? '' : `<p class="g-note">${show.user_id ? 'Only you can see this guide.' : 'Same for everyone at this level.'} Checked ${esc(fmtDay(show.checked_on))}.</p><button class="extra-link" onclick="askGuide('${id}')">Check for new research</button>`) + (used ? `<button class="extra-link" onclick="dropGuide('${id}')">Stop using this guide</button>` : '');
  else if(!guideBusy(a) && job?.status !== 'failed') h += a.level ? gCard('The science behind ' + esc(a.name.toLowerCase()), `<p>A sport science review of what the activity asks of your body, for your coach to work from.</p><ol><li><b>Search</b> for trials and reviews on training and injuries</li><li><b>Read</b> each source before using it</li><li><b>Rate</b> how strong the evidence is</li><li><b>Review</b> the findings against their sources a second time</li></ol>${two(go('Research ' + esc(a.name.toLowerCase()), `askGuide('${id}')`, 1))}<p class="g-note">Only the activity and your level are used. Nothing else about you.</p>`)
    : gCard("What's your level?", `<p>The research depends on it.</p><div class="g-links">${PF.level.map(([v, l]) => `<button class="g-link" onclick="setLevel('${id}','${v}')">${l}</button>`).join('')}</div>`);
  return h + (chat ? `<button class="extra-link" onclick="${talk('act:' + id)}">See what you've asked about this</button>` : '');
}
function drawAct(){                                      // the folded parts I've opened stay open
  if(view !== 'coach' || coachAt.page !== 'act') return;
  const open = [...document.querySelectorAll('details[data-k][open]')].map(d => d.dataset.k), typing = document.getElementById('cc-in'), text = typing?.value, focus = document.activeElement === typing;
  renderProfile(); for(const k of open) document.querySelector(`details[data-k="${k}"]`)?.setAttribute('open', '');
  const t = document.getElementById('cc-in'); if(t && text){ t.value = text; } if(t && focus) t.focus();
  watchGuide();
}
function watchGuide(){
  clearTimeout(guidePoll); const a = pf.acts.find(x => x.id === coachAt.id); if(!a || !(guideBusy(a) || (a.guide_id && !a.coach?.suggestions))) return;
  guidePoll = setTimeout(async () => {
    if(view !== 'coach' || coachAt.page !== 'act' || coachAt.id !== a.id) return;
    if(document.hidden) return watchGuide();
    const was = JSON.stringify([guideJob(a), a.coach]), e = await loadGuides(), r = await db.from('profile_activities').select('*').eq('id', a.id).limit(1);
    if(!e && !r.error && r.data[0]) Object.assign(a, r.data[0]);
    if(view !== 'coach' || coachAt.id !== a.id) return;
    JSON.stringify([guideJob(a), a.coach]) === was ? watchGuide() : drawAct();
  }, guideBusy(a) ? 2000 : 6000);
}
async function reAct(error){ if(error) return toast(error.message, true); const id = coachAt.id; const e = await loadGuides(); if(e) toast(e.message, true); if(coachAt.id === id) drawAct(); }
async function askGuide(id){
  const a = pf.acts.find(x => x.id === id); if(guideBusy(a)) return; const old = guideJob(a);
  if(old) await db.from('coach_jobs').update({ status:'closed' }).eq('id', old.id);
  await reAct((await db.from('coach_jobs').insert({ kind:'research', input:{ activity:id } })).error);
}
async function stopGuide(job){ await reAct((await db.from('coach_jobs').update({ status:'closed' }).eq('id', job)).error); }
async function setGuide(id, guide, said){
  const { error } = await db.from('profile_activities').update({ guide_id:guide }).eq('id', id); if(error) return toast(error.message, true);
  pf.acts.find(x => x.id === id).guide_id = guide; toast(said); drawAct(); window.scrollTo(0, 0);
}
const useGuide = (id, guide) => setGuide(id, guide, 'The coach plans with this guide now');
const dropGuide = id => { if(confirm('Stop using this guide?\n\nThe coach will plan without it. You can use it again any time.')) setGuide(id, null, 'Guide no longer used'); };
async function setLevel(id, level){ const { error } = await db.from('profile_activities').update({ level }).eq('id', id); if(error) return toast(error.message, true); pf.acts.find(x => x.id === id).level = level; drawAct(); }
function applyTips(id){                                  // the coach checks them against my split and answers with the exact changes, for one tap
  chatSay = 'Apply these suggestions to my ongoing split'; openTopic('act:' + id);
}
