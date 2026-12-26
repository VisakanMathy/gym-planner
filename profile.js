// My profile: cards that edit in place (about me, activities, home equipment). Goals, injuries and improvements are in the Coach
// tab (coach-chat.js), with their forms and saving here. Inside an open
// card everything is on show; the pencil on a row turns that row into its form.
// About me and equipment live in the `profile` row; the rest are rows of profile_activities, profile_goals, profile_injuries.
// `coach` on a row is the coach's part: shown here, never written from here (the database refuses it).
/* global db, esc, toast, ask, view:writable, setTabs, showPicker, pickTo:writable, renderPicks, EXERCISES, lastSets, MY_ACTS:writable, activityKey, exKey, LOADS, PENCIL, ICON, slugify, todayISO, backIcon, coachAt:writable, coachBody, onChat, redrawTop, CI, showCoach, renderSetup */

const PF = {   // what's stored -> what I read
  exp: [['new','New to it'],['under_a_year','Under a year'],['1_to_3_years','1 to 3 years'],['over_3_years','Over 3 years']],
  conf: [['new','Just starting'],['basics','I know the basics'],['confident','Confident']],
  start: [['machines','Machines'],['dumbbells','Dumbbells'],['home','No equipment, just things at home'],['unsure','Not sure']],
  wUnit: [['kg','kg'],['lb','lb'],['stone','st, lb']], hUnit: [['ft_in','ft, in'],['cm','cm']],
  status: [['active','Actively in life'],['wanted','Want to add to life'],['inactive','Not actively in life']],
  often: [['most_days','Most days'],['few_a_week','2 to 3 a week'],['weekly','Weekly'],['monthly','About monthly'],['yearly','A trip a year'],['seasonal','Seasonal'],['','Not sure']],
  days: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d => [d,d]),
  months: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map(m => [m,m]),
  level: [['new','New to it'],['casual','Casual'],['regular','Regular'],['competitive','Competitive']],
  when: [['none','No date'],['3','3 months'],['6','6 months'],['date','Pick a date']],
  issue: [['injury','Injury'],['weaker_side','Weaker side'],['improvement','Improvement']],
  side: [['left','Left'],['right','Right'],['both','Both'],['middle','Middle']], weak: [['left','Left'],['right','Right']],
  severity: [['mild','Mild'],['moderate','Moderate'],['severe','Severe']],
  flares: [['most_days','Most days'],['weekly','Weekly'],['monthly','Monthly'],['rarely','Rarely'],['not_any_more','Not any more']],
  triggers: ['Running','Jumping','Squatting','Bending','Sitting','Pushing','Pulling','Overhead','Gripping'].map(t => [t.toLowerCase(),t]),
  gap: [['slight','Slight'],['clear','Clear'],['large','Large']],
  items: [['dumbbells','Dumbbells'],['kettlebells','Kettlebells'],['bands','Resistance bands'],['pull_up_bar','Pull-up bar'],['bench','Bench']],
};
const pfName = (list, v) => PF[list].find(x => x[0] === (v ?? ''))?.[1] || '';

// open: which cards are open; forms: what's being typed, per card. Forms are kept when I
// look at another screen and come back; only Save and Cancel end them.
let pf = { row:null, about:{}, kit:{}, acts:[], goals:[], issues:[], open:{ acts:true }, forms:{}, busy:false };

async function loadProfile(){
  const [p, a, g, i] = await Promise.all([
    db.from('profile').select('data,updated_at').limit(1),
    db.from('profile_activities').select('*').order('created_at').order('id'),
    db.from('profile_goals').select('*').order('position').order('id'),
    db.from('profile_injuries').select('*').order('created_at').order('id'),
  ]);
  const err = [p,a,g,i].find(x => x.error)?.error; if(err) return err;
  pf.row = p.data[0] || null; pf.about = pf.row?.data.about || {}; pf.kit = pf.row?.data.home_equipment || {};
  pf.acts = a.data; pf.goals = g.data; pf.issues = i.data;
  MY_ACTS = PF.status.flatMap(([s]) => withGoals(pf.acts, pf.goals).filter(x => x.status === s)); schedAt = 0;      // the days or goals may have changed, so Train reads the schedule again; what "Log an activity" offers
}
async function showProfile(){
  view = 'profile'; setTabs('profile');
  document.getElementById('root').innerHTML = '<div class="loading">Loading&hellip;</div>';
  const err = await loadProfile(); if(view !== 'profile') return;
  if(err){ document.getElementById('root').innerHTML = `<div class="empty">Couldn't load your profile.<br>${esc(err.message)}</div>`; return; }
  renderProfile(); pfWait();
}
// The coach fills in its part of an injury or improvement after it's added or changed (bot/issues.py): look for it now and then
// while I'm here, and never redraw under a form or a drag.
let pfWaitId = null;
function pfWait(n = 0){
  clearTimeout(pfWaitId);
  if(n < 60 && pf.issues.some(x => !Object.keys(x.coach||{}).length)) pfWaitId = setTimeout(() => pfLook(n+1), 5000);
}
async function pfLook(n){
  if(!pfOn() && !onChat()) return;                          // opening the profile again starts the wait again
  const { data } = await db.from('profile_injuries').select('id,updated_at,coach');
  const got = (data||[]).filter(r => Object.keys(r.coach||{}).length && pf.issues.some(x => x.id === r.id && !Object.keys(x.coach||{}).length));
  if(got.length && !pf.busy && !pfDrag && !Object.keys(pf.forms).length){
    for(const r of got) Object.assign(pf.issues.find(x => x.id === r.id), { coach:r.coach, updated_at:r.updated_at });
    onChat() ? redrawTop() : renderProfile();
  }
  pfWait(n);
}
// the screens these forms are on: the profile, and the Coach tab's own pages (not a conversation)
const pfOn = () => view === 'profile' || (view === 'coach' && coachAt.page !== 'chat');

