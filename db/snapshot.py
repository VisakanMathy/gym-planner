"""Training snapshot: profile + the last few weeks of activities, lifts and daily metrics as one JSON bundle.
Shared by the coach bot, the coach agent (training-snapshot skill) and the weekly plan.

    .venv/bin/python db/snapshot.py           # print the bundle for today
    .venv/bin/python db/snapshot.py --sync    # run the Garmin sync first, then print
    .venv/bin/python db/snapshot.py --summary # the short text version the coach bot sends
"""
import collections, datetime as dt, json, pathlib, subprocess, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb, user_profile

REPO = pathlib.Path(__file__).resolve().parents[1]


def get(table, query, uid):
    s, r = sb.call("GET", sb.mine(table, query, uid))
    if s != 200:
        raise RuntimeError(f"Supabase {s} on {table}: {r}")
    return r


def bundle(today, uid=None):
    """One user's data; without a uid, the user the coach works for."""
    uid = uid or sb.user_id()
    week_start = today - dt.timedelta(days=today.weekday())
    since = week_start - dt.timedelta(weeks=3)
    lift_since = today - dt.timedelta(weeks=6)

    acts = get("activities", f"select=day,type,session_key,title,status,duration_min,distance_km,avg_hr,effort,notes,data"
               f"&day=gte.{since}&day=lte.{today}&status=eq.done&order=day", uid)
    activities = []
    for a in acts:
        g = (a.get("data") or {}).get("garmin") or {}
        row = {k: a[k] for k in ("day", "type", "session_key", "title", "duration_min", "distance_km", "avg_hr", "effort") if a.get(k) is not None}
        if a.get("distance_km") and a.get("duration_min") and a["type"] == "run":
            row["pace_per_km"] = "{}:{:02d}".format(*divmod(round(a["duration_min"] * 60 / a["distance_km"]), 60))
        for k in ("maxHR", "trainingLoad", "aerobicTrainingEffect", "anaerobicTrainingEffect", "trainingEffectLabel"):
            if g.get(k) is not None:
                row[k] = g[k]
        z = [g.get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)]
        if sum(z):
            row["zone45_share"] = round((z[3] + z[4]) / sum(z), 2)
        notes = {k: v for k, v in ((a.get("data") or {}).get("notes") or {}).items() if v}
        if a.get("notes"):                            # what they wrote when they logged it by hand
            notes["said"] = " ".join(a["notes"].split())[:300]
        if notes:
            row["notes"] = notes
        activities.append(row)

    sets = get("sets", f"select=exercise,set_no,weight_kg,reps,seconds,reps_in_tank,felt,note,"
               f"activities!inner(day,session_key,status)&activities.day=gte.{lift_since}"
               f"&activities.status=eq.done&order=created_at", uid)
    lifts = collections.defaultdict(lambda: collections.defaultdict(list))
    for s in sets:
        if s["weight_kg"] is None and s["reps"] is None and s["seconds"] is None:
            continue                                  # ticked warm-ups with no numbers
        w = "" if s["weight_kg"] is None else f"{float(s['weight_kg']):g}kg"
        x = (f"{w}x{s['reps']}" if s["reps"] is not None else
             f"{w} {s['seconds']}s".strip() if s["seconds"] is not None else w)
        if s.get("reps_in_tank") is not None:
            x += f" (RIR {s['reps_in_tank']})"
        elif s.get("felt"):
            x += " (barely felt it)"
        lifts[s["exercise"]][s["activities"]["day"]].append(x)

    metrics = get("daily_metrics", f"select=day,sleep_score,sleep_min,hrv_ms,hrv_status,resting_hr,body_battery_high,"
                  f"body_battery_low,stress_avg,vo2max,load_7d,load_28d&day=gte.{today - dt.timedelta(days=20)}&order=day", uid)

    return {
        "today": str(today), "this_week": f"{week_start} (Mon) to {today}",
        "profile_and_targets": user_profile.for_coach(user_profile.load(uid), today),
        "activities_last_4_weeks": activities,
        "lift_history_6_weeks": {k: dict(v) for k, v in lifts.items()},
        "daily_metrics_last_3_weeks": [{k: v for k, v in m.items() if v is not None} for m in metrics],
        "data_notes": ["Runs, football and other sports come from Garmin or are logged by hand (effort: how hard it felt, out of 10); gym sessions are logged in the app.",
                       "load_7d / load_28d are estimates from activity training load (gym barely counts).",
                       "Lift entries are per set, as logged; per-hand weights are logged per hand."],
    }


