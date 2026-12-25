"""Telegram coach bot (@Vis_coach_bot). Long-polls Telegram, answers through the coach agent
(`claude -p --agent coach` on the claude.ai subscription login), applies plan changes, and sends nudges.
Run by launchd as com.gymplanner.coach (tools/install_coach.sh).

    .venv/bin/python bot/bot.py run                  # the daemon
    .venv/bin/python bot/bot.py ask "legs heavy"     # one message through the coach, nothing sent or applied
    .venv/bin/python bot/bot.py nudge --dry-run      # rule checks now, print instead of send
    .venv/bin/python bot/bot.py review <id> --dry-run  # review one finished session, print instead of send

State in coach/state/: runtime.json (Telegram offset, last nudge check), pending.json (changes waiting for a tap),
nudged.json (finding keys already sent). Conversation history lives in the Supabase `messages` table.
"""
import datetime as dt, json, os, pathlib, re, subprocess, sys, threading, time, traceback, urllib.error, urllib.parse, urllib.request, uuid

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
import sb, actions, nudge, context, issues, fit, jobs, loads, research, suggest, topics, usage, user_profile, weekplan

STATE = REPO / "coach" / "state"
CLAUDE = pathlib.Path.home() / ".local" / "bin" / "claude"
TOKEN = sb.ENV.get("COACH_TELEGRAM_TOKEN")
CHAT_ID = int(sb.ENV.get("TELEGRAM_CHAT_ID", "0"))
NUDGE_EVERY = 30 * 60
REVIEW_EVERY = 2 * 60          # look for newly finished sessions
EDIT_EVERY = 1.5               # seconds between streamed edits of the reply
HISTORY = 24                 # recent messages the coach reads; every Telegram post is one, confirmations too
YES = re.compile(r"^\s*(yes|y|ok|okay|do it|go|approve|👍|✅)\b", re.I)
NO = re.compile(r"^\s*(no|n|nope|cancel|skip|❌)\b", re.I)
HELP = ("I'm your coach. Tell me how a session went, ask what to do today, or say what's changed "
        "(\"legs heavy\", \"football moved to Saturday\"). I'll nudge you when you do a bit too much or too little.\n"
        "Tip and weight changes I make myself and tell you; bigger plan changes come with a button.")

CARD = """THE CARD: an exercise's advice sits in three places. Say each thing once, in the right one.
  `cues`: how to do the movement (form). Usually the catalogue's; a slot's own cues replace them.
  `tips`: a list of short bullets for Vis beyond form: why it's in the plan, an injury to respect, which side first,
     straps, the superset partner, what to do on a football day. No weights or rep targets.
  `prog`: the progression note, shown with the weights under the current progression (`startW`) and last time's sets:
     one or two sentences on what to do this session and when to move up, e.g. "Build every set to 8 with 2-3 left,
     then 28kg." The card already shows last time's sets and the current progression, so don't repeat them, and any
     weight you name must agree with `startW` (change both together).
"""

