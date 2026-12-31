"""Plan and profile changes the coach asks for, as a list of small ops.

    {"op": "set", "slot": "upperH:dumbbell-chest-press", "field": "startW", "value": {"now": {"one_dumbbell_kg": 16}, "aim": {"one_dumbbell_kg": 18}}, "why": "..."}
    {"op": "swap", "slot": "lower:nordic-curl", "exercise": "lying-leg-curl", "why": "..."}
    {"op": "profile", "path": "activities.football.days", "value": ["Sat"], "why": "..."}
    {"op": "routine", "activity": "climb", "warmup": [{"exercise": "cat-cow", "detail": "x 10", "why": "..."}]}: the warm-up, extras or cool-down around an activity
    {"op": "schedule", ...}: move, skip or add something coming up (weekplan.py)

Auto (applied straight away, agreed 2026-12-10): `set` on the card fields (prog, tips, cues, startW), i.e. weight/rep
bumps under double progression and card advice. Everything else waits for the user's tap.
Plan ops publish the next version of the person's split (db/plans.py). Profile ops change the profile (db/user_profile.py) and publish nothing.
"""
import copy, datetime as dt, json, pathlib, re, sys, threading, uuid

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
import loads, plans, weekplan

AUTO_FIELDS = {"prog", "tips", "cues", "startW"}
LIST_FIELDS = {"cues", "tips"}                 # bullets on the card
ROUTINE = {"warmup": "warm-up", "main": "main session, besides the activity", "cooldown": "cool-down"}       # the parts around an activity
GATED_FIELDS = {"detail", "rest", "log", "stage"}


class Bad(ValueError):
    pass


def slug(t):
    return re.sub(r"[^a-z0-9]+", "-", str(t).lower()).strip("-")       # same rule as schema.sql


def is_auto(op):
    return op.get("op") == "set" and op.get("field") in AUTO_FIELDS


def own_order(op):
    """Only the user sets the order of the goals: a new goal goes to the bottom, whatever place it was given."""
    if isinstance(op, dict) and op.get("op") == "profile" and op.get("path") == "goals" and isinstance(op.get("value"), dict):
        return {**op, "value": {k: v for k, v in op["value"].items() if k != "position"}}
    return op


def split(ops):
    """(auto, gated) after dropping anything malformed; malformed ops come back as error strings."""
    auto, gated, errors = [], [], []
    for op in ops if isinstance(ops, list) else []:
        op = own_order(op)
        try:
            check_shape(op)
        except Bad as e:
            errors.append(str(e))
            continue
        (auto if is_auto(op) else gated).append(op)
    return auto, gated, errors


def cue_list(v):
    """Cues and tips go on the card as a list. Text is split into sentences; anything else is refused."""
    if isinstance(v, str):
        v = [x.strip() for x in re.split(r"(?<=[.!?])\s+", v) if x.strip()]
    if not isinstance(v, list) or not v or not all(isinstance(x, str) and x.strip() for x in v):
        raise Bad("cues and tips must be a list of short bullets")
    return v


def check_shape(op):
    if not isinstance(op, dict):
        raise Bad(f"not an object: {op!r}")
    kind, n = op.get("op"), op.get("change")
    if n is not None and (not isinstance(n, int) or isinstance(n, bool)) and not (kind == "drop" and n == "all"):
        raise Bad("change must be a number from the list of suggested changes")
    if kind == "drop":
        if n is None:
            raise Bad("drop needs change")
        return
    if kind == "set":
        if not op.get("slot") or op.get("field") not in AUTO_FIELDS | GATED_FIELDS or "value" not in op:
            raise Bad(f"set needs slot, field ({', '.join(sorted(AUTO_FIELDS | GATED_FIELDS))}) and value")
    elif kind == "swap":
        if not op.get("slot") or not op.get("exercise"):
            raise Bad("swap needs slot and exercise")
    elif kind == "profile":
        if not op.get("path") or "value" not in op:
            raise Bad("profile needs path and value")
        if re.match(r"goals\..*\bposition$", str(op["path"])):
            raise Bad("only the user changes the order of the goals, by dragging them in the app")
    elif kind == "schedule":
        if weekplan.problem(op):
            raise Bad(weekplan.problem(op))
    elif kind == "routine":
        parts = [op[p] for p in ROUTINE if p in op]
        if not str(op.get("activity") or "").strip() or not parts:
            raise Bad("routine needs activity, and warmup, main or cooldown")
        if not all(isinstance(p, list) and all(isinstance(x, dict) and x.get("exercise") for x in p) for p in parts):
            raise Bad("every exercise in a routine needs an exercise id")
    elif kind == "plan_draft":
        ses = op.get("sessions")
        if not str(op.get("name") or "").strip() or not isinstance(ses, list) or not ses:
            raise Bad("plan_draft needs name and sessions")
        if op.get("kind") == "session" and len(ses) != 1:
            raise Bad("a plan_draft of kind session has exactly one session")
        for x in ses:
            if not isinstance(x, dict) or not x.get("main"):
                raise Bad("every plan_draft session needs main exercises")
            for stage in ("warmup", "main", "cooldown"):
                if not all(isinstance(e, dict) and slug(e.get("exercise") or "") for e in x.get(stage) or []):
                    raise Bad("every plan_draft exercise needs an exercise id")
    else:
        raise Bad(f"unknown op {kind!r}")


