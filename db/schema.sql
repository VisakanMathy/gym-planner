-- Gym planner database (Supabase / Postgres). Every row belongs to one user (auth.uid()), except `guides`, which are shared.
-- The app (publishable key + login) can only see its own rows. The scripts and the coach use the secret key, which skips
-- those rules, so every query they make names the user (sb.mine).
-- Safe to re-run.

create extension if not exists pgcrypto;

-- About me, and what the coach keeps for itself (preferences, week rules).
-- Activities, goals and injuries have their own tables: profile_activities, profile_goals, profile_injuries.
create table if not exists profile (
  user_id     uuid primary key default auth.uid() references auth.users on delete cascade,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

-- The training plan (the old `const PLAN`), versioned. The agent proposes a new version; one is active.
create table if not exists plans (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  version     text not null,
  plan        jsonb not null,
  note        text,
  created_by  text not null default 'me' check (created_by in ('me', 'agent', 'import')),
  active      boolean not null default false,
  created_at  timestamptz not null default now()
);
create unique index if not exists plans_one_active on plans (user_id) where active;

-- Everything I do: gym sessions from the app, runs from Garmin, football/swim/climb typed in.
create table if not exists activities (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  day          date not null,
  started_at   timestamptz,
  type         text not null,            -- any activity: a key from profile_activities, or another short name ('run', 'kayaking')
  session_key  text,                     -- gym day key: morning, lower, upperH, upperV, full
  title        text,
  status       text not null default 'done' check (status in ('in_progress', 'done')),
  duration_min numeric,
  distance_km  numeric,
  avg_hr       integer,
  effort       integer check (effort between 1 and 10),   -- how hard it felt (RPE)
  notes        text,
  source       text not null default 'app' check (source in ('app', 'garmin', 'manual', 'agent')),
  external_id  text,                     -- e.g. Garmin activity id, so syncs never duplicate
  data         jsonb not null default '{}'::jsonb,         -- extras: splits, training load, HR zones…
  plan_id      uuid references plans on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists activities_external on activities (user_id, source, external_id) where external_id is not null;
create index if not exists activities_day on activities (user_id, day desc);

-- Any activity is allowed, as a short lower-case name (databases made before this had a fixed list).
alter table activities drop constraint if exists activities_type_check;
alter table activities drop constraint if exists activities_type_format;
alter table activities add constraint activities_type_format check (type ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(type) <= 40);

-- The exercise catalogue is shared_exercises, the same for everyone, plus `exercises`, the ones a person has added, which only they see.
-- Where both have the same id, the person's own is used. One row per exercise, with a stable id (a slug of the name, e.g. 'goblet-squat').
-- Holds what an exercise IS (name, photos, video, default cues, muscle groups). How it's done on a given
-- day (sets x reps, stage, progression, start weight, and any day-specific cues/target) stays in the plan slot,
-- which points here by id. Renaming: change `name` and add the old one to `aliases`, so history still matches.
create table if not exists exercises (
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  id          text not null,
  name        text not null,
  target      text,
  groups      text[] not null default '{}',   -- broad (chest, back, shoulders, arms, legs, core, mobility) plus the muscles: PARENTS in app.js
  imgs        text[],
  caps        text[],
  cues        text[],
  vid         text,
  yt          text,
  svgs        text[],
  aliases     text[] not null default '{}',
  source      text not null default 'plan' check (source in ('plan', 'me', 'agent')),
  created_at  timestamptz not null default now(),
  primary key (user_id, id)
);

-- What kind of exercise it is, so the draft editor only offers amounts that make sense. Null = not said yet.
alter table exercises add column if not exists measure text check (measure in ('reps', 'sec', 'min'));                   -- counted in
alter table exercises add column if not exists per text check (per in ('leg', 'arm', 'side', 'way'));                    -- "each leg"; null = both together
alter table exercises add column if not exists load text check (load in ('hands', 'one', 'stack', 'plates', 'bar', 'body', 'band', 'bag'));  -- null = nothing to add

-- The app's own list (db/shared_exercises.json, loaded with db/shared_exercises.py). Everyone signed in can read it, nobody can change it from the app.
-- An id is never reused or removed: people's plans and history point at it.
create table if not exists shared_exercises (
  id          text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text not null,
  target      text,
  groups      text[] not null default '{}',
  imgs        text[],
  caps        text[],
  cues        text[],
  vid         text,
  yt          text,
  svgs        text[],
  aliases     text[] not null default '{}',
  measure     text not null check (measure in ('reps', 'sec', 'min')),
  per         text check (per in ('leg', 'arm', 'side', 'way')),
  load        text check (load in ('hands', 'one', 'stack', 'plates', 'bar', 'body', 'band', 'bag')),
  updated_at  timestamptz not null default now()
);
alter table shared_exercises enable row level security;
drop policy if exists read_shared_exercises on shared_exercises;
create policy read_shared_exercises on shared_exercises for select to authenticated using (true);
-- 'bag' (a backpack) came later than the tables
alter table exercises drop constraint if exists exercises_load_check, add constraint exercises_load_check check (load in ('hands', 'one', 'stack', 'plates', 'bar', 'body', 'band', 'bag'));
alter table shared_exercises drop constraint if exists shared_exercises_load_check, add constraint shared_exercises_load_check check (load in ('hands', 'one', 'stack', 'plates', 'bar', 'body', 'band', 'bag'));
revoke all on shared_exercises from public, anon, authenticated;
grant select on shared_exercises to authenticated;
grant all on shared_exercises to service_role;

-- Every set of every gym exercise.
create table if not exists sets (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  activity_id   uuid not null references activities on delete cascade,
  exercise      text not null,           -- exercise name as shown at the time (swaps log their own name)
  exercise_id   text,                    -- the catalogue row; filled in by sets_fill_exercise if left out
  slot          text,                    -- the plan slot it filled, e.g. "lower:goblet-squat"
  set_no        integer not null,
  weight_kg     numeric,
  reps          integer,
  reps_in_tank  integer,                 -- RIR
  seconds       integer,                 -- holds
  done          boolean not null default true,
  note          text,
  created_at    timestamptz not null default now()
);
create index if not exists sets_activity on sets (activity_id);
create index if not exists sets_exercise on sets (user_id, exercise, created_at desc);
alter table sets add column if not exists felt text check (felt in ('barely'));      -- 'barely': too easy to say how many were left
alter table sets add column if not exists exercise_id text;     -- for databases made before the catalogue
create index if not exists sets_exercise_id on sets (user_id, exercise_id);
alter table sets drop constraint if exists sets_exercise_fk;    -- it can be a shared exercise or one of my own; sets_fill_exercise makes sure it's one of them

-- What's planned on which day (gym days and other sports).
create table if not exists schedule (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  day          date not null,
  type         text not null,
  session_key  text,
  title        text not null,
  details      text,
  status       text not null default 'planned' check (status in ('planned', 'done', 'skipped', 'moved')),
  activity_id  uuid references activities on delete set null,
  source       text not null default 'me' check (source in ('me', 'agent')),
  proposal_id  uuid,
  created_at   timestamptz not null default now()
);
alter table schedule add column if not exists part text check (part in ('morning', 'lunch', 'afternoon', 'evening'));
-- mins: how long I have for it that day (null: no limit). fit: the coach's version for that time (bot/fit.py)
alter table schedule add column if not exists mins int check (mins between 10 and 300);
alter table schedule add column if not exists fit jsonb;
-- start: an exact time, when I've set one (null: just the part of the day)
alter table schedule add column if not exists start time;
-- google_id: the event in my Training calendar it came from, when I added it there
alter table schedule add column if not exists google_id text;
create unique index if not exists schedule_google on schedule (user_id, google_id) where google_id is not null;
alter table schedule add column if not exists slot text;        -- what it was suggested for, e.g. 2026-12-21|gym|lower; null = added by the coach
create unique index if not exists schedule_slot on schedule (user_id, slot);      -- so nothing is suggested twice
create index if not exists schedule_day on schedule (user_id, day);

-- The agent's weekly reviews and suggested changes; nothing applies until I accept.
create table if not exists proposals (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  week_start   date not null,
  summary      text not null,            -- the review, in plain words
  schedule     jsonb not null default '[]'::jsonb,   -- proposed schedule rows
  plan_changes jsonb not null default '[]'::jsonb,   -- proposed plan edits, explained
  new_plan_id  uuid references plans on delete set null,
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'superseded')),
  feedback     text,
  created_at   timestamptz not null default now(),
  decided_at   timestamptz
);

