"""What the app asks the coach for. The app can't reach this Mac, so it leaves a row in `coach_jobs` and picks the
answer up from the same row; the bot runs work() every few seconds. Three kinds:

    progression   current progressions (weight now and aim) for a list of exercises, from their logged sets
    routine       a suggested warm-up or cool-down for one session, from its main lifts
    alternates    swaps for the live plan's exercises, with their own set/rep, progression and tip. Made when a split is
                  published and refreshed when a main exercise's numbers change; written to the live plan from here
"""
import json, pathlib, re, textwrap
from concurrent.futures import ThreadPoolExecutor
import loads, sb

REPO = pathlib.Path(__file__).resolve().parents[1]

KEEP = 3                       # how many past sessions of each exercise the coach sees
TASK = """TASK: work out the CURRENT PROGRESSION of each exercise below for a draft split.
Current progression = "now" (the weight to use next time at this Set/rep) and "aim" (the next step up, once every set
reaches the top of the range with the right reps in the tank).
Rules:
- Base it on the logged sets given for that exercise: weight, reps, reps in the tank (RIR), notes. Use double progression.
- The Set/rep here may differ from what was logged. Adjust for it (fewer reps: usually heavier; more reps: lighter).
- Weights must exist: dumbbells go up in 2 kg steps per hand here, unless the log shows another step.
- "now" and "aim" are weights as named fields (see HOW WEIGHTS WORK), nothing else. Anything more goes in "why".
- No logged sets: leave "now" and "aim" as {} unless a closely related logged exercise gives a safe start, and say
  which one in "why". Never invent history.
- "why": one short plain sentence, under 160 characters, naming the numbers you used.
Reply with only a JSON list, one object per exercise, no other text:
[{"slot":"<slot>","now":{"one_dumbbell_kg":16},"aim":{"one_dumbbell_kg":18},"why":"8, 8, 8, 6 at 16kg on 14 Dec, so fill the range first."}]
"""


def fmt(s):
    w = "" if s.get("weight_kg") is None else f"{s['weight_kg']:g}kg x "
    n = f"{s['seconds']}s" if s.get("seconds") is not None else str(s["reps"]) if s.get("reps") is not None else "?"
    return w + n + (f" @{s['reps_in_tank']} RIR" if s.get("reps_in_tank") is not None else "")


def group(rows):
    """exercise id -> [(day, [sets]), ...], newest session first, KEEP at most. Sets without numbers don't count."""
    out = {}
    for r in rows:
        if r.get("weight_kg") is None and r.get("reps") is None and r.get("seconds") is None:
            continue
        out.setdefault(r["exercise_id"], {}).setdefault(r["activities"]["day"], []).append(r)
    return {e: [(d, sorted(days[d], key=lambda s: s["set_no"])) for d in sorted(days, reverse=True)[:KEEP]] for e, days in out.items()}


