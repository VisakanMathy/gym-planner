"""Rule checks after each activity: did the user do a bit too much or too little? No model here; the bot only asks the
coach to word a nudge when a rule fires. Rules come from coach/knowledge (rulebook + running/football guidelines).

findings(activities, sets, today, ..., profile) is pure so it can be tested on fixtures; fetch() reads Supabase.
Each finding has a stable `key`, so the bot sends it once.
"""
import datetime as dt, re

HARD_LABELS = {"TEMPO", "THRESHOLD", "LACTATE_THRESHOLD", "VO2MAX", "ANAEROBIC_CAPACITY", "SPEED", "SPRINT"}
HARD_WORDS = re.compile(r"interval|tempo|threshold|track|fartlek|repeats|\d+\s*x\s*\d+", re.I)
EASY_WORDS = re.compile(r"easy|base|recovery|zone ?2|z2", re.I)
PAIN = re.compile(r"\bpain|hurt|sharp|niggle|tweak|twinge|injur|strain|sprain|swollen|ache", re.I)
NEW_DAYS = 3          # only activities from the last few days can trigger a nudge


def d(x):
    return x if isinstance(x, dt.date) else dt.date.fromisoformat(str(x)[:10])


def g(a):
    return ((a.get("data") or {}).get("garmin")) or {}


def km(a):
    return float(a.get("distance_km") or 0)


def hard_share(a):
    z = [g(a).get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)]
    return (z[3] + z[4]) / sum(z) if sum(z) else 0


def is_hard_run(a):
    return a["type"] == "run" and (g(a).get("trainingEffectLabel") in HARD_LABELS
                                   or bool(HARD_WORDS.search(a.get("title") or "")))


def notes_text(a):
    n = (a.get("data") or {}).get("notes") or {}
    return " ".join(str(v) for v in (n.values() if isinstance(n, dict) else [n]) if v)


LEGS = {"legs", "glutes", "hamstrings"}
LIGHT = {"calves", "core", "mobility", "hips"}      # calf raises, bird dogs and balance work don't make a heavy leg day


def leg_work(plan, exercises):
    """(session keys that are leg days, slot ids of leg lifts), read from the plan so any day name works.
    A leg day has two or more weighted main lifts for legs, glutes or hamstrings."""
    groups = {e["id"]: set(e.get("groups") or []) for e in exercises}
    days, slots = {"lower"}, set()
    for day, ss in plan["days"].items():
        lifts = [s for s in ss if s.get("stage") == "main" and groups.get(s["exercise"], set()) & LEGS
                 and s.get("startW") not in ("bodyweight", "no equipment")]
        slots |= {s["id"] for s in lifts}
        if sum(not groups[s["exercise"]] & LIGHT and "balance" not in s["exercise"] for s in lifts) >= 2:
            days.add(day)
    return days, slots


COMMON = {"sore", "pain", "left", "right", "inner", "outer", "upper", "lower", "side", "strain", "sprain", "tweak", "niggle", "with", "from"}
QUIET_AFTER = {"most_days": 4, "few_a_week": 6, "weekly": 10}         # days without it before a nudge, by how often it's done
OFTEN = {"most_days": "most days", "few_a_week": "2 to 3 times a week", "weekly": "weekly"}


def quiet(acts, today, profile, add):
    """The top goal's activity has gone quiet. Only the top one: chasing every activity would be nagging. A gym goal has the
    no-gym rule above, and an activity done less than weekly, out of season or never logged isn't chased."""
    if not profile or not profile["goals"]:
        return
    import user_profile
    key = profile["goals"][0]["activity"]
    a = next((a for a in profile["activities"] if a["key"] == key), None)
    last = max((d(x["day"]) for x in acts if x["type"] == key), default=None)
    if not a or not last or a["often"] not in QUIET_AFTER or not user_profile.plans_for(profile, key, today):
        return
    if (days := (today - last).days) >= QUIET_AFTER[a["often"]]:
        add(f"no{key}:{last}", "too little", f"No {a['name'].lower()} logged since {last} ({days} days). It's the top goal "
            f"(\"{profile['goals'][0]['goal']}\") and meant to happen {OFTEN[a['often']]}.")


def reviewed(profile, kind):
    """Is a finished activity worth a review? The gym, and activities the week is planned around that have a goal."""
    return kind == "gym" or (any(g["activity"] == kind for g in profile["goals"])
                             and any(a["key"] == kind and a["status"] == "active" for a in profile["activities"]))