def find_slot(plan, slot_id):
    for slots in plan["days"].values():
        for s in slots:
            if s.get("id") == slot_id:
                return s
    raise Bad(f"no slot {slot_id!r} in the plan")


def set_path(obj, path, value):
    """Dotted path; inside a list, a key picks the item that has that value (activities.football → key == football).
    A path that ends at a list, with an object as the value, adds that object to it."""
    keys = path.split(".")
    for i, k in enumerate(keys):
        last = i == len(keys) - 1
        if isinstance(obj, list):
            hit = [x for x in obj if isinstance(x, dict) and k in [str(v) for v in x.values()]]
            if len(hit) != 1:
                raise Bad(f"{'no' if not hit else 'more than one'} item {k!r} in {'.'.join(keys[:i]) or 'profile'}")
            if last:
                raise Bad("can't replace a whole list item; name a field")
            obj = hit[0]
        elif isinstance(obj, dict):
            if last and isinstance(obj.get(k), list) and isinstance(value, dict):
                obj[k].append(value)
            elif last:
                obj[k] = value
            else:
                obj = obj.setdefault(k, {})
        else:
            raise Bad(f"{'.'.join(keys[:i])} is not an object")


def progression(v, ex):
    """A current progression given as named fields ({"now": {...}, "aim": {...}}), as the stored text for this exercise's load."""
    if not isinstance(v, dict):
        raise Bad(f"the current progression must be named fields, not {v!r}")
    try:
        text = loads.progression(v.get("now"), v.get("aim"), ex.get("load"))
    except (ValueError, TypeError) as e:
        raise Bad(f"{ex.get('id')}: {e}")
    if not text:
        raise Bad(f"{ex.get('id')}: no weight given")
    return text


def apply_ops(ops, plan, exercises, profile):
    """Pure: returns new (plan, profile) or raises Bad. Nothing touches disk."""
    plan, profile = copy.deepcopy(plan), copy.deepcopy(profile)
    ids = {e["id"]: e for e in exercises}
    for op in ops:
        op = own_order(op)
        check_shape(op)
        if op["op"] in ("plan_draft", "schedule", "routine"):
            continue                            # a draft goes to the app's My splits, a move to the schedule; neither touches the live plan
        if op["op"] == "set":
            s = find_slot(plan, op["slot"])
            s[op["field"]] = (progression(op["value"], ids.get(s["exercise"]) or {}) if op["field"] == "startW"
                              else cue_list(op["value"]) if op["field"] in LIST_FIELDS else op["value"])
        elif op["op"] == "swap":
            if op["exercise"] not in ids:
                raise Bad(f"no exercise {op['exercise']!r} in the catalogue")
            s = find_slot(plan, op["slot"])
            s["exercise"] = op["exercise"]
            for k in ("prog", "tips", "startW", "cues"):
                s.pop(k, None)                  # tips were about the old exercise
            if "prog" in op:
                s["prog"] = op["prog"]
            if op.get("tips"):
                s["tips"] = cue_list(op["tips"])
        else:
            set_path(profile, op["path"], op["value"])
    return plan, profile