def history(ids):
    ids = [i for i in dict.fromkeys(ids) if re.fullmatch(r"[a-z0-9-]+", i or "")]
    if not ids:
        return {}
    s, r = sb.call("GET", sb.mine("sets", "select=exercise_id,set_no,weight_kg,reps,seconds,reps_in_tank,note,activities!inner(day,status)"
                          f"&exercise_id=in.({','.join(ids)})&activities.status=eq.done&order=created_at.desc&limit=1000"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {r}")
    return group(r)


def ask(items, hist):
    lines = []
    for x in items:
        lines.append(f"- slot {x['slot']} | {x.get('name') or x['exercise']} | Set/rep: {x.get('set_rep') or '?'}"
                     f" | {loads.describe(x)}"
                     f" | current text: {x.get('current') or 'none'}" + (f" | tip: {x['tip']}" if x.get("tip") else ""))
        for day, sets in hist.get(x["exercise"], []):
            notes = " / ".join(s["note"] for s in sets if s.get("note"))
            lines.append(f"    {day}: {', '.join(map(fmt, sets))}" + (f" | note: {notes}" if notes else ""))
        if x["exercise"] not in hist:
            lines.append("    no logged sets")
    return TASK + "\n" + loads.legend() + "\n\nEXERCISES AND THEIR LOGGED SETS:\n" + "\n".join(lines)


def parse(reply, items, hist):
    """The coach's list, checked. What it was based on comes from the data, not from the model."""
    m = re.search(r"\[.*\]", reply, re.S)
    rows = json.loads(m.group(0)) if m else []
    want, out = {x["slot"]: x for x in items}, []
    for r in rows:
        x = want.pop(r.get("slot"), None) if isinstance(r, dict) else None
        if not x:
            continue
        past = hist.get(x["exercise"])
        out.append({"slot": x["slot"], "text": weight(r, x.get("load")), "why": textwrap.shorten(str(r.get("why") or ""), 300, placeholder="…"),
                    "from": {"day": past[0][0], "sets": ", ".join(map(fmt, past[0][1]))} if past else None})
    if not out:
        raise ValueError("the coach's answer couldn't be read")
    return out


def patch(job, body, only=None):
    return sb.call("PATCH", sb.mine("coach_jobs", f"id=eq.{job['id']}" + (f"&status=eq.{only}" if only else "")), body, prefer="return=representation")


def reset():
    """After a restart: anything half done goes back in the queue."""
    sb.call("PATCH", sb.mine("coach_jobs", "status=eq.working"), {"status": "pending"}, prefer="return=minimal")


ROUTINE = """TASK: suggest a {what} for one gym session.
- Fit it to the main lifts below: {aim}
- 4 to 6 exercises, about {mins} minutes in all, in the order to do them.
- Only use exercise ids from the catalogue. Prefer the ones Vis already does in this part of the live plan (listed
  below) when they suit these lifts; swap in others where the lifts need it. Leave out anything already in the session.
- "detail" is the amount, written like "x 10", "x 8 each side", "45 sec each side" or "3 minutes".
- "why": a few plain words on what it does for these lifts.
- Mind injuries, notes and equipment in the profile. Follow the rulebook.
Reply with only a JSON list, no other text: [{{"exercise":"<id>","detail":"x 10","why":"opens the hips for the squats"}}]
"""
PARTS = {"warmup": ("warm-up", "raise the pulse, loosen the joints they use, then rehearse the movement. No long static holds.", 6),
         "cooldown": ("cool-down", "gentle stretches for the muscles they worked.", 5)}


def ask_routine(q, live):
    what, aim, mins = PARTS[q["section"]]
    names = [f"{d}: " + ", ".join(f"{s['exercise']} {s.get('detail') or ''}".strip() for s in ss if s["stage"] == q["section"])
             for d, ss in live["days"].items() if any(s["stage"] == q["section"] for s in ss)]
    mains = [f"- {x.get('name') or x['exercise']} {x.get('set_rep') or ''} {x.get('current') or ''}".rstrip() for x in q["main"]]
    return (ROUTINE.format(what=what, aim=aim, mins=mins) + f"\nSESSION: {q.get('name') or 'a session'}\nMAIN LIFTS:\n" + "\n".join(mains)
            + f"\nALREADY IN THE SESSION: {', '.join(q.get('have') or []) or 'nothing else'}"
            + f"\nVIS'S {what.upper()}S IN THE LIVE PLAN:\n" + "\n".join(names))


def parse_routine(reply, q, ids):
    m = re.search(r"\[.*\]", reply, re.S)
    out, seen = [], set(q.get("have") or [])
    for r in json.loads(m.group(0)) if m else []:
        ex = r.get("exercise") if isinstance(r, dict) else None
        if ex in ids and ex not in seen:
            seen.add(ex)
            out.append({"exercise": ex, "detail": str(r.get("detail") or "")[:40], "why": str(r.get("why") or "")[:160]})
    if not out:
        raise ValueError("the coach had no usable suggestions")
    return out[:7]


def run_routine(q, coach, context):
    ctx = context()                                    # also brings plan.json in line with the live plan
    live, ex = (json.loads((REPO / f).read_text()) for f in ("plan.json", "exercises.json"))
    return parse_routine(coach(ctx + "\n\n" + ask_routine(q, live)), q, {e["id"] for e in ex})


# ---------------------------------------------------------------- alternates
ALTS = """TASK: {what}
An alternate is what Vis does instead when the kit is taken or something feels off: it trains the same muscles in the same
role, with equipment Vis has.
- Exercise ids from the catalogue only, never one that is already in this session. The brackets there give its type: what
  it's counted in, each leg/arm/side, and how it's loaded.
- "n" sets, "lo" and "hi": the amount in the ALTERNATE's own unit (reps, sec or min), equal in effort to the main exercise.
- "now" and "aim": the alternate's own current progression, as named fields for ITS load type (see HOW WEIGHTS WORK), which may
  differ from the main exercise's. Use its own logged sets if there are any. Otherwise work it out from the main exercise and
  go a little light. "aim" is {{}} when the next step isn't more weight; both are {{}} when it has no weight.
- "tip": main exercises only, the alternate's progression note, shown on its card under its own "now" and "aim": one or two
  short sentences on reps to leave in the tank and when to move up. Don't repeat "now" or logged sets; any weight named
  must agree with "aim". If the weight is an estimate, say so. Leave empty for warm-ups and stretches.
Reply with only a JSON list, one object per slot, no other text:
[{{"slot":"<slot>","alts":[{{"exercise":"<id>","n":3,"lo":6,"hi":10,"now":{{"one_dumbbell_kg":14}},"aim":{{"one_dumbbell_kg":16}},"tip":"..."}}]}}]
"""
NEW = "choose alternates for each exercise below: two for main exercises, one for warm-up, mobility and cool-down."
KEEP_THEM = "the main exercises below have moved on. Keep exactly the alternates listed for each and bring their numbers and tips up to date."
UNITS = {"reps": "", "sec": " sec", "min": " minutes"}


def write_sr(n, lo, hi, t, stage):
    """The same wording as writeSR() in plan-drafts.js: "3 x 6-8 each leg", "x 10", "45 sec each side"."""
    m = t.get("measure") or "reps"
    sets = f"{n} x " if n > 1 or (stage == "main" and m == "reps") else "x " if m == "reps" else ""
    unit = " minute" if m == "min" and hi == 1 else UNITS[m]
    return sets + (f"{lo}" if lo == hi else f"{lo}-{hi}") + unit + (f" each {t['per']}" if t.get("per") else "")


def ask_alternates(day, slots, have, latest, keep):
    lines = []
    for s in slots:
        lines.append(f"- slot {s['id']} | {s['stage']} | {s['exercise']} | Set/rep: {s.get('detail') or '?'} | current progression: {s.get('startW') or 'none'}"
                     + (f" | tip: {s['prog']}" if s.get("prog") else "") + (f" | alternates: {', '.join(a['exercise'] for a in s['alts'])}" if keep else ""))
    return (ALTS.format(what=KEEP_THEM if keep else NEW) + "\n" + loads.legend() + f"\n\nSESSION {day}, all its exercises: {', '.join(sorted(have))}\n"
            + "\n".join(lines) + "\n\nLATEST LOGGED SETS OF EVERY EXERCISE:\n" + latest)


def weight(r, load):
    """The current progression in an answer, or "" if the coach used a field that doesn't fit: no number beats a wrong one."""
    try:
        return loads.progression(r.get("now"), r.get("aim"), load)
    except (ValueError, TypeError) as e:
        print("weight left out:", r.get("slot") or r.get("exercise"), e, flush=True)
        return ""


def parse_alternates(reply, slots, have, types, keep):
    m = re.search(r"\[.*\]", reply, re.S)
    by, out = {s["id"]: s for s in slots}, {}
    for r in json.loads(m.group(0)) if m else []:
        s = by.get(r.get("slot")) if isinstance(r, dict) else None
        if not s:
            continue
        allowed = {a["exercise"] for a in s.get("alts") or []} if keep else set(types) - have
        alts, seen = [], set()
        for a in r.get("alts") or []:
            ex = a.get("exercise")
            try:
                n, lo, hi = (int(a.get(k) or 0) for k in ("n", "lo", "hi"))
            except (TypeError, ValueError):
                continue
            if ex not in allowed or ex in seen or lo < 1:
                continue
            seen.add(ex)
            t, main = types[ex], s["stage"] == "main"
            alt = {"exercise": ex, "detail": write_sr(min(max(n, 1), 8), lo, max(lo, hi), t, s["stage"])}
            if main:
                alt["log"] = True
                if w := weight(a, t.get("load")):
                    alt["startW"] = w
                if a.get("tip"):
                    alt["prog"] = str(a["tip"])[:300]
            alts.append(alt)
        if keep:                                       # anything it left out stays as it was, in the same order
            fresh = {a["exercise"]: a for a in alts}
            alts = [fresh.get(a["exercise"], a) for a in s["alts"]]
        if alts:
            out[s["id"]] = (s["exercise"], alts[:3])
    return out


def run_alternates(q, coach, context, plan=None, exercises=None):
    """{slot: (main exercise, alternates)} for the split just published, or for q["slots"]. One coach call per session, side by side."""
    ctx = context()                                    # also brings plan.json in line with the live plan
    plan = plan or json.loads((REPO / "plan.json").read_text())
    types = {e["id"]: e for e in exercises or json.loads((REPO / "exercises.json").read_text())}
    keep, only = bool(q.get("keep")), set(q.get("slots") or [])
    days = plan["days"] if only else {q["session"]: plan["days"][q["session"]]} if q.get("session") else {d: plan["days"][d] for d in (plan.get("split") or {}).get("days", plan["days"])}
    todo = {d: [s for s in ss if (not only or s["id"] in only) and (not keep or s.get("alts"))] for d, ss in days.items()}
    s, last = sb.call("GET", sb.mine("last_sets", "select=exercise_id,set_no,weight_kg,reps,seconds,day&order=exercise_id,set_no"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {last}")
    by = {}
    for r in last:
        if any(r.get(k) is not None for k in ("weight_kg", "reps", "seconds")):
            by.setdefault((r["exercise_id"], r["day"]), []).append(fmt(r))
    latest = "\n".join(f"{e} {d}: {', '.join(v)}" for (e, d), v in by.items())

    def one(d):
        have = {x["exercise"] for x in days[d]}
        return parse_alternates(coach(ctx + "\n\n" + ask_alternates(d, todo[d], have, latest, keep)), todo[d], have, types, keep)
    out = {}
    with ThreadPoolExecutor(3) as ex:
        for got in ex.map(one, [d for d in todo if todo[d]]):
            out.update(got)
    return out


def training_now():
    s, r = sb.call("GET", sb.mine("activities", "select=id&type=eq.gym&status=eq.in_progress&limit=1"))
    return s != 200 or bool(r)


def do(kind, q, coach, context):
    if kind == "progression":
        return run(q["items"], coach, context)
    if kind == "routine":
        return run_routine(q, coach, context)
    import actions
    found = run_alternates(q, coach, context)
    version, n = actions.save_alternates(found)
    return {"version": version, "slots": n}


def run(items, coach, context):
    hist = history([x["exercise"] for x in items])
    return parse(coach(context() + "\n\n" + ask(items, hist)), items, hist)


def work(coach, context, log=print):
    """Do the oldest waiting job, if there is one. Only the coach's own user's: the answers go into that user's plan."""
    s, r = sb.call("GET", sb.mine("coach_jobs", "select=id,kind,input&status=eq.pending&kind=in.(progression,routine,alternates)&order=created_at&limit=10"))
    if s != 200 or not r:
        return False
    # a session in progress remembers its swaps by position, so the live plan's alternates wait until it's finished
    if any(j["kind"] == "alternates" for j in r) and training_now():
        r = [j for j in r if j["kind"] != "alternates"]
    if not r:
        return False
    job = min(r, key=lambda j: j["kind"] == "alternates")       # someone is waiting for the other kinds
    s, got = patch(job, {"status": "working"}, only="pending")
    if s != 200 or not got:
        return False                                   # withdrawn in the meantime
    try:
        out = do(job["kind"], job["input"], lambda p: coach(p, kind=job["kind"]), context)
        # answers to the app wait there for it; refreshed alternates are already in the live plan
        patch(job, {"status": "closed" if job["input"].get("slots") else "done", "output": out})
        log("app job done:", job["kind"], len(out))
    except Exception as e:
        log("app job failed:", job["kind"], e)
        patch(job, {"status": "closed" if job["input"].get("slots") else "failed", "error": str(e)[:300]})
    return True