ACTIONS_HELP = """
CHANNEL: Telegram, read on a phone. Plain text, no markdown, no tables. Under 900 characters unless Vis asks for
detail. Lead with what to do.

CHANGING THINGS: you have no write tools. To change the plan or profile, end your reply with one block:
<actions>[ ...ops... ]</actions>
Vis's words: "Set/rep" is an exercise's sets and reps (field `detail`); "current progression" is its weight now and
the aim (field `startW`). Use those names.
""" + CARD + loads.legend() + """
For `startW` the value is always {"now":{...},"aim":{...}}, e.g. {"now":{"one_dumbbell_kg":16},"aim":{"one_dumbbell_kg":18}}.
Ops (slot ids from plan.json, exercise ids from exercises.json):
  {"op":"set","slot":"<slot id>","field":"prog|tips|cues|startW|detail|rest","value":<new value>,"why":"<short>"}
  {"op":"swap","slot":"<slot id>","exercise":"<exercise id>","prog":"<optional new progression note>","tips":["<optional>"],"why":"<short>"}
  {"op":"profile","path":"<dotted path, e.g. activities.football.days>","value":<value>,"why":"<short>"}
     (activities, goals and injuries are lists: name one by any of its values, then the field. A path of just the list,
     with an object as the value, adds one. Resolved injuries: "flares":"not_any_more".)
  {"op":"plan_draft","name":"<split name>","goal":"<what doing every session gets Vis>","sessions":[{"name":"<optional>",
   "warmup":[...],"main":[{"exercise":"<exercise id>","detail":"3 x 6-10","weight":{"now":{"one_dumbbell_kg":16},"aim":{"one_dumbbell_kg":18}},"tip":"<progression note: RIR, when to move up>","tips":["<superset partner, side first…>"]}],"cooldown":[...]}]}
  {"op":"schedule","id":"<id from COMING UP>","day":"YYYY-MM-DD","part":"morning|lunch|afternoon|evening","why":"<short>"}
     (moves something planned; "skip":true instead of day and part leaves it out; "add":"<session key or activity key>"
     instead of id plans something new. Always these four parts of the day, never clock times.)
  {"op":"schedule","id":"<id>","mins":45,"why":"<short>"}
     (how long Vis has for it that day, 10 to 300, or 0 for no limit. Can go in a move or an add too. Use it when Vis says things like "I've
     only got 45 minutes on Wednesday": the session is then fitted to that time by itself, for that day only, so don't change the split for it.)
  {"op":"schedule","add":"<session key or activity key>","event":"<ref from IN GOOGLE CALENDAR>","why":"<short>"}
     (Vis said what an event of theirs is, and it's training: this puts it in the plan at the event's own time, so leave out day, part and mins.
     If it isn't training, just say you'll leave it alone. If it's an activity that isn't in the profile, suggest adding it there first.)
Use schedule ops when Vis wants to change when things happen: heavy legs, a busy day, football moved. Check the whole
week still works (rest between leg days, legs clear of football), and send every move it needs in one go.
Use plan_draft when Vis asks for a new split or a rebuild (new sessions, many swaps). For one additional session that sits
alongside whatever split Vis is on (like Morning or Home), add "kind":"session" and send exactly one session; its name is the
plan_draft name. It is saved straight to Drafts in the app's Build tab
in the app, tagged as yours; the live plan does not change until Vis marks it as ready and switches to it there. Leave out Vis's additional sessions (Morning, Home): they stay whatever the split. Send the whole split, warm-ups
and cool-downs included. Say it's a draft to look at, and keep the message to the main idea: the detail is in the app.
Applied straight away (Vis agreed): `set` on prog, tips, cues or startW, for weight/rep bumps that follow double
progression and for card advice. Say in the reply what you changed. Everything else is shown to Vis with a button,
so phrase it as a suggestion. Never change the order of the goals: only Vis
does that, in the app. If a different order would help, say so in words.
Keep fields you aren't changing out of the ops. No block if nothing changes.
Be exact about state: never say "done" or "updated" for anything that isn't in an auto-applied op. A draft is a
draft; a button change happens only after Vis taps it.
"""


# ---------------------------------------------------------------- small helpers
def log(*a):
    print(dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def read(name, default):
    try:
        return json.loads((STATE / name).read_text())
    except Exception:
        return default


def write(name, data):
    STATE.mkdir(parents=True, exist_ok=True)
    tmp = STATE / (name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False, default=str))
    tmp.replace(STATE / name)


def tg(method, payload, timeout=30, retries=3):
    """Telegram call with retries: a dropped connection mustn't lose a reply."""
    for i in range(retries + 1):
        req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/{method}", method="POST",
                                     data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read()).get("result")
        except urllib.error.HTTPError:
            raise                                       # Telegram said no (bad request etc.): retrying won't help
        except Exception:
            if i == retries or method == "getUpdates":
                raise
            time.sleep(2 * (i + 1))


def send(text, buttons=None, edit=None, keep=True):
    """Post to Telegram. Everything posted is also saved to messages, so the app's chat shows all of it; keep=False
    only for a placeholder that is edited later (Live saves its final text)."""
    p = {"chat_id": CHAT_ID, "text": text[:4000]}
    if buttons:
        p["reply_markup"] = {"inline_keyboard": [buttons]}
    if edit:
        try:
            return tg("editMessageText", {**p, "message_id": edit})
        except Exception:
            pass
    out = tg("sendMessage", p)
    if keep:
        try:
            remember("agent", text)
        except Exception as e:
            log("not saved to messages:", e)
    return out


