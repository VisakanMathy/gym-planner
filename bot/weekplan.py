"""What the user has coming up: the planned rows in the schedule table (the app suggests them, schedule.js), for the coach to
read, and the coach's suggested moves, which wait for the user's tap like any other change.

    {"op": "schedule", "id": "3f2a91bc", "day": "2026-12-30", "part": "morning", "why": "..."}     move one
    {"op": "schedule", "id": "3f2a91bc", "skip": true, "why": "..."}                               leave one out
    {"op": "schedule", "add": "swim", "day": "2026-12-31", "part": "lunch", "why": "..."}          a new one
    {"op": "schedule", "id": "3f2a91bc", "mins": 45, "why": "..."}                                 how long the user has (0: no limit)
    {"op": "schedule", "add": "run", "event": "9c01d2ef", "why": "..."}                            an event the user made in Google Calendar; its own time
"""
import datetime as dt, hashlib, json, pathlib, re, sys

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db")]
PARTS = ["morning", "lunch", "afternoon", "evening"]
AHEAD = 21          # days ahead something may be planned
REF = re.compile(r"[0-9a-f]{8}")


def problem(op, today=None):
    """What's wrong with the shape of a schedule op, or None."""
    today = today or dt.date.today()
    if bool(op.get("id")) == bool(op.get("add")):
        return "schedule needs id (one that's planned) or add (a new one)"
    if op.get("id") and not REF.match(str(op["id"])):
        return "schedule id must be one from COMING UP"
    if op.get("skip"):
        return None if op.get("id") else "only something planned can be skipped"
    if op.get("event") is not None:
        return None if op.get("add") and REF.fullmatch(str(op["event"])) else "schedule event goes with add, and must be one from IN GOOGLE CALENDAR"
    if op.get("mins") is not None:
        if not isinstance(op["mins"], int) or isinstance(op["mins"], bool) or not (op["mins"] == 0 or 10 <= op["mins"] <= 300):
            return "schedule mins must be a whole number from 10 to 300, or 0 for no limit"
        if op.get("id") and not op.get("day") and not op.get("part"):
            return None                                  # only the time the user has changes
    if op.get("part") not in PARTS:
        return f"schedule part must be one of {', '.join(PARTS)}"
    try:
        day = dt.date.fromisoformat(str(op.get("day")))
    except ValueError:
        return "schedule day must be a date like 2026-12-30"
    return None if today <= day <= today + dt.timedelta(days=AHEAD) else f"schedule day must be from today to {AHEAD} days ahead"


def monday(day):
    d = dt.date.fromisoformat(day)
    return str(d - dt.timedelta(days=d.weekday()))


def wanted(row, profile):
    """The same rule as the app (schedule.js, belongs): the day is ticked for the activity, or none are and a goal needs it. What the user or the coach added always stays."""
    if row["type"] == "gym" or row["source"] == "me" or not row["slot"] or profile is None:
        return True
    a = next((a for a in profile["activities"] if a["key"] == row["type"]), None)
    if not a or a["status"] != "active":
        return False
    n = row["slot"].split("|")[2]
    if a["days"]:
        return n in a["days"]
    goal = any(g["activity"] == a["key"] and (not g.get("due") or g["due"] >= str(dt.date.today())) for g in profile["goals"])
    return goal and n.isdigit() and int(n) <= {"most_days": 4, "few_a_week": 2, "weekly": 1}.get(a["often"], 0)


def still_open(rows, acts, plan, profile=None):
    """The same rules as the app (schedule.js, doneRows and belongs): not done yet, and still in the split."""
    split, done = (plan.get("split") or {}).get("days") or [], set()
    gap = lambda a, b: abs((dt.date.fromisoformat(a) - dt.date.fromisoformat(b)).days)
    when = lambda t: dt.datetime.fromisoformat(t.replace("Z", "+00:00"))
    for a in acts:
        fits = [r for r in rows if r["id"] not in done and r["type"] == a["type"] and (a["type"] != "gym" or r["session_key"] == a["session_key"])
                and (not r["slot"] or a["day"] >= r["slot"][:10])
                and ((gap(r["day"], a["day"]) <= 6 and when(a["created_at"]) > when(r["created_at"]))
                     or (r["slot"] and r["type"] == "gym" and monday(a["day"]) == r["slot"][:10]))]
        if fits:
            done.add(min(fits, key=lambda r: gap(r["day"], a["day"]))["id"])
    return sorted((r for r in rows if r["id"] not in done and wanted(r, profile) and (r["type"] != "gym" or r["session_key"] in split
                   or (r["source"] == "me" and (r["session_key"] in plan["days"] or r["session_key"] == "custom")))), key=lambda r: (r["day"], PARTS.index(r["part"]) if r["part"] in PARTS else 9))


