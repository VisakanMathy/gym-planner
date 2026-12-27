"""The coach. Answers what the app asks (coach_jobs rows) through Anthropic's paid API
(llm.py), applies plan changes, reviews finished sessions and sends nudges, all into the app's Coach tab.
Run by launchd as com.gymplanner.coach (tools/install_coach.sh).

    .venv/bin/python bot/bot.py run                  # the daemon
    .venv/bin/python bot/bot.py ask "legs heavy"     # one message through the coach, nothing saved or applied
    .venv/bin/python bot/bot.py nudge --dry-run      # rule checks now, print instead of save
    .venv/bin/python bot/bot.py review <id> --dry-run  # review one finished session, print instead of save

It works for everybody with an account, one piece of work at a time for each person and several people side by side. Each piece runs
inside sb.acting(), so it can only reach that person's rows. ask, nudge and review by hand are for the owner (OWNER_EMAIL in .env).
What it has to remember is in coach_state (reviewed: sessions already looked at; nudged: findings already sent).
"""
import datetime as dt, json, pathlib, re, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
import sb, actions, nudge, context, issues, fit, jobs, llm, loads, plans, research, suggest, texts, topics, usage, user_profile, waiting, weekplan

NUDGE_EVERY = 30 * 60
REVIEW_EVERY = 2 * 60          # look for newly finished sessions