def describe(op):
    why = f" ({op['why']})" if op.get("why") else ""
    if op["op"] == "set":
        if op["field"] == "startW" and isinstance(op["value"], dict):
            parts = [f"{w} " + ", ".join(f"{k.replace('_kg', '').replace('_', ' ')} {x:g}kg" if isinstance(x, (int, float)) else f"{x} {k}" for k, x in (op["value"].get(w) or {}).items())
                     for w in ("now", "aim") if op["value"].get(w)]
            return f"{op['slot']} current progression: {', '.join(parts)}{why}"
        v = op["value"] if isinstance(op["value"], str) else json.dumps(op["value"], ensure_ascii=False)
        return f"{op['slot']} {op['field']}: {v[:160]}{why}"
    if op["op"] == "swap":
        return f"{op['slot']}: swap to {op['exercise']}{why}"
    if op["op"] == "schedule":
        return weekplan.describe(op)
    if op["op"] == "routine":
        row = lambda x: f"{str(x['exercise']).replace('-', ' ')} {x.get('detail') or ''}".strip()
        return f"{str(op['activity']).replace('-', ' ').capitalize()} " + "; ".join(f"{name}: {', '.join(map(row, op[p])) or 'none'}" for p, name in ROUTINE.items() if p in op) + why
    if op["op"] == "plan_draft":
        return f"draft split: {op['name']} ({len(op['sessions'])} sessions)"
    if op["path"] in ("goals", "injuries") and isinstance(op["value"], dict):
        return f"new {'goal' if op['path'] == 'goals' else 'injury or improvement'}: {op['value'].get('goal') or op['value'].get('name')}{why}"
    return f"profile {op['path']} = {json.dumps(op['value'], ensure_ascii=False)[:160]}{why}"


LOCK = threading.RLock()        # chat and the other jobs run side by side; only one may publish at a time


def commit(ops, note, *, dry=False):
    """Apply the ops. Returns the new plan version (the would-be one when dry), or None when only the profile or the week changed."""
    around = [o for o in ops if o.get("op") == "routine"]
    week, ops = [o for o in ops if o.get("op") == "schedule"], [o for o in ops if o.get("op") not in ("schedule", "routine")]
    rows = new_routines(around) if around else []       # refused here if an exercise or activity isn't real, before anything is saved
    if week and not dry:
        weekplan.planned_now(week)                  # all of it can be done, or none of it is
    version = commit_plan(ops, note, dry=dry) if ops else None
    if rows and not dry:
        save_routines(rows)
    if week and not dry:
        try:
            weekplan.save(week)
        except Exception as e:
            raise RuntimeError(f"the other changes are saved, but the week isn't: {e}") if ops else e
    return version


def new_routines(ops):
    """[(activity id, its routine with these parts replaced)]. A part that isn't sent stays as it is."""
    import sb
    s, acts = sb.call("GET", sb.mine("profile_activities", "select=id,key,routine"))
    if s != 200:
        raise RuntimeError(f"couldn't read the activities: {s}")
    ids, acts, out = {e["id"]: e for e in plans.exercises()}, {a["key"]: a for a in acts}, {}
    for op in ops:
        a = acts.get(op["activity"])
        if not a:
            raise Bad(f"no activity {op['activity']!r} in the profile")
        now = out.get(a["id"]) or a.get("routine") or {}
        new = {p: now.get(p) or [] for p in ROUTINE}
        for p in ROUTINE:
            if p not in op:
                continue
            old = {x["exercise"]: x for x in now.get(p) or []}
            bad = [x["exercise"] for x in op[p] if x["exercise"] not in ids and x["exercise"] not in old]
            if bad:
                raise Bad(f"no exercise {bad[0]!r} in the catalogue")
            new[p] = [{**old.get(x["exercise"], {}), "exercise": x["exercise"], **{f: str(x[f])[:n] for f, n in (("detail", 60), ("why", 160)) if x.get(f)},
                       **({"startW": progression(x["weight"], ids.get(x["exercise"]) or {})} if p == "main" and x.get("weight") else {})} for x in op[p]]
        out[a["id"]] = {**now, **new, "at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")}
    return list(out.items())


def save_routines(rows):
    import sb
    for rid, routine in rows:
        s, r = sb.call("PATCH", sb.mine("profile_activities", f"id=eq.{rid}"), {"routine": routine}, prefer="return=minimal")
        if s >= 300:
            raise RuntimeError(f"the activity session isn't saved: {s} {r}")


def saved(version, ops):
    """What to tell the user once commit has worked."""
    if version:
        return f"✅ Done. Plan is now {version}."
    if any(o.get("op") == "routine" for o in ops):
        return "✅ Done. Your activity session is updated." if len(ops) == 1 else "✅ Done. All of it is updated."
    return "✅ Done. Your week is updated." if any(o.get("op") == "schedule" for o in ops) else "✅ Done. Your profile is updated."


def commit_plan(ops, note, *, dry):
    import user_profile
    with LOCK:
        plan, exercises = plans.live(), plans.exercises()
        about_me = any(o.get("op") == "profile" for o in ops)
        profile = user_profile.load() if about_me else {}
        new_plan, new_profile = apply_ops(ops, plan, exercises, profile)
        if about_me:
            try:
                user_profile.changes(profile, new_profile)      # refuse a bad field before anything is published
            except user_profile.Bad as e:
                raise Bad(str(e))
        replan = any(o.get("op") != "profile" for o in ops)
        if dry:
            return plans.next_version(plans.version()) if replan else None
        if about_me:
            user_profile.save(profile, new_profile)
        try:
            version = plans.publish(new_plan, plan, note) if replan else None
        except Exception as e:
            raise RuntimeError(f"the profile change is saved, but the plan change isn't: {e}") if about_me else e
    keep, new = stale_alternates(ops)
    ask_alternates(keep, keep=True)
    ask_alternates(new, keep=False)
    return version


