"""What each muscle group can handle lately: its main lifts now, where they were when this stretch began, and how many sets a week it gets.
Worked out from the logged sets each time, never stored, so correcting a set corrects this too. The coach gets it as text; meant for a
stats section in the app later.

    .venv/bin/python db/strength.py        # the owner's own
"""
import collections, datetime as dt, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import plans, sb

WEEKS = 6
# broad group -> its muscles, as in app.js. An exercise counts for its muscles, and for the broad group only when it names none of them.
MUSCLES = {"chest": ["upper-chest", "mid-chest", "lower-chest"], "back": ["lats", "upper-back", "traps", "lower-back"],
           "shoulders": ["front-shoulders", "side-shoulders", "rear-shoulders", "rotator-cuff"], "arms": ["biceps", "triceps", "grip"],
           "legs": ["quads", "glutes", "hamstrings", "calves", "hips"], "core": ["abs", "obliques", "rotation"]}
ORDER = [g for broad, some in MUSCLES.items() for g in (*some, broad)]


def groups_of(e):
    have = set(e.get("groups") or [])
    return [g for g in ORDER if g in have and not (g in MUSCLES and have & set(MUSCLES[g]))]


def by_muscle(sets, exercises, today, weeks=WEEKS, lifts=2):
    """[{group, sets_a_week, lifts: [{exercise, name, sessions, load, now, first}]}]. sets: {exercise_id, day, weight_kg, reps, seconds}.
    now and first are the best set of the latest and earliest session. first is None after one session, and for machines: another
    machine's numbers mean something else. Averages use the weeks since the first set, so a new person isn't watered down."""
    start, ex = today - dt.timedelta(weeks=weeks), {e["id"]: e for e in exercises}
    done = collections.defaultdict(lambda: collections.defaultdict(list))
    for s in sets:
        if str(start) <= s["day"] <= str(today) and (s.get("reps") or s.get("seconds")) and s["exercise_id"] in ex:
            done[s["exercise_id"]][s["day"]].append((float(s.get("weight_kg") or 0), s.get("reps") or 0, float(s.get("seconds") or 0)))
    if not done:
        return []
    span = max(1, ((today - dt.date.fromisoformat(min(d for days in done.values() for d in days))).days + 1) / 7)
    out = []
    for g in ORDER:
        mine = {i: days for i, days in done.items() if g in groups_of(ex[i])}
        if not mine:
            continue
        rows = []
        for i, days in mine.items():
            ds, stack = sorted(days), ex[i].get("load") == "stack"
            rows.append({"exercise": i, "name": ex[i]["name"], "sessions": len(ds), "load": ex[i].get("load"), "last_day": ds[-1],
                         "now": max(days[ds[-1]]), "first": None if len(ds) < 2 or stack else max(days[ds[0]])})
        rows.sort(key=lambda r: (r["now"][0] > 0, r["sessions"], r["last_day"]), reverse=True)         # lifts with a weight say most
        out.append({"group": g, "sets_a_week": round(sum(len(s) for days in mine.values() for s in days.values()) / span, 1), "lifts": rows[:lifts]})
    return out


def one(best, load):
    kg, reps, sec = best
    how = f"x{reps}" if reps else f"{sec:g}s"
    return (f"{kg:g}kg" + (" each hand " if load == "hands" else " ") if kg else "") + how


def text(rows):
    """Short lines for the coach."""
    line = lambda r: f"{r['name']} {one(r['now'], r['load'])}" + (f" (was {one(r['first'], r['load'])})" if r["first"] and r["first"] != r["now"] else "")
    return "\n".join(f"- {m['group'].replace('-', ' ')}: {'; '.join(map(line, m['lifts']))}. {m['sets_a_week']:g} sets a week" for m in rows)


def load(today):
    """The person being worked for."""
    s, r = sb.call("GET", sb.mine("sets", f"select=exercise_id,weight_kg,reps,seconds,activities!inner(day,status)&done=is.true&activities.status=eq.done"
                                          f"&activities.day=gte.{today - dt.timedelta(weeks=WEEKS)}&order=created_at.desc&limit=1000"))
    if s != 200:
        raise RuntimeError(f"couldn't read the logged sets: {s}")
    return by_muscle([{**x, "day": x["activities"]["day"]} for x in r], plans.exercises(), today)


if __name__ == "__main__":
    with sb.acting(sb.owner()):
        print(text(load(dt.date.today())) or "nothing logged lately")