# ---------------------------------------------------------------- small helpers
def log(*a):
    who = sb._who.get()
    print(dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"), *([who[:8]] if who else []), *a, flush=True)


def remember(role, text, channel="app", topic="week"):
    """topic: which conversation in the app's Coach tab it belongs to (topics.py)."""
    s, _ = sb.call("POST", "/rest/v1/messages", {"user_id": sb.user_id(), "role": role, "text": text[:8000], "channel": channel, "topic": topic},
                   prefer="return=minimal")
    return s in (200, 201)


# ---------------------------------------------------------------- the coach
def coach(prompt, timeout=900, on_text=None, kind="chat", **about):
    """One coach call. prompt: the message, or the job to do; context.build() adds what that kind of call needs (about: topic, detail…).
    Streams: on_text(text_so_far) is called as the reply is written. Everyday questions go to the quick model (llm.pick). It hands over what
    it shouldn't answer, and an answer that would change more than a weight or a tip is asked again of the careful one."""
    b = context.build(kind, prompt, **about)
    ask = lambda model: llm.run(kind, model, b["system"], b["message"], b["files"], on_text, timeout)
    model = llm.pick(kind, about.get("topic") or "other", prompt, b["said"])
    try:
        text, pages = ask(model)
        if model == llm.QUICK and not all(isinstance(o, dict) and actions.is_auto(o) for o in parse(text)[1]):
            raise llm.HandOver()
    except llm.HandOver:
        text, pages = ask(llm.CAREFUL)
    return text + ("\n\nFrom the web: " + " , ".join(pages) if pages else "")


def parse(reply):
    """Split the coach's reply into (text, ops)."""
    m = re.search(r"<actions>(.*?)</actions>", reply, re.S)
    if not m:
        return reply.strip(), []
    try:
        ops = json.loads(m.group(1))
    except Exception:
        ops = []
    return (reply[:m.start()] + reply[m.end():]).strip(), ops if isinstance(ops, list) else []


def think(text, *, dry=False, live=None, topic="week", detail=None, offered=()):
    """One message -> (reply text, auto ops applied/would apply, gated ops, notes). offered: the changes already waiting for a tap;
    the gated ops are then the whole new set, or None when this message leaves it as it was."""
    reply, ops = parse(coach(text, on_text=live.text if live else None, topic=topic, detail=detail, session_detail=session_detail,
                             waiting=waiting.lines(offered, actions.describe)))
    return (reply, *apply_auto(ops, dry=dry, offered=offered))


def apply_auto(ops, dry=False, offered=()):
    auto, gated, errors = actions.split(ops)
    drafts, gated = [o for o in gated if o["op"] == "plan_draft"], [o for o in gated if o["op"] != "plan_draft"]
    gone = []
    if gated:
        gated, gone = waiting.fresh(waiting.merge(offered, gated))
    elif offered:
        gated = None
    notes = [f"(skipped a malformed change: {e})" for e in errors] + gone
    for o in drafts:                               # a draft changes nothing live, so it needs no button
        try:
            if not dry:
                actions.save_draft(o)
            notes.append(f"✨ {'Would save' if dry else 'Saved'} \"{o['name']}\" to the app's Build tab, under "
                         + ("Sessions. Mark it as ready there, then add it to your Train page." if o.get("kind") == "session"
                            else "Splits. Mark it as ready there if you like it, then switch to it."))
        except Exception as e:
            notes.append(f"⚠️ Couldn't save the draft to the app: {e}")
    if auto:
        try:
            v = actions.commit(auto, "coach auto: " + "; ".join(actions.describe(o) for o in auto), dry=dry)
            notes.append(f"✏️ {'Would publish' if dry else 'Plan updated to'} {v}: "
                         + "; ".join(f"{o['slot']} {o['field']}" for o in auto))
        except Exception as e:
            notes.append(f"⚠️ Couldn't apply the tip/weight change: {e}")
    return auto, gated, notes


# ---------------------------------------------------------------- nudges
def legs():
    """Leg days and leg lifts of the live plan, whatever its days are called."""
    return nudge.leg_work(plans.live(), plans.exercises())


def check_nudges(dry=False):
    today = dt.date.today()
    acts, sets = nudge.fetch(today)
    profile = user_profile.load()
    seen = set(plans.state("nudged", []))
    fresh = [f for f in nudge.findings(acts, sets, today, *legs(), profile) if f["key"] not in seen]
    if not fresh:
        return log("nudges: nothing new")
    facts = "\n".join(f"- [{f['kind']}] {f['text']}" for f in fresh)
    try:
        text = coach(f"{texts.text('nudge')}\n\nCHECKS THAT FIRED:\n{facts}", timeout=600, kind="nudge")
        text = parse(text)[0]
    except Exception as e:
        log("nudge wording failed, sending the raw facts:", e)
        text = "Heads-up from your coach:\n" + facts
    if dry:
        return print(text)
    if not remember("agent", "👀 " + text):
        return log("nudge not saved, trying again next time")
    plans.keep("nudged", sorted(seen | {f["key"] for f in fresh})[-500:])


# ---------------------------------------------------------------- session reviews
def split_summary(reply):
    """(summary, the rest): the coach's <summary> for the app's Train page, else the opening sentence or two."""
    m = re.search(r"<summary>(.*?)</summary>", reply, re.S)
    if m:
        return m.group(1).strip()[:300], (reply[:m.start()] + reply[m.end():]).strip()
    first = re.split(r"\n\s*\n", reply.strip(), maxsplit=1)[0]
    out = ""
    for sent in re.split(r"(?<=[.!?])\s+", first):
        if out and len(out) + len(sent) > 200:
            break
        out = (out + " " + sent).strip()
    return out[:300], reply.strip()


def fmt_set(x):
    w = "" if x.get("weight_kg") is None else f"{float(x['weight_kg']):g}kg"
    r = (f"x{x['reps']}" if x.get("reps") is not None else
         f" {x['seconds']}s" if x.get("seconds") is not None else "")
    rir = f" RIR{x['reps_in_tank']}" if x.get("reps_in_tank") is not None else " (barely felt it)" if x.get("felt") else ""
    return (w + r + rir).strip() or "done"


def gym_sets(activity_id):
    s, r = sb.call("GET", sb.mine("sets", "select=exercise,exercise_id,slot,set_no,weight_kg,reps,seconds,reps_in_tank,felt,note,created_at"
                          f"&activity_id=eq.{activity_id}&order=created_at,set_no"))
    return r if s == 200 else []


def by_exercise(sets):
    out = {}
    for x in sets:
        out.setdefault(x.get("slot") or x["exercise"], {"name": x["exercise"], "sets": [], "notes": []})
        e = out[x.get("slot") or x["exercise"]]
        e["sets"].append(x)
        if x.get("note"):
            e["notes"].append(x["note"])
    return out


WHY = {"hard": "too hard", "easy": "too easy", "hurts": "it hurts", "dislike": "they don't like it", "kit": "they had no equipment for it"}


def swaps_today(a):
    """What they swapped or left out in the app during this session (swap.js), by slot."""
    return {k: v for k, v in ((a.get("data") or {}).get("swaps") or {}).items() if isinstance(v, dict) and (v.get("to") or v.get("out"))}


def swap_ops(ops, swaps, main):
    """The review's changes with what each swap replaces, for the question in the app. Something that hurt is never made heavier or suggested again."""
    hurt = {k for k, v in swaps.items() if v.get("why") == "hurts"}
    ops = [o for o in ops if not (o.get("slot") in hurt and (o.get("op") == "set" or o.get("exercise") == main.get(o.get("slot"))))]
    return [{**o, "was": main[o["slot"]]} if o.get("op") == "swap" and o.get("slot") in main else o for o in ops]


def session_detail(a):
    day = dt.date.fromisoformat(a["day"])
    if a["type"] != "gym":
        g = ((a.get("data") or {}).get("garmin")) or {}
        z = [g.get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)]
        bits = [f"SESSION: {day:%a %d %b} {a['type']}"]             # no title: they name places
        if a.get("distance_km"):
            bits.append(f"{a['distance_km']:.1f} km")
        if a.get("duration_min"):
            bits.append(f"{a['duration_min']:.0f} min")
            if a.get("distance_km") and a["type"] == "run":
                pace = a["duration_min"] / a["distance_km"]
                bits.append(f"{int(pace)}:{round(pace % 1 * 60):02d}/km")
        for k, lab in (("averageHR", "avg HR"), ("maxHR", "max HR"), ("trainingEffectLabel", "Garmin label"),
                       ("aerobicTrainingEffect", "aerobic TE"), ("anaerobicTrainingEffect", "anaerobic TE"),
                       ("maxSpeed", "max speed m/s")):
            if g.get(k) is not None:
                bits.append(f"{lab} {g[k]:.1f}" if isinstance(g[k], float) else f"{lab} {g[k]}")
        if sum(z):
            bits.append("HR zones 1-5 %: " + "/".join(f"{100 * v / sum(z):.0f}" for v in z))
        notes = (a.get("data") or {}).get("notes")
        if notes:
            bits.append(f"notes: {notes}")
        return ", ".join(bits)

    plan = {x["id"]: x for slots in plans.live()["days"].values() for x in slots}
    now = by_exercise(gym_sets(a["id"]))
    s, prev = sb.call("GET", sb.mine("activities", "select=id,day&type=eq.gym&status=eq.done"
                             f"&session_key=eq.{a.get('session_key')}&day=lt.{a['day']}&order=day.desc&limit=1"))
    before = by_exercise(gym_sets(prev[0]["id"])) if s == 200 and prev else {}
    lines = [f"SESSION: {day:%a %d %b}, {a.get('title') or 'gym'} ({a.get('session_key')}), "
             f"{a.get('duration_min') or '?'} min. Previous same session: {prev[0]['day'] if before else 'none'}."]
    for key, e in now.items():
        numbers = [x for x in e["sets"] if x.get("weight_kg") is not None or x.get("reps") is not None
                   or x.get("seconds") is not None]
        if not numbers and not e["notes"]:
            continue                                   # ticked warm-ups and stretches
        slot = plan.get(key, {})
        last = before.get(key)
        lines.append(f"- {e['name']} [{key}] planned {slot.get('detail') or '?'}"
                     + (f", current progression {slot['startW']}" if slot.get("startW") else "")
                     + f" | logged: {', '.join(fmt_set(x) for x in numbers) or 'no numbers'}"
                     + (f" | last time: {', '.join(fmt_set(x) for x in last['sets'])}" if last else "")
                     + (f" | note: {' / '.join(e['notes'])}" if e["notes"] else ""))
    swaps = swaps_today(a)
    for k, v in swaps.items():
        name, why = plan.get(k, {}).get("exercise", k), WHY.get(v.get("why"), "no reason given")
        lines.append(f"- [{k}] " + (f"they swapped {name} for {v['to']} today: {why}" if v.get("to") else f"they left out {name} today: {why}"))
    short = (a.get("data") or {}).get("fit") or {}
    if short.get("keep"):
        lines.append(f"They only had {short.get('mins')} min, so you fitted the session to that. What you left out isn't skipped: don't mention it as missed.")
    skipped = [x.get("exercise", k).replace("-", " ") for k, x in plan.items()
               if k.startswith(f"{a.get('session_key')}:") and x.get("stage") == "main" and k not in now and k not in swaps and (not short.get("keep") or k in short["keep"])]
    if skipped:
        lines.append("Planned main exercises with nothing logged (skipped): " + ", ".join(skipped))
    return "\n".join(lines)


