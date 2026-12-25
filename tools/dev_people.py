"""Fills the developer database with made-up people, starting afresh each time. Never touches production.

    .venv/bin/python tools/dev_people.py [folder with coach/prompt]      # default: ~/gym-planner

sam@example.com     lifts, runs and plays football, wears a watch, has goals and a sore knee
priya@example.com   lifts only and is new to it: no watch, no runs, no recovery numbers
alex@example.com    has just joined: nothing at all
"""
import datetime as dt, pathlib, random, sys
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "db"), str(ROOT / "bot")]
import plans, sb, shared_exercises, texts

SRC = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path.home() / "gym-planner"
TODAY, R = dt.date.today(), random.Random(7)
SAM = {"lower": ["Lower", [("goblet-squat", "4 x 6-8", "22kg → aim 24kg"), ("romanian-deadlift", "3 x 8-10", "40kg → aim 45kg"), ("walking-lunges", "3 x 10 each leg", ""), ("plank", "3 x 45 sec", "")]],
       "upper": ["Upper", [("dumbbell-chest-press", "4 x 6-8", "18kg → aim 20kg each hand"), ("seated-cable-row", "4 x 8-10", "45kg → aim 50kg"), ("side-lateral-raise", "3 x 12-15", "6kg → aim 8kg each hand"), ("pallof-press", "3 x 10 each side", "")]]}
PRIYA = {"fullA": ["Full body A", [("box-squat-bodyweight", "3 x 10", ""), ("incline-push-up", "3 x 8", ""), ("seated-cable-row", "3 x 10", "20kg → aim 22.5kg")]],
         "fullB": ["Full body B", [("glute-bridge", "3 x 12", ""), ("lat-pulldown", "3 x 10", "25kg → aim 27.5kg"), ("dead-bug", "3 x 8 each side", "")]]}
KG = {"goblet-squat": 22, "romanian-deadlift": 40, "dumbbell-chest-press": 18, "seated-cable-row": 45, "side-lateral-raise": 6, "lat-pulldown": 25}


def ok(what, res):
    s, r = res
    if s >= 300:
        raise SystemExit(f"{what}: {s} {r}")
    return r


def add(table, rows):
    """Everything goes in as the person being acted for."""
    return ok(table, sb.call("POST", f"/rest/v1/{table}", [{"user_id": sb.user_id(), **r} for r in rows], prefer="return=representation"))


def plan(name, sessions):
    slot = lambda k, e, d, w: {"id": f"{k}:{e}", "stage": "main", "exercise": e, "detail": d, "log": True, "rest": 90, **({"startW": w} if w else {})}
    return {"days": {k: [{"id": f"{k}:arm-circles", "stage": "warmup", "exercise": "arm-circles", "detail": "x 10"}, *(slot(k, *x) for x in xs)] for k, (_, xs) in sessions.items()},
            "day_order": list(sessions), "day_labels": {k: n for k, (n, _) in sessions.items()},
            "stage_labels": {"warmup": "Warm-up", "main": "Main session", "cooldown": "Cool-down", "mobility": "Mobility"}, "split": {"name": name, "goal": "", "days": list(sessions)}}


