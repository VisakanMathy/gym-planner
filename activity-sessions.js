// Sessions around an activity: a run, football, climbing, anything in my profile. The coach builds a warm-up and a cool-down for it
// ahead of time (bot/jobs.py, a coach_jobs row of kind 'routine' with input.activity) and keeps them on the activity:
// profile_activities.routine = { warmup:[{exercise, detail, why}], cooldown:[…], main:[…], at }; main is anything I do
// besides the activity in the main session (usually nothing), logged like in the gym. What I write on the activity's card while training
// is that session's own notes (activities.notes). Starting one opens the usual cards: warm-up, the activity
// itself, cool-down. It's saved under the activity's own type, and a watch recording from the same time is linked to it (db/garmin_sync.py).
// Build has them too, under Activities: the same editor as any session (plan-drafts.js), with the activity fixed in the middle.
/* global db, esc, toast, view:writable, MY_ACTS, exBase, exEye, STAR, WAITING, isWaiting, showStart, activityName, pd:writable, pdDay:writable, pdOpen:writable, pdTab:writable, pdSlots, pdName, renderDraft, flushDraft, leaveDraft, askAbout, readPdLocal,
   pdSave, checkJobs, cleanSR, typeOf, STAGE_LABEL */
let ACT_JOBS = [], actPoll = null;
const ACT_PARTS = [['warmup', 'Warm-up'], ['main', 'Main session'], ['cooldown', 'Cool-down']];      // the activity itself always leads the main session
const actJob = a => ACT_JOBS.find(j => j.input.activity === a.id);                 // the newest one that isn't finished
const actBusy = a => ['pending', 'working'].includes(actJob(a)?.status);
const actCount = a => ACT_PARTS.map(([k, name]) => a.routine?.[k]?.length ? k === 'main' ? `${a.routine[k].length} extra${a.routine[k].length === 1 ? '' : 's'}` : `${name.toLowerCase()} ${a.routine[k].length}` : '').filter(Boolean).join(', ');
async function loadActJobs(){
  const { data } = await db.from('coach_jobs').select('id,status,input,error,created_at').eq('kind', 'routine').in('status', ['pending', 'working', 'failed']).order('created_at', { ascending:false }).limit(20);
  if(data) ACT_JOBS = data.filter(j => j.input?.activity);
}

// what's kept of each exercise: the main session's carry their progression and swaps too
const ACT_KEEP = (few => ({ warmup:few, cooldown:few, main:[...few, 'startW', 'prog', 'progression', 'rest', 'alts'] }))(['exercise', 'detail', 'why', 'tips', 'name', 'type']);
// the cards of a session: what the coach built, around one card for the activity itself (never saved as an exercise)
function actItems(key, r = MY_ACTS.find(a => a.key === key)?.routine || {}){
  const cards = k => (r[k] || []).map((x, i) => ({ cues:[], ...exBase(x.exercise), ...Object.fromEntries(ACT_KEEP.main.filter(f => x[f]).map(f => [f, x[f]])), id:`act:${k}:${i}`, exercise:x.exercise, detail:x.detail || '', stage:k, log:k === 'main', slot:null, added:true }));
  return [...cards('warmup'), { id:'act', exercise:key, activity:true, name:activityName(key), stage:'main', detail:'', log:false,
    cues:['Leave this open while you do it', 'If you record it on a Garmin watch, the recording links to this session once it syncs'] }, ...cards('main'), ...cards('cooldown')];
}

// on Train: what's in it, and the way to Build to change it
function actDetail(a){
  const parts = ACT_PARTS.map(([k, name]) => a.routine?.[k]?.length ? `<h4>${name}</h4><p>${k === 'main' ? `${esc(a.name)}, ` : ''}${a.routine[k].map(x => esc(`${pdName(x)} ${x.detail || ''}`.trim())).join(', ')}</p>` : '').join('');
  if(actBusy(a)) return parts + actWorking(a);
  return parts + (actJob(a) ? '<p>The coach couldn\'t build it. Try again in Build.</p>' : '') + trEdit(`editAct('${a.id}')`, parts ? 'Edit in Build' : 'Build around it');
}
const trEdit = (act, label = 'Edit in Build') => `<button class="pd-add act-ask" onclick="${act}">${label}</button>`;
const actWorking = a => `<p class="pd-jobs" role="status">${isWaiting(actJob(a)) ? WAITING : `The coach is building a warm-up and cool-down for ${esc(a.name.toLowerCase())}&hellip;`}</p>`;
const actOpen = () => view === 'drafts' && isAct(pd) && !!document.getElementById('pd-act');      // its editor is on screen
const drawActs = () => { if(view === 'start') showStart(true); else if(actOpen()) showAct(MY_ACTS.find(a => a.id === pd.id)); };
async function loadActs(){
  await loadActJobs();
  const { data } = await db.from('profile_activities').select('id,routine'); for(const r of data || []) Object.assign(MY_ACTS.find(a => a.id === r.id) || {}, r);
}
function watchActs(){
  clearTimeout(actPoll); if(!MY_ACTS.some(actBusy)) return;
  actPoll = setTimeout(async () => {
    if(document.hidden || view !== 'start' && !actOpen()) return watchActs();
    const was = JSON.stringify([ACT_JOBS, MY_ACTS.map(a => a.routine)]);
    await loadActs();
    if(JSON.stringify([ACT_JOBS, MY_ACTS.map(a => a.routine)]) !== was) drawActs();
    watchActs();
  }, 3000);
}
async function askActRoutine(id){
  const a = MY_ACTS.find(x => x.id === id); if(!a || actBusy(a)) return;
  if(['warmup', 'cooldown'].some(k => a.routine?.[k]?.length) && !confirm(`Build a new warm-up and cool-down for ${a.name.toLowerCase()}?\n\nThey replace the ones you have now. Your main session stays.`)) return;
  if(pd) await flushDraft();
  const old = actJob(a); if(old) await db.from('coach_jobs').update({ status:'closed' }).eq('id', old.id);
  const { error } = await db.from('coach_jobs').insert({ kind:'routine', input:{ activity:id } });
  if(error) return toast('Couldn\'t ask the coach: ' + error.message, true);
  await loadActJobs(); drawActs(); watchActs();
}

