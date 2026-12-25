# Gym planner

Mobile web app that guides gym sessions one exercise at a time. Data (plan, sessions, sets, other sports) lives in Supabase behind a login; nothing personal is stored in this repo.

- `requirements.txt`: exact Python package versions for the `db/` scripts (`.venv/bin/pip install -r requirements.txt`)
- `index.html` + `app.js`: the app (static, served by GitHub Pages)
- `plan-drafts.js`: My splits: build and edit splits in the app (`plans` rows with version `draft`). A split is a Draft until it's marked Ready; switching to a Ready one makes it Active (the next major version of the live plan), and edits to the active one go live with Update (a minor version).
- `profile.js`: My profile: about me, activities, home equipment; and the forms and saving for goals (in my own words, drag to set priority; gym ones can track exercises from logged sets), injuries and improvements, which show in the Coach tab. Rows edit in place; a new user lands here first.
- `coach-chat.js`: the Coach tab: my week, goals, injuries, sessions, exercises and splits, with a separate conversation for each (`messages.topic`). Goals and injuries are added and edited here by hand, or described to the coach, who fills in the form for me to check. Only I set the order of my goals.
- `coming-up.js` + `schedule.js`: what's coming up, on Train and in the Plan tab (which was History). The app suggests this week and next (split sessions, and activities on the days ticked for them in the profile; with none ticked, only what a goal needs) as `schedule` rows; I move or skip them, add my own (a session, an activity or anything else, on any day ahead), and finishing one ticks it off. Rules and their tests: `schedule.js`, `node tools/test_schedule.mjs`.
- `split-sync.js`: what a split needs to be ready, and how edits to the active split are combined with the coach's changes. Tests: `node tools/test_split_sync.mjs`.
- `db/pull_plan.py` brings the local `plan.json` in line, and the coach runs it before reading or editing the plan; `db/save_draft.py FILE "Name"` adds one from a plan file
- `loads.js`: what an exercise's weight means for each kind of load (one dumbbell of a pair, the stack, added to bodyweight…); shared by the app and the coach (`bot/loads.py`)
- `integrations.js`: Profile > Integrations: connect Google Calendar and see how it's going. Only shown to people with the `google-calendar` row in `feature_flags`.
- `supabase/functions/google-calendar/`: the service behind it, both ways between the plan and a "Training" calendar; `core.js` does the work. Tests: `node --test core.test.js` there. `sh build.sh` after changing `schedule.js`. Put it online: `npx supabase functions deploy google-calendar --use-api --project-ref REF`. Its secrets (`npx supabase secrets set`): GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (1Password), INTEGRATIONS_KEY, TIMER_KEY, REDIRECTS.
- `db/calendar_timer.sql`: runs that service once a minute.
- `privacy.html`: the public privacy page, which Google links to from its sign-in screen. **Update it, and its date, in the same change** whenever this changes: what data is kept or where, who handles it (Supabase, the AI model, Telegram, GitHub, Google, Garmin…), what we ask Google for, or how to disconnect and delete.
- `db/schema.sql`: database tables and row-level security
- `db/user_profile.py`: the profile (about me, home equipment, activities, goals, injuries), read from and saved to the database, the only copy. `guides` is the one shared table: every user can read it, only the coach writes it.
- `db/sb.py`: `sb.mine(table, query)` is the path for one user's rows. The scripts' key skips row security, so every read, change and delete uses it.
- `db/import_plan.py`: load `exercises.json` into the exercise catalogue and `plan.json` as a new plan version, leaving the profile alone (`--inactive` to store without switching)
- `tools/extract_plan.mjs`: pull the plan out of the original single-file app
- `db/garmin_key.py`: copy the Garmin personal API key (Garmin's official, read-only API) from 1Password to `~/.garminconnect/personal-api.json`; re-run after making a new key
- `db/garmin_sync.py`: Garmin activities -> `activities` (types from the user's own list first, then the standard names, then Garmin's own), sleep/HRV/resting HR/Body Battery/VO2max and estimated training load -> `daily_metrics`; `--days N` to backfill, `--dry-run` to preview
- `tools/install_garmin_sync.sh`: run the sync hourly with launchd (`remove` to uninstall); log in `~/Library/Logs/gym-garmin-sync.log`

## Coach bot
- `bot/bot.py`: Telegram coach (@Vis_coach_bot). `run` (daemon, launchd `com.gymplanner.coach` via `tools/install_coach.sh`), `ask "…"` (dry), `nudge --dry-run`.
- `bot/actions.py`: plan/profile ops; tip and weight fields auto-apply, the rest wait for a tap. `bot/nudge.py`: too-much/too-little rule checks. Tests: `.venv/bin/python -m unittest bot/test_bot.py`.
- `bot/jobs.py`: what the app asks the coach for, through `coach_jobs` rows: current progressions (weight now → aim, from logged sets) and suggested warm-ups and cool-downs for a draft session, and alternates for the live plan (made on publish, refreshed when a main exercise's set/rep or current progression changes).
- `bot/topics.py`: what the coach reads for a conversation in the app: what it's about, all of it, and a glimpse of the others.
- `bot/weekplan.py`: what's coming up, for the coach to read, and its suggested moves (they wait for a tap; the part of the day can be changed first).
- `bot/fit.py`: fits an upcoming session to the time I have for it that day (`schedule.mins` in, `schedule.fit` out).
- `bot/issues.py`: fills in the coach's part of each injury and improvement (joints, muscles, what it means for the plan). Any change to a row empties that part in the database, which is the bot's cue to redo it.
- What the coach reads of the profile, and how it must use it (goal order, seasons, injuries): `for_coach` in `db/user_profile.py`.
- `bot/usage.py`: tokens used by each coach call and weekly review, by feature and by day (`.venv/bin/python bot/usage.py --days 7`).
- `db/snapshot.py`: the data bundle the coach reads.
