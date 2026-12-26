// Sessions around an activity: a run, football, climbing, anything in my profile. The coach builds a warm-up and a cool-down for it
// ahead of time (bot/jobs.py, a coach_jobs row of kind 'routine' with input.activity) and keeps them on the activity:
// profile_activities.routine = { warmup:[{exercise, detail, why}], cooldown:[…], at }. Starting one opens the usual cards: warm-up, the activity
// itself, cool-down. It's saved under the activity's own type, and a watch recording from the same time is linked to it (db/garmin_sync.py).
/* global db, esc, toast, view, MY_ACTS, exBase, exEye, STAR, WAITING, showStart, activityName */
let ACT_JOBS = [], actPoll = null;
const ACT_PARTS = [['warmup', 'Warm-up'], ['cooldown', 'Cool-down']];
const actJob = a => ACT_JOBS.find(j => j.input.activity === a.id);                 // the newest one that isn't finished
const actBusy = a => ['pending', 'working'].includes(actJob(a)?.status);
const actCount = a => ACT_PARTS.map(([k, name]) => a.routine?.[k]?.length ? `${name.toLowerCase()} ${a.routine[k].length}` : '').filter(Boolean).join(', ');
async function loadActJobs(){
  const { data } = await db.from('coach_jobs').select('id,status,input,error,created_at').eq('kind', 'routine').in('status', ['pending', 'working', 'failed']).order('created_at', { ascending:false }).limit(20);
  if(data) ACT_JOBS = data.filter(j => j.input?.activity);
}

// the cards of a session: what the coach built, around one card for the activity itself (never saved as an exercise)
function actItems(key){
  const r = MY_ACTS.find(a => a.key === key)?.routine || {};
  const cards = k => (r[k] || []).map((x, i) => ({ cues:[], ...exBase(x.exercise), id:`act:${k}:${i}`, exercise:x.exercise, detail:x.detail || '', stage:k, log:false, slot:null, added:true }));
  return [...cards('warmup'), { id:'act', activity:true, name:activityName(key), stage:'main', detail:'', log:false,
    cues:['Leave this open while you do it', 'If you record it on a Garmin watch, the recording links to this session once it syncs'] }, ...cards('cooldown')];
}

function actDetail(a){
  const job = actJob(a), ask = label => `<button class="pd-suggest act-ask" onclick="askActRoutine('${a.id}')">${STAR} ${label}</button>`;
  const parts = ACT_PARTS.map(([k, name]) => a.routine?.[k]?.length ? `<h4>${name}</h4>${a.routine[k].map((x, i) => { const n = esc(exBase(x.exercise).name); return `<div class="pd-sugrow">${exEye(x.exercise)}<div><b>${n}</b> ${esc(x.detail)}<small>${esc(x.why)}</small></div>
      <button class="x" aria-label="Remove ${n}" title="Remove" onclick="dropActItem('${a.id}','${k}',${i})">&times;</button></div>`; }).join('')}` : '').join('');
  if(actBusy(a)) return parts + `<p class="pd-jobs" role="status">${job.status === 'pending' && Date.now() - new Date(job.created_at) > 60000 ? WAITING : `The coach is building a warm-up and cool-down for ${esc(a.name.toLowerCase())}&hellip;`}</p>`;
  const failed = job ? '<p>The coach couldn\'t build it. Try again.</p>' : '';
  return parts ? parts + failed + ask('Build a new one') : (failed || '<p>The coach can build a warm-up and cool-down, ready for when you start.</p>') + ask('Build with the coach');
}
const drawActs = () => { if(view === 'start') showStart(true); };
function watchActs(){
  clearTimeout(actPoll); if(!MY_ACTS.some(actBusy)) return;
  actPoll = setTimeout(async () => {
    if(document.hidden || view !== 'start') return watchActs();
    const was = JSON.stringify([ACT_JOBS, MY_ACTS.map(a => a.routine)]);
    await loadActJobs();
    const { data } = await db.from('profile_activities').select('id,routine'); for(const r of data || []) Object.assign(MY_ACTS.find(a => a.id === r.id) || {}, r);
    if(JSON.stringify([ACT_JOBS, MY_ACTS.map(a => a.routine)]) !== was) drawActs();
    watchActs();
  }, 3000);
}
async function askActRoutine(id){
  const a = MY_ACTS.find(x => x.id === id); if(!a || actBusy(a)) return;
  const old = actJob(a); if(old) await db.from('coach_jobs').update({ status:'closed' }).eq('id', old.id);
  const { error } = await db.from('coach_jobs').insert({ kind:'routine', input:{ activity:id } });
  if(error) return toast('Couldn\'t ask the coach: ' + error.message, true);
  await loadActJobs(); drawActs(); watchActs();
}
async function dropActItem(id, part, i){
  const a = MY_ACTS.find(x => x.id === id), routine = { ...a.routine, [part]:a.routine[part].filter((_, n) => n !== i) };
  const { error } = await db.from('profile_activities').update({ routine }).eq('id', id);
  if(error) return toast('Not saved: ' + error.message, true);
  a.routine = routine; drawActs();
}
