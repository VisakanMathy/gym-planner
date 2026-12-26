"""What each kind of coach call is sent: the instructions it needs (texts.py), this user (message.py) and today's data. Everything else
is a file it can open, for the calls that may. Nothing says who the user is.

    .venv/bin/python bot/context.py [kind or topic]        # print it (to check size and content)
"""
import datetime as dt, pathlib, sys

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
import message, plans, sb, texts, topics, user_profile, weekplan

# What goes with each job, on top of the rules, goals, injuries, activities and active split. Chat and reviews go by topic (message.EXTRA).
JOBS = {"nudge": {"training", "recovery", "coming"}, "fit to time": {"training", "coming"}, "injury notes": set(), "progression": set(),
        "routine": {"exercises"}, "alternates": {"exercises"}, "split": {"exercises", "guides", "details"}, "suggestions": {"training", "coming", "guides", "details"},
        "weekly review": {"training", "recovery", "lifts", "coming", "tips", "details"}}
TALKS = {"chat", "session review"}
FORMS = {"goals": "form-goal", "injuries": "form-injury", "act": "apply"}


def load(today):
    """Everything about the user, read once for a call."""
    import research, snapshot, strength
    me = user_profile.load()
    p = user_profile.for_coach(me, today)
    plan, ex = plans.live(), plans.exercises()
    guides = {}
    try:
        guides = research.in_use(me["activities"])          # for_coach leaves the ids out
    except Exception as e:
        print("activity guides not read:", e, file=sys.stderr)
    try:
        coming = weekplan.lines(weekplan.rows(today))
    except Exception as e:
        print("coming up:", e, file=sys.stderr)
        coming = ""
    try:
        lifted = strength.text(strength.load(today))
    except Exception as e:
        print("strength by muscle:", e, file=sys.stderr)
        lifted = ""
    return {"p": p, "plan": plan, "ex": ex, "strength": lifted, "guides": guides, "coming": coming, "weeks": gym_weeks(today), "summary": snapshot.summary(snapshot.bundle(today))}


def gym_weeks(today, weeks=8):
    """Gym sessions in each of the last weeks, to see when a lighter one is due."""
    monday = today - dt.timedelta(days=today.weekday())
    starts = [monday - dt.timedelta(weeks=n) for n in range(weeks - 1, -1, -1)]
    s, r = sb.call("GET", sb.mine("activities", f"select=day&type=eq.gym&status=eq.done&day=gte.{starts[0]}"))
    days = [dt.date.fromisoformat(a["day"]) for a in r] if s == 200 else []
    return "GYM SESSIONS A WEEK (week starting): " + ", ".join(f"{d:%d %b} {sum(d <= x < d + dt.timedelta(days=7) for x in days)}" for d in starts) if days else ""


def others(plan):
    """The extra sessions beside the active split, and the drafts."""
    s, rows = sb.call("GET", sb.mine("plans", "select=plan&version=eq.draft"))
    drafts = [r["plan"] for r in rows or [] if (r.get("plan") or {}).get("days")] if s == 200 else []
    return "\n\n".join(["Extra sessions:\n" + message.plan_lines(plan, True, False), *("Draft: " + message.plan_lines(d) for d in drafts)])


def build(kind, text, topic="other", detail=None, session_detail=None, waiting="", today=None, u=None, t=None):
    """{system, message, files, said}: what one call is sent. system: the shared instructions, then this user. said: what they wrote lately. files: {name: text} it may open; none for the jobs that only fill something in."""
    today, talks = today or dt.date.today(), kind in TALKS
    u, t = u or load(today), t or texts.load(sb.call)
    parts = message.extras(topic) | {"coming"} if talks else JOBS[kind]
    p, plan, names = u["p"], u["plan"], {e["id"]: e.get("name") for e in u["ex"]}
    clean = lambda x: message.scrub(x, p.get("about"))
    train = lambda want, **k: message.training(u["summary"], plan, names, today, parts=want, **k) + (f"\n\n{u['weeks']}" if u.get("weeks") and "training" in want else "")
    catalogue = message.exercises(u["ex"])
    who = message.person(p, message.plan_lines(plan, "tips" in parts) or "None: they have no split yet, so nothing is live. They can make one under Splits, or you can draft one. A draft's sessions can't go in their calendar until they switch to it.", p.get("agreed") or "", "details" in parts, u["guides"] if talks else None)
    system = ["\n\n".join([t["coach"].strip(), *([t["chat"].strip()] if talks else [])]), who]
    add, talk, about, files, said = [], "", "", {}, ""
    if "exercises" in parts:
        add.append("# Exercise list\n" + catalogue)
    if "strength" in parts and u.get("strength"):
        add.append("# What each muscle group has really lifted lately (from logged sets; use these, not the card, for how strong they are)\n" + u["strength"])
    if "guides" in parts:
        add += [f"# Guide: {k}\n{message.no_sources(v)}" for k, v in u["guides"].items()]
    if talks:
        beside = others(plan)
        if "splits" in parts:
            add.append("# Other splits\n" + beside)
        if "drafting" in parts:
            add.append(t["new-split"])
        events = weekplan.in_calendar()
        if events:
            add.append("# In their calendar, not in the plan\n" + t["calendar"].strip() + "\n" + events)
        if kind == "chat":
            about, here, rest = topics.conversation(topic, detail, session_detail)
            talk = message.talk(here, rest, today)
            said = message.said(here, rest, today)
            if waiting:
                add.append("# Suggested changes waiting for their tap\n" + t.get("waiting", "").strip() + "\n" + waiting)
            if form := FORMS.get(topic.split(":")[0]):
                add.append(t[form].strip())
        files = {"exercises.md": catalogue, "new-split.md": t["new-split"], "sources.md": t["sources"], "lifts.md": train({"lifts"}),
                 "training.md": train({"training", "recovery"}, days=28, nights=7), "other-splits.md": beside,
                 "activities.md": message.person({"activities": p.get("activities")}, "", guides=u["guides"]),
                 **{f"guide-{k}.md": v for k, v in u["guides"].items()}}
    more = {"days": 28, "nights": 7} if kind == "weekly review" else {}
    told = message.now(text, train(parts, **more) if parts & {"training", "recovery", "lifts"} else "", u["coming"] if "coming" in parts else "",
                       talk, about, "\n\n".join(add), said=kind == "chat")
    return {"system": [clean(x) for x in system], "message": clean(told), "files": {k: clean(v) for k, v in files.items()}, "said": clean(said)}


if __name__ == "__main__":
    k = sys.argv[1] if len(sys.argv) > 1 else "week"
    with sb.acting(sb.owner()):
        b = build(k, "(the task)") if k in JOBS else build("chat", "(your question)", k)
    print(*b["system"], b["message"], sep="\n\n---\n\n")
    print(f"\n[{sum(map(len, b['system']))} + {len(b['message'])} characters; files: {', '.join(b['files']) or 'none'}]", file=sys.stderr)
