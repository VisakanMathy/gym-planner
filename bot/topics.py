"""The conversations in the app's Coach tab. Each message has a topic: week, goals, goal:<id>, injuries, injury:<id>,
session:<activity id>, exercise:<id>, splits, split:<id or active> or other. In the app the coach reads the conversation it is in,
what that is about, and a glimpse of the others, so a sore knee mentioned in one still counts in the next. Telegram stays
one chat (bot.history) and is kept under week.
"""
import json, re
import sb

KINDS = {"week": "planning this week and next", "goals": "Vis's goals together", "goal": "one of Vis's goals", "injuries": "injuries and improvements in general",
         "injury": "one injury or improvement", "session": "a session Vis finished", "exercise": "one exercise", "splits": "drafting a new split or session",
         "split": "one split", "act": "one of Vis's activities, its guide and your suggestions for it", "other": "general questions"}
HERE, ELSEWHERE, GLIMPSE = 30, 14, 400          # messages from this conversation, from the others, and how much of each of those
FILL_IN = {
    "goals": """If Vis describes a goal to add, fill in the app's form for them: one op and nothing else,
{"op":"profile","path":"goals","value":{"goal":"<in Vis's own words>","activity":"<activity key, or gym>","due":"YYYY-MM-DD, only if Vis gave a time","lifts":[{"exercise":"<exercise id>","target":<number>,"unit":"kg|reps|sec|min"}]}}
(lifts only for gym goals, and only a target Vis gave).""",
    "injuries": """If Vis describes an injury or something to improve, fill in the app's form for them: one op and nothing else,
{"op":"profile","path":"injuries","value":{"kind":"injury|weaker_side|improvement","name":"<short>","side":"left|right|both|middle","since":"YYYY-MM-01","severity":"mild|moderate|severe","flares":"most_days|weekly|monthly|rarely|not_any_more","triggers":["running|jumping|squatting|bending|sitting|pushing|pulling|overhead|gripping, or a few of Vis's own words when none fits"]}}
Give the safety advice it needs first (sharp, severe or worsening: stop and see a professional)."""}
FILLED = ("\nLeave out anything Vis didn't say. Vis checks the form and saves it, so say you've filled it in, never that it's added. "
          "Ask one short question instead if you can't tell what they want.")

APPLY = """When Vis asks to apply the suggestions to their ongoing split, do it in this reply. Check each of your suggestions, and each gym change in the
activity's guide, against the live split and COMING UP:
- Already covered: say so in a few words and send no op for it.
- Missing: send the ops that put it in, `set` or `swap` for the split and `schedule` for when things happen, all in one block. Vis applies them with
  one tap, so say what will change, never that it's done.
- A slot whose id names another exercise than the one in it was swapped by Vis: don't swap it back.
- If no op can do it (a new slot, how to run a session), say in one sentence what to do instead.
If everything is covered, say that and send no ops."""


def of(q):
    """The topic of a job from the app; anything that isn't one of ours is week."""
    t = str((q or {}).get("topic") or "week")
    return t if re.fullmatch(r"[a-z]+(:[A-Za-z0-9_-]+)?", t) and t.split(":")[0] in KINDS else "week"


def lines(rows, cut=None, label=False):
    out = []
    for m in reversed(rows):
        text = m["text"] if not cut or len(m["text"]) <= cut else m["text"][:cut].rstrip() + " …"
        where = f" ({m['topic'].split(':')[0]})" if label else ""
        out.append(f"[{m['created_at'][:16].replace('T', ' ')}]{where} {'Vis' if m['role'] == 'me' else 'Coach'}: {text}")
    return "\n".join(out)


def subject(topic, session_detail, call, mine):
    """The thing itself, for the topics that are about one."""
    kind, _, rid = topic.partition(":")

    def row(table, select="*"):
        s, r = call("GET", mine(table, f"select={select}&id=eq.{rid}"))
        return r[0] if s == 200 and r else None
    if kind in ("goal", "injury"):
        r = row("profile_goals" if kind == "goal" else "profile_injuries")
        return json.dumps({k: v for k, v in r.items() if k not in ("id", "user_id", "activity_id", "created_at", "updated_at") and v not in (None, "", [], {})},
                          ensure_ascii=False) if r else "(Vis has removed it since)"
    if kind == "act":
        r = row("profile_activities")
        return json.dumps({k: r.get(k) for k in ("name", "status", "often", "days", "months", "level", "details", "coach") if r.get(k)}, ensure_ascii=False) if r else "(Vis has removed it since)"
    if kind == "session":
        a = row("activities")
        return session_detail(a) if a else "(Vis has deleted it since)"
    if kind == "exercise":
        return f"exercise id {rid}: its slot, current progression and logged sets are in the plan and data above"
    if kind == "split":
        if rid == "active":
            return "the live split, above"
        d = row("plans", "version,active,plan")
        if not d:
            return "(Vis has deleted it since)"
        p = d["plan"]
        days = {p.get("day_labels", {}).get(k, k): [f"{s.get('exercise')} {s.get('detail') or ''}".strip() for s in v if s.get("stage") == "main"] for k, v in p.get("days", {}).items()}
        return (f"{p.get('name') or 'untitled'}, {'live' if d.get('active') else 'a draft: the live plan is untouched, and Vis edits it in Build'}. "
                f"Goal: {p.get('goal') or 'none given'}. Main exercises: {json.dumps(days, ensure_ascii=False)}\n"
                "You can't edit a draft. Say what you'd change, or save a new version with plan_draft if Vis asks for one.")
    return ""


def conversation(topic, detail, session_detail, call=None, mine=None):
    call, mine = call or sb.call, mine or sb.mine
    get = lambda q, n: (lambda s, r: r if s == 200 else [])(*call("GET", mine("messages", f"select=role,text,topic,created_at&{q}&order=created_at.desc&limit={n}")))
    kind = topic.split(":")[0]
    about, here, rest = subject(topic, session_detail, call, mine), get(f"topic=eq.{topic}", HERE), get(f"topic=neq.{topic}", ELSEWHERE)
    fill = f"\n{FILL_IN[kind]}{FILLED}" if kind in FILL_IN else f"\n{APPLY}" if kind == "act" else ""
    return (f"=== THIS CONVERSATION IS ABOUT: {KINDS[kind]} ===\n" + "\n".join(x for x in (about, detail and f"On Vis's screen now: {str(detail)[:600]}") if x) + fill
            + f"\n\n=== VIS'S OTHER CONVERSATIONS, latest messages, shortened. Use what matters here (pain, tiredness, plans); don't answer them ===\n{lines(rest, GLIMPSE, True) or '(none)'}"
            + f"\n\n=== THIS CONVERSATION SO FAR ===\n{lines(here) or '(just started)'}")