def set_review(activity_id, **fields):
    """data.review on a finished session: status working → done (text, suggest) | failed | skipped. The app's Train page
    shows it under the session; while it's being written, partial holds the text so far."""
    s, r = sb.call("GET", sb.mine("activities", f"select=data&id=eq.{activity_id}"))
    if s != 200 or not r:
        return
    data = r[0].get("data") or {}
    review = {**(data.get("review") or {}), **fields}
    sb.call("PATCH", sb.mine("activities", f"id=eq.{activity_id}"), {"data": {**data, "review": review}}, prefer="return=minimal")


def waits_for_watch(a):
    """An activity started in the app, whose recording may still be on its way: the sync is hourly, and a review without it knows little."""
    if a.get("source") != "app" or a["type"] == "gym" or a.get("external_id") or not a.get("started_at"):
        return False
    end = dt.datetime.fromisoformat(a["started_at"]) + dt.timedelta(minutes=float(a.get("duration_min") or 0))
    if dt.datetime.now(dt.timezone.utc) - end > dt.timedelta(hours=3):
        return False
    s, r = sb.call("GET", sb.mine("activities", f"select=id&external_id=not.is.null&day=gte.{dt.date.today() - dt.timedelta(days=30)}&limit=1"))
    return s == 200 and bool(r)                        # nobody without a watch is kept waiting