def remember(role, text, channel="telegram", topic="week"):
    """topic: which conversation in the app's Coach tab it belongs to (topics.py). Telegram is one chat, shown under My week."""
    sb.call("POST", "/rest/v1/messages", {"user_id": sb.user_id(), "role": role, "text": text[:8000], "channel": channel, "topic": topic},
            prefer="return=minimal")


def history():
    s, r = sb.call("GET", sb.mine("messages", f"select=role,text,created_at&order=created_at.desc&limit={HISTORY}"))
    rows = list(reversed(r)) if s == 200 else []
    return "\n".join(f"[{m['created_at'][:16].replace('T', ' ')}] {'Vis' if m['role'] == 'me' else 'Coach'}: {m['text']}"
                     for m in rows)


# ---------------------------------------------------------------- the coach
def coach(prompt, timeout=900, on_text=None, kind="chat"):
    """Run the coach agent once. Streams: on_text(text_so_far) is called as the reply is written.
    What it used is recorded under `kind` (bot/usage.py)."""
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}
    cmd = [str(CLAUDE), "-p", "--agent", "coach", "--output-format", "stream-json", "--verbose",
           "--include-partial-messages", "--no-session-persistence",
           "--allowedTools", "Read,Grep,Glob,WebSearch,WebFetch,Agent,Bash(.venv/bin/python db/snapshot.py:*)",
           "--disallowedTools", "Write,Edit,NotebookEdit"]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         text=True, env=env, cwd=REPO)
    killer = threading.Timer(timeout, p.kill)
    killer.start()
    try:
        p.stdin.write(prompt)
        p.stdin.close()
        buf, result = "", None
        for line in p.stdout:
            try:
                e = json.loads(line)
            except Exception:
                continue
            if e.get("type") == "stream_event":
                ev = e.get("event") or {}
                if ev.get("type") == "message_start":
                    buf = ""                      # a new turn: earlier text was preamble before a tool call
                elif ev.get("type") == "content_block_delta" and (ev.get("delta") or {}).get("type") == "text_delta":
                    buf += ev["delta"]["text"]
                    if on_text:
                        on_text(buf)
            elif e.get("type") == "result":
                usage.record(kind, e)
                if e.get("is_error") or not e.get("result"):
                    raise RuntimeError("claude error: " + str(e.get("result") or e.get("subtype"))[:300])
                result = e["result"].strip()
        p.wait()
        if result is None:
            raise RuntimeError(f"claude exit {p.returncode}: {p.stderr.read().strip()[:300]}")
        return result
    finally:
        killer.cancel()


class Live:
    """Shows the coach working in Telegram: 'typing…' plus the reply filling in, then the final text."""
    def __init__(self, first="🏋️ Thinking…"):
        self.msg = send(first, keep=False)
        self.mid = self.msg and self.msg.get("message_id")
        self.last, self.shown, self.done = 0, "", threading.Event()
        threading.Thread(target=self._typing, daemon=True).start()

    def _typing(self):
        while not self.done.wait(4):
            try:
                tg("sendChatAction", {"chat_id": CHAT_ID, "action": "typing"})
            except Exception:
                pass

    def text(self, t):
        t = t.split("<actions", 1)[0].rstrip()           # never show the change block
        if not self.mid or not t or time.time() - self.last < EDIT_EVERY or len(t) - len(self.shown) < 25:
            return
        self.last, self.shown = time.time(), t
        try:
            tg("editMessageText", {"chat_id": CHAT_ID, "message_id": self.mid, "text": (t + " …")[:4000]})
        except Exception:
            pass

    def finish(self, t, saved=None, topic="week"):
        self.done.set()
        send(t, edit=self.mid, keep=False)
        try:
            remember("agent", saved or t, topic=topic)
        except Exception as e:
            log("not saved to messages:", e)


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


def think(text, *, dry=False, live=None, extra="", talk=None):
    """One message from Vis -> (reply text, auto ops applied/would apply, gated ops, notes)."""
    talk = talk or f"=== RECENT CONVERSATION ===\n{history() or '(none)'}"
    prompt = (f"{context.build()}\n\n=== HOW TO REPLY ===\n{ACTIONS_HELP}\n"
              f"{talk}\n\n{extra}"
              f"=== VIS NOW ({dt.datetime.now():%a %d %b %H:%M}) ===\n{text}")
    reply, ops = parse(coach(prompt, on_text=live.text if live else None))
    return (reply, *apply_auto(ops, dry=dry))