-- Conversation with the agent (step 4), kept so it remembers what we discussed.
create table if not exists messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  role        text not null check (role in ('me', 'agent')),
  text        text not null,
  channel     text not null default 'app',         -- 'telegram' on old rows, from when the coach was there too
  created_at  timestamptz not null default now()
);

-- Which conversation in the app's Coach tab a message belongs to: week (nudges and the weekly review too), goals, goal:<id>, injuries, injury:<id>,
-- session:<activity id>, exercise:<id>, splits, split:<id or active>, other
alter table messages alter column channel set default 'app';
alter table messages add column if not exists topic text not null default 'week';
create index if not exists messages_topic on messages (user_id, topic, created_at desc);
-- session reviews from before topics go with their session
update messages m set topic = 'session:' || a.id from activities a
  where m.topic = 'week' and m.text like '[review of %' and a.user_id = m.user_id and a.status = 'done'
    and a.day::text = substring(m.text from '^\[review of (\d{4}-\d\d-\d\d) ')
    and a.type = substring(m.text from '^\[review of \S+ ([a-z0-9-]+)')
    and coalesce(substring(m.text from '^\[review of \S+ [a-z0-9-]+ ([A-Za-z0-9_-]+)\]'), a.session_key, '') = coalesce(a.session_key, '');

