"""Bring plan.json in line with the live plan. The app can publish a draft, so Supabase is the truth, not this Mac.

    .venv/bin/python db/pull_plan.py      # prints what it did

If the live plan differs, plan.json and exercises.json are backed up to original/ first, then plan.json is replaced
and exercises typed in on the phone are added to exercises.json. Only for work on the owner's plan by hand: the coach reads the database (plans.py).
"""
import datetime as dt, json, pathlib, shutil, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
FIELDS = ("id", "aliases", "source", "name", "target", "imgs", "caps", "cues", "vid", "yt", "svgs", "groups", "measure", "per", "load")


def used_ids(plan):
    return {r["exercise"] for slots in plan["days"].values() for s in slots for r in [s, *s.get("alts", [])]}


def pull(repo=None, call=None, uid=None):
    """Returns the version it pulled in, or None when plan.json was already the live plan."""
    import sb
    repo, call, uid = repo or sb.HERE, call or sb.call, uid or sb.user_id()
    s, r = call("GET", sb.mine("plans", "select=version,plan&active=is.true", uid))
    if s != 200 or not r:
        raise RuntimeError(f"couldn't read the live plan: {s} {r}")
    live, pf, ef = r[0]["plan"], repo / "plan.json", repo / "exercises.json"
    if json.loads(pf.read_text()) == live:
        return None
    exercises = json.loads(ef.read_text())
    missing = used_ids(live) - {e["id"] for e in exercises}
    if missing:
        some = f"id=in.({','.join(sorted(missing))})"
        s, rows = call("GET", sb.mine("exercises", f"select={','.join(FIELDS)}&{some}", uid))
        s2, shared = call("GET", f"/rest/v1/shared_exercises?select={','.join(f for f in FIELDS if f != 'source')}&{some}")
        if s == s2 == 200:                                  # their own version of an exercise wins
            rows = list({x["id"]: x for x in [*({**x, "source": "plan"} for x in shared), *rows]}.values())
        if s != 200 or s2 != 200 or {x["id"] for x in rows} != missing:
            raise RuntimeError(f"live plan uses exercises that aren't in the catalogue: {sorted(missing)}")
        exercises += rows
    bak = repo / "original" / f"backup-{dt.datetime.now():%Y-%m-%d-%H%M%S}-before-pull"
    bak.mkdir(parents=True, exist_ok=True)
    for f in (pf, ef):
        shutil.copy(f, bak / f.name)
    if missing:
        ef.write_text(json.dumps(exercises, indent=1, ensure_ascii=False) + "\n")
    pf.write_text(json.dumps(live, indent=1, ensure_ascii=False) + "\n")
    return r[0]["version"]


if __name__ == "__main__":
    import sb
    print(pull(uid=sb.owner()) or "plan.json is already the live plan")