def rows(today=None):
    import sb
    today = today or dt.date.today()
    s, r = sb.call("GET", sb.mine("schedule", "select=id,day,part,type,session_key,title,slot,source,created_at,mins,start&status=eq.planned"
                                  f"&day=gte.{today}&order=day"))
    if s != 200 or not r:
        return []                                   # also before the table has its new columns
    s, acts = sb.call("GET", sb.mine("activities", f"select=day,type,session_key,created_at&status=eq.done&day=gte.{today - dt.timedelta(days=13)}&order=day"))
    import plans, user_profile
    return still_open(r, acts if s == 200 else [], plans.live(), user_profile.load())


def lines(planned):
    out = []
    for r in planned:
        key = f"gym {r['session_key']}" if r["type"] == "gym" else r["type"]
        out.append(f"- [{r['id'][:8]}] {dt.date.fromisoformat(r['day']):%a %d %b} ({r['day']}), {r['part']}{' at ' + r['start'][:5] if r.get('start') else ''}: {r['title']} ({key})" + (f", {r['mins']} min" if r.get("mins") else "") + (", their choice" if r["source"] == "me" else ""))
    return "\n".join(out)


def ref(event_id):
    return hashlib.sha256(event_id.encode()).hexdigest()[:8]


def calendar():
    """Events the user made in the Training calendar that aren't in the plan, kept by the google-calendar service: {ref: {id, name, day, at, mins}}."""
    import sb
    s, r = sb.call("GET", sb.mine("integrations", "select=found&service=eq.google_calendar"))
    return {ref(k): {**e, "id": k} for k, e in ((r[0].get("found") or {}) if s == 200 and r else {}).items()}


def calendar_lines(events):
    return "\n".join(f"- [{k}] {dt.date.fromisoformat(e['day']):%a %d %b} ({e['day']}) at {e['at']}, {e['mins']} min: {json.dumps(e['name'], ensure_ascii=False)}" for k, e in sorted(events.items(), key=lambda x: (x[1]["day"], x[1]["at"])))


def part_of(at):
    h = int(at[:2])
    return PARTS[0 if h < 12 else 1 if h < 14 else 2 if h < 17 else 3]


def in_calendar():
    """For the coach; empty when there are none or it can't be read."""
    try:
        return calendar_lines(calendar())
    except Exception as e:
        print("calendar events:", e, flush=True)
        return ""


def fill(ops, planned=None, plan=None, activities=None, events=None):
    """Look up what each schedule op is about, so it can be shown and applied. Returns (ops, notes on any dropped)."""
    if not any(o["op"] == "schedule" for o in ops):
        return ops, []
    planned = rows() if planned is None else planned
    if events is None:
        events = calendar() if any(o.get("event") for o in ops) else {}
    if plan is None:
        import plans
        plan = plans.live()
    out, notes = [], []
    moving = [str(o["id"]) for o in ops if o["op"] == "schedule" and o.get("id")]

    def add(o):
        same = lambda r: (r["day"], r["part"], r["type"]) == (o["day"], o["part"], o["type"]) and (o["type"] != "gym" or r["session_key"] == o["add"])
        if not o.get("google_id") and any(same(r) and not any(r["id"].startswith(i) for i in moving) for r in planned):
            notes.append(f"({o['title']} is already planned then, so it isn't added again)")
        else:
            out.append(o)
    for o in ops:
        if o["op"] != "schedule":
            out.append(o)
            continue
        if o.get("id"):
            hit = [r for r in planned if r["id"].startswith(str(o["id"]))]
            if len(hit) != 1:
                notes.append("(skipped a move: that session isn't planned any more)")
                continue
            r = hit[0]
            out.append({**o, "id": r["id"], "title": r["title"], "was": {"day": r["day"], "part": r["part"]}, **({} if o.get("skip") else {"day": o.get("day") or r["day"], "part": o.get("part") or r["part"]})})
            continue
        key = str(o["add"]).removeprefix("gym ").strip()
        if o.get("event"):
            e = events.get(o["event"])
            if not e:
                notes.append("(skipped adding an event: it isn't in Google Calendar any more, or is already in the plan)")
                continue
            o = {**o, "day": e["day"], "part": part_of(e["at"]), "start": e["at"], "mins": e["mins"], "google_id": e["id"]}      # always the event's own time
        if key in plan["days"]:
            add({**o, "add": key, "type": "gym", "title": plan.get("day_labels", {}).get(key, key)})
            continue
        if activities is None:
            import user_profile
            activities = user_profile.load()["activities"]
        a = next((a for a in activities if key.lower() in (a["key"], a["name"].lower())), None)
        if a:
            add({**o, "add": a["key"], "type": a["key"], "title": a["name"]})
        else:
            notes.append(f"(skipped adding {key!r}: not a session or one of your activities)")
    return out, notes


