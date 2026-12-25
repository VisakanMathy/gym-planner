"""A planned session fitted to the time I have that day (schedule.mins, set in the app or by the coach). For a gym session: which exercises
stay and how many sets; for a run or anything else: what to do in that time. Kept on the planned row (schedule.fit), so the split
itself never changes. Like the injury notes, nothing asks for it: the bot looks for rows whose limit has no fit yet, or an old one.
"""
import datetime as dt, hashlib, json, re, time
import plans, sb, texts

EVERY, TRIES = 8, 2
_next, _failed = {}, {}                       # when to look again, for each person; what failed when

def sets_of(detail):
    m = re.match(r"\s*(\d+)\s*(?:x|rounds)\b", detail or "")
    return int(m[1]) if m else None


def seconds(slot, sets=None):
    """Roughly how long one exercise takes: the sets, the rests and getting to it."""
    d, main = slot.get("detail") or "", slot.get("stage") == "main"
    n = sets or sets_of(d) or 1
    nums = [int(x) for x in re.findall(r"\d+", re.sub(r"^\s*\d+\s*(x|rounds of)\s*(?=\d)", "", d))] or [10]
    amount = nums[1] if len(nums) > 1 and "-" in d else nums[0]
    one = amount * 60 if "min" in d else amount if "sec" in d else amount * 4
    if re.search(r"each|per (side|leg|arm)", d):
        one *= 2
    return n * one + (n - 1) * (slot.get("rest") or (75 if main else 10)) + (75 if main else 15)


def minutes(slots, keep=None):
    keep = {s["id"]: None for s in slots} if keep is None else keep
    return sum(seconds(s, keep[s["id"]]) for s in slots if s["id"] in keep) / 60


def pace(slots, usual):
    """How my real sessions compare with the estimate, within reason."""
    return min(1.5, max(0.7, usual / minutes(slots))) if usual and slots else 1.0


def basis(row, slots):
    return hashlib.sha256(json.dumps([row["mins"], row["type"], [[s["id"], s.get("exercise"), s.get("detail")] for s in slots]]).encode()).hexdigest()[:12]


def slots_for(row, plan):
    return plan["days"].get(row["session_key"]) or [] if row["type"] == "gym" else []


def due(rows, plan):
    return [r for r in rows if r.get("mins") and (r.get("fit") or {}).get("basis") != basis(r, slots_for(r, plan))]


def parse(reply, slots):
    """({slot: sets or None}, note), only with exercises and set counts that make sense."""
    x = json.loads(reply[reply.index("{"):reply.rindex("}") + 1])
    note = str(x.get("note") or "").strip()[:300]
    if not note:
        raise ValueError("no note")
    if not slots:
        return None, note
    have, keep = {s["id"]: s for s in slots}, {}
    for k in x.get("keep") or []:
        s = have.get(k.get("slot"))
        if not s:
            raise ValueError(f"{k.get('slot')} isn't in this session")
        n = sets_of(s.get("detail"))
        want = k.get("sets")
        keep[s["id"]] = min(max(1, want), n + 1) if n and isinstance(want, int) and want != n else None
    if not any(have[i].get("stage") == "main" for i in keep) and any(s.get("stage") == "main" for s in slots):
        raise ValueError("at least one main exercise has to stay")
    return keep, note


def ask(row, slots, scale):
    day = f"{dt.date.fromisoformat(row['day']):%a %d %b}, {row.get('part') or ''}"
    out = [texts.text("fit"), texts.text("fit-gym" if slots else "fit-other"), f"\nSESSION: {row['title']} on {day}. TIME: {row['mins']} minutes."]
    if row.get("details"):
        out.append(f"Planned as: {row['details']}")
    if slots:
        out.append(f"In full it takes about {minutes(slots) * scale:.0f} minutes. Minutes for each exercise at its planned sets, rests included:")
        out += [f"- {s['id']} | {s.get('stage')} | {s.get('exercise')} | {s.get('detail') or ''} | {seconds(s) * scale / 60:.1f} min" for s in slots]
    return "\n".join(out)


def fit(row, slots, usual, coach):
    """The coach's version, sent back once if it doesn't fit the time."""
    scale, extra = pace(slots, usual), ""
    for _ in range(TRIES):
        reply = coach(f"{ask(row, slots, scale)}{extra}", kind="fit to time")
        try:
            keep, note = parse(reply, slots)
        except (ValueError, AttributeError, TypeError) as e:
            extra = f"\n\nYour last answer couldn't be used: {e}. Reply again."
            continue
        took = minutes(slots, keep) * scale if slots else 0
        if took <= row["mins"] * 1.08 + 1:
            return {"note": note, **({"keep": keep, "about": round(took)} if slots else {})}
        extra = f"\n\nYour last answer takes about {took:.0f} minutes, over the {row['mins']}. Cut more. It was: {reply[-1500:]}"
    raise ValueError("it didn't fit the time")


def work(coach, log=print):
    """Fit one session, if any needs it. True when something was done."""
    if time.time() < _next.get(sb.user_id(), 0):
        return False
    _next[sb.user_id()] = time.time() + EVERY
    s, rows = sb.call("GET", sb.mine("schedule", f"select=*&status=eq.planned&mins=not.is.null&day=gte.{dt.date.today()}&order=day&limit=30"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {rows}")
    if not rows:
        return False
    live = plans.live()
    todo = [r for r in due(rows, live) if time.time() - _failed.get((r["id"], r["mins"]), 0) > 600]
    if not todo:
        return False
    row = todo[0]
    slots = slots_for(row, live)
    q = f"&session_key=eq.{row['session_key']}" if row["type"] == "gym" else ""
    s, did = sb.call("GET", sb.mine("activities", f"select=duration_min,data&status=eq.done&type=eq.{row['type']}{q}&duration_min=not.is.null&order=day.desc&limit=8"))
    took = sorted(float(a["duration_min"]) for a in did if not (a.get("data") or {}).get("fit")) if s == 200 else []
    try:
        got = fit(row, slots, took[len(took) // 2] if took else None, coach)
    except Exception as e:
        log("fit to time failed:", e)
        _failed[(row["id"], row["mins"])] = time.time()
        got = {"failed": True}
    body = {**got, "mins": row["mins"], **({} if got.get("failed") else {"basis": basis(row, slots)})}
    sb.call("PATCH", sb.mine("schedule", f"id=eq.{row['id']}&mins=eq.{row['mins']}"), {"fit": body})      # unless I've changed the time since
    log("fitted:", row["title"], row["day"], f"{row['mins']} min", "failed" if got.get("failed") else "")
    return True
