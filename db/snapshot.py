"""Training snapshot: profile + the last few weeks of activities, lifts and daily metrics as one JSON bundle.
Shared by the coach bot, the coach agent (training-snapshot skill) and the weekly plan.

    .venv/bin/python db/snapshot.py           # print the bundle for today
    .venv/bin/python db/snapshot.py --sync    # run the Garmin sync first, then print
"""
import collections, datetime as dt, json, pathlib, subprocess, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb

REPO = pathlib.Path(__file__).resolve().parents[1]


def get(path):
    s, r = sb.call("GET", "/rest/v1/" + path)
    if s != 200:
        raise RuntimeError(f"Supabase {s} on {path}: {r}")
    return r


def bundle(today):
    week_start = today - dt.timedelta(days=today.weekday())
    since = week_start - dt.timedelta(weeks=3)
    lift_since = today - dt.timedelta(weeks=6)

    acts = get(f"activities?select=day,type,session_key,title,status,duration_min,distance_km,avg_hr,data"
               f"&day=gte.{since}&day=lte.{today}&status=eq.done&order=day")
    activities = []
    for a in acts:
        g = (a.get("data") or {}).get("garmin") or {}
        row = {k: a[k] for k in ("day", "type", "session_key", "title", "duration_min", "distance_km", "avg_hr") if a.get(k) is not None}
        if a.get("distance_km") and a.get("duration_min") and a["type"] == "run":
            pace = a["duration_min"] / a["distance_km"]
            row["pace_per_km"] = f"{int(pace)}:{round(pace % 1 * 60):02d}"
        for k in ("maxHR", "trainingLoad", "aerobicTrainingEffect", "anaerobicTrainingEffect"):
            if g.get(k) is not None:
                row[k] = g[k]
        notes = {k: v for k, v in ((a.get("data") or {}).get("notes") or {}).items() if v}
        if notes:
            row["notes"] = notes
        activities.append(row)

    sets = get(f"sets?select=exercise,set_no,weight_kg,reps,seconds,reps_in_tank,note,"
               f"activities!inner(day,session_key,status)&activities.day=gte.{lift_since}"
               f"&activities.status=eq.done&order=created_at")
    lifts = collections.defaultdict(lambda: collections.defaultdict(list))
    for s in sets:
        if s["weight_kg"] is None and s["reps"] is None and s["seconds"] is None:
            continue                                  # ticked warm-ups with no numbers
        w = "" if s["weight_kg"] is None else f"{float(s['weight_kg']):g}kg"
        x = f"{w}x{s['reps']}" if s["reps"] is not None else f"{w} {s['seconds']}s".strip()
        if s.get("reps_in_tank") is not None:
            x += f" (RIR {s['reps_in_tank']})"
        lifts[s["exercise"]][s["activities"]["day"]].append(x)

    metrics = get(f"daily_metrics?select=day,sleep_score,sleep_min,hrv_ms,hrv_status,resting_hr,body_battery_high,"
                  f"body_battery_low,stress_avg,vo2max,load_7d,load_28d&day=gte.{today - dt.timedelta(days=20)}&order=day")

    profile = json.loads((REPO / "db" / "profile.json").read_text())
    return {
        "today": str(today), "this_week": f"{week_start} (Mon) to {today}",
        "profile_and_targets": profile,
        "activities_last_4_weeks": activities,
        "lift_history_6_weeks": {k: dict(v) for k, v in lifts.items()},
        "daily_metrics_last_3_weeks": [{k: v for k, v in m.items() if v is not None} for m in metrics],
        "data_notes": ["Runs, football and other sports come from Garmin; gym sessions are logged in the app.",
                       "load_7d / load_28d are estimates from activity training load (gym barely counts).",
                       "Lift entries are per set, as logged; per-hand weights are logged per hand."],
    }


if __name__ == "__main__":
    if "--sync" in sys.argv:
        subprocess.run([sys.executable, str(REPO / "db" / "garmin_sync.py")], cwd=REPO, timeout=300, capture_output=True)
    print(json.dumps(bundle(dt.date.today()), indent=1, default=str, ensure_ascii=False))
