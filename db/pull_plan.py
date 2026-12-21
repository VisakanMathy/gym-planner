"""Bring plan.json in line with the live plan. The app can publish a draft, so Supabase is the truth, not this Mac.

    .venv/bin/python db/pull_plan.py      # prints what it did

If the live plan differs, plan.json and exercises.json are backed up to original/ first, then plan.json is replaced
and exercises typed in on the phone are added to exercises.json. The coach calls pull() before it reads or edits.
"""
import datetime as dt, json, pathlib, shutil, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
FIELDS = ("id", "aliases", "source", "name", "target", "imgs", "caps", "cues", "vid", "yt", "svgs", "groups", "measure", "per", "load")


def used_ids(plan):
    return {r["exercise"] for slots in plan["days"].values() for s in slots for r in [s, *s.get("alts", [])]}


def pull(repo=None, call=None):
    """Returns the version it pulled in, or None when plan.json was already the live plan."""
    if call is None or repo is None:
        import sb
        repo, call = repo or sb.HERE, call or sb.call
    s, r = call("GET", "/rest/v1/plans?select=version,plan&active=is.true")
    if s != 200 or not r:
        raise RuntimeError(f"couldn't read the live plan: {s} {r}")
    live, pf, ef = r[0]["plan"], repo / "plan.json", repo / "exercises.json"
    if json.loads(pf.read_text()) == live:
        return None
    exercises = json.loads(ef.read_text())
    missing = used_ids(live) - {e["id"] for e in exercises}
    if missing:
        s, rows = call("GET", f"/rest/v1/exercises?select={','.join(FIELDS)}&id=in.({','.join(sorted(missing))})")
        if s != 200 or {x["id"] for x in rows} != missing:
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
    print(pull() or "plan.json is already the live plan")
