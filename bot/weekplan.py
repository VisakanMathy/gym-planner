"""What Vis has coming up: the planned rows in the schedule table (the app suggests them, schedule.js), for the coach to
read, and the coach's suggested moves, which wait for Vis's tap like any other change.

    {"op": "schedule", "id": "3f2a91bc", "day": "2026-12-30", "part": "morning", "why": "..."}     move one
    {"op": "schedule", "id": "3f2a91bc", "skip": true, "why": "..."}                               leave one out
    {"op": "schedule", "add": "swim", "day": "2026-12-31", "part": "lunch", "why": "..."}          a new one
"""
import datetime as dt, json, pathlib, re, sys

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
    """The same rule as the app (schedule.js, belongs): the day is ticked for the activity, or none are and a goal needs it. What Vis or the coach added always stays."""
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
    s, r = sb.call("GET", sb.mine("schedule", "select=id,day,part,type,session_key,title,slot,source,created_at&status=eq.planned"
                                  f"&day=gte.{today}&order=day"))
    if s != 200 or not r:
        return []                                   # also before the table has its new columns
    s, acts = sb.call("GET", sb.mine("activities", f"select=day,type,session_key,created_at&status=eq.done&day=gte.{today - dt.timedelta(days=13)}&order=day"))
    import user_profile
    return still_open(r, acts if s == 200 else [], json.loads((REPO / "plan.json").read_text()), user_profile.load())


def lines(planned):
    out = []
    for r in planned:
        key = f"gym {r['session_key']}" if r["type"] == "gym" else r["type"]
        out.append(f"- [{r['id'][:8]}] {dt.date.fromisoformat(r['day']):%a %d %b} ({r['day']}), {r['part']}: {r['title']} ({key})" + (", Vis chose this" if r["source"] == "me" else ""))
    return "\n".join(out)


def coming_up(today=None):
    """For the coach's prompt; empty when nothing is planned or it can't be read."""
    try:
        got = lines(rows(today))
    except Exception as e:
        print("coming up:", e, flush=True)
        return ""
    return f"\n\n=== COMING UP (what the app has planned; [id] is for schedule ops) ===\n{got}" if got else ""


def fill(ops, planned=None, plan=None, activities=None):
    """Look up what each schedule op is about, so it can be shown and applied. Returns (ops, notes on any dropped)."""
    if not any(o["op"] == "schedule" for o in ops):
        return ops, []
    planned = rows() if planned is None else planned
    plan = plan or json.loads((REPO / "plan.json").read_text())
    out, notes = [], []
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
            out.append({**o, "id": r["id"], "title": r["title"], "was": {"day": r["day"], "part": r["part"]}})
            continue
        key = str(o["add"]).removeprefix("gym ").strip()
        if key in plan["days"]:
            out.append({**o, "add": key, "type": "gym", "title": plan.get("day_labels", {}).get(key, key)})
            continue
        if activities is None:
            import user_profile
            activities = user_profile.load()["activities"]
        a = next((a for a in activities if key.lower() in (a["key"], a["name"].lower())), None)
        if a:
            out.append({**o, "add": a["key"], "type": a["key"], "title": a["name"]})
        else:
            notes.append(f"(skipped adding {key!r}: not a session or one of your activities)")
    return out, notes


def describe(op):
    day = lambda d, p: f"{dt.date.fromisoformat(d):%a %d %b}, {p}"
    why = f" ({op['why']})" if op.get("why") else ""
    name = op.get("title") or op.get("add") or op.get("id")
    was = f"{day(op['was']['day'], op['was']['part'])} → " if op.get("was") else ""
    return f"{name}: {'skip ' + was.removesuffix(' → ') if op.get('skip') else was + day(op['day'], op['part'])}{why}"


def with_parts(ops, parts):
    """The part of the day Vis picked in the app, by the op's place in the list. Nothing else from the app counts."""
    parts = parts if isinstance(parts, dict) else {}
    return [{**o, "part": parts[str(i)]} if o.get("op") == "schedule" and not o.get("skip") and parts.get(str(i)) in PARTS else o for i, o in enumerate(ops)]


def save(ops):
    import sb
    for o in ops:
        if o.get("id"):
            body = {"status": "skipped"} if o.get("skip") else {"day": o["day"], "part": o["part"], "source": "me", "details": o.get("why")}
            s, r = sb.call("PATCH", sb.mine("schedule", f"id=eq.{o['id']}&status=eq.planned"), body, prefer="return=representation")
            if s == 200 and not r:
                raise RuntimeError(f"{o.get('title')} isn't planned any more")
        else:
            s, r = sb.call("POST", "/rest/v1/schedule", {"user_id": sb.user_id(), "day": o["day"], "part": o["part"], "type": o["type"], "title": o["title"],
                           "session_key": o["add"] if o["type"] == "gym" else None, "details": o.get("why"), "source": "me"}, prefer="return=minimal")
        if s >= 300:
            raise RuntimeError(f"{s} {r}")
