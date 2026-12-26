// Settings, opened from the cog on Profile. It holds the integrations: Google Calendar for now, and only for people with the 'google-calendar' flag (feature_flags). The work is done
// by a service on Supabase (supabase/functions/google-calendar): this page starts Google's sign-in, hands over what comes back, and shows how it's going.
/* global db, esc, toast, view:writable, setTabs, coachHead, showProfile, pfFacts, refreshHome */
let FLAGS = [], gcal = null, gcalBusy = '';
const hasFlag = f => FLAGS.includes(f);
async function loadFlags(){ const { data, error } = await db.from('feature_flags').select('flag'); FLAGS = error ? [] : data.map(x => x.flag); }
const GCAL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
const COG_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.8-1.17l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.17-2.8l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.8 1.17l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const inRow = (icon, title, sub, js, tag = '') => `<button class="cc-row" onclick="${js}">${icon}<span><b>${title}</b><small>${esc(sub)}</small></span>${tag}</button>`;
const settingsCog = () => hasFlag('google-calendar') ? `<button class="pf-cog" aria-label="Settings" onclick="showInts()">${COG_ICON}</button>` : '';   // nothing else is in Settings yet, so no cog without it
const ago = t => { const m = Math.floor((Date.now() - new Date(t)) / 60000); return !t ? 'not yet' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : new Date(t).toLocaleDateString(undefined, { weekday:'short', day:'numeric', month:'short' }); };
const gBack = () => location.origin + location.pathname;                 // has to be on the service's list, and on Google's
const SAY = { signin:'Google needs you to sign in again', gone:'Your Training calendar was deleted', not_allowed:'Google needs the calendar box ticked. Try again and leave it on', not_on:'This isn\'t switched on for you', signed_out:'Sign in to the app again', bad_address:'This address isn\'t set up for Google yet' };
async function gCall(action, body = {}){                 // { data } or { error: words for me }
  const { data, error } = await db.functions.invoke('google-calendar', { body:{ action, ...body } }); if(!error) return { data };
  const why = await error.context?.json?.().catch(() => null); return { error:SAY[why?.error] || 'That didn\'t work. Try again in a minute', code:why?.error };
}
async function loadGcal(){ const { data, error } = await db.from('integrations').select('*').eq('service', 'google_calendar').limit(1); if(error) return error; gcal = data[0] || null; }
async function showInts(page = 'list'){
  if(!hasFlag('google-calendar')) return showProfile();
  view = 'integrations'; setTabs('profile'); const root = document.getElementById('root'); root.innerHTML = '<div class="loading">Loading&hellip;</div>'; window.scrollTo(0, 0);
  const e = await loadGcal(); if(view !== 'integrations') return;
  if(e){ root.innerHTML = `<div class="empty">Couldn't load this.<br>${esc(e.message)}</div>`; return; }
  drawInts(page);
}
function drawInts(page){
  const bad = gcal?.status === 'problem', root = document.getElementById('root'); if(view !== 'integrations') return;
  if(page === 'list'){ root.innerHTML = `<div class="cc in">${coachHead('Settings', '', 'showProfile()')}<h2>Integrations</h2>${inRow(GCAL_ICON, 'Google Calendar', !gcal ? 'See your sessions in your calendar' : bad ? SAY[gcal.error] || 'Needs you' : 'Updated ' + ago(gcal.last_sync), "showInts('gcal')", gcal ? `<em class="in-tag ${bad ? 'bad' : ''}">${bad ? 'Needs you' : 'Connected'}</em>` : '')}</div>`; return; }
  const card = (h, b, cls = '') => `<section class="g-card ${cls}">${h ? `<h2>${h}</h2>` : ''}${b}</section>`, go = (t, js, cls = 'go') => `<button class="pf-btn ${cls}" ${gcalBusy ? 'disabled' : ''} onclick="${js}">${t}</button>`;
  const s = gcal?.settings || {}, day = d => d && new Date(d).toLocaleDateString(undefined, { day:'numeric', month:'long', year:'numeric' });
  const facts = !gcal ? '' : pfFacts([['Google account', s.account], ['Calendar', s.calendar], ['Last updated', ago(gcal.last_sync)], ['Connected on', day(s.since)], ['Updates', 'By itself, both ways'], ['The app can see', 'Only this calendar, none of your others']]);
  root.innerHTML = `<div class="cc in">${coachHead('Google Calendar', gcal ? '' : 'Not connected', "showInts()")}` + (gcalBusy ? card(gcalBusy, '<p role="status">This takes a few seconds.</p>') : !gcal
    ? card('Your training, in your calendar', `<ul><li>Makes a separate calendar called Training</li><li>Everything you have planned for the next two weeks goes in</li><li>It works both ways: move, shorten or delete a session in either place</li><li>Add a session there and it goes in your plan. If the name isn't clear, the coach asks</li></ul>${go('Connect Google Calendar', 'gConnect()')}<p class="g-note" style="margin-top:12px">The app can't see your other calendars. Google only gets each session's name and time, never your injuries, goals or notes.</p>`)
    : bad ? card(SAY[gcal.error] || 'Needs you', `<p>Your calendar has stopped updating. </p>${facts}${go(gcal.error === 'gone' ? 'Make it again' : 'Sign in again', 'gConnect()')}`, 'in-warn')
    : card('Connected', facts) + (gcal.error ? '<p class="g-note">The last update didn\'t get through. It will try again by itself.</p>' : ''))
    + (gcal && !gcalBusy ? '<button class="extra-link red" onclick="document.getElementById(\'in-dlg\').showModal()">Disconnect</button>' : '')
    + `<dialog class="in-dlg" id="in-dlg" aria-labelledby="in-dt"><h2 id="in-dt">Disconnect Google Calendar?</h2><p>The app will stop updating your Training calendar. What about the sessions still to come?</p><button class="pf-btn go" onclick="gOff(true)">Remove them from my calendar</button><button class="pf-btn" onclick="gOff(false)">Keep them in my calendar</button><button class="pf-btn" onclick="this.closest('dialog').close()">Cancel</button></dialog></div>`;
}
async function gConnect(){
  const state = crypto.randomUUID(), { data, error } = await gCall('connect', { back:gBack(), state }); if(error) return toast(error, true);
  localStorage.setItem('gcal-state', state); location.href = data.url;
}
async function backFromGoogle(){                         // Google sent me back with ?code&state, or ?error when I cancelled
  const q = new URLSearchParams(location.search), was = localStorage.getItem('gcal-state'); if(!q.get('state') || !(q.get('code') || q.get('error'))) return;
  history.replaceState(null, '', gBack()); localStorage.removeItem('gcal-state'); if(!hasFlag('google-calendar')) return;
  if(q.get('state') !== was){ await showInts('gcal'); return toast('That sign-in had expired. Try again', true); }
  if(q.get('error')){ await showInts('gcal'); return toast('You cancelled, so nothing was connected'); }
  await gDo('Making your calendar', 'finish', { code:q.get('code'), back:gBack(), tz:Intl.DateTimeFormat().resolvedOptions().timeZone }, d => `Your Training calendar is ready, with ${d.count} session${d.count === 1 ? '' : 's'}`);
}
async function gDo(busy, action, body, done){
  view = 'integrations'; setTabs('profile'); gcalBusy = busy; drawInts('gcal');
  const { data, error } = await gCall(action, body); gcalBusy = ''; if(view !== 'integrations' && action !== 'finish') return error && toast(error, true);
  await showInts('gcal'); toast(error || done(data), !!error);
}
const gOff = remove => { document.getElementById('in-dlg').close(); return gDo('Disconnecting', 'disconnect', { remove }, d => d.left ? 'Disconnected, but Google wouldn\'t let us remove the events' : remove ? 'Disconnected, and upcoming sessions removed' : 'Disconnected. Your events are still there'); };
// Back in the app: something may have come in from Google Calendar
document.addEventListener('visibilitychange', () => { if(!document.hidden && view === 'start' && hasFlag('google-calendar')) refreshHome(); });
