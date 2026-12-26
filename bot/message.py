"""What the coach is sent with a message, in three parts, so that nothing goes in that doesn't help it coach:

    the texts  how to coach and how to change things (texts.py). The same for every user.
    person()   what's true of this user: goals, injuries, activities, plan. Changes when they change it.
    now()      this week, this conversation and the question.

No part may say who the user is: scrub() takes out their name and email, and run titles (they name places) are never added.
"""
import datetime as dt, re

# Every conversation gets the rules, goals, injuries, activities, the active split and what's coming up. On top of that, by what it's about
# (topics.py). Anything left out is a file the coach can open (lookup), so a question that wanders off still gets a proper answer.
EXTRA = {"week": {"training", "recovery"}, "goal": {"training", "lifts"}, "goals": {"training"}, "injury": {"training", "tips"}, "injuries": {"training", "tips"},
         "session": {"training", "recovery", "lifts", "tips"}, "exercise": {"lifts", "tips", "exercises"}, "split": {"lifts", "tips", "exercises", "splits"},
         "splits": {"exercises", "splits", "drafting"}, "act": {"training", "details", "tips"}, "other": set()}
DAYS, TALK, TALK_DAYS, ELSE = 14, 10, 7, 4       # days of training, messages from this conversation and how old, messages from others


def scrub(text, about=None, email=None):
    names = [n for n in re.split(r"\s+", (about or {}).get("name") or "") if len(n) > 1]
    for n in sorted(names, key=len, reverse=True):
        text = re.sub(rf"\b{re.escape(n)}(?:'s)?\b", lambda m: "the user's" if m.group().endswith("'s") else "the user", text)
    if email:
        text = text.replace(email, "[email]")
    return re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email]", text)


def section(title, lines):
    lines = [x for x in lines if x]
    return f"# {title}\n" + "\n".join(lines) if lines else ""


def extras(topic):
    return EXTRA.get(topic.split(":")[0], EXTRA["other"])


def person(p, plan_text, notes="", full=True, guides=None):
    """p: the profile as user_profile.for_coach gives it. full: with the details of each activity."""
    a, goals = p.get("about") or {}, []
    for g in p.get("goals") or []:
        lifts = ", ".join(f"{x['exercise']} {x.get('target')}{x.get('unit') or ''}" for x in g.get("lifts") or [])
        goals.append(f"{g['priority']}. {g['goal']} ({g.get('activity')})" + (f", by {g['due']}" if g.get("due") else "") + (f": {lifts}" if lifts else ""))
    acts, away = [], []
    for x in p.get("activities") or []:
        season = x.get("season_now") or ""
        if x.get("status") == "inactive" or season.startswith("out of season"):
            away.append(x["name"])
            continue
        c = x.get("coach") or {}
        bits = [f"{x['name']} ({x['key']})", "wants to start" if x.get("status") == "wanted" else "", (x.get("often") or "").replace("_", " "),
                "usually " + ", ".join(x["days"]) if x.get("days") else "", f"level: {x['level']}" if x.get("level") else "", season, "" if guides is None else f"guide: guide-{x['key']}.md" if x["key"] in guides else "not researched yet"]
        more = ([f"{k}: {v}" for k, v in (x.get("details") or {}).items()] if full else []) + (c.get("use") or [])
        tips = [s.get("title") for s in (c.get("suggestions") or {}).get("items") or [] if s.get("title")]
        acts.append("- " + ", ".join(b for b in bits if b) + ("." + " ".join(f" {m.rstrip('.')}." for m in more) if more else "") + (f" You suggested: {'; '.join(tips)}." if tips and full else ""))
    hurts, build, past = [], [], []
    for i in p.get("injuries") or []:
        name = " ".join(filter(None, (i.get("side") if i.get("side") != "middle" else "", i.get("name") or i.get("kind", "").replace("_", " "))))
        plan = (i.get("coach") or {}).get("plan") or ""
        if i.get("flares") == "not_any_more":
            past.append(name)
        elif i.get("kind") == "injury":
            hurts.append(f"- INJURY, {name}: " + ", ".join(f"{k} {i[k]}" for k in ("severity", "flares", "triggers", "since", "notes") if i.get(k)) + (f". {plan}" if plan else ""))
        else:
            build.append(f"- Building up, {name}: {plan}")
    kit = p.get("home_equipment") or {}
    bands = ", ".join(f"{b['name']} {b['kg']}kg" for b in kit.get("bands") or [])
    return "\n\n".join(filter(None, (
        section("The user", [", ".join(filter(None, (a.get("sex"), f"{a['height_cm']:g} cm" if a.get("height_cm") else "", f"{a['weight_kg']:g} kg" if a.get("weight_kg") else "",
                                                      "lifting for " + a["gym_experience"].replace("_", " ") if a.get("gym_experience") else "",
                                                      {"new": "just starting in the gym, so keep it simple and explain gym words", "basics": "knows the gym basics", "confident": "confident in the gym"}.get(a.get("gym_confidence"), "")))),
                             "At home: " + ", ".join(filter(None, [x for x in kit.get("items") or [] if x != "bands"] + ([f"bands ({bands})"] if bands else []))) if kit.get("items") else "",
                             *[f"- {x}" for x in p.get("preferences") or []]]),
        section("Goals, most important first", goals),
        section("Injuries and things to build up", hurts + build + ([f"- Healed, train normally: {', '.join(past)}"] if past else [])),
        section("Activities", acts + ([f"- Not now: {', '.join(away)}"] if away else [])),
        section("Agreed with the user", [notes.strip()]),
        section("Their active split (slot id | exercise if it's not the slot's own | sets x reps | weight now → aim | tips on the card)", [plan_text]))))