def apply_auto(ops, dry=False):
    auto, gated, errors = actions.split(ops)
    gated, gone = weekplan.fill(gated)
    notes = [f"(skipped a malformed change: {e})" for e in errors] + gone
    drafts, gated = [o for o in gated if o["op"] == "plan_draft"], [o for o in gated if o["op"] != "plan_draft"]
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


def offer(gated, activity=None):
    pid = uuid.uuid4().hex[:8]
    pend = read("pending.json", {})
    pend[pid] = {"ops": gated, "created": time.time(), **({"activity": activity} if activity else {})}
    write("pending.json", pend)
    lines = "\n".join("• " + actions.describe(o) for o in gated)
    msg = send(f"Suggested change:\n{lines}", [{"text": "✅ Do it", "callback_data": f"ok:{pid}"},
                                               {"text": "❌ No", "callback_data": f"no:{pid}"}])
    pend[pid]["message_id"] = msg and msg.get("message_id")
    pend["_last"] = pid
    write("pending.json", pend)
    return pid


def answer(kind, pid):
    pend = read("pending.json", {})
    p = pend.pop(pid, None)
    if pend.get("_last") == pid:
        pend.pop("_last")
    write("pending.json", pend)
    if not p:
        return send("That suggestion has already been handled.")
    if p.get("activity"):
        set_review(p["activity"], decided="yes" if kind == "ok" else "no")
    if p.get("message_id"):
        try:
            tg("editMessageReplyMarkup", {"chat_id": CHAT_ID, "message_id": p["message_id"], "reply_markup": {"inline_keyboard": []}})
        except Exception:
            pass
    topic = f"session:{p['activity']}" if p.get("activity") else "week"
    if kind != "ok":
        remember("me", "No to: " + "; ".join(actions.describe(o) for o in p["ops"]), topic=topic)
        return send("Left as it is.")
    remember("me", "Yes to: " + "; ".join(actions.describe(o) for o in p["ops"]), topic=topic)
    ops = p["ops"]
    if ops:
        try:
            v = actions.commit(ops, "approved: " + "; ".join(actions.describe(o) for o in ops))
        except Exception as e:
            return send(f"⚠️ Couldn't apply it: {e}")
        send(f"✅ Done. Plan is now {v}; the app picks it up next time you open it." if v else actions.saved(v, ops))


def handle_text(text):
    if text.startswith("/start") or text.startswith("/help"):
        return send(HELP)
    if text.startswith("/research"):
        return send("Researching a new sport from here is coming next (Phase 3). For now, ask me about it in plain words.")
    pend = read("pending.json", {})
    last = pend.get("_last")
    if last and last in pend and time.time() - pend[last]["created"] < 86400 and (YES.match(text) or NO.match(text)):
        return answer("ok" if YES.match(text) else "no", last)
    remember("me", text)
    live = Live()
    try:
        reply, auto, gated, notes = think(text, live=live)
    except Exception as e:
        log("coach failed:", e)
        return live.finish(f"⚠️ The coach didn't answer: {e}"[:500])
    body = "\n\n".join([reply] + notes)
    live.finish(body)
    if gated:
        offer(gated)


def handle(u):
    m = u.get("message")
    if m and (m.get("chat") or {}).get("id") == CHAT_ID:
        text = (m.get("text") or "").strip()
        return handle_text(text) if text else send("I can only read text for now.")
    cq = u.get("callback_query")
    if cq and (cq.get("from") or {}).get("id") == CHAT_ID:
        try:
            tg("answerCallbackQuery", {"callback_query_id": cq["id"]})
        except Exception:
            pass
        kind, _, pid = (cq.get("data") or "").partition(":")
        return answer(kind, pid)


# ---------------------------------------------------------------- nudges
def legs():
    """Leg days and leg lifts of the live plan, whatever its days are called."""
    import pull_plan
    pull_plan.pull()
    return nudge.leg_work(json.loads((REPO / "plan.json").read_text()), json.loads((REPO / "exercises.json").read_text()))


