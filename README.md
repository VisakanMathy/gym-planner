# Gym planner

Mobile web app that guides gym sessions one exercise at a time. Data (plan, sessions, sets, other sports) lives in Supabase behind a login; nothing personal is stored in this repo.

- `requirements.txt`: exact Python package versions for the `db/` scripts (`.venv/bin/pip install -r requirements.txt`)
- `index.html` + `app.js`: the app (static, served by GitHub Pages)
- `plan-drafts.js`: My splits: build and edit splits in the app (`plans` rows with version `draft`). A split is a Draft until it's marked Ready; switching to a Ready one makes it Active (the next major version of the live plan), and edits to the active one go live with Update (a minor version).
- `profile.js`: My profile: about me and activities; and the forms and saving for goals (in my own words, drag to set priority; gym ones can track exercises from logged sets), injuries and improvements, which show in the Coach tab. Rows edit in place.
- `build-split.js`: building a split from my answers, first or again: how often and how long, the coach drafts it (`coach_jobs` kind `split`), then I look before using it. A first split has `no_days`: Train offers the next session instead of putting them on days.
- `session-cards.js`: the open session as cards slid left and right, with a tick for the whole exercise at the end of the card. Previews in Build use the older card in `app.js`.
- `set-card.js`: the sets on a card, in one list under the how-to, each with its own tick; ticking one starts the rest, which counts down under it, and opens the next.
- `swap.js`: "Swap this exercise": say why, do something that fits today, or leave it out if it hurts. The coach asks about changing it for good after the session.
- `start-weights.js`: what to try on the first set of an exercise I've no weight for; it changes after each set. First weights and ratios are in its table.
- `onboarding.js`: setting up, for someone new: consent for health details, about me, activities, a goal and injuries, one screen at a time. Saves each screen and picks up where they left off.
- `coach-chat.js`: the Coach tab: my week, goals, injuries, sessions, exercises and splits, with a separate conversation for each (`messages.topic`). Goals and injuries are added and edited here by hand, or described to the coach, who fills in the form for me to check. Only I set the order of my goals.
- `train-page.js`: the Train page: today with one Start button, then the split and the week, with everything done and planned and the coach's reviews
- `activity-sessions.js`: sessions around an activity (a run, football...): the coach's warm-up and cool-down for it, kept in `profile_activities.routine`; a watch recording from the same time is linked by `db/garmin_sync.py`
- `coming-up.js` + `schedule.js`: what's coming up, on Train and in the Plan tab (which was History). The app suggests this week and next (split sessions, and activities on the days ticked for them in the profile; with none ticked, only what a goal needs) as `schedule` rows; I move or skip them, add my own (a session, an activity or anything else, on any day ahead), and finishing one ticks it off. Rules and their tests: `schedule.js`, `node tools/test_schedule.mjs`.
- `split-sync.js`: what a split needs to be ready, and how edits to the active split are combined with the coach's changes. Tests: `node tools/test_split_sync.mjs`.
- `db/plans.py`: a person's live split, exercises and what the coach remembers about them, straight from the database. `db/sb.py`: every database call is made for one named person (`sb.acting`), or it fails. `db/pull_plan.py` brings the local `plan.json` in line, for work by hand on the owner's plan; `db/save_draft.py FILE "Name"` adds one from a plan file
- `loads.js`: what an exercise's weight means for each kind of load (one dumbbell of a pair, the stack, added to bodyweight…); shared by the app and the coach (`bot/loads.py`)
- `integrations.js`: Profile > the settings cog > Integrations: connect Google Calendar and see how it's going. Only shown to people with the `google-calendar` row in `feature_flags`.
- `supabase/functions/google-calendar/`: the service behind it, both ways between the plan and a "Training" calendar; `core.js` does the work. Tests: `node --test core.test.js` there. `sh build.sh` after changing `schedule.js`. Put it online: `npx supabase functions deploy google-calendar --use-api --project-ref REF`. Its secrets (`npx supabase secrets set`): GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (1Password), INTEGRATIONS_KEY, TIMER_KEY, REDIRECTS.
- `db/calendar_timer.sql`: runs that service once a minute.
- `privacy.html`: the public privacy page, which Google links to from its sign-in screen. **Update it, and its date, in the same change** whenever this changes: what data is kept or where, who handles it (Supabase, the AI model, GitHub, Google, Garmin…), what we ask Google for, or how to disconnect and delete.
- `db/schema.sql`: database tables and row-level security
- `db/user_profile.py`: the profile (about me, activities, goals, injuries), read from and saved to the database, the only copy. `guides`: the app's own, the same for everyone, one per activity for all levels, and older private ones (`user_id` set) only that person can read.
- `tools/guides.py`: the only way a guide gets written. The owner researches one, reads the draft, then publishes it. `needed` lists the sports people do that have no guide yet, with counts and no names. Nothing in the app starts research. `wrote` on each guide says whether it was the API or the owner's Claude plan; write the latter again with `--api` before the app charges anyone.
- `db/sb.py`: `sb.mine(table, query)` is the path for one user's rows. The scripts' key skips row security, so every read, change and delete uses it.
- `db/shared_exercises.json` + `db/shared_exercises.py`: the exercises everyone has (table `shared_exercises`), and loading them. What a person adds stays in `exercises`, seen only by them; their own version of one wins. Shared guides may only point at the shared list.
- `db/strength.py`: what each muscle group can handle lately, worked out from the logged sets. Used by the coach; meant for a stats section later.
- `tools/people.py`: who can use the app: list, invite and remove people. Sign-ups are off, so only invited emails get in.
- `db/import_plan.py`: load `exercises.json` into the exercise catalogue and `plan.json` as a new plan version, leaving the profile alone (`--inactive` to store without switching)
- `tools/extract_plan.mjs`: pull the plan out of the original single-file app
- `db/garmin_key.py`: copy the Garmin personal API key (Garmin's official, read-only API) from 1Password to `~/.garminconnect/personal-api.json`; re-run after making a new key
- `db/garmin_sync.py`: Garmin activities -> `activities` (types from the user's own list first, then the standard names, then Garmin's own), sleep/HRV/resting HR/Body Battery/VO2max and estimated training load -> `daily_metrics`; `--days N` to backfill, `--dry-run` to preview
- `tools/install_garmin_sync.sh`: run the sync hourly with launchd (`remove` to uninstall); log in `~/Library/Logs/gym-garmin-sync.log`

## Production and developer versions
The same code; the folder's `.env` decides which one it is.
- **Production:** the database real people use and Anthropic's paid API. Needs `ANTHROPIC_API_KEY` and `OWNER_EMAIL`. With `COACH_AI=claude-code` as well, the owner's own account (`OWNER_EMAIL`) is answered by Claude Code on their subscription, and everyone else by the API.
- **Developer:** its own Supabase project (`gym-planner-dev`) with made-up people, and Claude Code (`COACH_AI=claude-code`). `tools/dev_people.py` makes the people afresh, `tools/dev_app.py` opens the app as any of them, `bot/bot.py run` answers them.
- Checked in code: in production Claude Code never answers anyone but the owner, the developer tools refuse production, and the always-on jobs and the Garmin sync refuse anything else.

## Coach bot
- `bot/bot.py`: the coach behind the app's Coach tab. `run` (daemon, launchd `com.gymplanner.coach` via `tools/install_coach.sh`), `ask "…"` (dry), `nudge --dry-run`.
- `bot/awake.py`: keeps the Mac from dozing off during every AI call and for a minute after. Closing the lid still puts it to sleep: an answer from Claude Code that's stuck after that is asked once more, then the person is told.
- "Coach is offline" in the Coach and Build tabs: the coach checks in every 30 seconds (`here` in `bot/bot.py`, table `coach_seen`), and the app says so after two minutes without.
- `bot/texts.py`: the coach's instructions, in the locked `coach_texts` table and never in this public repo.
- `bot/actions.py`: plan/profile ops; tip and weight fields auto-apply, the rest wait for a tap. `bot/nudge.py`: too-much/too-little rule checks. Tests: `.venv/bin/python -m unittest bot/test_bot.py`.
- `bot/jobs.py`: what the app asks the coach for, through `coach_jobs` rows: current progressions (weight now → aim, from logged sets) and suggested warm-ups and cool-downs for a draft session, and alternates for the live plan (made on publish, refreshed when a main exercise's set/rep or current progression changes).
- `bot/topics.py`: what the coach reads for a conversation in the app: what it's about, all of it, and a glimpse of the others.
- `bot/weekplan.py`: what's coming up, for the coach to read, and its suggested moves (they wait for a tap; the part of the day can be changed first).
- `bot/fit.py`: fits an upcoming session to the time I have for it that day (`schedule.mins` in, `schedule.fit` out).
- `bot/issues.py`: fills in the coach's part of each injury and improvement (joints, muscles, what it means for the plan). Any change to a row empties that part in the database, which is the bot's cue to redo it.
- What the coach reads of the profile, and how it must use it (goal order, seasons, injuries): `for_coach` in `db/user_profile.py`.
- `bot/llm.py`: where every AI call goes. Production uses Anthropic's paid API, with `ANTHROPIC_API_KEY` in `.env`; the developer version, and the owner's own account if they choose, sets `COACH_AI=claude-code` and uses Claude Code on this Mac (`bot/claude_code.py`), for the owner's own use only. Everyday questions go to a cheap model; pain, planning, goals, splits and jobs go to a better one.
- `bot/usage.py`: what each AI call used and cost, in the locked `coach_usage` table, and each person's daily limit; by feature, model and day (`.venv/bin/python bot/usage.py --days 7`).
- `db/snapshot.py`: the data bundle the coach reads.
