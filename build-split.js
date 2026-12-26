// Building a split from my answers, the first one or a new one: how often and how long, then the coach drafts it (a coach_jobs row of
// kind 'split', bot/jobs.py) and I look at it before anything changes. Shown on the setup screens' page (onboarding.js). The answers
// stay in the profile row's `split`, so building again only means changing what's different. Which days is asked nowhere here: a first
// split has plan.no_days, so its sessions aren't put on days (schedule.js) and Train offers the next one instead.
/* global db, esc, toast, view, cur, DRAFTS, SPLIT, PLAN, SESSION_LABEL, RECENT, MY_ACTS, PF, pf, ob:writable, obHead, obLeave, obWords, openSetup, renderSetup, pfChips, pfHint, pfPutParts, loadProfile, loadDrafts, useDraft, editDraft,
   isLive, pdDays, pdLabel, pdSummary, isWaiting, goHome, showDrafts, showStart, doneThisWeek, trLine, trBreakdown, trStart, TR_PLAY */
let BUILD = null, buildPoll = null;      // the newest split I asked for, until I've used or dismissed it
Object.assign(PF, { days_a_week:[1,2,3,4,5,6,7].map(n => [String(n), String(n)]), mins:[['30','30 min'],['45','45 min'],['60','60 min'],['90','90 min']] });

async function loadBuild(){
  const { data } = await db.from('coach_jobs').select('id,status,input,output,error,created_at').eq('kind', 'split').order('created_at', { ascending:false }).limit(1);
  if(data) BUILD = data[0] && data[0].status !== 'closed' ? data[0] : null;
}
const buildBusy = () => !!BUILD && ['pending', 'working'].includes(BUILD.status);
async function closeBuild(){ const j = BUILD; BUILD = null; if(j) await db.from('coach_jobs').update({ status:'closed' }).eq('id', j.id); }
// Look for the answer while I'm on a page that shows it. The coach carries on if I leave.
function watchBuild(){
  clearTimeout(buildPoll); if(!buildBusy()) return;
  buildPoll = setTimeout(async () => {
    const here = () => view === 'setup' && ob.step === 'building' || view === 'start'; if(!here()) return;
    const was = BUILD.status + isWaiting(BUILD); await loadBuild(); if(!here()) return;
    if(view === 'setup' && BUILD?.status === 'done') return showBuild('split');
    if(!BUILD || BUILD.status + isWaiting(BUILD) !== was) view === 'setup' ? renderSetup() : showStart(true);
    watchBuild();
  }, 3000);
}

