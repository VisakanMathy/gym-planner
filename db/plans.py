"""One person's live split and exercises, straight from the database: it's the only copy, and they can change it in the app at any time.
Every version stays in `plans`, so an old one can be put back.
"""
import copy, re
import sb

FIELDS = ("id", "aliases", "source", "name", "target", "imgs", "caps", "cues", "vid", "yt", "svgs", "groups", "measure", "per", "load")
NONE = {"days": {}, "day_order": [], "day_labels": {}, "stage_labels": {}}          # someone who hasn't made a split yet


def rows(table, query):
    s, r = sb.call("GET", sb.mine(table, query))
    if s != 200:
        raise RuntimeError(f"couldn't read {table}: {s}")
    return r


def live():
    r = rows("plans", "select=plan&active=is.true")
    return r[0]["plan"] if r else copy.deepcopy(NONE)


def shared_exercises():
    """The list everyone has. For anything other people will see, such as a guide, use this one."""
    s, r = sb.call("GET", f"/rest/v1/shared_exercises?select={','.join(f for f in FIELDS if f != 'source')}&order=id&limit=1000")
    if s != 200:
        raise RuntimeError(f"couldn't read shared_exercises: {s}")
    return [{**e, "source": "shared"} for e in r]


def exercises():
    """The shared list and the ones they've added. Where both have the same id, theirs is used."""
    both = {e["id"]: e for e in [*shared_exercises(), *rows("exercises", f"select={','.join(FIELDS)}&order=id")]}
    return [both[i] for i in sorted(both)]


def next_version(active):
    m = re.match(r"v(\d+)\.(\d+)\.(\d+)", active or "")
    v = tuple(int(x) for x in m.groups()) if m else (0, 0, 0)
    return "v3.6.0" if v < (3, 6, 0) else f"v{v[0]}.{v[1]}.{v[2] + 1}"


def version():
    r = rows("plans", "select=version&active=is.true")
    return r[0]["version"] if r else None


def publish(plan, was, note):
    """Makes it the next live version, in one step in the database. Refused when the live split is no longer the one it was made from."""
    v = next_version(version())
    s, r = sb.call("POST", "/rest/v1/rpc/coach_publish", {"who": sb.user_id(), "was": was, "plan": plan, "version": v, "note": note[:300]})
    if s != 200:
        raise RuntimeError(f"couldn't save the split: {s}")
    if not r:
        raise RuntimeError("the split was changed in the app at the same time; try again")
    return v


def state(name, default):
    """What the coach has to remember about someone, such as the nudges it has sent. Raises when it can't be read, so nothing is done twice."""
    r = rows("coach_state", f"select=data&name=eq.{name}")
    return r[0]["data"] if r else default


def keep(name, data):
    s, r = sb.call("POST", "/rest/v1/coach_state?on_conflict=user_id,name", {"user_id": sb.user_id(), "name": name, "data": data},
                   prefer="resolution=merge-duplicates,return=minimal")
    if s not in (200, 201):
        raise RuntimeError(f"couldn't save {name}: {s}")