def plan_lines(plan, tips=False, active=True):
    """The active split; or, with active=False, only the extra sessions kept beside it."""
    sp, label = plan.get("split") or {}, lambda k: plan.get("day_labels", {}).get(k, k)
    mine = sp.get("days") or list(plan["days"])
    beside = [k for k in plan["days"] if k not in mine]
    out = [f"{sp['name']}: {', '.join(map(label, mine))}." + (f" Extra sessions kept beside it: {', '.join(f'{label(k)} ({k})' for k in beside)}." if beside else "")] if sp and active else []
    for day, slots in plan["days"].items():
        if (day in mine) != active:
            continue
        rows = [s for s in slots if s.get("stage") == "main"]
        if rows:
            out.append(f"{label(day)} ({day}):")
        for s in rows:
            ex = s.get("exercise") or ""
            out.append("- " + " | ".join(filter(None, (s["id"], ex if ex != s["id"].split(":")[-1] else "", s.get("detail"), s.get("startW"), "tips: " + "; ".join(s["tips"]) if tips and s.get("tips") else ""))))
    return "\n".join(out)


def training(summary, plan, names, today=None, parts=("training", "recovery", "lifts"), days=DAYS, nights=3):
    """snapshot.summary() cut down: two weeks, no titles, only lifts in the plan, three nights; and only the parts asked for.
    The coach's own file (training.md) holds more: four weeks and seven nights."""
    today, out, part, gone = today or dt.date.today(), [], "", False
    mine = {names.get(s.get("exercise")) for d in plan["days"].values() for s in d}
    for x in summary.split("\n"):
        if re.match(r"[A-Z]{4,}", x):
            part = x.split()[0].rstrip(",:")
            gone = {"LIFTS": "lifts", "RECOVERY": "recovery", "ACTIVITIES": "training", "RUNNING": "training"}.get(part, "training") not in parts and part != "TODAY"
            x = x.replace("last 4 weeks", f"last {days // 7} weeks").replace("last 7 days", f"last {nights} nights")
        elif x.startswith("- ") and part == "ACTIVITIES":
            m = re.match(r"- \w+ (\d+ \w+)", x)
            try:
                d = dt.datetime.strptime(f"{m[1]} {today.year}", "%d %b %Y").date()
            except (TypeError, ValueError):
                continue
            d = d.replace(year=d.year - 1) if d > today else d
            if (today - d).days > days:
                continue
            x = re.sub(r'\s*"[^"]*"(?= notes:|$)', "", x)
        elif x.startswith("- ") and part == "LIFTS" and x[2:].split(":")[0] not in mine:
            continue
        elif x.startswith("- ") and part == "RECOVERY":
            m = re.match(r"- \w+ (\d+)", x)
            if not m or int(m[1]) not in {(today - dt.timedelta(days=n)).day for n in range(nights)}:
                continue
        if not gone:
            out.append(x)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def talk(rows, others, today=None):
    """rows, others: messages newest first, as {role, text, topic, created_at}."""
    today = today or dt.date.today()
    fresh = lambda m, days: (today - dt.date.fromisoformat(m["created_at"][:10])).days <= days
    line = lambda m, cut: f"{m['created_at'][5:16].replace('T', ' ')} {'User' if m['role'] == 'me' else 'You'}: " + (m["text"] if len(m["text"]) <= cut else m["text"][:cut].rstrip() + " …")
    here = [line(m, 700) for m in rows if fresh(m, TALK_DAYS)][:TALK]
    rest = [line(m, 200) for m in others if m["role"] == "me" and fresh(m, 3)][:ELSE]
    return "\n\n".join(filter(None, (section("Said in other conversations (for context, don't answer)", rest[::-1]), section("This conversation", here[::-1]))))


def said(rows, others, today=None):
    """What the user wrote in the last few days, here and in the other conversations."""
    today = today or dt.date.today()
    return "\n".join(m["text"] for m in (*rows, *others) if m["role"] == "me" and (today - dt.date.fromisoformat(m["created_at"][:10])).days <= 3)


def now(question, week, coming, conversation, about="", extra="", at=None, said=True):
    """question: what they said, or the job to do when it isn't from them."""
    return "\n\n".join(filter(None, (section("Training so far", [week]), section("Coming up ([id] is for schedule ops)", [coming]), section("This conversation is about", [about]),
                                     conversation, extra.strip(), f"# The user now, {at or dt.datetime.now():%a %d %b %H:%M}\n{question}" if said else question)))


def exercises(rows):
    kind = lambda e: "/".join(filter(None, (e.get("measure"), e.get("per") and "each " + e["per"], e.get("load"))))
    return "id [counted in / each side / load; muscles]\n" + "\n".join(f"{e['id']} [{kind(e)}; {', '.join(e.get('groups') or [])}]" for e in rows)


def no_sources(md):
    """A guide without its list of studies."""
    return re.split(r"\n#+ (?:Evidence|Sources)\b", md)[0].strip()