def review_sessions(dry=False, only=None, limit=2):
    """Review newly finished sessions. First run only records what already exists, so history isn't reviewed."""
    today = dt.date.today()
    st = plans.state("reviewed", None)
    s, acts = sb.call("GET", sb.mine("activities", "select=id,day,type,session_key,title,status,distance_km,duration_min,"
                             f"avg_hr,source,external_id,started_at,data&status=eq.done&" + (f"id=eq.{only}" if only else f"day=gte.{today - dt.timedelta(days=2)}")
                             + "&order=day,started_at"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {acts}")
    if st is None and not only:
        plans.keep("reviewed", [a["id"] for a in acts])
        return log(f"reviews: starting point recorded ({len(acts)} recent activities)")
    done, profile = set(st or []), user_profile.load()
    todo = [a for a in acts if (a["id"] == only if only else a["id"] not in done and not waits_for_watch(a))]
    for a in todo[:limit]:
        done.add(a["id"])
        if not dry:
            plans.keep("reviewed", [*[i for i in st or [] if i != a["id"]], *[i for i in done if i not in (st or [])]][-500:])
        if not nudge.reviewed(profile, a["type"]):
            continue
        detail = session_detail(a)
        if a["type"] == "gym" and "\n-" not in detail:
            if not dry:
                set_review(a["id"], status="skipped")
            continue                                   # nothing logged with numbers (e.g. a watch-only strength session)
        all_acts, sets = nudge.fetch(today)
        hits = [f for f in nudge.findings(all_acts, sets, today, *legs(), profile) if a["id"] in f["key"]]
        facts = "\n".join(f"- [{f['kind']}] {f['text']}" for f in hits) or "(none)"
        prompt = f"{texts.text('review')}\n{detail}\n\nRULE FINDINGS FOR THIS SESSION:\n{facts}"
        about = {"kind": "session review", "topic": f"session:{a['id']}"}
        if dry:
            reply, ops = parse(coach(prompt, **about))
            auto, gated, notes = apply_auto(ops, dry=True)
            print(detail, "\n---\n", reply, *notes, *("WOULD ASK: " + actions.describe(o) for o in gated), sep="\n")
            continue
        set_review(a["id"], status="working", at=dt.datetime.now(dt.timezone.utc).isoformat())
        last = [0.0]

        def show(buf):                                 # the summary fills in on the Train page
            m = re.search(r"<summary>(.*?)</summary>", buf, re.S)
            if m and time.time() - last[0] > 2:
                last[0] = time.time()
                set_review(a["id"], partial=m.group(1).strip())
        try:
            reply, ops = parse(coach(prompt, on_text=show, **about))
            ops = swap_ops(ops, swaps_today(a), {x["id"]: x["exercise"] for ss in plans.live()["days"].values() for x in ss})
        except Exception as e:
            log("review failed:", e)
            set_review(a["id"], status="failed", error=str(e)[:300])
            continue
        summary, reply = split_summary(reply)
        auto, gated, notes = apply_auto(ops)
        if a["type"] == "gym":                         # an alternate was done instead: its own numbers have moved too
            main = {x["id"]: x["exercise"] for ss in plans.live()["days"].values() for x in ss}
            swapped = {x["slot"] for x in gym_sets(a["id"]) if x.get("slot") in main and x.get("exercise_id") != main[x["slot"]]}
            actions.ask_alternates(sorted(swapped - {o.get("slot") for o in auto}), keep=True)
        body = "\n\n".join([reply] + notes)
        key = f" {a['session_key']}" if a.get("session_key") else ""
        remember("agent", f"[review of {a['day']} {a['type']}{key}] {body}", topic=f"session:{a['id']}")
        if hits:                                       # covered here, so the nudge check won't repeat them
            plans.keep("nudged", sorted(set(plans.state("nudged", [])) | {f["key"] for f in hits})[-500:])
        done_review = {"status": "done", "summary": summary, "text": body, "partial": None}
        if gated:
            done_review |= {"ops": gated, "suggest": [actions.describe(o) for o in gated]}
        set_review(a["id"], **done_review)


# ---------------------------------------------------------------- main
def for_each(name, who, work, every, side=3):
    """Forever: work() for each of who(), several people side by side but never twice at once for the same one. Someone's long job or
    error doesn't hold up or stop anybody else's."""
    pool, busy = ThreadPoolExecutor(side, name), set()

    def one(uid):
        try:
            with sb.acting(uid):
                try:
                    work()
                except Exception as e:
                    log(f"{name}:", e)
        finally:
            busy.discard(uid)
    while True:
        try:
            for uid in who():
                if uid not in busy:
                    busy.add(uid)
                    pool.submit(one, uid)
        except Exception as e:
            log(f"{name}:", e)
        time.sleep(every)


_people = [0.0, []]


def people(keep=60):
    """Everybody with an account, looked up once a minute."""
    if time.time() - _people[0] > keep:
        _people[:] = [time.time(), list(sb.everyone())]
    return _people[1]


def app_jobs():
    """Requests from the app (e.g. "update the current progressions") and what the coach fills in by itself."""
    jobs.work(coach, log) or issues.work(coach, log) or fit.work(coach, log)


# ---------------------------------------------------------------- chat in the app
# The Train page's chat leaves a coach_jobs row: kind 'chat' for a message (the app has already saved it to
# messages), kind 'approve' for a tap on a change the coach suggested there. The reply
# fills in output.partial as it's written, then goes to messages (channel 'app'). Apart from the other jobs, so a long
# alternates job never keeps anyone waiting.
class Partial:
    """The reply so far, into the job's output every second or so, without the <actions> block."""
    def __init__(self, job):
        self.job, self.last = job, 0

    def text(self, buf):
        if time.time() - self.last > 1.2:
            self.last = time.time()
            jobs.patch(self.job, {"output": {"partial": buf.split("<actions>")[0].strip()}})


def chat_reply(job):
    q = job["input"]
    topic = topics.of(q)
    offered, kept = waiting.find(topic)
    picked = q.get("open") if isinstance(q.get("open"), dict) else {}
    if len(kept) == 1 and picked.get("chat") == kept[0]["id"]:          # the parts of the day they had picked on it, but not accepted yet
        offered = weekplan.with_parts(offered, picked.get("parts"))
    reply, auto, gated, notes = think(q["text"], live=Partial(job), topic=topic, detail=q.get("detail"), offered=offered)
    body = "\n\n".join([reply] + notes)
    remember("agent", body, "app", topic)
    if gated is None and len(kept) < 2:
        return {"reply": body}                         # the set stays where it is
    gated = offered if gated is None else gated
    return {"reply": body, "replaces": kept, **({"ops": gated, "suggest": [actions.describe(o) for o in gated]} if gated else {})}


def replaced(kept):
    """These suggestions went into a newer set (or were taken off the list), so they can't be answered any more."""
    for j in kept:
        if j.get("review"):
            set_review(j["id"], decided="merged")
        else:
            jobs.patch(j, {"output": {**j["output"], "decided": "merged"}})


def review_approve(q):
    """A tap in the app on a change a session review suggested. Answered once."""
    s, r = sb.call("GET", sb.mine("activities", f"select=id,data&id=eq.{q['activity']}"))
    review = ((r[0].get("data") or {}).get("review") or {}) if s == 200 and r else {}
    if not review.get("ops") or review.get("decided"):
        return {"reply": "That suggestion has already been handled."}
    ok, ops, topic = bool(q.get("ok")), review["ops"], f"session:{q['activity']}"
    set_review(q["activity"], decided="yes" if ok else "no")
    remember("me", ("Yes to: " if ok else "No to: ") + "; ".join(actions.describe(o) for o in ops), "app", topic)
    if not ok:
        reply = "Left as it is."
    else:
        try:
            v = actions.commit(ops, "approved: " + "; ".join(actions.describe(o) for o in ops))
            reply = actions.saved(v, ops)
        except Exception as e:
            reply = f"⚠️ Couldn't apply it: {e}"
            set_review(q["activity"], decided="failed")
    remember("agent", reply, "app", topic)
    return {"reply": reply}


def chat_approve(job):
    """My tap on a suggestion: the changes come from the coach's own answer, never from what the app sent."""
    q = job["input"]
    if q.get("activity"):
        return review_approve(q)
    s, r = sb.call("GET", sb.mine("coach_jobs", f"select=id,input,output&id=eq.{q['chat']}&kind=eq.chat"))
    orig = r[0] if s == 200 and r else None
    out = (orig or {}).get("output") or {}
    if out.get("decided") == "merged":
        return {"reply": "Those suggestions have changed since. The new list is in the chat."}
    if not out.get("ops") or out.get("decided"):
        return {"reply": "That suggestion has already been handled."}
    ok, ops, topic = bool(q.get("ok")), weekplan.with_parts(out["ops"], q.get("parts")), topics.of(orig.get("input"))
    if ok:
        left, gone = waiting.fresh(ops)
        if gone:                                       # don't do half of it: show what's left, to accept or discard
            jobs.patch(orig, {"output": {**out, "ops": left, "suggest": [actions.describe(o) for o in left]}})
            reply = "\n".join(["Nothing has changed yet: your plan is different from when I suggested this.", *gone, *(["The list is updated, so have a look and accept it again."] if left else [])])
            remember("agent", reply, "app", topic)
            return {"reply": reply}
        ops = left
    jobs.patch(orig, {"output": {**out, "decided": "yes" if ok else "no"}})
    remember("me", ("Yes to: " if ok else "No to: ") + "; ".join(actions.describe(o) for o in ops), "app", topic)
    if not ok:
        reply = "Left as it is."
    else:
        try:
            v = actions.commit(ops, "approved: " + "; ".join(actions.describe(o) for o in ops))
            reply = actions.saved(v, ops)
        except Exception as e:
            reply = f"⚠️ Couldn't apply it: {e}"
    remember("agent", reply, "app", topic)
    return {"reply": reply}


def researcher():
    """Guides take minutes, so they're apart from the rest; the suggestions are written in between."""
    research.work(log, tell=remember) or suggest.work(coach, log)


def chat_work():
    s, r = sb.call("GET", sb.mine("coach_jobs", "select=id,kind,input&status=eq.pending&kind=in.(chat,approve)&order=created_at&limit=1"))
    if s != 200 or not r:
        return False
    job = r[0]
    s, got = jobs.patch(job, {"status": "working"}, only="pending")
    if s != 200 or not got:
        return True                                    # withdrawn in the meantime
    try:
        out = chat_reply(job) if job["kind"] == "chat" else chat_approve(job)
        kept = out.pop("replaces", [])
        jobs.patch(job, {"status": "done", "output": out})
        replaced(kept)                                 # after the new set is saved, so nothing is lost if this stops halfway
        log("app chat done:", job["kind"])
    except Exception as e:
        log("app chat failed:", e)
        remember("agent", f"⚠️ The coach didn't answer: {e}"[:500], "app", topics.of(job["input"]))
        jobs.patch(job, {"status": "failed", "error": str(e)[:300]})
    return True


_checked = {}                      # (person, check): when it was last done


def checks():
    """New sessions to review, then nudges: in turn, so a session that's reviewed isn't nudged about as well."""
    for check, every in ((review_sessions, REVIEW_EVERY), (check_nudges, NUDGE_EVERY)):
        k = sb.user_id(), check.__name__
        if time.time() - _checked.get(k, 0) > every:
            _checked[k] = time.time()
            try:
                check()
            except Exception as e:
                log(f"{check.__name__} failed:", e)


HERE_EVERY = 30                    # seconds; the app says the coach is offline after two minutes without (OFF_AFTER in coach-chat.js)
_here = [None]


def here(look):
    """look, and tell the app the coach is there. Only once it has looked: a coach that can't reach its work is offline too."""
    def looked():
        found = look()
        if _here[0] is None or time.time() - _here[0] >= HERE_EVERY:
            _here[0] = time.time()
            try:
                s, r = sb.call("POST", "/rest/v1/rpc/coach_here", {})
                if s >= 300:
                    log("couldn't say the coach is here:", s)
            except Exception as e:                             # never in the way of an answer
                log("couldn't say the coach is here:", e)
        return found
    return looked


def run():
    log("coach bot up")
    for uid in people():
        with sb.acting(uid):
            jobs.reset()
    queued = lambda kinds: lambda: sb.whose("coach_jobs", f"status=eq.pending&kind=in.({kinds})&order=created_at")
    for a in (("app chat", here(queued("chat,approve")), chat_work, 2, 5), ("app jobs", people, app_jobs, 4), ("researcher", people, researcher, 4)):
        threading.Thread(target=for_each, args=a, daemon=True).start()
    for_each("checks", people, checks, 30)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    if cmd == "run":
        return run()
    with sb.acting(sb.owner()):
        by_hand(cmd)


def by_hand(cmd):
    if cmd == "ask":
        reply, auto, gated, notes = think(" ".join(sys.argv[2:]), dry=True)
        print(reply, *notes, sep="\n\n")
        for o in gated:
            print("WOULD ASK:", actions.describe(o))
    elif cmd == "review":                          # review <activity id> --dry-run
        review_sessions(dry="--dry-run" in sys.argv, only=sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else None)
    elif cmd == "nudge":
        check_nudges(dry="--dry-run" in sys.argv)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
