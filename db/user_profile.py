"""A user's profile, from the database (the only copy): the `profile` row (about me, home equipment, and the coach's own
notes) plus their activities, goals and injuries.

    .venv/bin/python db/user_profile.py        # print it the way the coach sees it

load() gives the whole thing as one document, view() the readable version for the coach, and save() writes back only what
changed between two documents. Publishing a plan never touches any of it.
"""
import copy, json, pathlib, re, sys, urllib.parse
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb

TABLES = {"activities": ("profile_activities", "created_at"), "goals": ("profile_goals", "position"), "injuries": ("profile_injuries", "created_at")}
FIELDS = {   # what may be changed; `activity` on a goal stands for activity_id
    "activities": {"name", "status", "often", "days", "months", "level", "details", "garmin_types", "coach"},
    "goals": {"position", "activity", "kind", "title", "measure", "aim", "due", "lifts", "note"},
    "injuries": {"kind", "name", "side", "since", "severity", "flares", "triggers", "exercises", "gap", "coach"}}
HIDE = {"id", "user_id", "activity_id", "created_at", "updated_at"}


class Bad(ValueError):
    pass


def slug(t):
    return re.sub(r"[^a-z0-9]+", "-", str(t).lower()).strip("-")[:40].strip("-")


def ok(label, res):
    s, r = res
    if s >= 300:
        raise RuntimeError(f"Supabase {label}: {s} {r}")
    return r


def load(uid=None, call=None):
    uid, call = uid or sb.user_id(), call or sb.call
    row = ok("read profile", call("GET", sb.mine("profile", "select=data,updated_at", uid)))
    doc = copy.deepcopy(row[0]["data"]) if row else {}
    for k, (table, order) in TABLES.items():
        doc[k] = ok(f"read {table}", call("GET", sb.mine(table, f"select=*&order={order},id", uid)))
    keys = {a["id"]: a["key"] for a in doc["activities"]}
    for g in doc["goals"]:
        g["activity"] = keys.get(g["activity_id"], "gym")
    doc["_updated_at"] = row[0]["updated_at"] if row else None
    return doc


def view(doc):
    """What the coach reads: no ids or timestamps, and nothing that's empty."""
    full = lambda d: {k: v for k, v in d.items() if v not in (None, "", [], {})}
    return full({k: [full({f: v for f, v in x.items() if f not in HIDE}) for x in v] if k in TABLES else v
                 for k, v in doc.items() if not k.startswith("_")})


def changes(old, new):
    """[(table or 'profile', row id or None for a new one, {column: value}, the row's updated_at)]. Raises Bad on anything
    that isn't a field, so a mistyped path is refused instead of quietly lost."""
    keys, out = {a["key"]: a["id"] for a in old["activities"]}, []

    def columns(kind, d):
        extra = set(d) - FIELDS[kind]
        if extra:
            raise Bad(f"can't change {', '.join(sorted(extra))} in {kind}; the fields are {', '.join(sorted(FIELDS[kind]))}")
        d = dict(d)
        if "activity" in d:
            a = d.pop("activity")
            if a not in (None, "gym") and a not in keys:
                raise Bad(f"no activity {a!r} in the profile")
            d["activity_id"] = keys.get(a)
        return d

    for kind, (table, _) in TABLES.items():
        was = {r["id"]: r for r in old[kind]}
        if not isinstance(new.get(kind), list) or set(was) - {r.get("id") for r in new[kind] if isinstance(r, dict)}:
            raise Bad(f"{kind} can't be replaced as a whole; name one and a field")
        for r in new[kind]:
            if not isinstance(r, dict):
                raise Bad(f"each of {kind} is an object with named fields")
            if r.get("id") in was:
                w = was[r["id"]]
                d = {k: v for k, v in r.items() if k not in w or v != w[k]}
                if d:
                    out.append((table, r["id"], columns(kind, d), w["updated_at"]))
            else:
                d = columns(kind, {k: v for k, v in r.items() if k != "key"})
                if kind == "activities":
                    d["key"] = slug(r.get("key") or r.get("name") or "")
                    if not d["key"]:
                        raise Bad("a new activity needs a name")
                    if d["key"] in keys:
                        raise Bad(f"{d['key']} is already in the profile")
                if kind == "goals":
                    d.setdefault("position", max((g["position"] for g in old["goals"]), default=0) + 1)
                out.append((table, None, d, None))
    data = lambda d: {k: v for k, v in d.items() if k not in TABLES and not k.startswith("_")}
    if data(old) != data(new):
        out.append(("profile", None, data(new), old["_updated_at"]))
    return out


def save(old, new, uid=None, call=None):
    """Write what changed. A row edited in the app since `old` was read is left alone, and that's reported."""
    uid, call = uid or sb.user_id(), call or sb.call
    todo = changes(old, new)
    for table, rid, d, seen in todo:
        if table == "profile" and seen is None:
            ok("create profile", call("POST", "/rest/v1/profile", {"user_id": uid, "data": d}, prefer="return=minimal"))
            continue
        if table != "profile" and rid is None:
            ok(f"add to {table}", call("POST", f"/rest/v1/{table}", {**d, "user_id": uid}, prefer="return=minimal"))
            continue
        q = "updated_at=eq." + urllib.parse.quote(seen, safe="") + (f"&id=eq.{rid}" if rid else "")
        r = ok(f"change {table}", call("PATCH", sb.mine(table, q, uid), {"data": d} if table == "profile" else d, prefer="return=representation"))
        if not r:
            raise RuntimeError("the profile was changed in the app at the same time; try again")
    return len(todo)


if __name__ == "__main__":
    print(json.dumps(view(load()), indent=1, ensure_ascii=False))