def check_nudges(dry=False):
    today = dt.date.today()
    acts, sets = nudge.fetch(today)
    profile = user_profile.load()
    seen = set(read("nudged.json", []))
    fresh = [f for f in nudge.findings(acts, sets, today, *legs(), profile) if f["key"] not in seen]
    if not fresh:
        return log("nudges: nothing new")
    facts = "\n".join(f"- [{f['kind']}] {f['text']}" for f in fresh)
    try:
        text = coach(f"Today is {today:%A %d %B %Y}. These rule checks just fired on Vis's training:\n{facts}\n\n"
                     f"Vis's profile:\n{json.dumps(user_profile.for_coach(profile, today), ensure_ascii=False)}\n\n"
                     "Write one Telegram nudge, plain text, 2-4 short lines, no greeting: what happened in plain words "
                     "and the one thing to do about it this week. If one says Vis did too little, be encouraging and "
                     "push. If several fired, lead with the one that matters most for the top goal, unless one is about pain. Don't invent data beyond these facts and the snapshot. No <actions> block.", timeout=600, kind="nudge")
        text = parse(text)[0]
    except Exception as e:
        log("nudge wording failed, sending the raw facts:", e)
        text = "Heads-up from your coach:\n" + facts
    if dry:
        return print(text)
    send("👀 " + text)
    write("nudged.json", sorted(seen | {f["key"] for f in fresh})[-500:])


# ---------------------------------------------------------------- session reviews
REVIEW_TASK = """=== YOUR TASK: REVIEW THE SESSION VIS JUST FINISHED ===
Write the review a good coach gives straight after training. Plain text, under 900 characters, no padding.
- One opening line on how it went overall.
- Gym: for the lifts that matter, compare the logged sets with the planned sets x reps and RIR target and with last
  time, and say what to do next time: add weight, add reps or repeat (double progression, rulebook section 2). Put the
  current progression and progression-note changes (startW, prog) in the <actions> block (they apply automatically) and name them in the reply.
- Act on the set notes: answer questions, fix form worries, and treat any pain as rulebook 1.6.
- Runs and football: planned versus actual intensity (an easy run must be easy), and what it means for the next 48h.
- Timing: what's coming in the next two days (football, key runs) and anything to adjust because of this session.
- Judge it against the goals in the profile, in their order, and against any injury that still flares up.
- Skipped exercises: mention them in one line. If Vis gave a reason in the chat, accept it; if one keeps being
  skipped, suggest a swap or dropping it rather than nagging.
- Address every rule finding listed below.
- Start the reply with <summary>…</summary>: one or two short plain sentences, under 200 characters, on how the
  session went overall (effort, what went well, what didn't). It's shown on the app's Train page under the session, so
  no instructions for next time, no plan changes, no numbers beyond one that matters. The full review follows it.
"""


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
    rir = f" RIR{x['reps_in_tank']}" if x.get("reps_in_tank") is not None else ""
    return (w + r + rir).strip() or "done"


