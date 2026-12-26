// Setting up: the questions someone new answers before the app opens, one screen at a time. Each Continue saves that screen, so closing
// the app picks up where they left off. The answers go where Profile and Coach keep them (profile.js has the fields and the saving);
// the profile row's own parts are `setup` ({ step } until it's done, then { done }), `health` (may the coach use health details)
// and `split` (what the split will be built from).
/* global db, esc, toast, view:writable, setTabs, goHome, SPLIT, OB_BUILD, showBuild, backIcon, activityKey, slugify, PF, WEEKLY, pf, loadProfile, renderProfile, pfChips, pfInput, pfSelect, pfHint,
   pfBtn, pfMissing, pfWeight, pfWeightBoxes, pfPutParts, pfSaveGoal, pfSaveIssue, pfSetHealth, pfStatus, pfUnits */
const OB_ACTS = ['Running', 'Football', 'Cycling', 'Climbing', 'Swimming', 'Tennis', 'Yoga'];
// Goals are mostly about getting better at what I do outside the gym, and staying uninjured: the gym is how. Its own goals come last.
const OB_GOALS = { run:['Run further', 'Run faster', 'Run without getting injured'], football:['Be quicker and sharper', 'Last the whole match', 'Play without getting injured'], cycle:['Ride further', 'Be stronger on hills', 'Ride without aches'],
  climb:['Climb harder grades', 'Build grip and pulling strength', 'Climb without getting injured'], swim:['Swim further', 'Swim faster', 'Swim without sore shoulders'], tennis:['Hit harder', 'Move better on court', 'Play without getting injured'],
  mobility:['Be more flexible', 'Hold poses for longer', 'Practise without aches'], gym:['Get stronger', 'Feel fitter', 'Build muscle', 'Feel confident in the gym'], other:['Get better at it', 'Have more energy for it', 'Do it without getting injured'] };
const OB_CONF = { new:"We'll keep it simple and show you each exercise.", basics:"We'll build on the exercises you know.", confident:'You can say what to keep in your split.' };
const obSteps = () => ['consent', 'about', 'acts', 'goal', ...(pf.forms.ob.health ? ['injury'] : [])];
let ob = { step:'consent', busy:false };

// The page and the form, filled from the profile. False: it couldn't be loaded. Building a split uses it too (build-split.js)
async function openSetup(){
  view = 'setup'; setTabs('setup'); document.body.classList.add('setting-up');
  const err = await loadProfile();
  if(err){ document.getElementById('root').innerHTML = `<div class="empty">Couldn't load your answers.<br>${esc(err.message)}</div>`; return false; }
  const a = pf.about, x = pf.issues.find(i => i.kind === 'injury'), d = pf.row?.data || {}, u = pfUnits().w;
  pf.forms = { ob:{ health:!!d.health?.ok, name:a.name || '', conf:a.gym_confidence || null, start:d.split?.start_on || null, keep:d.split?.keep || '', days_a_week:String(d.split?.days || SPLIT?.days.length || 3), mins:String(d.split?.mins || 60), kg:a.weight_kg, wUnit:u, ...pfWeightBoxes(a.weight_kg, u),
    acts:Object.fromEntries(pf.acts.filter(y => pfStatus(y) === 'active').map(y => [y.key, { name:y.name, often:y.often }])), other:'',
    who:'gym', goal:'', when:'none', due:'', goals:Object.fromEntries([...pf.goals].reverse().map(g => [g.activity_id || 'gym', { goal:g.goal, when:g.due ? 'date' : 'none', due:g.due || '' }])),
    hurt:x ? 'yes' : null, hurtName:x?.name || '', severity:x?.severity || null, triggers:(x?.triggers || []).slice() } };
  obShowGoal(pf.goals[0]?.activity_id || (pf.goals.length ? 'gym' : obMine()[0]?.id) || 'gym');
  return true;
}
async function showSetup(step){
  if(!await openSetup()) return;
  ob = { step:obSteps().includes(step) ? step : 'consent', busy:false };
  renderSetup(true);
}
function obLeave(to){ delete pf.forms.ob; document.body.classList.remove('setting-up'); to(); }

