"""The suggested changes waiting for the user's tap: one set per conversation, kept on the newest chat job (or session review) that has any.
A new message builds on it: another change is added, one about the same thing replaces the earlier one, and the coach can take some off.
The user accepts or discards the set as a whole.

    {"op": "drop", "change": 2}                 take number 2 off the list ("all": every one)
    {"op": "schedule", ..., "change": 2}        this one instead of number 2
"""
import datetime as dt, json
import sb, topics, weekplan

OPEN = "select=id,input,output&kind=eq.chat&status=eq.done&output->ops=not.is.null&output->>decided=is.null&order=created_at"


def find(topic):
    """(ops, where they are kept): normally one job. Sets from before there was only one are taken together, oldest first."""
    s, r = sb.call("GET", sb.mine("coach_jobs", OPEN))
    if s != 200:
        raise RuntimeError(f"couldn't read the suggested changes: {s}")
    jobs, ops = [j for j in r or [] if topics.of(j["input"]) == topic], []
    kind, _, rid = topic.partition(":")
    if kind == "session":
        s, a = sb.call("GET", sb.mine("activities", f"select=id,data&id=eq.{rid}"))
        review = ((a[0].get("data") or {}).get("review") or {}) if s == 200 and a else {}
        if review.get("ops") and not review.get("decided"):
            ops = merge(ops, review["ops"])
            jobs.insert(0, {"id": rid, "review": True})
    for j in jobs:
        ops = merge(ops, (j.get("output") or {}).get("ops") or [])
    return ops, jobs


def about(op):
    """What a change is about: two about the same thing can't both be on the list."""
    if op["op"] == "schedule":
        return ("planned", op["id"][:8]) if op.get("id") else ("event", op["event"]) if op.get("event") else ("add", str(op["add"]).removeprefix("gym ").strip().lower(), op.get("day"))
    if op["op"] == "set":
        return "set", op["slot"], op["field"]
    if op["op"] == "routine":
        return "routine", op["activity"]
    if op["op"] == "swap":
        return "swap", op["slot"]
    v = op.get("value")
    return ("profile", op.get("path"), json.dumps(v.get("goal") or v.get("name") or v, sort_keys=True) if isinstance(v, dict) else "")


def together(old, new):
    """The newer change, keeping what it doesn't mention: "only 45 min" after "move it to Sunday" is still on Sunday."""
    if old["op"] == new["op"] == "routine" and about(old) == about(new):
        return {**old, **new}                      # a new warm-up keeps the cool-down already on the list
    if old["op"] != "schedule" or new["op"] != "schedule" or old.get("skip") or new.get("skip") or about(old)[0] != about(new)[0] or new.get("event"):
        return new
    return {**{k: old[k] for k in ("day", "part", "mins", "why") if k in old}, **new}


def merge(ops, new):
    """The set after the coach's new changes. Numbers are those of the list it was shown."""
    out, extra = dict(enumerate(ops, 1)), []
    for op in new:
        n = op.get("change")
        op = {k: v for k, v in op.items() if k != "change"}
        if op["op"] == "drop":
            out = {} if n == "all" else {k: v for k, v in out.items() if k != n}
            extra = [] if n == "all" else extra
            continue
        if n not in out:
            n = next((k for k, v in out.items() if about(v) == about(op)), None)
        if n:
            out[n] = together(out[n], op)
            out = {k: v for k, v in out.items() if k == n or about(v) != about(op)}
        else:
            extra = [x for x in extra if about(x) != about(op)] + [op]
    return [*out.values(), *extra]


def fresh(ops, today=None):
    """The set as things are now: (ops, notes on any that can't be done any more)."""
    today = str(today or dt.date.today())
    old = [o for o in ops if o["op"] == "schedule" and not o.get("skip") and not weekplan.stays(o) and (o.get("day") or today) < today]
    ops = [{k: v for k, v in o.items() if k not in ("day", "part")} if o["op"] == "schedule" and weekplan.stays(o) else o for o in ops if o not in old]
    ops, notes = weekplan.fill(ops)
    return ops, [f"(took {o.get('title') or o.get('add')} off the list: that day has passed)" for o in old] + notes


def lines(ops, describe):
    return "\n".join(f"{i}. {describe(o)} {json.dumps({k: v for k, v in o.items() if k not in ('was', 'title', 'why', 'google_id')}, ensure_ascii=False)}" for i, o in enumerate(ops, 1))