def stays(op):
    """Only how long the user has changes, not when."""
    return bool(op.get("was")) and not op.get("skip") and (op["was"]["day"], op["was"]["part"]) == (op.get("day"), op.get("part"))


def describe(op):
    day = lambda d, p: f"{dt.date.fromisoformat(d):%a %d %b}, {p}"
    why = f" ({op['why']})" if op.get("why") else ""
    name = op.get("title") or op.get("add") or op.get("id")
    long = "" if op.get("mins") is None else f", {op['mins']} min" if op["mins"] else ", no time limit"
    if long and stays(op):
        return f"{name}, {day(op['day'], op['part'])}: {long[2:]}{why}"
    was = f"{day(op['was']['day'], op['was']['part'])} → " if op.get("was") else ""
    return f"{name}: {'skip ' + was.removesuffix(' → ') if op.get('skip') else was + day(op['day'], op['start'] if op.get('google_id') else op['part']) + long}{why}"


def with_parts(ops, parts):
    """The part of the day the user picked in the app, by the op's place in the list. Nothing else from the app counts."""
    parts = parts if isinstance(parts, dict) else {}
    return [{**o, "part": parts[str(i)]} if o.get("op") == "schedule" and not o.get("skip") and not o.get("google_id") and parts.get(str(i)) in PARTS else o for i, o in enumerate(ops)]


def planned_now(ops):
    """{id: row} for what these ops change. Raises when one of them isn't planned any more, before anything is saved."""
    import sb
    ids = {o["id"]: o for o in ops if o.get("id")}
    if not ids:
        return {}
    s, r = sb.call("GET", sb.mine("schedule", f"select=*&status=eq.planned&id=in.({','.join(ids)})"))
    if s != 200:
        raise RuntimeError(f"couldn't read the plan: {s}")
    was = {x["id"]: x for x in r or []}
    for i, o in ids.items():
        if i not in was:
            raise RuntimeError(f"{o.get('title')} isn't planned any more")
    return was


def save(ops):
    """All of them or none: if one can't be saved, those before it are put back."""
    import sb
    was, done, new = planned_now(ops), [], []
    try:
        for o in ops:
            long = {} if o.get("mins") is None else {"mins": o["mins"] or None, "fit": None}
            if not o.get("id"):
                own = o.get("google_id")
                new.append({"user_id": sb.user_id(), "day": o["day"], "part": o["part"], "type": o["type"], "title": o["title"], "session_key": o["add"] if o["type"] == "gym" else None,
                            "details": o.get("why"), "source": "me", "mins": o.get("mins") or None, "start": o["start"] if own else None, "google_id": own})
                continue
            body = {"status": "skipped"} if o.get("skip") else long if long and stays(o) else {"day": o["day"], "part": o["part"], "source": "me", "start": None, "details": o.get("why"), **long}
            s, r = sb.call("PATCH", sb.mine("schedule", f"id=eq.{o['id']}&status=eq.planned"), body, prefer="return=representation")
            if s >= 300:
                raise RuntimeError(f"{s} {r}")
            if not r:
                raise RuntimeError(f"{o.get('title')} isn't planned any more")
            done.append((o["id"], {k: was[o["id"]].get(k) for k in body}))
        if new:                                          # one request, so all of these or none
            s, r = sb.call("POST", "/rest/v1/schedule", new, prefer="return=minimal")
            if s >= 300:
                raise RuntimeError(f"{s} {r}")
    except Exception:
        for i, body in reversed(done):
            sb.call("PATCH", sb.mine("schedule", f"id=eq.{i}"), body, prefer="return=minimal")
        raise