-- Work the app asks the coach (on my Mac) to do, and its answer. The app inserts, the bot fills in `output`,
-- the app copies the answer into the draft and closes the row.
create table if not exists coach_jobs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  kind        text not null check (kind in ('progression', 'routine', 'alternates')),
  input       jsonb not null,
  output      jsonb,
  status      text not null default 'pending' check (status in ('pending', 'working', 'done', 'failed', 'closed')),
  error       text,
  created_at  timestamptz not null default now()
);
create index if not exists coach_jobs_open on coach_jobs (user_id, created_at) where status <> 'closed';
-- chat: a message typed in the app's chat (the reply is also saved to messages); approve: my tap on a change it suggested there
alter table coach_jobs drop constraint if exists coach_jobs_kind_check;
alter table coach_jobs add constraint coach_jobs_kind_check check (kind in ('progression', 'routine', 'alternates', 'chat', 'approve', 'research', 'split'));

-- One row per day from Garmin: sleep, HRV, resting HR, Body Battery, readiness, training load, VO2max.
-- The columns are what the weekly review reads; `data` keeps the rest of Garmin's daily summary.
create table if not exists daily_metrics (
  user_id            uuid not null default auth.uid() references auth.users on delete cascade,
  day                date not null,
  sleep_score        integer,
  sleep_min          integer,       -- total asleep
  deep_min           integer,
  rem_min            integer,
  hrv_ms             integer,       -- last night's average
  hrv_status         text,          -- BALANCED, UNBALANCED, LOW, POOR
  resting_hr         integer,
  body_battery_high  integer,
  body_battery_low   integer,
  readiness          integer,       -- training readiness 0-100
  readiness_level    text,
  training_status    text,          -- PRODUCTIVE, MAINTAINING, RECOVERY, UNPRODUCTIVE, …
  acute_load         integer,       -- Garmin's own (readiness, status, acute/chronic: history up to 2026-11-15,
  chronic_load       integer,       --   from the unofficial API; Garmin's official personal API doesn't offer them)
  load_7d            integer,       -- training load of the last 7 days (sum of activity loads): ~ Garmin's acute load
  load_28d           integer,       -- last 28 days' load / 4, a weekly average: ~ Garmin's chronic load
  vo2max             numeric,
  steps              integer,
  stress_avg         integer,
  data               jsonb not null default '{}'::jsonb,
  source             text not null default 'garmin',
  updated_at         timestamptz not null default now(),
  primary key (user_id, day)
);

