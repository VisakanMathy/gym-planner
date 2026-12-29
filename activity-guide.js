// Activities in the Coach tab. Each has a page: the coach's suggestions for me (from my goals and everything I do), then the guide: research on
// the activity, the same for everyone, and only about exercises, exercise types and muscle groups. Guides are part of the app: the owner has them
// written (tools/guides.py), and everyone who does an activity gets its newest one, here and in the coach (bot/research.py, pick).
/* global db, esc, toast, ask, view, coachAt:writable, coachPage, coachHead, coachLast, ccRow, CI, CC_WRAP, askBar, talk, openTopic, chatSay:writable, isNew, seenBy, SEEN_BY, drawDot, renderProfile, showProfile, pf, PF, pfName, pfActLine, pfStatus, pfEditAct, EXERCISES, showHow, fmtDay */
let GUIDES = [], guidePoll = null, guideTag = null;            // my own first, then the shared ones, newest version first; guideTag: the muscle or type I tapped
const STEP = { search:'Searched', open:'Opened', check:'Checking', fix:'To fix', done:'Done' };
async function loadGuides(){
  const { data, error } = await db.from('guides').select('id,user_id,activity,level,version,guide,sources,checked_on').order('version', { ascending:false });
  if(error) return error;
  GUIDES = data;
}
// my own if I have one, then the app's, then an older one for my level: the same order as the coach
const guideOf = a => { const g = GUIDES.filter(g => g.activity === a.key); return g.find(x => x.user_id) || g.find(x => x.level === 'all') || g.find(x => x.level === a.level); };
const actHot = a => isNew('act:' + a.id);
const actSub = a => guideOf(a) ? (a.coach?.suggestions?.items?.length ? 'Guide and suggestions for you' : 'Guide') : 'No guide yet';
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
// my level first and open; the others are one tap away
function gLevels(rows, level){
  const one = x => `<div class="g-point"><b>${esc(pfName('level', x.level))}</b><p>${esc(x.text)}</p>${gTag(x)}</div>`, mine = rows.filter(x => x.level === level), rest = rows.filter(x => x.level !== level);
  return !rows.length ? '' : (mine.length ? gCard('For your level', mine.map(one).join('')) : '') + gFold('levels', mine.length ? 'Other levels' : 'By level', rest.map(one).join(''));
}
function guideHtml(row, level){
  const g = row.guide, S = row.sources || [];
  return (g.enough_research === false ? '<p class="g-state">There isn\'t much research on this, so this is only a careful way to start.</p>' : '')
    + gCard('What changes in the gym', (g.changes || []).map((c, i) => `<div class="g-point"><b>${esc(c.title)}</b><p>${esc(c.text)}</p>${c.studies ? `<p class="g-note"><b>What studies say:</b> ${esc(c.studies)}</p>` : ''}${gTag(c)}${gLinks(c.links, 'c' + i)}</div>`).join(''))
    + gLevels(g.levels || [], level)
    + gFold('points', `What matters (${(g.points || []).length})`, (g.points || []).map(p => `<div class="g-point"><b>${esc(p.do)}</b><p>${esc(p.use)}</p>${gTag(p)}</div>`).join(''), esc(g.summary || ''))
    + (g.injuries?.length ? gFold('injuries', `Injuries to watch (${g.injuries.length})`, g.injuries.map(x => `<div class="g-point"><b>${esc(x.name)}</b><small>${esc(x.risk)} risk</small><p>${esc(x.action)}</p></div>`).join('')) : '')
    + (g.gaps?.length ? gFold('gaps', "What studies can't say yet", `<ul>${g.gaps.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`) : '')
    + gFold('sources', `Sources (${S.length})`, `<ol>${S.map(s => `<li value="${Number(s.n) || 1}">${gLink(s.url, s.title)}<small>${esc([s.year, s.type].filter(Boolean).join(', '))}. ${esc(s.who || '')}</small></li>`).join('')}</ol>`)
    + (g.steps?.length ? gFold('steps', 'How it was built', gSteps(g.steps)) : '');
}
function actPage(id){
  const a = pf.acts.find(x => x.id === id), back = "coachPage('acts')"; if(!a) return coachHead('An activity you removed', '', back);
  const guide = guideOf(a), tips = a.coach?.suggestions?.items || [], low = esc(a.name), chat = coachLast['act:' + id];
  let h = coachHead(a.name, [a.level && pfName('level', a.level), pfActLine(a)].filter(Boolean).join(', '), back, `<button class="cc-edit" aria-label="Edit ${low}" onclick="editAct('${id}')">Edit</button>`);
  if(tips.length) h += `<section class="g-card forme"><h2>Suggestions for you</h2><p class="g-note">From your goals and everything you do</p>${tips.map(t => `<div class="g-point"><b>${esc(t.title)}</b><p>${esc(t.text)}</p><p>${esc(t.why)}</p></div>`).join('')}<div class="g-two"><button onclick="applyTips('${id}')">Apply suggestions to ongoing split</button></div></section>`;
  else if(guideWaits(a)) h += '<p class="g-note">The coach is writing your suggestions. They\'ll show here.</p>';
  if(!a.level) h += gCard("What's your level?", `<p>So the coach knows what fits you.</p><div class="g-links">${PF.level.map(([v, l]) => `<button class="g-link" onclick="setLevel('${id}','${v}')">${l}</button>`).join('')}</div>`);
  h += guide ? '<h2>The guide</h2>' + guideHtml(guide, a.level) + `<p class="g-note">${guide.user_id ? 'Only you can see this guide.' : 'The same for everyone.'} Built from published studies and checked against them on ${esc(fmtDay(guide.checked_on))}.</p>`
    : gCard('No guide yet', `<p>There's no research guide to ${low.toLowerCase()} in the app yet. The coach still plans around it, and you can ask about it.</p>`);
  return h + (chat ? `<button class="extra-link" onclick="${talk('act:' + id)}">See what you've asked about this</button>` : '');
}
const guideWaits = a => guideOf(a) && pfStatus(a) !== 'inactive' && !a.coach?.suggestions;
function drawAct(){                                      // the folded parts I've opened stay open
  if(view !== 'coach' || coachAt.page !== 'act') return;
  const open = [...document.querySelectorAll('details[data-k][open]')].map(d => d.dataset.k), typing = document.getElementById('cc-in'), text = typing?.value, focus = document.activeElement === typing;
  renderProfile(); for(const k of open) document.querySelector(`details[data-k="${k}"]`)?.setAttribute('open', '');
  const t = document.getElementById('cc-in'); if(t && text){ t.value = text; } if(t && focus) t.focus();
  watchGuide();
}
function watchGuide(){                                   // until the coach's suggestions are in
  clearTimeout(guidePoll); const a = pf.acts.find(x => x.id === coachAt.id); if(!a || !guideWaits(a)) return;
  guidePoll = setTimeout(async () => {
    if(view !== 'coach' || coachAt.page !== 'act' || coachAt.id !== a.id) return;
    if(document.hidden) return watchGuide();
    const was = JSON.stringify(a.coach), r = await db.from('profile_activities').select('*').eq('id', a.id).limit(1);
    if(!r.error && r.data[0]) Object.assign(a, r.data[0]);
    if(view !== 'coach' || coachAt.id !== a.id) return;
    JSON.stringify(a.coach) === was ? watchGuide() : drawAct();
  }, 6000);
}
async function setLevel(id, level){ const { error } = await db.from('profile_activities').update({ level }).eq('id', id); if(error) return toast(error.message, true); pf.acts.find(x => x.id === id).level = level; drawAct(); }
function applyTips(id){                                  // the coach checks them against my split and answers with the exact changes, for one tap
  chatSay = 'Apply these suggestions to my ongoing split'; openTopic('act:' + id);
}
