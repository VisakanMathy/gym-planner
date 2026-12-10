"""Telegram coach bot (@Vis_coach_bot). Long-polls Telegram, answers through the coach agent
(`claude -p --agent coach` on the claude.ai subscription login), applies plan changes, and sends nudges.
Run by launchd as com.gymplanner.coach (tools/install_coach.sh).

    .venv/bin/python bot/bot.py run                  # the daemon
    .venv/bin/python bot/bot.py ask "legs heavy"     # one message through the coach, nothing sent or applied
    .venv/bin/python bot/bot.py nudge --dry-run      # rule checks now, print instead of send

State in coach/state/: runtime.json (Telegram offset, last nudge check), pending.json (changes waiting for a tap),
nudged.json (finding keys already sent). Conversation history lives in the Supabase `messages` table.
"""
import datetime as dt, json, os, pathlib, re, subprocess, sys, time, traceback, urllib.parse, urllib.request, uuid

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(REPO / "db"), str(REPO / "bot")]
import sb, actions, nudge

STATE = REPO / "coach" / "state"
CLAUDE = pathlib.Path.home() / ".local" / "bin" / "claude"
TOKEN = sb.ENV.get("COACH_TELEGRAM_TOKEN")
CHAT_ID = int(sb.ENV.get("TELEGRAM_CHAT_ID", "0"))
NUDGE_EVERY = 30 * 60
HISTORY = 16
YES = re.compile(r"^\s*(yes|y|ok|okay|do it|go|approve|👍|✅)\b", re.I)
NO = re.compile(r"^\s*(no|n|nope|cancel|skip|❌)\b", re.I)
HELP = ("I'm your coach. Tell me how a session went, ask what to do today, or say what's changed "
        "(\"legs heavy\", \"football moved to Saturday\"). I'll nudge you when you do a bit too much or too little.\n"
        "Tip and weight changes I make myself and tell you; bigger plan changes come with a button.")