alter table daily_metrics add column if not exists load_7d integer;     -- for databases made before these
alter table daily_metrics add column if not exists load_28d integer;

-- ---------------------------------------------------------------- the profile page
-- What I do, or am thinking of doing. `activities` is the log; this is the list the plan is built around.
create table if not exists profile_activities (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  key           text not null check (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(key) <= 40),   -- what activities.type holds; never changes
  name          text not null check (length(trim(name)) between 1 and 60),
  status        text not null default 'active' check (status in ('active', 'wanted', 'inactive')),   -- in my life now, wanted in it, or not
  often         text check (often in ('most_days', 'few_a_week', 'weekly', 'monthly', 'yearly', 'seasonal')),   -- null = not sure
  days          text[] not null default '{}' check (days <@ array['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']),
  months        text[] not null default '{}'                                                        -- empty = all year
                check (months <@ array['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']),
  level         text check (level in ('new', 'casual', 'regular', 'competitive')),
  details       jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),        -- extra facts: {"Best times": "10K 55:00"}
  garmin_types  text[] not null default '{}',              -- Garmin sports that count as this one, on top of the standard names
  coach         jsonb not null default '{}'::jsonb,        -- how the coach uses it; only the coach writes this
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (user_id, key),
  unique (user_id, id)
);
-- the coach's warm-up and cool-down for a session around this activity: {"warmup": [{exercise, detail, why}], "cooldown": [...], "at"}
alter table profile_activities add column if not exists routine jsonb check (jsonb_typeof(routine) = 'object');
-- 2026-12: in my life now, wanted in it, or not (no more 'occasional': how often says that), and seasonal is a how-often
alter table profile_activities drop constraint if exists profile_activities_status_check;
update profile_activities set status = 'active' where status = 'occasional';
update profile_activities set status = 'wanted' where status = 'thinking';
alter table profile_activities add constraint profile_activities_status_check check (status in ('active', 'wanted', 'inactive'));
alter table profile_activities drop constraint if exists profile_activities_often_check;
alter table profile_activities add constraint profile_activities_often_check
  check (often in ('most_days', 'few_a_week', 'weekly', 'monthly', 'yearly', 'seasonal'));

-- What I'm training for, in priority order: when two clash, the lower position wins. No activity = a gym goal.
create table if not exists profile_goals (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  position     integer not null,
  activity_id  uuid,
  goal         text not null default '',                   -- what I want, in my own words
  due          date,                                       -- null = no date
  lifts        jsonb not null default '[]'::jsonb check (jsonb_typeof(lifts) = 'array'),   -- gym only: [{"exercise": id, "target": 22, "unit": "kg"}]
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (trim(goal) <> ''),
  check (activity_id is null or lifts = '[]'::jsonb),
  -- both columns, so a goal can only point at my own activity; removing the activity removes its goals
  foreign key (user_id, activity_id) references profile_activities (user_id, id) on delete cascade
);
create index if not exists profile_goals_order on profile_goals (user_id, position);
create index if not exists profile_goals_activity on profile_goals (user_id, activity_id);

-- Injuries to protect, sides that are weaker, and improvements: things to build up where nothing hurts.
create table if not exists profile_injuries (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  kind        text not null check (kind in ('injury', 'weaker_side', 'improvement')),
  name        text,
  side        text check (side in ('left', 'right', 'both', 'middle')),
  since       date,                                        -- roughly: the first of the month
  severity    text check (severity in ('mild', 'moderate', 'severe')),
  flares      text check (flares in ('most_days', 'weekly', 'monthly', 'rarely', 'not_any_more')),   -- not_any_more = resolved
  triggers    text[] not null default '{}',
  exercises   text[] not null default '{}',                -- weaker side or improvement: catalogue ids where I notice it
  gap         text check (gap in ('slight', 'clear', 'large')),
  coach       jsonb not null default '{}'::jsonb,          -- joints, muscles and what changes in the plan; only the coach writes this
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (case kind when 'weaker_side' then coalesce(side in ('left', 'right'), false) else coalesce(trim(name), '') <> '' end)
);
create index if not exists profile_injuries_user on profile_injuries (user_id);

