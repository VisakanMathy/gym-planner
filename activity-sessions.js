// Sessions around an activity: a run, football, climbing, anything in my profile. What's around it is kept on the activity:
// profile_activities.routine = { warmup:[{exercise, detail, why}], cooldown:[…], main:[…], at }; main is anything I do
// besides the activity in the main session (usually nothing), logged like in the gym. What I write on the activity's card while training
// is that session's own notes (activities.notes). Starting one opens the usual cards: warm-up, the activity
// itself, cool-down. It's saved under the activity's own type, and a watch recording from the same time is linked to it (db/garmin_sync.py).
// Build has them too, under Activities: the same editor as any session (plan-drafts.js), with the activity fixed in the middle.
/* global db, esc, toast, view:writable, MY_ACTS, exBase, exEye, STAR, activityName, pd:writable, pdDay:writable, pdOpen:writable, pdTab:writable, pdSlots, pdName, renderDraft, flushDraft, leaveDraft, askAbout, readPdLocal,
   pdSave, checkJobs, pdRoutine, askRoutine, cleanSR, typeOf, STAGE_LABEL */
const ACT_PARTS = [['warmup', 'Warm-up'], ['main', 'Main session'], ['cooldown', 'Cool-down']];      // the activity itself always leads the main session
const actCount = a => ACT_PARTS.map(([k, name]) => a.routine?.[k]?.length ? k === 'main' ? `${a.routine[k].length} extra${a.routine[k].length === 1 ? '' : 's'}` : `${name.toLowerCase()} ${a.routine[k].length}` : '').filter(Boolean).join(', ');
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
  return parts + trEdit(`editAct('${a.id}')`, parts ? 'Edit in Build' : 'Build around it');
}
const trEdit = (act, label = 'Edit in Build') => `<button class="pd-add act-ask" onclick="${act}">${label}</button>`;
async function loadActs(){
  const { data } = await db.from('profile_activities').select('id,routine'); for(const r of data || []) Object.assign(MY_ACTS.find(a => a.id === r.id) || {}, r);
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
  const l = readPdLocal(id), mine = l && (l.plan.edited_at || '') > (a.routine?.at || '');
  showAct(a);
  if(mine){ pd.plan = l.plan; renderDraft(); pdSave(true); }      // edits that never reached the server
  checkJobs();
}
// the middle of the page: the activity itself, which can't be moved or removed
const actCard = () => `<div class="pd-act" id="pd-act"><div class="pd-ex"><b>${esc(pd.plan.name)}</b></div></div>`;
// A whole new warm-up and cool-down: the coach suggests one for each, above what I have now, and I say what happens to it
const ACT_ENDS = ['warmup', 'cooldown'];
function actTop(){
  const full = pdSlots().some(s => s.stage !== 'main');
  return `<button class="pd-suggest act-ask" ${ACT_ENDS.every(pdRoutine) ? 'disabled' : ''} onclick="askAround()">${STAR} ${full ? 'New' : 'Suggest a'} warm-up and cool-down</button>`;
}
async function askAround(){ for(const k of ACT_ENDS) await askRoutine(k, true); }
// the chat about this activity, with what's in the session now
function askAboutAct(){
  const { id, plan } = pd, r = routineOf(pd), detail = ACT_PARTS.map(([k, name]) => `${name}: ${r[k].map(x => `${pdName(x)} ${x.detail || ''}`.trim()).join(', ') || (k === 'main' ? plan.name : 'nothing yet')}`).join(' · ');
  leaveDraft(() => askAbout(`Your ${plan.name.toLowerCase()} session`, detail, 'e.g. make the warm-up shorter', ['Make the warm-up shorter', 'Add something to the main session', 'Does this suit my injuries?'], 'act:' + id));
}
