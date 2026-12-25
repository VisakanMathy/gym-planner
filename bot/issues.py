"""The coach's part of each injury and improvement: joints, muscles, and what it means for the plan. Shown in the app under
"Added by the coach" and read back by the coach. Whenever a row is added or changed its `coach` is empty (schema.sql), so this
needs no request from the app: the bot looks for empty ones and fills them in, all in one call.
"""
import json, re, time, urllib.parse
import plans, sb, texts

EVERY, TRIES = 20, 3           # seconds between looks; how often one version of a row is attempted before a restart
_next, _tried = {}, {}         # when to look again, for each person; how often a row was tried

# These two don't depend on the model: agreed 21 Dec 2026.
SEVERE = "Nothing that loads it. See a professional before training it."
SETTLED = "No change while it stays settled."


def describe(x, names):
    if x["kind"] == "injury":
        bits = [f"injury \"{x['name']}\"", x["side"] and f"side: {x['side']}", x["since"] and f"since about {x['since'][:7]}",
                x["severity"] and f"severity: {x['severity']}", x["flares"] and f"flares up: {x['flares'].replace('_', ' ')}",
                x["triggers"] and "set off by: " + ", ".join(x["triggers"])]
    else:
        bits = [f"weaker {x['side']} side" if x["kind"] == "weaker_side" else f"improvement \"{x['name']}\" (nothing hurts)",
                x["gap"] and f"gap: {x['gap']}", x["exercises"] and "noticed on: " + ", ".join(names.get(e, e) for e in x["exercises"])]
    return ", ".join(b for b in bits if b)


def parse(reply, rows):
    """{row id: the coach's part}, checked. What a severe or a settled injury means for the plan is fixed, not the model's call."""
    m = re.search(r"\[.*\]", reply, re.S)
    out = {}
    for r in json.loads(m.group(0)) if m else []:
        n = r.get("n") if isinstance(r, dict) else None
        if not isinstance(n, int) or not 1 <= n <= len(rows):
            continue
        x, c = rows[n - 1], {k: " ".join(str(r.get(k) or "").split())[:size] for k, size in (("joints", 80), ("muscles", 120), ("plan", 260))}
        if x["kind"] == "injury":
            c["plan"] = SETTLED if x["flares"] == "not_any_more" else SEVERE if x["severity"] == "severe" else c["plan"]
        if all(c.values()):
            out[x["id"]] = c
    return out


def work(coach, log=print):
    """Fill in the empty ones, if there are any. True when something was done."""
    if time.time() < _next.get(sb.user_id(), 0):
        return False
    _next[sb.user_id()] = time.time() + EVERY
    s, rows = sb.call("GET", sb.mine("profile_injuries", "select=*&coach=eq.%7B%7D&order=created_at&limit=10"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {rows}")
    rows = [x for x in rows if _tried.get((x["id"], x["updated_at"]), 0) < TRIES]
    if not rows:
        return False
    for x in rows:
        _tried[(x["id"], x["updated_at"])] = _tried.get((x["id"], x["updated_at"]), 0) + 1
    names = {e["id"]: e["name"] for e in plans.exercises()}
    items = "\n".join(f"{n}. {describe(x, names)}" for n, x in enumerate(rows, 1))
    try:
        found = parse(coach(f"{texts.text('injuries')}\n\nITEMS:\n{items}", kind="injury notes"), rows)
    except Exception as e:
        log("injury notes failed:", e)
        return False
    done = 0
    for x in rows:
        if x["id"] in found:                           # only if the row is still what was described
            seen = urllib.parse.quote(x["updated_at"], safe="")
            s, r = sb.call("PATCH", sb.mine("profile_injuries", f"id=eq.{x['id']}&updated_at=eq.{seen}"), {"coach": found[x["id"]]},
                           prefer="return=representation")
            done += s == 200 and bool(r)
    log(f"injury notes: {done} of {len(rows)} filled in")
    return done > 0