-- Researched guides. Nothing in a shared one says who asked for it or anything about them.
create table if not exists guides (
  id          uuid primary key default gen_random_uuid(),
  activity    text not null,                               -- the activity's key
  level       text not null check (level in ('all', 'new', 'casual', 'regular', 'competitive')),   -- all: one guide for everybody. The rest are older ones
  version     integer not null default 1,
  guide       jsonb not null,
  sources     jsonb not null default '[]'::jsonb,
  checked_on  date not null default current_date,
  recheck_on  date,
  created_at  timestamptz not null default now(),
  unique (activity, level, version)
);
-- Only the owner has guides written (tools/guides.py). 2026-12: one guide for every level, and what wrote it, so some can be written again
alter table guides drop constraint if exists guides_level_check;
alter table guides add constraint guides_level_check check (level in ('all', 'new', 'casual', 'regular', 'competitive'));
alter table guides add column if not exists wrote text check (wrote in ('api', 'claude-code'));      -- null = before this was kept
-- user_id: null = the app's, for everyone. Set = only that person's, from before guides were part of the app.
alter table guides add column if not exists user_id uuid references auth.users on delete cascade;
alter table guides drop constraint if exists guides_activity_level_version_key;
create unique index if not exists guides_version on guides (activity, level, version, user_id) nulls not distinct;

-- No longer used: everyone gets the newest guide for what they do (bot/research.py, pick).
alter table profile_activities add column if not exists guide_id uuid references guides on delete set null;