// ---------------------------------------------------------------- the screens
async function showBuild(step){
  if(cur) return toast('Finish or discard your open session first', true);
  if(!await openSetup()) return;
  await loadBuild(); step = step || (buildBusy() || BUILD?.status === 'failed' ? 'building' : BUILD ? 'split' : 'days');
  if(step === 'split'){
    const err = await loadDrafts(); ob.draft = DRAFTS.find(d => d.id && d.id === BUILD?.output?.draft) || null;
    if(err){ toast('Couldn\'t load it: ' + err.message, true); return obLeave(goHome); }
    if(!ob.draft){ await closeBuild(); step = 'days'; }              // deleted in Build
  }
  ob.step = step; renderSetup(true); watchBuild();
}
const doing = () => pf.acts.filter(a => a.status === 'active').map(a => a.name.toLowerCase());
const listed = a => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] || '';
const OB_BUILD = {
  days:f => {
    const n = Number(f.days_a_week), easy = n - 5, acts = doing();
    return { bar:true, body:obHead(SPLIT ? 'Rebuild your split' : 'Your gym days', SPLIT ? 'Your answers are filled in, so only change what\'s different. Your weights and past sessions stay, and your current split is kept.' : 'Just how often for now. You don\'t need to choose which days.')
        + pfChips('ob', 'days_a_week', PF.days_a_week, 'How many days a week do you want to go to the gym?')
        + pfHint((easy > 0 ? `The coach makes ${easy === 1 ? 'one of them an easy day' : 'two of them easy days'}, so you can recover.` : f.conf === 'new' ? 'Two or three is plenty to start with. You can change it any time.' : 'You can change this any time.') + (acts.length ? ` This is on top of ${listed(acts)}.` : ''))
        + pfChips('ob', 'mins', PF.mins, 'How long have you got each time?')
        + (SPLIT || f.conf === 'new' ? pfChips('ob', 'start', PF.start, 'What do you want to use?', { clear:true }) : '')
        + (SPLIT ? obWords('keep', 'Anything to keep or change?', 'Optional, e.g. Keep the squats, more for my calves', 2) : ''),
      foot:`<button type="button" class="pf-btn go" id="ob-go" onclick="askBuild()">${SPLIT ? 'Build a new split' : 'Build my split'}</button><button type="button" class="login-alt" onclick="obLeave(goHome)">${SPLIT ? 'Keep my current split' : 'Do this later'}</button>` };
  },
  building:() => {
    const bad = BUILD?.status === 'failed';
    return { body:`<div class="ob-mid" role="status"><i class="ob-coach${bad ? '' : ' on'}" aria-hidden="true"></i>${bad ? obHead('The coach couldn\'t build it', 'Your answers are saved, so you can try again now or later.')
        : obHead('The coach is building your split', BUILD && isWaiting(BUILD) ? 'It\'s taking longer than usual, as the coach can be offline at times. You can leave, and it will be on Train when it\'s ready.' : 'It usually takes a minute or two. You can leave, and it will be on Train when it\'s ready.')}</div>`,
      foot:bad ? '<button type="button" class="pf-btn go" id="ob-go" onclick="askBuild()">Try again</button><button type="button" class="login-alt" onclick="obLeave(goHome)">Do this later</button>'
        : '<button type="button" class="pf-btn" onclick="obLeave(goHome)">Go to Train</button><button type="button" class="login-alt" onclick="stopBuild()">Change my answers</button>' };
  },
  split:() => {
    const p = ob.draft.plan, ks = pdDays(p);
    return { body:obHead(SPLIT ? 'Your new split' : 'Your first split', 'Built from your answers. You can change any of it in Build.')
        + `<div class="ob-card ob-split"><div><b>${esc(p.name)}</b><p>${p.goal ? esc(p.goal) + (/[.!?]$/.test(p.goal) ? ' ' : '. ') : ''}${ks.length} session${ks.length === 1 ? '' : 's'} a week.</p></div>
          ${ks.map(k => `<details><summary><span><b>${esc(pdLabel(p, k))}</b>${p.helps?.[k] ? `<small>${esc(p.helps[k])}</small>` : ''}</span></summary><div class="pd-sum">${pdSummary(p, k)}</div></details>`).join('')}</div>`
        + (p.why?.length ? `<section class="ob-why"><h2>Why this split</h2><ul>${p.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></section>` : '')
        + `<section class="ob-easy"><h2>Easy to change later</h2><p>Rebuild it any time in a few taps. Your answers, weights and past sessions stay, and your old split is kept.</p></section>`,
      foot:`<button type="button" class="pf-btn go" id="ob-go" onclick="useBuild()">Use this split</button><div class="ob-two"><button type="button" class="login-alt" onclick="showBuild('days')">Change my answers</button><button type="button" class="login-alt" onclick="leaveBuild()">${SPLIT ? 'Keep my current one' : 'Do this later'}</button></div>` };
  },
};

