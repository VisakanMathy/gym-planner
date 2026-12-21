"""Put a plan file into the app's My splits, as a draft. Never touches the live plan.

    .venv/bin/python db/save_draft.py FILE "Name" ["goal"] [--dry-run]
"""
import datetime as dt, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb

args = [a for a in sys.argv[1:] if a != "--dry-run"]
if len(args) < 2:
    sys.exit(__doc__)
plan = json.loads(pathlib.Path(args[0]).read_text())
ids = {e["id"] for e in json.loads((sb.HERE / "exercises.json").read_text())}
missing = {s["exercise"] for d in plan["days"].values() for s in d if not s.get("name")} - ids
if missing:
    sys.exit(f"not in exercises.json: {sorted(missing)}")
plan["name"] = args[1]
if len(args) > 2:
    plan["goal"] = args[2]
plan["edited_at"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
print(args[1], {k: len(v) for k, v in plan["days"].items()})
if "--dry-run" not in sys.argv:
    s, r = sb.call("POST", "/rest/v1/plans", {"user_id": sb.user_id(), "version": "draft", "active": False, "created_by": "agent",
                                              "plan": plan}, prefer="return=representation")
    print("saved" if s < 300 else r, s, r[0]["id"] if s < 300 else "")
    sys.exit(s >= 300)
