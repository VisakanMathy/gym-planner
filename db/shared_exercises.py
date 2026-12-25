"""The exercises everyone has: puts db/shared_exercises.json into the database this folder's .env is for. Safe to run again.

    .venv/bin/python db/shared_exercises.py                 # check the file and load it
    .venv/bin/python db/shared_exercises.py --copies        # list each person's own copies that are the same as the shared one
    .venv/bin/python db/shared_exercises.py --copies --drop # and remove those: their plans and history use the shared one instead

To add or reword an exercise, change the file. Never remove one or change its id: plans and history point at it.
No wording meant for one person: that belongs in their own plan or exercises.
"""
import json, pathlib, re, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import plans, sb

FILE = pathlib.Path(__file__).with_suffix(".json")
FIELDS = [f for f in plans.FIELDS if f != "source"]


def same(own, shared):
    return bool(shared) and all((own.get(f) or None) == (shared.get(f) or None) for f in FIELDS)


def problems(rows):
    out, seen = [], {}
    for e in rows:
        i = e.get("id") or "?"
        if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", i):
            out.append(f"{i}: not a proper id")
        if set(e) - set(FIELDS):
            out.append(f"{i}: unknown {sorted(set(e) - set(FIELDS))}")
        out += [f"{i}: no {f}" for f in ("name", "groups", "cues", "measure") if not e.get(f)]
        for n in {i, *(x.lower() for x in [e.get("name") or "", *(e.get("aliases") or [])])} - {""}:
            if seen.setdefault(n, i) != i:
                out.append(f'{i}: "{n}" is also {seen[n]}')
    return out


def load():
    rows = json.loads(FILE.read_text())
    bad = problems(rows)
    gone = {e["id"] for e in plans.shared_exercises()} - {e["id"] for e in rows}
    if bad or gone:
        raise SystemExit("\n".join([*bad, *(f"{i}: in the database but not in the file" for i in sorted(gone))]))
    s, r = sb.call("POST", "/rest/v1/shared_exercises?on_conflict=id", [{f: e.get(f) or ([] if f in ("aliases", "groups") else None) for f in FIELDS} for e in rows],
                   prefer="resolution=merge-duplicates,return=minimal")
    if s not in (200, 201):
        raise SystemExit(f"couldn't load: {s} {r}")
    print(len(rows), "shared exercises loaded")


def copies(drop=False):
    shared = {e["id"]: e for e in plans.shared_exercises()}
    for uid in sb.everyone():
        with sb.acting(uid):
            own = plans.rows("exercises", f"select={','.join(plans.FIELDS)}&order=id")
            twice = [e["id"] for e in own if same(e, shared.get(e["id"]))]
            print(uid[:8], len(own), "of their own,", len(twice), "the same as the shared one; worded differently:", [e["id"] for e in own if e["id"] in shared and e["id"] not in twice])
            if drop and twice:
                s, r = sb.call("DELETE", sb.mine("exercises", f"id=in.({','.join(twice)})"), prefer="return=minimal")
                if s not in (200, 204):
                    raise SystemExit(f"couldn't remove: {s} {r}")
                print("  removed", len(twice))


if __name__ == "__main__":
    copies("--drop" in sys.argv) if "--copies" in sys.argv else load()