ACTIONS_HELP = """
CHANNEL: Telegram, read on a phone. Plain text, no markdown, no tables. Under 900 characters unless Vis asks for
detail. Lead with what to do.

CHANGING THINGS: you have no write tools. To change the plan or profile, end your reply with one block:
<actions>[ ...ops... ]</actions>
Ops (slot ids from plan.json, exercise ids from exercises.json):
  {"op":"set","slot":"<slot id>","field":"prog|cues|startW|detail|rest","value":<new value>,"why":"<short>"}
  {"op":"swap","slot":"<slot id>","exercise":"<exercise id>","prog":"<optional new tip>","why":"<short>"}
  {"op":"profile","path":"<dotted path, e.g. sports.football.usual_day>","value":<value>,"why":"<short>"}
Applied straight away (Vis agreed): `set` on prog, cues or startW, for weight/rep bumps that follow double
progression and for card tips. Say in the reply what you changed. Everything else is shown to Vis with a button,
so phrase it as a suggestion. Keep fields you aren't changing out of the ops. No block if nothing changes.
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


def tg(method, payload, timeout=30):
    req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/{method}", method="POST",
                                 data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read()).get("result")


def send(text, buttons=None, edit=None):
    p = {"chat_id": CHAT_ID, "text": text[:4000]}
    if buttons:
        p["reply_markup"] = {"inline_keyboard": [buttons]}
    if edit:
        try:
            return tg("editMessageText", {**p, "message_id": edit})
        except Exception:
            pass
    return tg("sendMessage", p)


def remember(role, text):
    sb.call("POST", "/rest/v1/messages", {"user_id": user(), "role": role, "text": text[:8000], "channel": "telegram"},
            prefer="return=minimal")


_uid = None
def user():
    global _uid
    _uid = _uid or sb.user_id()
    return _uid


def history():
    s, r = sb.call("GET", f"/rest/v1/messages?select=role,text,created_at&order=created_at.desc&limit={HISTORY}")
    rows = list(reversed(r)) if s == 200 else []
    return "\n".join(f"[{m['created_at'][:16].replace('T', ' ')}] {'Vis' if m['role'] == 'me' else 'Coach'}: {m['text']}"
                     for m in rows)


# ---------------------------------------------------------------- the coach
def coach(prompt, timeout=900):
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}
    cmd = [str(CLAUDE), "-p", "--agent", "coach", "--output-format", "json", "--no-session-persistence",
           "--allowedTools", "Read,Grep,Glob,WebSearch,WebFetch,Agent,Bash(.venv/bin/python db/snapshot.py:*)",
           "--disallowedTools", "Write,Edit,NotebookEdit"]
    r = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=timeout, env=env, cwd=REPO)
    try:
        out = json.loads(r.stdout)
    except Exception:
        raise RuntimeError(f"claude exit {r.returncode}: {(r.stderr or r.stdout).strip()[:300]}")
    if out.get("is_error") or not out.get("result"):
        raise RuntimeError("claude error: " + str(out.get("result") or out.get("subtype"))[:300])
    return out["result"].strip()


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


def think(text, *, dry=False):
    """One message from Vis -> (reply text, auto ops applied/would apply, gated ops, notes)."""
    prompt = (f"Today is {dt.date.today():%A %d %B %Y}. Start from the training-snapshot data "
              f"(`.venv/bin/python db/snapshot.py`) unless the question doesn't need it.\n{ACTIONS_HELP}\n"
              f"RECENT CONVERSATION:\n{history() or '(none)'}\n\nVIS NOW: {text}")
    reply, ops = parse(coach(prompt))
    auto, gated, errors = actions.split(ops)
    notes = [f"(skipped a malformed change: {e})" for e in errors]
    if auto:
        try:
            v = actions.commit(auto, "coach auto: " + "; ".join(actions.describe(o) for o in auto), dry=dry)
            notes.append(f"✏️ {'Would publish' if dry else 'Plan updated to'} {v}: "
                         + "; ".join(f"{o['slot']} {o['field']}" for o in auto))
        except Exception as e:
            notes.append(f"⚠️ Couldn't apply the tip/weight change: {e}")
    return reply, auto, gated, notes


def offer(gated):
    pid = uuid.uuid4().hex[:8]
    pend = read("pending.json", {})
    pend[pid] = {"ops": gated, "created": time.time()}
    write("pending.json", pend)
    lines = "\n".join("• " + actions.describe(o) for o in gated)
    msg = send(f"Suggested change:\n{lines}", [{"text": "✅ Do it", "callback_data": f"ok:{pid}"},
                                               {"text": "❌ No", "callback_data": f"no:{pid}"}])
    pend[pid]["message_id"] = msg and msg.get("message_id")
    pend["_last"] = pid
    write("pending.json", pend)


def answer(kind, pid):
    pend = read("pending.json", {})
    p = pend.pop(pid, None)
    if pend.get("_last") == pid:
        pend.pop("_last")
    write("pending.json", pend)
    if not p:
        return send("That suggestion has already been handled.")
    if p.get("message_id"):
        try:
            tg("editMessageReplyMarkup", {"chat_id": CHAT_ID, "message_id": p["message_id"], "reply_markup": {"inline_keyboard": []}})
        except Exception:
            pass
    if kind != "ok":
        remember("me", "No to: " + "; ".join(actions.describe(o) for o in p["ops"]))
        return send("Left as it is.")
    try:
        v = actions.commit(p["ops"], "approved: " + "; ".join(actions.describe(o) for o in p["ops"]))
    except Exception as e:
        return send(f"⚠️ Couldn't apply it: {e}")
    remember("me", "Yes to: " + "; ".join(actions.describe(o) for o in p["ops"]))
    send(f"✅ Done. Plan is now {v}; the app picks it up next time you open it.")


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
    wait = send("🏋️ Thinking…")
    try:
        reply, auto, gated, notes = think(text)
    except Exception as e:
        log("coach failed:", e)
        return send(f"⚠️ The coach didn't answer: {e}"[:500], edit=wait and wait.get("message_id"))
    body = "\n\n".join([reply] + notes)
    send(body, edit=wait and wait.get("message_id"))
    remember("agent", body)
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
def check_nudges(dry=False):
    today = dt.date.today()
    acts, sets = nudge.fetch(today)
    seen = set(read("nudged.json", []))
    fresh = [f for f in nudge.findings(acts, sets, today) if f["key"] not in seen]
    if not fresh:
        return log("nudges: nothing new")
    facts = "\n".join(f"- [{f['kind']}] {f['text']}" for f in fresh)
    try:
        text = coach(f"Today is {today:%A %d %B %Y}. These rule checks just fired on Vis's training:\n{facts}\n\n"
                     "Write one Telegram nudge, plain text, 2-4 short lines, no greeting: what happened in plain words "
                     "and the one thing to do about it this week. If one says Vis did too little, be encouraging and "
                     "push. Don't invent data beyond these facts and the snapshot. No <actions> block.", timeout=600)
        text = parse(text)[0]
    except Exception as e:
        log("nudge wording failed, sending the raw facts:", e)
        text = "Heads-up from your coach:\n" + facts
    if dry:
        return print(text)
    send("👀 " + text)
    remember("agent", text)
    write("nudged.json", sorted(seen | {f["key"] for f in fresh})[-500:])


# ---------------------------------------------------------------- main
def run():
    if not TOKEN or not CHAT_ID:
        sys.exit("COACH_TELEGRAM_TOKEN / TELEGRAM_CHAT_ID missing from ~/gym-planner/.env")
    log("coach bot up")
    rt = read("runtime.json", {})
    while True:
        try:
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
    elif cmd == "nudge":
        check_nudges(dry="--dry-run" in sys.argv)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