// ---------------------------------------------------------------- the screens
const obHead = (title, sub) => `<div class="ob-top"><h1 tabindex="-1">${esc(title)}</h1><p>${esc(sub)}</p></div>`;
const obFact = (t, s) => `<div><b>${t}</b><p>${s}</p></div>`;
const OB = {
  consent:f => obHead('Before you start', 'What happens to the things you tell the coach.')
    + `<div class="ob-card">${obFact('The coach is an AI', "It reads your profile, plan and logged sets to suggest training. It isn't a doctor or a physio.")}
      ${obFact('Your data stays private', "No adverts or tracking, it's never sold, and other people using the app can't see it. The developer runs the coach, so they could. The AI isn't given your name or email.")}
      ${obFact('You can change your mind', 'Edit or remove your answers in Profile and Coach.')}<a href="privacy.html" target="_blank" rel="noopener">Read the privacy page</a></div>
    <label class="ob-check"><input type="checkbox" id="ob-health"${f.health ? ' checked' : ''} onchange="pf.forms.ob.health=this.checked;obLabel()"><span><b>The coach can use my health details</b>Injuries, body weight and height. Leave this off and we won't ask for them.</span></label>`,
  about:f => obHead('About you', 'So the first exercises and weights suit you.') + pfInput('ob', 'name', 'What should we call you?', 'maxlength="60" placeholder="First name or nickname"')
    + pfChips('ob', 'conf', PF.conf, 'How confident are you in the gym?') + pfHint(OB_CONF[f.conf] || 'This changes what we ask you next.')
    + (f.conf === 'new' ? pfChips('ob', 'start', PF.start, 'What would you rather start on?') : '')
    + (f.health ? `<div class="pf-row">${f.wUnit === 'stone' ? pfInput('ob', 'st', 'Stone', 'inputmode="decimal" placeholder="11"') + pfInput('ob', 'lbs', 'Pounds', 'inputmode="decimal" placeholder="2"') : pfInput('ob', 'weight', 'Body weight', 'inputmode="decimal" placeholder="Optional"')}${pfSelect('ob', 'wUnit', 'Weight in', PF.wUnit)}</div>` : ''),
  acts:f => {
    const known = OB_ACTS.map(n => [activityKey(n), n]), mine = Object.entries(f.acts), all = [...known, ...mine.filter(([k]) => !known.some(x => x[0] === k)).map(([k, a]) => [k, a.name])];
    return obHead('Your activities', 'Your gym sessions are there to help you do these better and avoid injuries.')
      + `<fieldset class="pf-field"><legend>What do you do outside the gym?</legend><div class="pf-chips">${all.map(([k, n]) => `<button type="button" id="ob-act-${k}" aria-pressed="${!!f.acts[k]}" onclick="obAct('${k}',this.textContent)">${esc(n)}</button>`).join('')}</div></fieldset>
      <form class="pf-row ob-other" onsubmit="event.preventDefault();obOther()">${pfInput('ob', 'other', 'Something else', 'maxlength="60" placeholder="e.g. Padel"')}<button class="pf-btn">Add</button></form>`
      + mine.map(([k, a]) => `<div class="ob-card" role="group" aria-label="How often, ${esc(a.name)}"><b>${esc(a.name)}</b><div class="pf-chips">${PF.often.slice(0, 4).map(([o, l]) => `<button type="button" id="ob-often-${k}-${o}" aria-pressed="${a.often === o}" onclick="obOften('${k}','${o}')">${l}</button>`).join('')}</div></div>`).join('');
  },
  goal:f => {
    const mine = obMine(), who = mine.find(a => a.id === f.who), said = obParts(f.goal), key = who ? who.key : 'gym', at = w => (w === f.who ? f.goal : f.goals[w]?.goal || '').trim();
    return obHead('Your main goals', mine.length ? 'What do you want from the things you do? The gym is there to help you get it.' : 'The gym works best when it helps with something you enjoy.')
      + (mine.length ? `<fieldset class="pf-field"><legend>What is it for?</legend><div class="pf-chips">${[...mine.map(a => [a.id, a.name]), ['gym', 'The gym itself']].map(([k, n]) => `<button type="button" id="ob-who-${k}" aria-pressed="${f.who === k}" onclick="obWho('${k}')">${esc(n)}${at(k) ? ' <span aria-label="has a goal">✓</span>' : ''}</button>`).join('')}</div></fieldset>`
        : `<button type="button" class="pf-btn" onclick="obBack()">Add an activity</button>`)
      + `<fieldset class="pf-field"><legend>${who ? `What do you want from ${esc(who.name.toLowerCase())}?` : 'What do you want from the gym?'}</legend><div class="pf-chips">${(OB_GOALS[key] || OB_GOALS.other).map((t, i) => `<button type="button" id="ob-goal-${i}" aria-pressed="${said.includes(t)}" onclick="obSuggest(this.textContent)">${t}</button>`).join('')}</div></fieldset>`
      + obWords('goal', 'In your own words', who ? 'Pick from above, or write your own' : 'e.g. A stronger upper body', 2) + `<div id="ob-by">${pfChips('ob', 'when', PF.when.slice(0, 3), 'By when?')}</div>`
      + (mine.length > 1 ? pfHint('One is enough. Tap another activity to add a goal for it too.') : '')
      + (f.conf === 'confident' ? obWords('keep', 'Anything you want to keep in your split?', 'Optional, e.g. Barbell squats on their own day', 2) : '');
  },
  injury:f => obHead('Injuries', 'The coach picks exercises that work around them.') + pfChips('ob', 'hurt', [['no', 'No'], ['yes', 'Yes']], 'Anything that hurts, or has done?')
    + (f.hurt !== 'yes' ? '' : pfInput('ob', 'hurtName', 'What do you call it?', 'maxlength="60" placeholder="e.g. Sore elbow"') + pfChips('ob', 'severity', PF.severity, 'How bad is it?')
      + pfHint({ mild:'I can train as normal.', moderate:'I have to change some exercises.', severe:'It stops me training. See a doctor or physio before you train it.' }[f.severity] || 'Mild means you can train as normal.')
      + pfChips('ob', 'triggers', PF.triggers, 'What sets it off?', { many:true })),
};
const obWords = (field, label, hint, rows) => `<label class="pf-label">${label}<textarea id="ob-${field}" rows="${rows}" maxlength="500" placeholder="${hint}" oninput="pf.forms.ob.${field}=this.value">${esc(pf.forms.ob[field])}</textarea></label>`;

