"""Everything the coach needs, built up front so it can answer in one pass instead of fetching files and data
one tool call at a time. Stable parts first (rules, profile, plan), then this hour's data, then the question.

    .venv/bin/python bot/context.py            # print it (to check size and content)
"""
import datetime as dt, json, pathlib, re, sys

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
KNOW = REPO / "coach" / "knowledge"


def trim(md):
    """Drop the evidence and source lists: the coach needs the rules, not the bibliography."""
    return re.split(r"\n#+ (?:Evidence|Sources)\b", md)[0].strip()


def plan_lines(plan=None):
    plan = plan or json.loads((REPO / "plan.json").read_text())
    out, sp = [], plan.get("split")
    if sp:                                      # the sessions that belong together, all meant to be done each week
        names = [plan.get("day_labels", {}).get(k, k) for k in sp["days"]]
        out.append(f"Current split: {sp['name']} = {', '.join(names)}." + (f" Goal: {sp['goal']}" if sp.get("goal") else ""))
        fixed = [plan.get("day_labels", {}).get(k, k) for k in plan["days"] if k not in sp["days"]]
        if fixed:
            out.append(f"Additional sessions, kept whatever the split: {', '.join(fixed)}.")
    for day, slots in plan["days"].items():
        mains = [s for s in slots if s.get("stage") == "main"]
        if not mains:
            continue
        out.append(f"{plan.get('day_labels', {}).get(day, day)} ({day}):")
        for s in mains:
            bits = [s["id"], s.get("exercise", ""), s.get("detail") or ""]
            if s.get("startW"):
                bits.append("current progression: " + s["startW"])
            out.append("- " + " | ".join(b for b in bits if b))
    return "\n".join(out)


def knowledge(today=None):
    parts = [("RULEBOOK", trim((KNOW / "Gym_Agent_Rulebook.md").read_text()))]
    for f in sorted(KNOW.glob("*_Guidelines.md")):
        parts.append((f.stem.replace("_", " ").upper(), trim(f.read_text())))
    import research
    import user_profile
    me = user_profile.load()
    try:                                        # the guides Vis uses, without their sources: those stay in the file
        for name, f in research.in_use(KNOW / "activities", me["activities"]):
            parts.append((f"ACTIVITY GUIDE: {name.upper()} (coach/knowledge/activities/{f.name})", trim(f.read_text())))
    except Exception as e:
        print("activity guides not read:", e, file=sys.stderr)
    parts.append(("PROFILE", json.dumps(user_profile.for_coach(me, today), ensure_ascii=False, separators=(",", ":"))))
    dec = REPO / "coach" / "decisions.md"
    if dec.exists():
        parts.append(("AGREED DECISIONS", dec.read_text().strip()))
    parts.append(("LIVE PLAN, main lifts (slot id | exercise | Set/rep | current progression)", plan_lines()))
    ex = json.loads((REPO / "exercises.json").read_text())
    broad = {"chest", "back", "shoulders", "arms", "legs", "core"}     # covered by the exact muscles next to them

    def about(e):
        kind = "/".join(filter(None, (e.get("measure"), e.get("per") and "each " + e["per"], e.get("load"))))
        exact = [x for x in e.get("groups") or [] if x not in broad] or e.get("groups") or []
        return e["id"] + " [" + "; ".join(filter(None, (kind, ", ".join(exact)))) + "]"
    parts.append(("EXERCISE IDS IN THE CATALOGUE [counted in / each side / load type; muscles]", "\n".join(about(e) for e in ex)))
    return "\n\n".join(f"=== {t} ===\n{b}" for t, b in parts)


def data(today=None):
    import snapshot
    import weekplan
    return snapshot.summary(snapshot.bundle(today or dt.date.today())) + weekplan.coming_up(today) + weekplan.in_calendar()


def build(today=None):
    import pull_plan
    pull_plan.pull()                            # Vis can publish a plan from the app
    return (knowledge(today) + "\n\n=== TRAINING DATA (from Garmin and the app, refreshed hourly) ===\n" + data(today)
            + "\n\nEverything above is current. Answer from it; only read files or run "
              "`.venv/bin/python db/snapshot.py` if you need something that isn't here.")


if __name__ == "__main__":
    t = build()
    print(t)
    print(f"\n[{len(t)} chars, about {len(t) // 4} tokens]", file=sys.stderr)