// ---------------------------------------------------------------- in Build
// The editor works on a draft (pd). An activity's is made from its routine each time it's opened, and saved straight back to it:
// there's no Draft or Ready here, what I see is what I get next time I start the activity.
const isAct = d => d?.plan.kind === 'activity';
const actList = () => MY_ACTS.filter(a => a.key !== 'gym' && a.status !== 'inactive');
function actDraft(a){
  const k = 'act-' + a.key, seen = new Set();
  const slot = (x, stage) => { let id = `${k}:${x.exercise}`, n = 2; while(seen.has(id)) id = `${k}:${x.exercise}-${n++}`; seen.add(id); return { ...x, id, stage, log:stage === 'main', detail:cleanSR(x.detail || '', typeOf(x), stage) }; };
  return { id:a.id, created_by:'me', plan:{ kind:'activity', name:a.name, days:{ [k]:ACT_PARTS.flatMap(([stage]) => (a.routine?.[stage] || []).map(x => slot(x, stage))) }, day_order:[k], stage_labels:{ ...STAGE_LABEL, main:'Main session' }, edited_at:a.routine?.at } };
}
// back to how it's kept on the activity: only what that part needs, so a warm-up doesn't bring the weights and swaps of the gym exercise it was copied from
function routineOf(d){
  const slots = Object.values(d.plan.days)[0], keep = s => Object.fromEntries(ACT_KEEP[s.stage].filter(f => s[f]).map(f => [f, s[f]]));
  return { ...Object.fromEntries(ACT_PARTS.map(([k]) => [k, slots.filter(s => s.stage === k).map(keep)])), at:d.plan.edited_at };
}
async function saveAct(d){
  const routine = routineOf(d), { error } = await db.from('profile_activities').update({ routine }).eq('id', d.id);
  if(!error) Object.assign(MY_ACTS.find(a => a.id === d.id) || {}, { routine });
  return { error };
}
function showAct(a){ pd = actDraft(a); pdDay = Object.keys(pd.plan.days)[0]; pdOpen = null; renderDraft(); }
async function editAct(id){
  pdTab = 'acts';
  if(pd) await flushDraft();
  await loadActs();                                      // the coach may have changed it
  const a = MY_ACTS.find(x => x.id === id); if(!a) return toast('That activity isn\'t in your profile any more', true);
  const l = readPdLocal(id), mine = l && (l.plan.edited_at || '') > (a.routine?.at || '') && !actBusy(a);
  showAct(a);
  if(mine){ pd.plan = l.plan; renderDraft(); pdSave(true); }      // edits that never reached the server
  checkJobs(); watchActs();
}
// the middle of the page: the activity itself, which can't be moved or removed
const actCard = () => `<div class="pd-act" id="pd-act"><div class="pd-ex"><b>${esc(pd.plan.name)}</b></div></div>`;
// the coach is building both parts, or there's nothing yet and it could
function actTop(){
  const a = MY_ACTS.find(x => x.id === pd.id), job = a && actJob(a), full = pdSlots().some(s => s.stage !== 'main'); if(!a) return '';
  if(actBusy(a)) return actWorking(a);
  return (job ? '<p class="ex-detail">The coach couldn\'t build it. Try again.</p>' : '') + `<button class="pd-suggest act-ask" onclick="askActRoutine('${a.id}')">${STAR} ${full ? 'New' : 'Build a'} warm-up and cool-down</button>`;
}
const actWaits = () => { const a = MY_ACTS.find(x => x.id === pd.id); return !!a && actBusy(a); };
// the chat about this activity, with what's in the session now
function askAboutAct(){
  const { id, plan } = pd, r = routineOf(pd), detail = ACT_PARTS.map(([k, name]) => `${name}: ${r[k].map(x => `${pdName(x)} ${x.detail || ''}`.trim()).join(', ') || (k === 'main' ? plan.name : 'nothing yet')}`).join(' · ');
  leaveDraft(() => askAbout(`Your ${plan.name.toLowerCase()} session`, detail, 'e.g. make the warm-up shorter', ['Make the warm-up shorter', 'Add something to the main session', 'Does this suit my injuries?'], 'act:' + id));
}