function renderSetup(fresh){
  const at = document.activeElement?.id, y = window.scrollY, root = document.getElementById('root'), steps = obSteps(), n = steps.indexOf(ob.step);
  if(OB_BUILD[ob.step]){
    const { body, foot, bar } = OB_BUILD[ob.step](pf.forms.ob);
    root.innerHTML = `${bar ? `<div class="ob-bar"><button type="button" aria-label="Back" onclick="obLeave(goHome)">${backIcon}</button></div>` : ''}<div class="pf ob">${body}</div><div class="ob-foot"><div>${foot}</div></div>`;
  }
  else if(ob.step === 'ready') root.innerHTML = `<div class="pf ob ob-ready"><i aria-hidden="true">✓</i>${obHead(pf.about.name ? `You're set up, ${pf.about.name}` : "You're set up", 'The coach knows enough to help you now.')}
      <div class="ob-card"><b>Next: build your split</b><p>The sessions you repeat each week. Make it now, or come back to it any time from Train.</p></div></div>
    <div class="ob-foot"><div><button type="button" class="pf-btn go" onclick="showBuild()">Build my split</button><button type="button" class="login-alt" onclick="obLeave(goHome)">Do this later</button></div></div>`;
  else root.innerHTML = `<div class="ob-bar">${n ? `<button type="button" aria-label="Back" onclick="obBack()">${backIcon}</button>` : ''}<div aria-hidden="true"><i style="width:${Math.round((n + 1) / steps.length * 100)}%"></i></div><span>${n + 1} of ${steps.length}</span></div>
    <div class="pf ob" oninput="obLabel()">${OB[ob.step](pf.forms.ob)}</div><div class="ob-foot"><div><button type="button" class="pf-btn go" id="ob-next" onclick="obNext()"></button></div></div>`;
  obLabel(); window.scrollTo(0, fresh ? 0 : y);
  (fresh ? root.querySelector('h1') : at ? document.getElementById(at) : null)?.focus({ preventScroll:true });
}
function obLabel(){
  const f = pf.forms.ob, b = document.getElementById('ob-next'); if(!b) return;
  const by = document.getElementById('ob-by'); if(by) by.hidden = !f.goal.trim();       // asked once there's a goal
  const some = { about:f.name.trim() || f.conf || [f.weight, f.st, f.lbs].some(t => String(t || '').trim()), acts:Object.keys(f.acts).length || f.other.trim(), goal:f.goal.trim() || f.keep.trim() || Object.entries(f.goals).some(([k, g]) => k !== f.who && g.goal.trim()), injury:f.hurt }[ob.step];
  b.textContent = ob.step === 'consent' ? (f.health ? 'Continue' : 'Continue without them') : some ? 'Continue' : 'Skip for now';
}
function obAct(k, name){ const a = pf.forms.ob.acts; if(a[k]) delete a[k]; else a[k] = { name, often:'weekly' }; renderSetup(); }
function obOften(k, often){ pf.forms.ob.acts[k].often = often; renderSetup(); }
function obOther(){
  const f = pf.forms.ob, name = f.other.trim(); if(!name) return true;
  const k = slugify(name) ? activityKey(name) : 'activity-' + Date.now().toString(36);
  if(k === 'gym'){ toast('The gym is already covered', true); return false; }
  f.acts[k] ||= { name:OB_ACTS.find(n => activityKey(n) === k) || name, often:'weekly' }; f.other = ''; renderSetup(); return true;
}
const obMine = () => pf.acts.filter(a => pfStatus(a) === 'active');
const obParts = t => t.split(',').map(x => x.trim()).filter(Boolean);
// the goal on screen is f.goal, f.when and f.due; the others wait in f.goals, by activity id or 'gym'
function obStash(){ const f = pf.forms.ob; f.goals[f.who] = { goal:f.goal, when:f.when, due:f.due }; }
function obShowGoal(who){ const f = pf.forms.ob; f.who = who; Object.assign(f, f.goals[who] || { goal:'', when:'none', due:'' }); }
function obWho(who){ obStash(); obShowGoal(who); renderSetup(); }
function obSuggest(t){ const f = pf.forms.ob, p = obParts(f.goal); f.goal = (p.includes(t) ? p.filter(x => x !== t) : [...p, t]).join(', '); renderSetup(); }
function obBack(){ if(ob.busy) return; const s = obSteps(); ob.step = s[Math.max(0, s.indexOf(ob.step) - 1)]; renderSetup(true); }

// ---------------------------------------------------------------- saving, one screen at a time
// Each gives back an error, or nothing. What's saved is compared with the profile, so going back and changing an answer never adds it twice.
const OB_SAVE = {
  consent:f => pfSetHealth(f.health),
  about:f => pfPutParts({ about:{ ...pf.about, name:f.name.trim(), gym_confidence:f.conf, weight_unit:f.wUnit, ...(f.health && { weight_kg:pfWeight(f) }) },
                          split:{ ...pf.row?.data.split, start_on:f.conf === 'new' ? f.start : null } }),
  acts:async f => {
    const q = () => db.from('profile_activities'), jobs = pf.acts.filter(a => pfStatus(a) === 'active' && !f.acts[a.key]).map(a => q().delete().eq('id', a.id));
    for(const [key, { name, often }] of Object.entries(f.acts)){
      const was = pf.acts.find(a => a.key === key);
      if(!was){ const { error } = await q().insert({ key, name, status:'active', often, days:[], months:[], level:null, details:{}, garmin_types:[] }); if(error) return error; }      // in the order they were picked, which is the order their goals start in
      else if(was.often !== often || pfStatus(was) !== 'active') jobs.push(q().update({ status:'active', often, days:WEEKLY.includes(often) ? was.days : [] }).eq('id', was.id));
    }
    return (await Promise.all(jobs)).find(r => r.error)?.error;
  },
  goal:async f => {
    obStash();
    const order = [...obMine().map(a => a.id), 'gym'], of = who => pf.goals.find(g => (g.activity_id || 'gym') === who);
    for(const who of order){                                           // one after another: each new goal goes below the last
      const now = f.goals[who], was = of(who); if(!now) continue;
      const err = now.goal.trim() ? await pfSaveGoal({ ...now, id:was?.id, who, lifts:was?.lifts || [] }) : was ? (await db.from('profile_goals').delete().eq('id', was.id)).error : null;
      const e2 = err || await loadProfile(); if(e2) return e2;
    }
    const sorted = [...pf.goals].sort((a, b) => order.indexOf(a.activity_id || 'gym') - order.indexOf(b.activity_id || 'gym'));      // activities above the gym, which is what the coach goes by
    for(const [i, g] of sorted.entries()) if(g.position !== i + 1){ const { error } = await db.from('profile_goals').update({ position:i + 1 }).eq('id', g.id); if(error) return error; }
    return pfPutParts({ split:{ ...pf.row?.data.split, keep:f.conf === 'confident' ? f.keep.trim() : '' } });
  },
  injury:async f => {
    const was = pf.issues.find(x => x.kind === 'injury'), name = f.hurtName.trim();
    if(f.hurt !== 'yes') return was && f.hurt === 'no' ? (await db.from('profile_injuries').delete().eq('id', was.id)).error : null;
    if(was && was.name === name && was.severity === f.severity && String(was.triggers) === String(f.triggers)) return null;      // the coach has already looked at it
    return pfSaveIssue({ id:was?.id, kind:'injury', name, side:was?.side || null, since:(was?.since || '').slice(0, 7), severity:f.severity, flares:was?.flares || null, triggers:f.triggers, otherTrigger:null, exercises:[], gap:null });
  },
};
async function obNext(){
  if(ob.busy) return;
  if(ob.step === 'acts' && !obOther()) return;                          // typed but not added: add it
  const missing = pfMissing('ob', ob.step); if(missing) return toast(missing, true);
  const f = pf.forms.ob, step = ob.step, steps = obSteps(), next = steps[steps.indexOf(step) + 1] || 'ready', b = document.getElementById('ob-next');
  ob.busy = true; b.disabled = true; b.textContent = 'Saving...';
  let err;
  try { err = await OB_SAVE[step](f) || await pfPutParts({ setup:next === 'ready' ? { done:new Date().toISOString() } : { step:next } }) || await loadProfile(); } catch(e){ err = e; }
  ob.busy = false;
  if(err){ b.disabled = false; obLabel(); return toast('Not saved: ' + err.message, true); }
  if(step === 'acts'){                                                 // goals of activities taken off go too, and an activity comes before the gym
    const mine = obMine(); obStash(); for(const k in f.goals) if(k !== 'gym' && !mine.some(a => a.id === k)) delete f.goals[k];
    obShowGoal((mine.find(a => f.goals[a.id]?.goal) || (!f.goals.gym?.goal && mine[0]))?.id || 'gym');
  }
  document.getElementById('toast').className = 'toast';                 // an earlier 'Check your weight' is answered now
  ob.step = next; renderSetup(true);
}