def findings(activities, sets, today, leg_days=frozenset({"lower"}), leg_slots=frozenset(), profile=None):
    acts = sorted((a for a in activities if a.get("status", "done") == "done"), key=lambda a: str(a["day"]))
    runs = [a for a in acts if a["type"] == "run"]
    new = [a for a in acts if (today - d(a["day"])).days < NEW_DAYS]
    by_act = {}
    for s in sets:
        by_act.setdefault(s["activity_id"], []).append(s)
    out = []

    def add(key, kind, text):
        out.append({"key": key, "kind": kind, "text": text})

    for a in new:
        day = d(a["day"])
        if a["type"] == "run":
            before = [r for r in runs if r is not a and 0 < (day - d(r["day"])).days <= 30]
            longest = max((km(r) for r in before), default=0)
            if longest >= 3 and km(a) > 1.1 * longest:
                add(f"spike:{a['id']}", "too much",
                    f"{a.get('title') or 'Run'} on {day}: {km(a):.1f} km, more than 10% over the longest run in the "
                    f"previous 30 days ({longest:.1f} km). Running rule 2.")
            this = sum(km(r) for r in runs if 0 <= (day - d(r["day"])).days < 7)
            then = sum(km(r) for r in runs if 14 <= (day - d(r["day"])).days < 21)
            if then >= 5 and this > 1.3 * then:
                add(f"ramp:{day.isocalendar()[:2]}", "too much",
                    f"Running {this:.0f} km in the 7 days to {day} vs {then:.0f} km two weeks earlier: "
                    f"up {100 * (this / then - 1):.0f}%, over the ~30% in two weeks limit. Running rule 3.")
            label = g(a).get("trainingEffectLabel")
            if EASY_WORDS.search(a.get("title") or "") and (label in HARD_LABELS or hard_share(a) > 0.5):
                add(f"easyhard:{a['id']}", "too much",
                    f"{a.get('title')} on {day} was meant to be easy but Garmin rated it {label or 'hard'} "
                    f"({hard_share(a):.0%} of the time in HR zones 4-5). Running rule 1: easy runs stay conversational.")
        if is_hard_run(a) or a["type"] == "football":
            wk = day.isocalendar()[:2]
            same = [x for x in acts if d(x["day"]).isocalendar()[:2] == wk]
            if any(x["type"] == "football" for x in same) and any(is_hard_run(x) for x in same):
                add(f"double:{wk}", "too much",
                    "Football plus a hard run in the same week. Football already counts as the week's hard session "
                    "(Running rule 1, Football rule 1).")
        if a["type"] in ("football", "run") and (a["type"] == "football" or is_hard_run(a)):
            for x in acts:
                gap = (day - d(x["day"])).days
                if x["type"] == "gym" and x.get("session_key") in leg_days and 0 < gap <= 2:
                    add(f"legs48:{x['id']}:{a['id']}", "too much",
                        f"Leg day on {x['day']} was {gap * 24}h before {a.get('title') or a['type']} on {day}. "
                        "Rulebook 5.1: no heavy legs within 48h before football or a key run.")
        if a["type"] == "gym":
            ss = [s for s in by_act.get(a["id"], []) if s.get("reps") is not None]
            rir = [5 if s.get("felt") else s["reps_in_tank"] for s in ss if s.get("felt") or s.get("reps_in_tank") is not None]
            if len(rir) >= 3 and min(rir) >= 4:
                add(f"easygym:{a['id']}", "too little",
                    f"Gym on {day}: every set logged with {min(rir)}+ reps in the tank. Rulebook 2: upper 1-3, lower 2-3; "
                    "time to add weight or reps.")
            zero = sorted({s["exercise"] for s in ss if s.get("reps_in_tank") == 0
                           and (s.get("slot") in leg_slots or a.get("session_key") == "lower"
                                or str(s.get("slot") or "").startswith("lower:"))})
            if zero:
                add(f"failure:{a['id']}", "too much",
                    f"Leg sets taken to failure on {day} ({', '.join(zero)}). Rulebook 1.4: stop legs 2-3 reps short.")
        texts = [notes_text(a)] + [s.get("note") or "" for s in by_act.get(a["id"], [])]
        hit = next((t for t in texts if PAIN.search(t)), None)
        if hit:
            known = [x for x in (profile or {}).get("injuries", []) if x["kind"] == "injury" and any(
                w in hit.lower() for w in re.findall(r"[a-z]{4,}", (x["name"] or "").lower()) if w not in COMMON)]
            add(f"pain:{a['id']}", "check", f"Note on {day}: \"{hit[:120]}\". Rulebook 1.6: never train through sharp pain."
                + "".join(f" Known injury: {x['name']} ({'was resolved, so it may be back' if x['flares'] == 'not_any_more' else x['severity'] or 'severity not given'})."
                          for x in known))

    last_gym = max((d(a["day"]) for a in acts if a["type"] == "gym"), default=None)
    if last_gym and (today - last_gym).days >= 8:
        add(f"nogym:{last_gym}", "too little", f"No gym session since {last_gym} ({(today - last_gym).days} days). "
            "Rulebook 3: strength at least 2 days a week; 1 short session still counts.")
    quiet(acts, today, profile, add)
    return out


def fetch(today, days=35):
    import sb
    since = today - dt.timedelta(days=days)
    s, acts = sb.call("GET", sb.mine("activities", "select=id,day,type,session_key,title,status,distance_km,"
                             f"duration_min,data&day=gte.{since}&status=eq.done&order=day"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {acts}")
    gym = [a["id"] for a in acts if a["type"] == "gym" and (today - d(a["day"])).days < NEW_DAYS]
    sets = []
    if gym:
        s, sets = sb.call("GET", sb.mine("sets", "select=activity_id,slot,exercise,reps,weight_kg,reps_in_tank,felt,note"
                                 f"&activity_id=in.({','.join(gym)})"))
        if s != 200:
            raise RuntimeError(f"Supabase {s}: {sets}")
    return acts, sets