def gym(sessions, names, weeks, kg=1.0):
    keys = list(sessions)
    for n in range(weeks * 2):
        day, k = TODAY - dt.timedelta(days=2 + n * 7 // 2), keys[n % len(keys)]
        a = add("activities", [{"day": str(day), "started_at": f"{day}T18:00:00Z", "type": "gym", "session_key": k, "title": sessions[k][0], "duration_min": R.randint(42, 65), "source": "app"}])[0]
        add("sets", [{"activity_id": a["id"], "exercise": names[e], "exercise_id": e, "slot": f"{k}:{e}", "set_no": i, "weight_kg": round(KG[e] * kg - n // 3, 1) if e in KG else None,
                      "reps": None if "sec" in d else 8 - i // 3, "seconds": 45 if "sec" in d else None, "reps_in_tank": 2 if e in KG else None} for e, d, _ in sessions[k][1] for i in (1, 2, 3)])


def sam(names):
    acts = {a["key"]: a["id"] for a in add("profile_activities", [
        {"key": "run", "name": "Running", "often": "few_a_week", "days": ["Tue", "Sat"], "level": "regular"}, {"key": "football", "name": "Football", "often": "weekly", "days": ["Mon"], "level": "casual"}])}
    add("profile_goals", [{"position": 1, "activity_id": acts["run"], "goal": "Run 10K in under 55 minutes", "due": str(TODAY + dt.timedelta(days=90)), "lifts": []},
                          {"position": 2, "activity_id": None, "goal": "Stronger legs", "due": None, "lifts": [{"exercise": "goblet-squat", "target": 30, "unit": "kg"}]}])
    add("profile_injuries", [{"kind": "injury", "name": "Runner's knee", "side": "left", "severity": "mild", "flares": "monthly", "triggers": ["running downhill"]}])
    add("plans", [{"version": "v4.0.0", "active": True, "plan": plan("Lower and upper", SAM)}])
    gym(SAM, names, 5)
    runs = []
    for n in range(10):
        day, km = TODAY - dt.timedelta(days=1 + n * 3), round(R.uniform(4, 9), 1)
        z = [300, 900, 900, 400, 60]
        runs.append({"day": str(day), "started_at": f"{day}T07:00:00Z", "type": "run", "title": "Run", "distance_km": km, "duration_min": round(km * 5.9), "avg_hr": R.randint(142, 160), "source": "garmin", "external_id": f"dev-{n}",
                     "data": {"garmin": {"averageHR": 150, "maxHR": 176, "trainingEffectLabel": "AEROBIC_BASE", "activityTrainingLoad": R.randint(60, 140), **{f"hrTimeInZone_{i}": v for i, v in enumerate(z, 1)}}}})
    add("activities", runs)
    add("daily_metrics", [{"day": str(TODAY - dt.timedelta(days=n)), "sleep_score": R.randint(60, 90), "sleep_min": R.randint(360, 500), "hrv_ms": R.randint(45, 70), "hrv_status": "BALANCED",
                           "resting_hr": R.randint(48, 55), "body_battery_high": R.randint(65, 98), "body_battery_low": R.randint(10, 30), "load_7d": 420, "load_28d": 390, "vo2max": 47} for n in range(21)])
    add("exercises", [{"id": "garage-sled-push", "name": "Garage sled push", "groups": ["legs"], "measure": "sec", "load": "plates", "source": "me"}])       # one only Sam has
    add("messages", [{"role": "me", "text": "Legs felt heavy on Tuesday's run", "topic": "week"}, {"role": "agent", "text": "That fits: you trained legs the day before. Leave a day between them this week.", "topic": "week"}])


def priya(names):
    add("profile_goals", [{"position": 1, "activity_id": None, "goal": "Do 5 full push-ups", "lifts": []}])
    add("plans", [{"version": "v1.0.0", "active": True, "plan": plan("Two full body days", PRIYA)}])
    gym(PRIYA, names, 3, .5)


def main():
    sb.never_in_production("tools/dev_people.py")
    for f in sorted((SRC / "coach" / "prompt").glob("*.md")):
        texts.put(sb.call, f.stem, f.read_text())
    shared_exercises.load()
    names = {e["id"]: e["name"] for e in plans.shared_exercises()}
    here = {e: i for i, e in sb.everyone().items()}
    for who, name, fill in (("sam", "Sam Example", sam), ("priya", "Priya Example", priya), ("alex", None, None)):
        email = f"{who}@example.com"
        if email in here:                                   # their rows go with the account
            ok("delete", sb.call("DELETE", f"/auth/v1/admin/users/{here[email]}"))
        uid = ok("create", sb.call("POST", "/auth/v1/admin/users", {"email": email, "password": sb.ENV["DEV_PASSWORD"], "email_confirm": True}))["id"]
        with sb.acting(uid):
            if fill:
                add("profile", [{"data": {"about": {"name": name}}}])
                fill(names)
        print("made", email)


if __name__ == "__main__":
    main()