def stale_alternates(ops):
    """Slots whose alternates no longer match: (same alternates, new numbers), (a different main exercise, so new ones)."""
    new = {o["slot"] for o in ops if o["op"] == "swap"}
    keep = {o["slot"] for o in ops if o["op"] == "set" and o["field"] in ("startW", "detail")} - new
    return sorted(keep), sorted(new)


def ask_alternates(slots, keep):
    """Leave the job for the bot's app-jobs loop, so whoever made the change doesn't wait for it."""
    if not slots:
        return
    import sb
    s, r = sb.call("POST", "/rest/v1/coach_jobs", {"user_id": sb.user_id(), "kind": "alternates", "input": {"slots": list(slots), "keep": keep}},
                   prefer="return=minimal")
    if s >= 300:
        print("couldn't queue the alternates:", s, r, flush=True)


def put_alternates(plan, found):
    """Pure: found = {slot id: (main exercise it was made for, [alternates])}. Returns how many slots changed."""
    n = 0
    for slots in plan["days"].values():
        for s in slots:
            ex, alts = found.get(s["id"], (None, None))
            if alts and s["exercise"] == ex and s.get("alts") != alts:
                s["alts"], n = alts, n + 1
    return n


def save_alternates(found):
    with LOCK:
        plan = plans.live()
        was = copy.deepcopy(plan)
        n = put_alternates(plan, found)
        return (plans.publish(plan, was, f"coach: alternates for {n} exercises") if n else None), n


def draft_plan(op, exercises, live):
    """A plan_draft op as a draft split in the app's format (the same shape as the live one)."""
    names, types = {e["id"]: e["name"] for e in exercises}, {e["id"]: e for e in exercises}
    slots = {(s["stage"], s["exercise"]): s for ss in live["days"].values() for s in ss}
    days, labels = {}, {}
    run = uuid.uuid4().hex[:6]                  # day keys end up on saved sessions, so two drafts never share one
    for i, ses in enumerate(op["sessions"], 1):
        k = f"day-{run}-{i}"
        days[k] = []
        if str(ses.get("name") or "").strip():
            labels[k] = ses["name"].strip()
        for stage in ("warmup", "main", "cooldown"):
            for x in ses.get(stage) or []:
                ex = slug(x["exercise"])
                was = slots.get((stage, ex), {})
                s = {"id": f"{k}:{ex}", "stage": stage, "exercise": ex, "detail": str(x.get("detail") or was.get("detail") or ""),
                     "log": was.get("log", stage == "main")}
                n = 2
                while any(o["id"] == s["id"] for o in days[k]):
                    s["id"], n = f"{k}:{ex}-{n}", n + 1
                if ex not in names:
                    s["name"] = x["exercise"]   # new to the catalogue; publishing the draft adds it
                if x.get("tip"):
                    s["prog"] = str(x["tip"])
                if x.get("tips"):
                    s["tips"] = cue_list(x["tips"])
                if isinstance(x.get("weight"), dict) and any(x["weight"].values()):
                    s["startW"] = progression(x["weight"], types.get(ex) or {})
                for f in ("alts", "rest"):
                    if was.get(f):
                        s[f] = copy.deepcopy(was[f])
                days[k].append(s)
    one = op.get("kind") == "session"               # one additional session (like Morning), alongside any split
    return {**({"kind": "session"} if one else {}), "name": op["name"].strip(), "goal": "" if one else str(op.get("goal") or "").strip(),
            "days": days, "day_order": list(days), "day_labels": {} if one else labels, "stage_labels": live.get("stage_labels", {}),
            "edited_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")}


def save_draft(op):
    """Put the coach's draft into the app (tagged as the coach's: created_by agent). The live plan isn't touched."""
    put_draft(draft_plan(op, plans.exercises(), plans.live()))


def put_draft(plan):
    """Saves a plan in the draft format, and gives back its id."""
    import sb
    s, r = sb.call("POST", "/rest/v1/plans", {"user_id": sb.user_id(), "version": "draft", "active": False, "created_by": "agent",
                                              "plan": plan}, prefer="return=representation")
    if s >= 300:
        raise RuntimeError(f"{s} {r}")
    return r[0]["id"]