def gym_sets(activity_id):
    s, r = sb.call("GET", sb.mine("sets", "select=exercise,exercise_id,slot,set_no,weight_kg,reps,seconds,reps_in_tank,note,created_at"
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


def session_detail(a):
    day = dt.date.fromisoformat(a["day"])
    if a["type"] != "gym":
        g = ((a.get("data") or {}).get("garmin")) or {}
        z = [g.get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)]
        bits = [f"SESSION: {day:%a %d %b} {a['type']} \"{a.get('title') or ''}\""]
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

    import pull_plan
    pull_plan.pull()
    plan = {x["id"]: x for slots in json.loads((REPO / "plan.json").read_text())["days"].values() for x in slots}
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
    short = (a.get("data") or {}).get("fit") or {}
    if short.get("keep"):
        lines.append(f"Vis only had {short.get('mins')} min, so you fitted the session to that. What you left out isn't skipped: don't mention it as missed.")
    skipped = [x.get("exercise", k).replace("-", " ") for k, x in plan.items()
               if k.startswith(f"{a.get('session_key')}:") and x.get("stage") == "main" and k not in now and (not short.get("keep") or k in short["keep"])]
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


def review_sessions(dry=False, only=None, limit=2):
    """Review newly finished sessions. First run only records what already exists, so history isn't reviewed."""
    today = dt.date.today()
    st = read("reviewed.json", None)
    s, acts = sb.call("GET", sb.mine("activities", "select=id,day,type,session_key,title,status,distance_km,duration_min,"
                             f"avg_hr,data&status=eq.done&" + (f"id=eq.{only}" if only else f"day=gte.{today - dt.timedelta(days=2)}")
                             + "&order=day,started_at"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {acts}")
    if st is None and not only:
        write("reviewed.json", [a["id"] for a in acts])
        return log(f"reviews: starting point recorded ({len(acts)} recent activities)")
    done, profile = set(st or []), user_profile.load()
    todo = [a for a in acts if (a["id"] == only if only else a["id"] not in done)]
    for a in todo[:limit]:
        done.add(a["id"])
        if not dry:
            write("reviewed.json", sorted(done)[-500:])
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
        prompt = (f"{context.build()}\n\n=== HOW TO REPLY ===\n{ACTIONS_HELP}\n{REVIEW_TASK}\n"
                  f"{detail}\n\nRULE FINDINGS FOR THIS SESSION:\n{facts}")
        if dry:
            reply, ops = parse(coach(prompt, kind="session review"))
            auto, gated, notes = apply_auto(ops, dry=True)
            print(detail, "\n---\n", reply, *notes, *("WOULD ASK: " + actions.describe(o) for o in gated), sep="\n")
            continue
        live = Live(f"🏋️ Looking at your {'gym session' if a['type'] == 'gym' else a['type']}…")
        set_review(a["id"], status="working", at=dt.datetime.now(dt.timezone.utc).isoformat())
        last = [0.0]

        def both(buf):                                 # Telegram fills in, and so does the app
            live.text(buf)
            m = re.search(r"<summary>(.*?)</summary>", buf, re.S)
            if m and time.time() - last[0] > 2:
                last[0] = time.time()
                set_review(a["id"], partial=m.group(1).strip())
        try:
            reply, ops = parse(coach(prompt, on_text=both, kind="session review"))
        except Exception as e:
            log("review failed:", e)
            live.finish(f"⚠️ Couldn't review that session: {e}"[:400])
            set_review(a["id"], status="failed", error=str(e)[:300])
            continue
        summary, reply = split_summary(reply)
        auto, gated, notes = apply_auto(ops)
        if a["type"] == "gym":                         # an alternate was done instead: its own numbers have moved too
            main = {x["id"]: x["exercise"] for ss in json.loads((REPO / "plan.json").read_text())["days"].values() for x in ss}
            swapped = {x["slot"] for x in gym_sets(a["id"]) if x.get("slot") in main and x.get("exercise_id") != main[x["slot"]]}
            actions.ask_alternates(sorted(swapped - {o.get("slot") for o in auto}), keep=True)
        body = "\n\n".join([reply] + notes)
        key = f" {a['session_key']}" if a.get("session_key") else ""
        live.finish(body, saved=f"[review of {a['day']} {a['type']}{key}] {body}", topic=f"session:{a['id']}")
        if hits:                                       # covered here, so the nudge check won't repeat them
            write("nudged.json", sorted(set(read("nudged.json", [])) | {f["key"] for f in hits})[-500:])
        done_review = {"status": "done", "summary": summary, "text": body, "partial": None}
        if gated:
            done_review |= {"ops": gated, "suggest": [actions.describe(o) for o in gated], "pid": offer(gated, a["id"])}
        set_review(a["id"], **done_review)


# ---------------------------------------------------------------- main
def app_jobs():
    """Requests from the app (e.g. "update the current progressions"), next to the Telegram loop so neither waits."""
    jobs.reset()
    while True:
        try:
            if jobs.work(coach, context.build, log) or issues.work(coach, context.build, log) or fit.work(coach, context.build, log):
                continue
        except Exception as e:
            log("app jobs:", e)
        time.sleep(4)


# ---------------------------------------------------------------- chat in the app
# The Train page's chat leaves a coach_jobs row: kind 'chat' for a message (the app has already saved it to messages, so
# it's in the history like a Telegram one), kind 'approve' for a tap on a change the coach suggested there. The reply
# fills in output.partial as it's written, then goes to messages (channel 'app'). One thread of its own, so a long
# alternates job never keeps me waiting.
APP_CHANNEL = ("CHANNEL NOW: the app's Coach tab, not Telegram. Same style: plain text, short, no markdown. "
               "Changes that need Vis's OK get buttons in the app.\n\n")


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
    talk = topics.conversation(topic, q.get("detail"), session_detail)
    reply, auto, gated, notes = think(q["text"], live=Partial(job), extra=APP_CHANNEL, talk=talk)
    body = "\n\n".join([reply] + notes)
    remember("agent", body, "app", topic)
    return {"reply": body, **({"ops": gated, "suggest": [actions.describe(o) for o in gated]} if gated else {})}


def review_approve(q):
    """A tap in the app on a change a session review suggested. Telegram offered the same change with buttons: whichever
    answers first counts, and the other then says it's already handled."""
    s, r = sb.call("GET", sb.mine("activities", f"select=id,data&id=eq.{q['activity']}"))
    review = ((r[0].get("data") or {}).get("review") or {}) if s == 200 and r else {}
    pend = read("pending.json", {})
    p = pend.pop(review.get("pid"), None)
    if not review.get("ops") or review.get("decided") or not p:
        return {"reply": "That suggestion has already been handled."}
    if pend.get("_last") == review["pid"]:
        pend.pop("_last")
    write("pending.json", pend)
    if p.get("message_id"):
        try:
            tg("editMessageReplyMarkup", {"chat_id": CHAT_ID, "message_id": p["message_id"], "reply_markup": {"inline_keyboard": []}})
        except Exception:
            pass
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
    if not out.get("ops") or out.get("decided"):
        return {"reply": "That suggestion has already been handled."}
    ok, ops, topic = bool(q.get("ok")), weekplan.with_parts(out["ops"], q.get("parts")), topics.of(orig.get("input"))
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
    """Guides take minutes, so they have a thread of their own; the suggestions are written in between."""
    while True:
        try:
            if research.work(log, tell=remember) or suggest.work(coach, context.build, log):
                continue
        except Exception as e:
            log("researcher:", e)
        time.sleep(4)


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
        jobs.patch(job, {"status": "done", "output": out})
        log("app chat done:", job["kind"])
    except Exception as e:
        log("app chat failed:", e)
        remember("agent", f"⚠️ The coach didn't answer: {e}"[:500], "app", topics.of(job["input"]))
        jobs.patch(job, {"status": "failed", "error": str(e)[:300]})
    return True


def app_chat():
    while True:
        try:
            if chat_work():
                continue
        except Exception as e:
            log("app chat:", e)
        time.sleep(2)


def run():
    if not TOKEN or not CHAT_ID:
        sys.exit("COACH_TELEGRAM_TOKEN / TELEGRAM_CHAT_ID missing from ~/gym-planner/.env")
    log("coach bot up")
    threading.Thread(target=app_jobs, daemon=True).start()
    threading.Thread(target=app_chat, daemon=True).start()
    threading.Thread(target=researcher, daemon=True).start()
    rt = read("runtime.json", {})
    while True:
        try:
            if time.time() - rt.get("reviewed_at", 0) > REVIEW_EVERY:
                rt["reviewed_at"] = time.time()
                write("runtime.json", rt)
                try:
                    review_sessions()
                except Exception as e:
                    log("review check failed:", e)
            if time.time() - rt.get("nudged_at", 0) > NUDGE_EVERY:
                rt["nudged_at"] = time.time()
                write("runtime.json", rt)
                try:
                    check_nudges()
                except Exception as e:
                    log("nudge check failed:", e)
            ups = tg("getUpdates", {"timeout": 50, "offset": rt.get("offset", 0),
                                    "allowed_updates": ["message", "callback_query"]}, timeout=65) or []
            for u in ups:
                rt["offset"] = u["update_id"] + 1
                write("runtime.json", rt)          # move past it first, so a crash can't loop on one message
                try:
                    handle(u)
                except Exception:
                    log("handle failed:", traceback.format_exc())
        except Exception as e:
            log("loop error:", e)
            time.sleep(10)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    if cmd == "run":
        run()
    elif cmd == "ask":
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
