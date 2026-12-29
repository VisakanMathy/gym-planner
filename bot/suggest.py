"""Suggestions for you: how to train for each activity, given my goals in order and everything else I do. The coach writes them, for the
activities the app has a guide to; they're kept on the activity (profile_activities.coach.suggestions). Written again when my goals or
activities change, and once a week. They change nothing in the plan: that takes my OK in My week.
"""
import datetime as dt, hashlib, json, re, sys, pathlib, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "db"))
import research, sb, texts

EVERY, SETTLE, WEEK = 60, 600, 7 * 86400         # look once a minute; wait until I've finished editing; then weekly
_next, _tried = {}, {}           # when to look again, for each person; what was tried when


def basis(acts, goals):
    """Changes when a goal or an activity does, not when the coach writes its own notes."""
    a = sorted(json.dumps([x.get(k) for k in ("key", "status", "often", "days", "months", "level", "guide_id")]) for x in acts)
    g = [[x.get(k) for k in ("activity_id", "goal", "due", "lifts")] for x in sorted(goals, key=lambda x: x["position"])]
    return hashlib.sha256(json.dumps([a, g], sort_keys=True).encode()).hexdigest()[:16]


def when(t):
    return dt.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()


def due(acts, goals, now):
    """The activities whose suggestions need writing."""
    b, out = basis(acts, goals), []
    fresh = max([when(x["updated_at"]) for x in [*acts, *goals] if x.get("updated_at")] or [0])
    for a in acts:
        old = (a.get("coach") or {}).get("suggestions")
        if not a.get("guide_id") or a["status"] == "inactive":
            continue
        if not old or now - when(old["at"]) > WEEK or (old.get("basis") != b and now - fresh > SETTLE):
            out.append(a)
    return out


def parse(reply, keys):
    found = json.loads(reply[reply.index("{"):reply.rindex("}") + 1])
    ok = lambda x: isinstance(x, dict) and all(isinstance(x.get(k), str) and x[k].strip() for k in ("title", "text", "why"))
    return {k: [{f: x[f].strip()[:400] for f in ("title", "text", "why")} for x in found[k] if ok(x)][:3] for k in keys if isinstance(found.get(k), list)}


def work(coach, log=print):
    if time.time() < _next.get(sb.user_id(), 0):
        return False
    _next[sb.user_id()] = time.time() + EVERY
    read = {}
    for t in ("profile_activities", "profile_goals"):
        s, read[t] = sb.call("GET", sb.mine(t, "select=*"))
        if s != 200:
            raise RuntimeError(f"Supabase {s}: {read[t]}")
    acts, goals = read["profile_activities"], read["profile_goals"]
    guides = research.get(f"/rest/v1/guides?select=id,user_id,activity,level,version&or=(user_id.is.null,user_id.eq.{sb.user_id()})")
    for a in acts:                                          # a new guide counts as a change too
        a["guide_id"] = (research.pick(guides, a["key"], a.get("level"), sb.user_id()) or {}).get("id")
    todo, b = due(acts, goals, time.time()), basis(acts, goals)
    todo = [a for a in todo if time.time() - _tried.get((a["id"], b), 0) > 3600]        # one that failed waits an hour
    if not todo:
        return False
    for a in todo:
        _tried[(a["id"], b)] = time.time()
    listed = "\n".join(f"- {a['key']}: {a['name']}" for a in todo)
    found = parse(coach(f"{texts.text('suggestions')}\n\nACTIVITIES:\n{listed}", kind="suggestions"), {a["key"] for a in todo})
    at = dt.datetime.now(dt.timezone.utc).isoformat()
    for a in todo:
        if a["key"] in found:
            s, now = sb.call("GET", sb.mine("profile_activities", f"select=coach&id=eq.{a['id']}"))
            if s == 200 and now:
                sb.call("PATCH", sb.mine("profile_activities", f"id=eq.{a['id']}"), {"coach": {**(now[0]["coach"] or {}), "suggestions": {"items": found[a["key"]], "at": at, "basis": b}}})
    log("suggestions written for", ", ".join(found) or "none")
    return True