// ---------------------------------------------------------------- pieces
const pfIcon = open => `<svg class="pf-turn${open ? ' on' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
const pfStar = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z"/></svg>';
const pfFacts = rows => { const r = rows.filter(x => x[1]); return r.length ? `<dl class="pf-facts">${r.map(([k,v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''; };
const pfHint = t => `<p class="pf-hint">${esc(t)}</p>`;
const pfBtn = (label, js, cls='') => `<button type="button" class="pf-btn ${cls}" onclick="${js}">${esc(label)}</button>`;
const pfPencil = (label, js) => `<button type="button" class="pf-pencil" aria-label="${esc(label)}" onclick="${js}">${PENCIL}</button>`;
// chips for one field of a card's form. Values are fixed words or row ids, so they're safe inside onclick.
function pfChips(card, field, options, title, { many=false, clear=false } = {}){
  const v = pf.forms[card][field], on = x => many ? v.includes(x) : v === x;
  return `<fieldset class="pf-field"><legend>${esc(title)}</legend><div class="pf-chips">${options.map(([k,l]) =>
    `<button type="button" id="pf-${card}-${field}-${k}" aria-pressed="${on(k)}" onclick="pfPick('${card}','${field}','${k}',${many},${clear})">${esc(l)}</button>`).join('')}</div></fieldset>`;
}
const pfInput = (card, field, label, attrs='') => `<label class="pf-label">${esc(label)}<input id="pf-${card}-${field}" value="${esc(pf.forms[card][field] ?? '')}" oninput="pfType('${card}','${field}',this.value)" autocomplete="off" ${attrs}></label>`;
const pfSelect = (card, field, label, options) => `<label class="pf-label">${esc(label)}<select id="pf-${card}-${field}" onchange="pfUnit('${card}','${field}',this.value)">${options.map(([k,l]) => `<option value="${k}"${pf.forms[card][field] === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
const pfSaveRow = (card, save) => `<div class="pf-row"><button type="button" class="pf-btn go" id="pf-save-${card}" aria-disabled="${!!pfMissing(card)}" onclick="pfTrySave('${card}',${save})">Save</button>${pfBtn('Cancel', `pfCancel('${card}')`)}</div>`;

function pfType(card, field, v){ pf.forms[card][field] = v; pfReady(card); }
function pfReady(card){ document.getElementById('pf-save-'+card)?.setAttribute('aria-disabled', !!pfMissing(card)); }
function pfPick(card, field, k, many, clear){
  const f = pf.forms[card];
  if(many) f[field] = f[field].includes(k) ? f[field].filter(x => x !== k) : PF[field].map(x => x[0]).filter(x => x === k || f[field].includes(x));
  else f[field] = clear && f[field] === k ? null : k;
  if(card === 'issues' && field === 'kind') f.side = null;
  renderProfile();
}
function pfCancel(card){ delete pf.forms[card]; if(pf.adding && card === 'acts') pf.adding = false; renderProfile(); }
function pfToggle(card){ pf.open[card] = !pf.open[card]; renderProfile(); }
// Save says what's missing rather than doing nothing; a second tap while saving is ignored.
async function pfTrySave(card, save){
  const m = pfMissing(card); if(m) return toast(m, true);
  if(pf.busy) return;
  if(card === 'issues' && pf.forms.issues.kind === 'injury' && !pfHealthOn()){
    if(!await pfAskHealth()) return;
    const err = await pfSetHealth(true); if(err) return toast('Not saved: ' + err.message, true);
  }
  pf.busy = true;
  try {
    const job = pf.forms[card].job, err = await save(pf.forms[card]);
    if(err) return toast('Not saved: ' + err.message, true);
    if(job) await db.from('coach_jobs').update({ status:'closed' }).eq('id', job);      // the coach filled this one in; it's answered now
    delete pf.forms[card]; pf.adding = false;
    const e2 = await loadProfile(); if(e2) toast(e2.message, true); else toast('Saved');
  } catch(e){ toast('Not saved: ' + e.message, true); }
  finally { pf.busy = false; if(pfOn()){ renderProfile(); pfWait(); } }
}
function pfMissing(card, step){                           // step: which setup screen (onboarding.js)
  const f = pf.forms[card]; if(!f) return '';
  const typed = (...boxes) => boxes.some(k => String(f[k] || '').trim());
  if(card === 'ob') return step === 'injury' && f.hurt === 'yes' ? (!f.hurtName.trim() ? 'Give it a name' : f.severity ? '' : 'Say how bad it is') : step === 'about' && f.health && typed('weight', 'st', 'lbs') && pfWeight(f) == null ? 'Check your weight' : '';
  if(card === 'about') return typed('weight', 'st', 'lbs') && pfWeight(f) == null ? `Check your weight, e.g. ${{ kg:'70', lb:'154', stone:'11 stone 2' }[f.wUnit]}` : typed('height', 'ft', 'inch') && pfHeight(f) == null ? `Check your height, e.g. ${f.hUnit === 'cm' ? '175' : '5 feet 9'}` : '';
  if(card === 'acts'){
    if(pf.adding){
      if(!f.name.trim()) return 'Say which activity it is';
      const k = activityKey(f.name), same = pf.acts.find(a => a.key === k);
      if(same) return `${same.name} is already in your list`;
      if(k === 'gym') return 'The gym is already covered. Add a gym goal instead';
    }
    return f.often === 'seasonal' && !f.months.length ? 'Pick the months' : '';
  }
  if(card === 'goals'){
    if(f.when === 'date' && !f.due) return 'Pick a date';
    if(f.who === 'gym' && f.lifts.some(l => String(l.target).trim() ? !(pfNum(l.target) > 0) : pfNow(l.exercise, l.unit))) return 'Give each exercise a target';
    return f.goal.trim() ? '' : 'Say what you want';
  }
  if(card === 'issues') return f.kind === 'injury' ? (!f.name.trim() ? 'Give it a name' : !f.severity ? 'Say how bad it is' : !f.flares ? 'Say how often it flares up' : f.otherTrigger != null && !f.otherTrigger.trim() ? 'Say what else sets it off' : '')
    : f.kind === 'improvement' ? (f.name.trim() ? '' : 'Give it a name') : !['left','right'].includes(f.side) ? 'Say which side is weaker' : !f.exercises.length ? 'Choose where you notice it' : '';
  return card === 'kit' && f.items.includes('bands') && f.bands.some(b => b.name.trim() && String(b.kg ?? '').trim() && !(pfNum(b.kg) > 0)) ? 'Check the band weights' : '';
}

// ---------------------------------------------------------------- the page
function renderProfile(){
  if(view === 'setup') return renderSetup();
  const at = document.activeElement?.id, y = window.scrollY, root = document.getElementById('root');
  if(view === 'coach') root.innerHTML = coachBody();
  else if(pf.adding){ root.innerHTML = pfAddActivity(); }
  else {
    root.innerHTML = `<div class="pf"><div class="pf-top"><div><h1 class="ex-name">My profile</h1><p>What the coach plans around.</p></div>${settingsCog()}</div>
      ${pfCard('about', 'About me', pfAboutSum() || 'The basics, so advice fits you.', pfAbout, !pfAboutSum() && 'Add')}
      ${pfCard('acts', 'Activities', pfActSum() || 'Any sport or exercise you do.', pfActs, !pf.acts.length && 'Add')}
      ${pfCard('kit', 'Home equipment', pfKitSum() || 'Optional. The coach assumes you have a gym.', pfKit, !pf.kit.items?.length && 'Add')}</div>`;
  }
  window.scrollTo(0, y);
  if(at) document.getElementById(at)?.focus({ preventScroll:true });
}
function pfCard(k, title, sum, body, tag){
  const open = !!pf.open[k];
  return `<section class="pf-card"><h2><button type="button" id="pf-card-${k}" aria-expanded="${open}" onclick="pfToggle('${k}')"><span><b>${title}</b>${open ? '' : `<small>${esc(sum)}</small>`}</span>${tag && !open ? `<em>${tag}</em>` : ''}${pfIcon(open)}</button></h2>
    ${open ? `<div class="pf-body">${body()}</div>` : ''}</section>`;
}

// ---------------------------------------------------------------- about me
const pfNum = t => { const s = String(t ?? '').trim().replace(',', '.'); return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN; };
const pfRound = (x, n=1) => String(Math.round(x * 10**n) / 10**n);
function pfShowWeight(kg, unit){
  if(!kg) return '';
  if(unit === 'stone'){ const lb = Math.round(kg * 2.20462); return `${Math.floor(lb/14)} st ${lb%14}`; }
  return pfRound(unit === 'lb' ? kg * 2.20462 : kg);
}
function pfShowHeight(cm, unit){ if(!cm) return ''; if(unit === 'cm') return pfRound(cm); const i = Math.round(cm / 2.54); return `${Math.floor(i/12)}'${i%12}"`; }
// What the boxes show for a stored weight or height: stone and pounds, or feet and inches, get a box each.
function pfWeightBoxes(kg, unit){ if(unit !== 'stone') return { weight:pfShowWeight(kg, unit), st:'', lbs:'' }; const lb = Math.round((kg||0) * 2.20462); return { weight:'', st:kg ? String(Math.floor(lb/14)) : '', lbs:kg ? String(lb%14) : '' }; }
function pfHeightBoxes(cm, unit){ if(unit !== 'ft_in') return { height:pfShowHeight(cm, unit), ft:'', inch:'' }; const i = Math.round((cm||0) / 2.54); return { height:'', ft:cm ? String(Math.floor(i/12)) : '', inch:cm ? String(i%12) : '' }; }
const pfSame = (f, boxes) => Object.entries(boxes).every(([k, v]) => f[k].trim() === v);
const pfPair = (big, small, per) => { const b = pfNum(big), s = String(small).trim() ? pfNum(small) : 0; return s < per ? b*per + s : NaN; };      // the second box can be left empty
// Boxes back to kg or cm, null when they can't be read. Untouched boxes keep the stored number, so units never drift it.
function pfWeight(f){
  if(f.kg && pfSame(f, pfWeightBoxes(f.kg, f.wUnit))) return f.kg;
  const kg = f.wUnit === 'stone' ? pfPair(f.st, f.lbs, 14) / 2.20462 : f.wUnit === 'lb' ? pfNum(f.weight) / 2.20462 : pfNum(f.weight);
  return kg >= 25 && kg <= 350 ? Math.round(kg*10)/10 : null;
}
function pfHeight(f){
  if(f.cm && pfSame(f, pfHeightBoxes(f.cm, f.hUnit))) return f.cm;
  const cm = f.hUnit === 'ft_in' ? pfPair(f.ft, f.inch, 12) * 2.54 : pfNum(f.height);
  return cm >= 90 && cm <= 250 ? Math.round(cm*10)/10 : null;
}
const pfUnits = () => ({ w: pf.about.weight_unit || 'kg', h: pf.about.height_unit || 'cm' });
const pfWeightText = () => { const u = pfUnits().w, t = pfShowWeight(pf.about.weight_kg, u); return t && (u === 'stone' ? t : t + ' ' + u); };
const pfHeightText = () => { const u = pfUnits().h, t = pfShowHeight(pf.about.height_cm, u); return t && (u === 'cm' ? t + ' cm' : t); };
const pfAboutSum = () => [pfWeightText(), pfHeightText(), pf.about.city].filter(Boolean).join(', ') || pf.about.name || pfName('conf', pf.about.gym_confidence);
function pfAbout(){
  if(!pf.forms.about) return pfFacts([['Name', pf.about.name], ['Weight', pfWeightText()], ['Height', pfHeightText()], ['City', pf.about.city], ['Confidence in the gym', pfName('conf', pf.about.gym_confidence)], ['Gym experience', pfName('exp', pf.about.gym_experience)], ['Health details', pfHealthOn() ? 'The coach can use them' : 'Not shared']])
    + pfBtn(pfAboutSum() ? 'Edit' : 'Add', 'pfEditAbout()') + `<button type="button" class="pf-remove" onclick="pfFlipHealth()">${pfHealthOn() ? 'Stop sharing health details' : 'Share health details'}</button>`;
  const c = 'about', stone = pf.forms.about.wUnit === 'stone', ft = pf.forms.about.hUnit === 'ft_in', num = 'inputmode="decimal"';
  return `${pfInput(c, 'name', 'Name', 'maxlength="60" placeholder="What should the coach call you?"')}
    ${!pfHealthOn() ? '' : `<div class="pf-row">${stone ? pfInput(c, 'st', 'Stone', num + ' placeholder="11"') + pfInput(c, 'lbs', 'Pounds', num + ' placeholder="2"') : pfInput(c, 'weight', 'Weight', num + ' placeholder="e.g. 70"')}${pfSelect(c, 'wUnit', 'Weight in', PF.wUnit)}</div>
    <div class="pf-row">${ft ? pfInput(c, 'ft', 'Feet', num + ' placeholder="5"') + pfInput(c, 'inch', 'Inches', num + ' placeholder="9"') : pfInput(c, 'height', 'Height', num + ' placeholder="e.g. 175"')}${pfSelect(c, 'hUnit', 'Height in', PF.hUnit)}</div>`}
    ${pfInput(c, 'city', 'City', 'maxlength="60" placeholder="Optional"')}${pfSelect(c, 'conf', 'Confidence in the gym', [['', 'Not said'], ...PF.conf])}${pfSelect(c, 'exp', 'Gym experience', [['', 'Not said'], ...PF.exp])}${pfSaveRow(c, 'pfSaveAbout')}`;
}
function pfEditAbout(){
  const a = pf.about, u = pfUnits();
  pf.forms.about = { name:a.name||'', kg:a.weight_kg, cm:a.height_cm, wUnit:u.w, hUnit:u.h, ...pfWeightBoxes(a.weight_kg, u.w), ...pfHeightBoxes(a.height_cm, u.h), city:a.city||'', conf:a.gym_confidence||'', exp:a.gym_experience||'' };
  renderProfile();
}
function pfUnit(card, field, v){                          // changing the unit converts what's typed
  const f = pf.forms[card], w = field === 'wUnit' && pfWeight(f), h = field === 'hUnit' && pfHeight(f);
  f[field] = v;
  if(field === 'wUnit') Object.assign(f, { kg:w || null }, pfWeightBoxes(w, v));
  if(field === 'hUnit') Object.assign(f, { cm:h || null }, pfHeightBoxes(h, v));
  renderProfile();
}
// The profile row also holds what the coach keeps, so one part is replaced in the newest copy. If it changed in between, once more.
const pfPutPart = (part, value) => pfPutParts({ [part]:value });
async function pfPutParts(parts){
  for(let n = 0; n < 2; n++){
    const { data:rows, error } = await db.from('profile').select('data,updated_at').limit(1); if(error) return error;
    if(!rows.length) return (await db.from('profile').insert({ data:parts })).error;
    const { data:done, error:e } = await db.from('profile').update({ data:{ ...rows[0].data, ...parts } }).eq('updated_at', rows[0].updated_at).select('updated_at');
    if(e) return e;
    if(done.length) return null;
  }
  return { message:'it changed somewhere else at the same time. Try again' };
}
const pfSaveAbout = f => pfPutPart('about', { ...pf.about, name:f.name.trim(), weight_kg:pfWeight(f), height_cm:pfHeight(f), city:f.city.trim(), gym_experience:f.exp || null, gym_confidence:f.conf || null, weight_unit:f.wUnit, height_unit:f.hUnit });

// Health details (body weight, height, injuries) are only kept while I say the coach can use them: stopping deletes them. Asked
// when someone sets up (onboarding.js); accounts from before that question count as yes.
const pfHealthOn = () => pf.row?.data.health?.ok !== false;
async function pfSetHealth(ok){
  if(!ok){ const { error } = await db.from('profile_injuries').delete().eq('kind', 'injury'); if(error) return error; }
  return pfPutParts({ health:{ ok, at:new Date().toISOString() }, ...(!ok && { about:{ ...pf.about, weight_kg:null, height_cm:null } }) });
}
const pfAskHealth = () => ask('Share health details?', '<p>That means injuries, height and body weight. The coach is an AI and uses them to plan your training. It isn\'t a doctor or a physio.</p>', [['', 'Not now'], ['go', 'Share them', 'go']]).then(x => x === 'go');
async function pfFlipHealth(){
  const on = pfHealthOn(), n = pf.issues.filter(x => x.kind === 'injury').length;
  if(!(on ? await ask('Stop sharing health details?', `<p>This deletes your body weight and height${n ? `, and your ${n === 1 ? 'injury' : n + ' injuries'}` : ''} from your profile. Conversations with the coach and past sessions stay.</p>`, [['', 'Keep sharing'], ['go', 'Delete them', 'go']]) === 'go' : await pfAskHealth())) return;
  const err = await pfSetHealth(!on) || await loadProfile();
  if(err) toast('Not saved: ' + err.message, true); else { delete pf.forms.about; toast(on ? 'Deleted' : 'Saved'); }
  if(pfOn()) renderProfile();
}

// ---------------------------------------------------------------- activities
// In my life now, wanted in it, or not; then how often: the often decides how much the coach plans around it. Done every
// week or more, it can have days, which put it in the schedule by themselves (schedule.js); less often, or seasonal, it has months instead. Older rows: 'occasional' was in my
// life, 'thinking' was wanting to add it.
const WEEKLY = ['most_days','few_a_week','weekly'], BY_MONTH = ['monthly','yearly','seasonal'];
const pfStatus = a => ({ occasional:'active', thinking:'wanted' })[a.status] || a.status;
function pfTreat(f){
  if(f.status === 'wanted') return 'The coach helps you build up to it and suggests an easy way to start. No sessions of it in your plan yet.';
  if(f.status !== 'active') return 'It has no effect on your plan.';
  if(WEEKLY.includes(f.often)) return 'The coach takes it into account when planning your week.';
  if(f.often === 'seasonal') return 'The coach gets you ready in the weeks before, and leaves it out of your plan the rest of the year.';
  return 'Your plan adjusts around it when it happens.';
}
const pfActSum = () => PF.status.map(([s,l]) => [pf.acts.filter(a => pfStatus(a) === s).length, l.toLowerCase()]).filter(x => x[0]).map(x => x.join(' ')).join(', ');
function pfSeason(ms){                                    // "Dec to Mar" when they run together, across New Year too
  const all = PF.months.map(m => m[0]), start = ms.find(m => !ms.includes(all[(all.indexOf(m)+11)%12])) || ms[0], run = [];
  for(let i = all.indexOf(start); run.length < ms.length && ms.includes(all[i%12]); i++) run.push(all[i%12]);
  return run.length === ms.length && run.length > 2 ? `${run[0]} to ${run.at(-1)}` : ms.length > 1 ? `${ms.slice(0,-1).join(', ')} and ${ms.at(-1)}` : ms[0];
}
function pfActLine(a){
  const week = a.days.length === 5 && !a.days.includes('Sat') && !a.days.includes('Sun');
  return [a.often && pfName('often', a.often), a.months.length && pfSeason(a.months), week ? 'Mon to Fri' : a.days.length === 7 ? 'every day' : a.days.join(', ')].filter(Boolean).join(', ') || 'Not sure how often';
}
function pfActs(){
  if(!pf.acts.length) return pfHint("Add what you do, or what you're thinking of trying. The coach plans your gym sessions around it.") + pfBtn('Add your first activity', 'pfNewAct()', 'go');
  return PF.status.map(([s, title]) => { const rows = pf.acts.filter(a => pfStatus(a) === s); return rows.length ? `<h3>${title}</h3><div class="pf-list">${rows.map(pfAct).join('')}</div>` : ''; }).join('')
    + pfBtn('Add an activity', 'pfNewAct()', 'go');
}
function pfAct(a){
  const use = a.coach?.use || [], risks = a.coach?.risks || [], cls = `pf-act${pfStatus(a) === 'active' ? ' on' : ''}`;
  if(pf.forms.acts?.id === a.id) return `<div class="${cls} pf-editing" id="pf-form-acts"><b>${esc(a.name)}</b>${pfActFields()}${pfSaveRow('acts', 'pfSaveAct')}<button type="button" class="pf-remove" onclick="pfRemoveAct('${a.id}')">Remove this activity</button></div>`;
  return `<div class="${cls} pf-item"><div><b>${esc(a.name)}</b><small>${esc([pfActLine(a), a.level && pfName('level', a.level).toLowerCase()].filter(Boolean).join(', '))}</small>
    ${Object.entries(a.details||{}).map(([k,v]) => `<small>${esc(k)}: ${esc(v)}</small>`).join('')}${use.length ? `<h4>How the coach uses it</h4><ul>${use.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${risks.length ? `<h4>Injuries to watch</h4>${pfFacts(risks)}` : ''}</div>${pfPencil('Edit ' + a.name, `pfEditAct('${a.id}')`)}</div>`;
}
const pfHasDays = f => f.status === 'active' && WEEKLY.includes(f.often);
const pfDaysHint = ({ id, days, often }) => days.length ? `It goes in your schedule every ${days.length === 7 ? 'day' : PF.days.map(d => d[0]).filter(d => days.includes(d)).join(', ')}. Untick a day to stop that.`
  : MY_ACTS.find(a => a.id === id)?.goal ? `You have a goal for this, so ${{ most_days:'about 4', few_a_week:'2', weekly:'1' }[often]} a week ${often === 'weekly' ? 'is' : 'are'} suggested on the days that fit best. Pick days only if you want to choose them yourself.`
  : 'Only pick days if you want it in your schedule every week. With none picked it stays out, unless you have a goal for it, and you can add it yourself any time in Plan.';
function pfActFields(){
  const f = pf.forms.acts;
  return `${pfChips('acts', 'status', PF.status, 'Is it part of your life now?')}${pfChips('acts', 'often', PF.often, f.status === 'wanted' ? 'How often would you like to?' : 'How often?')}${pfHint(pfTreat(f))}
    ${pfHasDays(f) ? pfChips('acts', 'days', PF.days, 'Add it to my schedule automatically?', { many:true }) + pfHint(pfDaysHint(f)) : ''}
    ${BY_MONTH.includes(f.often) ? pfChips('acts', 'months', PF.months, f.often === 'seasonal' ? 'Which months?' : 'Which months, if any?', { many:true }) : ''}
    ${pfChips('acts', 'level', PF.level, 'Your level', { clear:true })}${pfDetails(f)}`;
}
// Extra facts the coach reads, a label and its words each: "Each way: About 30 min, 9 km, relaxed commute"
function pfDetails(f){
  const row = ([k, v], i) => `<div><input id="pf-detail-${i}" aria-label="Detail ${i+1}, what it is" placeholder="e.g. Each way" maxlength="40" value="${esc(k)}" oninput="pf.forms.acts.details[${i}][0]=this.value">`
    + `<button type="button" aria-label="Remove detail ${i+1}" onclick="pf.forms.acts.details.splice(${i},1);renderProfile()">&times;</button>`
    + `<textarea rows="2" aria-label="Detail ${i+1}" placeholder="e.g. About 30 min, 9 km, relaxed commute" maxlength="200" oninput="pf.forms.acts.details[${i}][1]=this.value">${esc(v)}</textarea></div>`;
  return `<div class="pf-field"><h4>Details, if any</h4>${pfHint('Anything else the coach should know: distances, best times, sessions you do.')}
    ${f.details.length ? `<div class="pf-details">${f.details.map(row).join('')}</div>` : ''}<button type="button" class="pf-add" onclick="pfAddDetail()">+ Add a detail</button></div>`;
}
function pfAddDetail(){ pf.forms.acts.details.push(['', '']); renderProfile(); document.getElementById('pf-detail-' + (pf.forms.acts.details.length - 1))?.focus(); }
// rows with words in them; a detail with no label is a "Note"
const pfDetailsOut = d => Object.fromEntries(d.map(([k, v]) => [k.trim() || 'Note', v.trim()]).filter(([, v]) => v));
function pfEditAct(id){
  const a = pf.acts.find(x => x.id === id);
  pf.forms.acts = { id, status:pfStatus(a), often:a.often||'', days:[...a.days], months:[...a.months], level:a.level, details:Object.entries(a.details||{}).map(([k, v]) => [k, String(v)]) }; pf.adding = false; renderProfile(); pfShow('acts');
}
function pfNewAct(){ pf.forms.acts = { id:null, name:'', status:'active', often:'weekly', days:[], months:[], level:null, details:[] }; pf.adding = true; renderProfile(); window.scrollTo(0,0); document.getElementById('pf-acts-name').focus(); }
function pfAddActivity(){
  return `<div class="pf"><button type="button" class="backlink pf-back" onclick="pfCancel('acts')">${backIcon} My profile</button><section class="pf-card"><div class="pf-body pf-alone"><div><h1 class="ex-name">Add an activity</h1>${pfHint('A few questions, so the coach can plan around it.')}</div>
    ${pfInput('acts', 'name', 'Which activity?', 'maxlength="60" placeholder="e.g. Climbing"')}${pfActFields()}${pfSaveRow('acts', 'pfSaveAct')}</div></section></div>`;
}
async function pfSaveAct(f){
  const row = { status:f.status, often:f.often||null, days:pfHasDays(f) ? f.days : [], months:BY_MONTH.includes(f.often) ? f.months : [], level:f.level, details:pfDetailsOut(f.details||[]) };
  if(f.id) return (await db.from('profile_activities').update(row).eq('id', f.id)).error;
  const name = f.name.trim(), key = slugify(name) ? activityKey(name) : 'activity-' + Date.now().toString(36);      // a name with no a-z or 0-9 in it
  const { error } = await db.from('profile_activities').insert({ ...row, key, name, garmin_types:[] });
  if(!error) pf.open.acts = true;
  return error;
}
async function pfRemoveAct(id){
  const a = pf.acts.find(x => x.id === id), n = pf.goals.filter(g => g.activity_id === id).length;
  const what = `${n ? `Your ${n === 1 ? 'goal' : n + ' goals'} for it will go too. ` : ''}What you've already logged stays in your history.`;
  if(await pfRemove('profile_activities', id, `Remove ${a.name}?`, what)) delete pf.forms.acts;
}
async function pfRemove(table, id, title, text){
  if(await ask(title, `<p>${esc(text)}</p>`, [['', 'Keep it'], ['go', 'Remove', 'go']]) !== 'go') return false;
  const { error } = await db.from(table).delete().eq('id', id); if(error){ toast(error.message, true); return false; }
  for(const [k, f] of Object.entries(pf.forms)) if(f.id === id || (f.who && f.who === id)) delete pf.forms[k];
  const e = await loadProfile(); if(e) toast(e.message, true); else toast('Removed');
  if(pfOn()) renderProfile();
  return true;
}

// ---------------------------------------------------------------- goals
// A goal is what I want in my own words, for one activity or the gym, in priority order. A gym goal can also track exercises.
// What an exercise is measured in: kg when it's loaded (or I've ever logged a weight), otherwise reps or time.
function pfMeasure(id){
  const e = EXERCISES[id] || {}, weighed = lastSets[id]?.sets.some(s => s.weight_kg != null);
  return weighed || (e.load && e.load !== 'body' && e.load !== 'band') ? 'kg' : e.measure === 'sec' ? 'sec' : e.measure === 'min' ? 'min' : e.measure ? 'reps' : 'kg';
}
function pfNow(id, unit){                                 // the best set of the last session with it, 0 when never done
  const sets = lastSets[id]?.sets || [], v = sets.map(s => Number(unit === 'kg' ? s.weight_kg : unit === 'reps' ? s.reps : unit === 'min' ? (s.seconds||0)/60 : s.seconds) || 0);
  return v.length ? Math.max(...v) : 0;
}
const pfEx = id => EXERCISES[id]?.name || lastSets[id]?.name || id.replace(/-/g, ' ');
const pfDate = iso => new Date(iso + 'T12:00').toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
const pfGoalFor = g => pf.acts.find(a => a.id === g.activity_id)?.name || 'Gym';
function pfBar(l){
  const now = pfNow(l.exercise, l.unit), to = Number(l.target) || 0;
  const text = !to ? 'Target after your first sessions' : now >= to ? `Reached ${to} ${l.unit}` : `${pfRound(now)} of ${to} ${l.unit}`;
  return `<div class="pf-bar"><p><span>${esc(pfEx(l.exercise))}</span><span>${text}</span></p><div aria-hidden="true"><i style="width:${to ? Math.min(100, Math.round(100*now/to)) : 0}%"></i></div></div>`;
}
async function pfSaveOrder(ids){
  if(pf.busy) return; pf.busy = true;
  const move = ids.map((id, i) => [pf.goals.find(g => g.id === id), i+1]).filter(([g, n]) => g.position !== n);
  pf.goals = ids.map(id => pf.goals.find(g => g.id === id)); renderProfile();                  // shown straight away, saved behind it
  const err = (await Promise.all(move.map(([g, n]) => db.from('profile_goals').update({ position:n }).eq('id', g.id)))).find(r => r.error)?.error;
  if(err){ toast('Not saved: ' + err.message, true); await loadProfile(); } else for(const [g, n] of move) g.position = n;
  pf.busy = false; if(err && pfOn()) renderProfile();
}
function pfGoalKey(e, id){
  const by = { ArrowUp:-1, ArrowDown:1 }[e.key]; if(!by) return;
  e.preventDefault(); const ids = pf.goals.map(g => g.id), i = ids.indexOf(id), j = i + by; if(j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]]; pfSaveOrder(ids);
}
// Dragging works like the split editor's: the row stays where it is in the page until I let go, a gap shows where it will land.
let pfDrag = null;
function pfGrab(e){
  if(pfDrag || pf.busy || (e.pointerType === 'mouse' && e.button)) return;
  e.preventDefault();
  const row = e.target.closest('.pf-goal'), r = row.getBoundingClientRect(), gap = document.createElement('li');
  gap.className = 'pd-gap'; gap.style.height = r.height+'px'; row.after(gap); row.classList.add('dragging');
  Object.assign(row.style, { position:'fixed', left:r.left+'px', width:r.width+'px', top:r.top+'px' });
  pfDrag = { row, gap, id:e.pointerId, y:e.clientY, grab:e.clientY - r.top };
  window.addEventListener('pointermove', pfDragMove); window.addEventListener('pointerup', pfDrop); window.addEventListener('pointercancel', pfDrop);
  requestAnimationFrame(pfDragScroll);
}
function pfDragMove(e){ if(pfDrag && e.pointerId === pfDrag.id){ pfDrag.y = e.clientY; pfDragPlace(); } }
function pfDragPlace(){
  const { row, gap, y, grab } = pfDrag, ol = gap.parentNode; if(!ol) return;
  row.style.top = (y - grab)+'px';
  const mid = y - grab + row.offsetHeight/2;             // by the middle of the row, so tall and short ones swap where they should
  const next = [...ol.querySelectorAll('.pf-goal')].find(c => { if(c === row) return false; const r = c.getBoundingClientRect(); return mid < r.top + r.height/2; });
  if(next ? gap.nextElementSibling !== next : gap !== ol.lastElementChild) ol.insertBefore(gap, next || null);
}
function pfDragScroll(){
  if(!pfDrag) return;
  const y = pfDrag.y, edge = 90, by = y < edge ? y - edge : y > innerHeight - edge ? y - innerHeight + edge : 0;
  if(by){ window.scrollBy(0, by/6); pfDragPlace(); }
  requestAnimationFrame(pfDragScroll);
}
function pfDrop(e){
  if(!pfDrag || e.pointerId !== pfDrag.id) return;
  const { row, gap } = pfDrag; pfDrag = null;
  window.removeEventListener('pointermove', pfDragMove); window.removeEventListener('pointerup', pfDrop); window.removeEventListener('pointercancel', pfDrop);
  if(!pfOn()) return;
  if(e.type === 'pointercancel' || !gap.isConnected) return renderProfile();                    // interrupted: back where it was
  const ids = [...gap.parentNode.children].filter(c => c !== row).map(c => c === gap ? row.dataset.id : c.dataset.id);
  pfSaveOrder(ids);
}
function pfNewGoal(){ pf.forms.goals = { id:null, who:pf.acts[0]?.id || 'gym', goal:'', when:'none', due:'', lifts:[] }; renderProfile(); pfShow('goals'); }
function pfEditGoal(id){
  const g = pf.goals.find(x => x.id === id);
  pf.forms.goals = { id, who:g.activity_id || 'gym', goal:g.goal||'', when:g.due ? 'date' : 'none', due:g.due||'', lifts:g.lifts.map(l => ({ ...l, target:l.target ?? '' })) };
  renderProfile(); pfShow('goals');
}
const pfShow = card => document.getElementById('pf-form-'+card)?.scrollIntoView({ block:'nearest' });
function pfGoalForm(){
  const f = pf.forms.goals, c = 'goals', gym = f.who === 'gym', acts = PF.status.flatMap(([s]) => pf.acts.filter(a => a.status === s));
  return `<div class="pf-form" id="pf-form-goals"><h3>${f.id ? 'Edit goal' : 'Add a goal'}</h3>${pfChips(c, 'who', acts.map(a => [a.id, a.name]).concat([['gym','Gym']]), 'What is it for?')}
    <label class="pf-label">What do you want?<textarea id="pf-goals-goal" rows="3" maxlength="500" placeholder="${gym ? 'e.g. A stronger upper body' : 'e.g. Run 5k in under 25 minutes, or just have fun'}" oninput="pfType('goals','goal',this.value)">${esc(f.goal)}</textarea></label>${pfHint('In your own words. The coach reads it as you write it.')}
    ${gym ? pfLifts(f) : ''}${pfChips(c, 'when', PF.when, 'By when?')}${f.when === 'date' ? pfInput(c, 'due', 'Date', `type="date" min="${todayISO()}"`) : ''}${pfSaveRow(c, 'pfSaveGoal')}
    ${f.id ? `<button type="button" class="pf-remove" onclick="pfRemove('profile_goals','${f.id}','Remove this goal?','The coach will stop planning towards it.')">Remove this goal</button>` : ''}</div>`;
}
function pfLifts(f){
  const some = f.lifts.length > 0;
  return `<div class="pf-field"><h4>Exercises to track, if any</h4>${some ? `<div class="pf-lifts">${f.lifts.map((l, i) => { const now = pfNow(l.exercise, l.unit), name = esc(pfEx(l.exercise));
      return `<div><span><b>${name}</b><small>${now ? `Now ${pfRound(now)} ${l.unit}` : 'Not done yet'}</small></span><input id="pf-lift-${i}" inputmode="decimal" aria-label="${name} target in ${l.unit}" placeholder="Target" value="${esc(l.target)}" oninput="pf.forms.goals.lifts[${i}].target=this.value;pfReady('goals')"><em>${l.unit}</em><button type="button" aria-label="Remove ${name}" onclick="pf.forms.goals.lifts.splice(${i},1);renderProfile()">&times;</button></div>`; }).join('')}</div>
    <button type="button" class="pf-sug" onclick="pfSuggest()">Suggest targets for me</button>${pfHint('Suggestions are about a quarter more than your last session. For dumbbells, use the weight of one. New exercises get a target after your first sessions.')}` : ''}
    ${pfBtn(some ? 'Add or change exercises' : 'Choose exercises', "pfChoose('goals')")}</div>`;
}
function pfSuggest(){                                     // only the empty ones; a target I typed stays
  let n = 0;
  for(const l of pf.forms.goals.lifts){
    const now = pfNow(l.exercise, l.unit), step = l.unit === 'kg' ? LOADS[EXERCISES[l.exercise]?.load]?.step || 2.5 : l.unit === 'sec' ? 5 : 1;
    if(now && !String(l.target).trim()){ l.target = String(Math.max(Math.round(now*1.25/step)*step, now + step)); n++; }
  }
  renderProfile(); if(!n) toast('Every exercise you\'ve done already has a target');
}
function pfSaveGoal(f){
  const gym = f.who === 'gym', later = n => { const d = new Date(todayISO() + 'T12:00'), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth()+1, 0).getDate())); return d.toISOString().slice(0,10); };
  const row = { activity_id:gym ? null : f.who, goal:f.goal.trim(), due:f.when === 'none' ? null : f.when === 'date' ? f.due : later(Number(f.when)),
                lifts:gym ? f.lifts.map(l => ({ exercise:l.exercise, target:pfNum(l.target) || null, unit:l.unit })) : [] };
  const q = db.from('profile_goals');
  return (f.id ? q.update(row).eq('id', f.id) : q.insert({ ...row, position:Math.max(0, ...pf.goals.map(g => g.position)) + 1 })).then(r => r.error);
}
// The app's exercise picker, choosing several. Used for a gym goal's exercises and for where I notice a weaker side or an improvement.
function pfChoose(card){
  const goal = card === 'goals', ids = () => goal ? pf.forms.goals.lifts.map(l => l.exercise) : pf.forms.issues.exercises;
  showPicker({ tab:'coach', title:'Choose exercises', hint:"The ones you've done most recently come first.", back:`pfChosen('${card}')`, backLabel:goal ? 'Back to the goal' : pf.forms.issues.kind === 'improvement' ? 'Back to the improvement' : 'Back to the weaker side',
    has:id => ids().includes(id), count:() => ids().length,
    add:ex => {
      const id = exKey(ex), f = pf.forms[card], on = ids().includes(id);
      if(goal) f.lifts = on ? f.lifts.filter(l => l.exercise !== id) : [...f.lifts, { exercise:id, target:'', unit:pfMeasure(id) }];
      else f.exercises = on ? f.exercises.filter(x => x !== id) : [...f.exercises, id];
      renderPicks();
    } });
}
function pfChosen(card){ pickTo = null; view = 'coach'; coachAt = { page:card === 'goals' ? 'goals' : 'injuries', topic:null }; setTabs('coach'); renderProfile(); pfShow(card); }

// ---------------------------------------------------------------- injuries and improvements
// An injury hurts, or has done. An improvement doesn't: a weaker side, or something to build up ('improvement' in the database).
const pfIssueName = x => x.kind === 'weaker_side' ? `Weaker ${x.side} side` : x.name;
const pfHealed = x => x.flares === 'not_any_more';
function pfIssueLine(x){
  const at = x.exercises.length ? 'noticed on ' + x.exercises.map(pfEx).join(', ') : '';
  if(x.kind !== 'injury') return [x.kind === 'weaker_side' ? 'Imbalance' : 'Improvement', x.gap && pfName('gap', x.gap).toLowerCase() + ' gap', at].filter(Boolean).join(', ');
  const since = x.since && 'since ' + new Date(x.since + 'T12:00').toLocaleDateString('en-GB', { month:'short', year:'numeric' });
  return [pfHealed(x) ? 'Resolved' : pfName('severity', x.severity) || 'Injury', x.side && { left:'left side', right:'right side', both:'both sides', middle:'middle' }[x.side], since,
          !pfHealed(x) && x.flares && 'flares up ' + { most_days:'most days' , weekly:'weekly', monthly:'monthly', rarely:'rarely' }[x.flares], x.triggers.length && 'set off by ' + x.triggers.join(', ')].filter(Boolean).join(', ');
}
const pfRemoveIssue = id => { const x = pf.issues.find(y => y.id === id); return pfRemove('profile_injuries', id, `Remove ${pfIssueName(x)}?`, 'The coach will stop planning around it.' + (x.kind === 'injury' ? ' If it has settled, you can edit it to "Not any more" instead.' : '')); };
function pfNewIssue(){ pf.forms.issues = { id:null, kind:'injury', name:'', side:null, since:'', severity:null, flares:null, triggers:[], otherTrigger:null, exercises:[], gap:null }; renderProfile(); pfShow('issues'); }
function pfEditIssue(id){
  const x = pf.issues.find(y => y.id === id);
  pf.forms.issues = { id, kind:x.kind, name:x.name||'', side:x.side, since:(x.since||'').slice(0,7), severity:x.severity, flares:x.flares, triggers:x.triggers.filter(pfKnownTrigger), otherTrigger:pfOtherTrigger(x.triggers), exercises:[...x.exercises], gap:x.gap };
  renderProfile(); pfShow('issues');
}
// what sets it off: the usual ones as chips, and Other for my own words (kept in the same list). otherTrigger: null = not picked
const pfKnownTrigger = t => PF.triggers.some(x => x[0] === t);
const pfOtherTrigger = list => list.filter(t => !pfKnownTrigger(t)).join(', ') || null;
const pfTriggers = f => pfChips('issues', 'triggers', PF.triggers, 'What sets it off?', { many:true }).replace('</div></fieldset>', `<button type="button" id="pf-issues-other" aria-pressed="${f.otherTrigger != null}" onclick="pfToggleOther()">Other</button></div></fieldset>`)
  + (f.otherTrigger != null ? pfInput('issues', 'otherTrigger', 'What else sets it off?', 'maxlength="120" placeholder="e.g. running downhill, cold mornings"') : '');
function pfToggleOther(){ const f = pf.forms.issues; f.otherTrigger = f.otherTrigger == null ? '' : null; renderProfile(); if(f.otherTrigger != null) document.getElementById('pf-issues-otherTrigger')?.focus(); }
function pfIssueForm(){
  const f = pf.forms.issues, c = 'issues', inj = f.kind === 'injury', area = f.kind === 'improvement';
  return `<div class="pf-form" id="pf-form-issues"><h3>${f.id ? 'Edit' : 'Add an injury or improvement'}</h3>${pfChips(c, 'kind', PF.issue, 'Which is it?')}${pfHint(inj ? 'Something that hurts, or has done.' : area ? 'Nothing hurts, but it needs building up.' : 'Nothing hurts, but one side is behind the other.')}
    ${inj ? `${pfInput(c, 'name', 'What do you call it?', 'maxlength="60" placeholder="e.g. Sore elbow"')}${pfChips(c, 'side', PF.side, 'Which side?', { clear:true })}${pfInput(c, 'since', 'When did it happen? Roughly is fine', `type="month" max="${todayISO().slice(0,7)}"`)}
      ${pfChips(c, 'severity', PF.severity, 'How bad is it?')}${pfHint({ mild:'I can train as normal.', moderate:'I have to change some exercises.', severe:'It stops me training.' }[f.severity] || 'Mild: train as normal. Moderate: change some exercises. Severe: stops me training.')}
      ${pfChips(c, 'flares', PF.flares, 'How often does it flare up?')}${pfTriggers(f)}`
    : `${area ? pfInput(c, 'name', 'What do you want to improve?', 'maxlength="60" placeholder="e.g. Core stability"') : pfChips(c, 'side', PF.weak, 'Which side is weaker?')}<div class="pf-field"><h4>${area ? 'Where do you notice it? Optional' : 'Where do you notice it?'}</h4>${f.exercises.length ? `<p class="pf-note">${esc(f.exercises.map(pfEx).join(', '))}</p>` : ''}${pfBtn(f.exercises.length ? 'Change exercises' : 'Choose exercises', "pfChoose('issues')")}</div>${area ? '' : pfChips(c, 'gap', PF.gap, 'How big is the gap?', { clear:true })}`}
    ${pfHint("The coach works out the muscles and joints, and what changes in your plan. You can't edit those.")}${pfSaveRow(c, 'pfSaveIssue')}${f.id ? `<button type="button" class="pf-remove" onclick="pfRemoveIssue('${f.id}')">Remove</button>` : ''}</div>`;
}
async function pfSaveIssue(f){
  const inj = f.kind === 'injury', since = /^\d{4}-\d{2}$/.test(f.since) ? f.since + '-01' : null;
  const row = { kind:f.kind, name:f.kind === 'weaker_side' ? null : f.name.trim(), side:f.kind === 'improvement' ? null : f.side, since:inj ? since : null, severity:inj ? f.severity : null, flares:inj ? f.flares : null, triggers:inj ? [...new Set([...f.triggers, ...(f.otherTrigger || '').split(',').map(t => t.trim()).filter(Boolean)])] : [], exercises:inj ? [] : f.exercises, gap:f.kind === 'weaker_side' ? f.gap : null };
  const q = db.from('profile_injuries');
  return (await (f.id ? q.update(row).eq('id', f.id) : q.insert(row))).error;
}

// ---------------------------------------------------------------- home equipment
const pfKitSum = () => (pf.kit.items||[]).map(k => k === 'bands' && pf.kit.bands?.length ? `${pf.kit.bands.length} resistance band${pf.kit.bands.length === 1 ? '' : 's'}` : pfName('items', k)).join(', ');
function pfKit(){
  const k = pf.kit, f = pf.forms.kit, intro = pfHint('The coach assumes you have a gym. Add what you have at home, for home sessions.');
  if(!f) return intro + (k.items?.length ? pfFacts(k.items.flatMap(x => x === 'bands' && k.bands?.length ? k.bands.map(b => [`${b.name} band`, b.kg ? `${b.kg} kg` : 'Yes']) : [[pfName('items', x), ['dumbbells','kettlebells'].includes(x) ? k[x] || 'Weights not added' : 'Yes']]))
                                         : '<p class="pf-note">Nothing added.</p>') + pfBtn(k.items?.length ? 'Edit' : 'Add equipment', 'pfEditKit()');
  return intro + pfChips('kit', 'items', PF.items, 'What do you have at home?', { many:true }) + (f.items.includes('dumbbells') ? pfInput('kit', 'dumbbells', 'Dumbbell weights', 'maxlength="80" placeholder="e.g. 5, 10 and 15 kg"') : '')
    + (f.items.includes('kettlebells') ? pfInput('kit', 'kettlebells', 'Kettlebell weights', 'maxlength="80" placeholder="e.g. 12 and 16 kg"') : '')
    + (f.items.includes('bands') ? `<div class="pf-field"><h4>Which bands?</h4>${f.bands.map((b, i) => `<div class="pf-band"><input id="pf-band-${i}" aria-label="Band colour" placeholder="Colour" maxlength="30" value="${esc(b.name)}" oninput="pf.forms.kit.bands[${i}].name=this.value"><input id="pf-bandkg-${i}" inputmode="decimal" aria-label="Band resistance in kg" placeholder="0" value="${esc(b.kg ?? '')}" oninput="pf.forms.kit.bands[${i}].kg=this.value;pfReady('kit')"><em>kg</em><button type="button" aria-label="Remove ${esc(b.name || 'band')}" onclick="pf.forms.kit.bands.splice(${i},1);renderProfile()">&times;</button></div>`).join('')}
        <button type="button" class="pf-sug plain" onclick="pf.forms.kit.bands.push({name:'',kg:''});renderProfile();document.getElementById('pf-band-'+(pf.forms.kit.bands.length-1)).focus()">Add a band</button></div>` : '') + pfSaveRow('kit', 'pfSaveKit');
}
function pfEditKit(){ const k = pf.kit; pf.forms.kit = { items:[...(k.items||[])], dumbbells:k.dumbbells||'', kettlebells:k.kettlebells||'', bands:(k.bands||[]).map(b => ({ ...b })) }; renderProfile(); }
function pfSaveKit(f){
  const has = k => f.items.includes(k);
  return pfPutPart('home_equipment', { items:f.items, ...(has('dumbbells') && { dumbbells:f.dumbbells.trim() }), ...(has('kettlebells') && { kettlebells:f.kettlebells.trim() }),
                                       ...(has('bands') && { bands:f.bands.filter(b => b.name.trim()).map(b => ({ name:b.name.trim(), kg:pfNum(b.kg) || null })) }) });
}