-- Features switched on for one person while they're being tried. Rows are added by hand.
create table if not exists feature_flags (
  user_id     uuid not null references auth.users on delete cascade,
  flag        text not null,
  primary key (user_id, flag)
);
-- Other apps I've connected. Written only by the service that talks to them (supabase/functions); changed_at: my plan changed since.
create table if not exists integrations (
  user_id     uuid not null references auth.users on delete cascade,
  service     text not null check (service in ('google_calendar')),
  status      text not null default 'connected' check (status in ('connected', 'problem')),
  settings    jsonb not null default '{}'::jsonb,
  last_sync   timestamptz,
  error       text,
  changed_at  timestamptz not null default now(),
  sent        jsonb not null default '{}'::jsonb,      -- what was last put there, so a difference is a change of mine
  found       jsonb not null default '{}'::jsonb,      -- events of mine there that aren't in the plan; the coach asks about them
  primary key (user_id, service)
);
-- Their sign-ins, encrypted. No policy and no grants: the app can't read this at all.
create table if not exists integration_secrets (
  user_id     uuid not null references auth.users on delete cascade,
  service     text not null,
  secret      text not null,
  calendar_id text,
  primary key (user_id, service)
);
alter table integration_secrets enable row level security;
revoke all on integration_secrets from anon, authenticated;
grant all on integration_secrets to service_role;
do $$
declare t text;
begin
  foreach t in array array['feature_flags', 'integrations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
create or replace function plan_changed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.integrations set changed_at = now() where user_id = case when tg_op = 'DELETE' then old.user_id else new.user_id end;
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['schedule', 'activities', 'plans', 'profile_activities', 'profile_goals'] loop
    execute format('drop trigger if exists plan_changed on %I', t);
    execute format('create trigger plan_changed after insert or update or delete on %I for each row execute function plan_changed()', t);
  end loop;
end $$;

-- Row level security: each table only shows the signed-in user's own rows.
do $$
declare t text;
begin
  foreach t in array array['profile', 'plans', 'exercises', 'activities', 'daily_metrics', 'sets', 'schedule', 'proposals', 'messages', 'coach_jobs',
                           'profile_activities', 'profile_goals', 'profile_injuries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

-- Signed-in users can read the shared guides and their own, and write none.
alter table guides enable row level security;
drop policy if exists read_guides on guides;
create policy read_guides on guides for select to authenticated using (user_id is null or user_id = (select auth.uid()));
revoke all on guides from anon, authenticated;
grant select on guides to authenticated;

-- The new tables: nothing for signed-out visitors, and the app can't write the columns the coach fills in.
do $$
declare t text; cols text;
begin
  foreach t in array array['profile_activities', 'profile_goals', 'profile_injuries'] loop
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select, delete on %I to authenticated', t);
    select string_agg(quote_ident(column_name), ', ') into cols from information_schema.columns
     where table_schema = 'public' and table_name = t and column_name not in ('coach', 'created_at', 'updated_at');
    execute format('grant insert (%s) on %I to authenticated', cols, t);
    select string_agg(quote_ident(column_name), ', ') into cols from information_schema.columns
     where table_schema = 'public' and table_name = t and column_name not in ('id', 'user_id', 'key', 'coach', 'created_at', 'updated_at');
    execute format('grant update (%s) on %I to authenticated', cols, t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
grant all on guides to service_role;

-- The coach's instructions and reference texts, the same for every user. No policy and no grants: the app can't read this at all,
-- only the secret key can. Each save is a new version, so an old one can be put back (bot/texts.py).
create table if not exists coach_texts (
  name        text not null,
  version     integer not null default 1,
  text        text not null,
  created_at  timestamptz not null default now(),
  primary key (name, version)
);
alter table coach_texts enable row level security;
revoke all on coach_texts from public, anon, authenticated;
grant all on coach_texts to service_role;

-- What each AI call used and cost (bot/usage.py), for the daily limit and the bill. No user on research: a guide is for everyone.
-- Locked like coach_texts.
create table if not exists coach_usage (
  id        bigint generated always as identity primary key,
  user_id   uuid references auth.users on delete cascade,
  at        timestamptz not null default now(),
  kind      text not null,
  model     text not null,
  read      integer not null default 0,
  stored    integer not null default 0,
  reread    integer not null default 0,
  written   integer not null default 0,
  searches  integer not null default 0,
  usd       numeric(10,6) not null default 0,
  ok        boolean not null default true
);
create index if not exists coach_usage_day on coach_usage (user_id, at);
alter table coach_usage enable row level security;
revoke all on coach_usage from public, anon, authenticated;
grant all on coach_usage to service_role;

-- What the coach has to remember about someone between runs: sessions it has looked at, nudges it has sent. Locked like coach_texts.
create table if not exists coach_state (
  user_id   uuid not null references auth.users on delete cascade,
  name      text not null,
  data      jsonb not null,
  primary key (user_id, name)
);
alter table coach_state enable row level security;
revoke all on coach_state from public, anon, authenticated;
grant all on coach_state to service_role;

-- When the coach last looked for work, for "Coach is offline" in the app. Only the database's clock is used, so a phone or server that's
-- a few minutes out doesn't matter. The app can only ask how many seconds ago it was (null: never).
create table if not exists coach_seen (
  one  boolean primary key default true check (one),
  at   timestamptz not null default now()
);
alter table coach_seen enable row level security;
revoke all on coach_seen from public, anon, authenticated;
grant all on coach_seen to service_role;
create or replace function coach_here() returns void language sql set search_path = '' as $$
  insert into public.coach_seen (one, at) values (true, now()) on conflict (one) do update set at = now();
$$;
create or replace function coach_away() returns integer language sql stable security definer set search_path = '' as $$
  select extract(epoch from now() - at)::integer from public.coach_seen;
$$;
revoke all on function coach_here(), coach_away() from public, anon, authenticated;
grant execute on function coach_here() to service_role;
grant execute on function coach_away() to authenticated, service_role;

-- The coach's change to someone's live split, all or nothing. False when the live one is no longer what the change was made from.
create or replace function coach_publish(who uuid, was jsonb, plan jsonb, version text, note text) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.plans p set active = false where p.user_id = who and p.active and p.plan = was;
  if not found then return false; end if;
  insert into public.plans (user_id, version, plan, note, created_by, active) values (who, coach_publish.version, coach_publish.plan, coach_publish.note, 'import', true);
  return true;
end $$;
revoke all on function coach_publish(uuid, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function coach_publish(uuid, jsonb, jsonb, text, text) to service_role;

-- keep updated_at current
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists activities_touch on activities;
create trigger activities_touch before update on activities for each row execute function touch_updated_at();
drop trigger if exists profile_touch on profile;
create trigger profile_touch before update on profile for each row execute function touch_updated_at();
drop trigger if exists profile_activities_touch on profile_activities;
create trigger profile_activities_touch before update on profile_activities for each row execute function touch_updated_at();
drop trigger if exists profile_goals_touch on profile_goals;
create trigger profile_goals_touch before update on profile_goals for each row execute function touch_updated_at();
-- The coach's part describes the rest of the row, so changing the row empties it; an empty one is the coach's cue to fill it in
-- (bot/issues.py). The coach writes `coach` alone, which leaves it be.
create or replace function injury_changed() returns trigger language plpgsql as $$
begin
  if (to_jsonb(new) - 'coach' - 'updated_at') is distinct from (to_jsonb(old) - 'coach' - 'updated_at') then new.coach := '{}'::jsonb; end if;
  return new;
end $$;
drop trigger if exists profile_injuries_changed on profile_injuries;
create trigger profile_injuries_changed before update on profile_injuries for each row execute function injury_changed();
drop trigger if exists profile_injuries_touch on profile_injuries;
create trigger profile_injuries_touch before update on profile_injuries for each row execute function touch_updated_at();
drop trigger if exists daily_metrics_touch on daily_metrics;
create trigger daily_metrics_touch before update on daily_metrics for each row execute function touch_updated_at();

-- Every set points at a catalogue exercise. If the writer didn't say which (an old app, the agent, a typed-in
-- name), match the name on id-slug, name or alias; failing that, add it to the catalogue as my own exercise.
create or replace function slugify(t text) returns text language sql immutable as $$
  select trim(both '-' from regexp_replace(lower(t), '[^a-z0-9]+', '-', 'g')) $$;
create or replace function sets_fill_exercise() returns trigger language plpgsql as $$
declare s text := slugify(new.exercise);
begin
  if new.exercise_id is null then
    select e.id into new.exercise_id from (
        select id, name, aliases, true as own from exercises where user_id = new.user_id
        union all select id, name, aliases, false from shared_exercises) e
     where (e.id = s or lower(e.name) = lower(new.exercise)
            or lower(new.exercise) in (select lower(a) from unnest(e.aliases) a))
     order by (e.id = s) desc, (lower(e.name) = lower(new.exercise)) desc, e.own desc limit 1;
    new.exercise_id := coalesce(new.exercise_id, nullif(s, ''), 'exercise-' || left(md5(new.exercise), 8));
  end if;
  if not exists (select 1 from shared_exercises where id = new.exercise_id) then      -- one I typed in: it joins my own
    insert into exercises (user_id, id, name, source) values (new.user_id, new.exercise_id, new.exercise, 'me')
    on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists sets_fill_exercise on sets;
create trigger sets_fill_exercise before insert or update of exercise, exercise_id on sets
  for each row execute function sets_fill_exercise();

-- The most recent finished session of every exercise, all its sets (the app's "last time" hints).
-- security_invoker: the view runs under the signed-in user's row security, not the owner's.
drop view if exists last_sets;
create view last_sets with (security_invoker = true) as
select s.exercise_id, s.exercise, s.set_no, s.weight_kg, s.reps, s.seconds, a.day, s.user_id
from sets s
join activities a on a.id = s.activity_id and a.status = 'done'
join (select distinct on (s2.user_id, s2.exercise_id) s2.user_id, s2.exercise_id, a2.day
      from sets s2 join activities a2 on a2.id = s2.activity_id and a2.status = 'done'
      order by s2.user_id, s2.exercise_id, a2.day desc) latest
  on latest.user_id = s.user_id and latest.exercise_id = s.exercise_id and latest.day = a.day;

-- tell the API about new tables/views straight away
notify pgrst, 'reload schema';
