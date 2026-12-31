"""The conversations in the app's Coach tab. Each message has a topic: week, goals, goal:<id>, injuries, injury:<id>,
session:<activity id>, exercise:<id>, splits, split:<id or active> or other. In the app the coach reads the conversation it is in,
what that is about, and a glimpse of the others, so a sore knee mentioned in one still counts in the next.
Nudges and the weekly review are kept under week.
"""
import json, re
import sb, texts

KINDS = {"week": "this week and next", "goals": "their goals together", "goal": "one of their goals", "injuries": "injuries and improvements in general",
         "injury": "one injury or improvement", "session": "a session they finished", "exercise": "one exercise", "splits": "drafting a new split or session",
         "split": "one split", "act": "one of their activities, its guide and your suggestions for it", "other": "general questions"}
HERE, ELSEWHERE = 30, 14          # messages read from this conversation and from the others; message.talk() keeps the recent ones


def of(q):
    """The topic of a job from the app; anything that isn't one of ours is week."""
    t = str((q or {}).get("topic") or "week")
    return t if re.fullmatch(r"[a-z]+(:[A-Za-z0-9_-]+)?", t) and t.split(":")[0] in KINDS else "week"


def around(a):
    """The warm-up, extras and cool-down kept with an activity, and how to change them."""
    r = a.get("routine") or {}
    now = "\n".join(f"{name}: " + (", ".join(f"{x['exercise']} {x.get('detail') or ''} {x.get('startW') or ''}".strip() for x in r.get(p) or []) or "none yet") for p, name in (("warmup", "Warm-up"), ("main", "Main session, besides the activity itself"), ("cooldown", "Cool-down")))
    return f"\nTheir session around it, edited in Build under Activities:\n{now}\n" + texts.text("routine-change", key=a.get("key"))


def subject(topic, session_detail, call, mine):
    """The thing itself, for the topics that are about one."""
    kind, _, rid = topic.partition(":")

    def row(table, select="*"):
        s, r = call("GET", mine(table, f"select={select}&id=eq.{rid}"))
        return r[0] if s == 200 and r else None
    if kind in ("goal", "injury"):
        r = row("profile_goals" if kind == "goal" else "profile_injuries")
        return json.dumps({k: v for k, v in r.items() if k not in ("id", "user_id", "activity_id", "created_at", "updated_at") and v not in (None, "", [], {})},
                          ensure_ascii=False) if r else "(they have removed it since)"
    if kind == "act":
        r = row("profile_activities")
        return json.dumps({k: r.get(k) for k in ("name", "status", "often", "days", "months", "level", "details", "coach") if r.get(k)}, ensure_ascii=False) + around(r) if r else "(they have removed it since)"
    if kind == "session":
        a = row("activities")
        return session_detail(a) if a else "(they have deleted it since)"
    if kind == "exercise":
        return f"exercise id {rid}: its slot, current progression and logged sets are in the split and lifts given"
    if kind == "split":
        if rid == "active":
            return "the live split, above"
        d = row("plans", "version,active,plan")
        if not d:
            return "(they have deleted it since)"
        p = d["plan"]
        days = {p.get("day_labels", {}).get(k, k): [f"{s.get('exercise')} {s.get('detail') or ''}".strip() for s in v if s.get("stage") == "main"] for k, v in p.get("days", {}).items()}
        return (f"{p.get('name') or 'untitled'}, {'live' if d.get('active') else 'a draft: the live plan is untouched, and they edit it in Build'}. "
                f"Goal: {p.get('goal') or 'none given'}. Main exercises: {json.dumps(days, ensure_ascii=False)}\n"
                "You can't edit a draft. Say what you'd change, or save a new version with plan_draft if they ask for one.")
    return ""


def conversation(topic, detail, session_detail, call=None, mine=None):
    """(what it's about, its messages, messages from the others), newest first."""
    call, mine = call or sb.call, mine or sb.mine
    get = lambda q, n: (lambda s, r: r if s == 200 else [])(*call("GET", mine("messages", f"select=role,text,topic,created_at&{q}&order=created_at.desc&limit={n}")))
    about = "\n".join(x for x in (KINDS[topic.split(":")[0]], subject(topic, session_detail, call, mine), detail and f"On their screen now: {str(detail)[:600]}") if x)
    return about, get(f"topic=eq.{topic}", HERE), get(f"topic=neq.{topic}", ELSEWHERE)