def summary(data, lift_sessions=2):
    """The bundle boiled down to the facts the rules need, as short text lines (about 1.5k tokens)."""
    today = dt.date.fromisoformat(data["today"])
    acts = data["activities_last_4_weeks"]
    runs = [a for a in acts if a["type"] == "run"]
    d = lambda a: dt.date.fromisoformat(a["day"])
    out = [f"TODAY {today:%a %d %b %Y}. Week = {data['this_week']}."]

    out.append("\nACTIVITIES, last 4 weeks (newest last):")
    for a in acts:
        bits = [f"{d(a):%a %d %b}", a["type"]]
        if a.get("session_key"):
            bits.append(a["session_key"])
        if a.get("distance_km"):
            bits.append(f"{a['distance_km']:.1f}km")
        if a.get("duration_min"):
            bits.append(f"{a['duration_min']:.0f}min")
        if a.get("pace_per_km"):
            bits.append(f"{a['pace_per_km']}/km")
        if a.get("avg_hr"):
            bits.append(f"HR{a['avg_hr']:.0f}")
        if a.get("effort"):
            bits.append(f"felt {a['effort']}/10")
        if a.get("trainingEffectLabel"):
            bits.append(a["trainingEffectLabel"])
        if a.get("zone45_share") is not None:
            bits.append(f"z4-5 {a['zone45_share']:.0%}")
        if a.get("title") and a["type"] != "gym":
            bits.append(f'"{a["title"]}"')
        if a.get("notes"):
            bits.append("notes: " + "; ".join(f"{k}: {v}" for k, v in a["notes"].items()))
        out.append("- " + " ".join(bits))

    longest = max((a.get("distance_km") or 0 for a in runs if (today - d(a)).days <= 30), default=0)
    weeks = {}
    for a in runs:
        wk = d(a) - dt.timedelta(days=d(a).weekday())
        weeks[wk] = weeks.get(wk, 0) + (a.get("distance_km") or 0)
    if runs:
        out.append(f"\nRUNNING: longest run in the last 30 days {longest:.1f} km. Km per week (Mon start): "
                   + ", ".join(f"{w:%d %b} {k:.0f}" for w, k in sorted(weeks.items())))

    out.append(f"\nLIFTS, last {lift_sessions} sessions each (per-hand dumbbell weights are per hand):")
    for ex, days in sorted(data["lift_history_6_weeks"].items()):
        last = sorted(days.items())[-lift_sessions:]
        out.append(f"- {ex}: " + " | ".join(f"{dt.date.fromisoformat(day):%d %b} {', '.join(sets)}" for day, sets in last))

    m = data["daily_metrics_last_3_weeks"]
    if not m and not any(a.get("avg_hr") for a in acts):
        out.append("\nRECOVERY: no watch is connected, so there's no sleep, HRV or heart rate. Go by how hard sessions felt and what they say. "
                   "Give effort by feel (easy = can hold a conversation), never as a heart rate.")
        return "\n".join(out)
    out.append("\nRECOVERY, last 7 days (sleep score / sleep h / HRV ms status / resting HR / body battery high):")
    for r in m[-7:]:
        out.append(f"- {dt.date.fromisoformat(r['day']):%a %d}: {r.get('sleep_score', '-')} / "
                   f"{(r.get('sleep_min') or 0) / 60:.1f} / {r.get('hrv_ms', '-')} {r.get('hrv_status', '')} / "
                   f"{r.get('resting_hr', '-')} / {r.get('body_battery_high', '-')}")
    hrv = [r["hrv_ms"] for r in m if r.get("hrv_ms")]
    if hrv:
        out.append(f"3-week HRV average {sum(hrv) / len(hrv):.0f} ms. VO2max {m[-1].get('vo2max', '-')}. "
                   f"Load 7d {m[-1].get('load_7d', '-')} vs 28d {m[-1].get('load_28d', '-')} (estimates; gym barely counts).")
    return "\n".join(out)


if __name__ == "__main__":
    if "--sync" in sys.argv:
        subprocess.run([sys.executable, str(REPO / "db" / "garmin_sync.py")], cwd=REPO, timeout=300, capture_output=True)
    data = bundle(dt.date.today(), sb.owner())
    print(summary(data) if "--summary" in sys.argv else json.dumps(data, indent=1, default=str, ensure_ascii=False))