// ---------------------------------------------------------------- asking, using, leaving
async function askBuild(){
  const f = pf.forms.ob, b = document.getElementById('ob-go'); if(ob.busy) return;
  ob.busy = true; b.disabled = true;
  try {
    const answers = { days:Number(f.days_a_week), mins:Number(f.mins), start_on:f.start || null, keep:(f.keep || '').trim() }, bad = e => { if(e) throw e; };
    bad(await pfPutParts({ split:answers }));
    await dropDraft(); await closeBuild();                              // whatever was asked before is answered by this one
    const { data, error } = await db.from('coach_jobs').insert({ kind:'split', input:answers }).select('id,status,input,output,error,created_at').single(); bad(error);
    BUILD = data; ob.step = 'building'; renderSetup(true); watchBuild();
  } catch(e){ toast('Couldn\'t ask the coach: ' + e.message, true); b.disabled = false; } finally { ob.busy = false; }
}
// A draft I never used or edited is replaced by the next one, so Build doesn't fill up with them
async function dropDraft(){
  const id = BUILD?.output?.draft; if(!id) return;
  const { data } = await db.from('plans').select('id,plan').eq('id', id).eq('version', 'draft').limit(1), p = data?.[0]?.plan;
  if(p && p.built && p.built === p.edited_at && !p.ready && SPLIT?.draft !== id) await db.from('plans').delete().eq('id', id).eq('version', 'draft');
}
async function stopBuild(){ await closeBuild(); showBuild('days'); }
async function useBuild(){
  if(ob.busy) return; ob.busy = true; const b = document.getElementById('ob-go'), d = ob.draft; b.disabled = true; b.textContent = 'Saving...';
  await useDraft(d, true);                                             // it says so itself when something stops it
  ob.busy = false;
  if(SPLIT?.draft === d.id){ await closeBuild(); obLeave(goHome); } else if(view === 'setup') renderSetup();
}
// Not now: a first split waits on Train; a rebuilt one stays in Build as a draft
function leaveBuild(){ if(SPLIT) closeBuild(); obLeave(goHome); }

// ---------------------------------------------------------------- on Train
function trBuild(){
  if(BUILD?.output?.draft && SPLIT?.draft === BUILD.output.draft){ closeBuild(); return ''; }      // switched to it in Build
  const card = (eyebrow, title, text, label) => `<div class="slide"><p class="home-eyebrow">${eyebrow}</p><h2 class="ex-name">${title}</h2><p class="ex-detail">${text}</p><button class="pf-btn go tr-wide" onclick="showBuild()">${label}</button>${SPLIT || BUILD ? '' : '<button class="login-alt" onclick="showDrafts()">Make it myself</button>'}</div>`;
  if(buildBusy()) return card('Your coach', 'Building your split', isWaiting(BUILD) ? 'It\'s taking longer than usual, as the coach can be offline at times.' : 'It usually takes a minute or two.', 'See how it\'s going');
  if(BUILD?.status === 'failed') return card('Your coach', 'The split wasn\'t built', 'Your answers are saved, so you can try again.', 'Try again');
  if(BUILD) return card('Your coach', SPLIT ? 'Your new split is ready' : 'Your split is ready', 'Have a look before you use it.', 'See my split');
  return SPLIT || Object.keys(PLAN).length ? '' : card('When you\'re ready', 'Build your split', `The sessions you repeat each week${MY_ACTS.some(a => a.status === 'active') ? ', built to help with your activities' : ''}.`, 'Build my split');
}
// A split with no days: the session after the last one I did, until each is done this week
function trNext(){
  const ks = (SPLIT?.days || []).filter(k => PLAN[k]); if(!SPLIT?.no_days || !ks.length) return '';
  const last = RECENT.filter(a => a.type === 'gym' && ks.includes(a.session_key)).pop(), from = last ? ks.indexOf(last.session_key) + 1 : 0;
  const k = [...ks.slice(from), ...ks.slice(0, from)].find(x => !doneThisWeek[x]); if(!k) return '';
  return `<div class="slide"><p class="home-eyebrow">${last ? 'Next session' : 'First session'}</p><h2 class="ex-name">${esc(SESSION_LABEL[k] || k)}</h2>
    <details class="pd-rest tr-brk"><summary>${esc(trLine('gym', k))}</summary><div class="pd-sum">${trBreakdown('gym', k)}</div></details>
    <button class="tr-go" onclick="${trStart('gym', k)}">${TR_PLAY}Start</button><p class="login-note">Do it on whichever day suits you.</p></div>`;
}
