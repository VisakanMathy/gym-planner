"""Checks an activity guide before it is kept, whichever model wrote it. The rules it was written to are in
coach/research/guide-rules.md. A guide is about the activity: it may point to exercises, exercise types and muscle groups,
never to a session, a split, a goal or another activity.
"""
import re

LINKS, BASIS, LEVELS = {"exercise", "type", "muscle"}, {"studies", "judgement"}, {"High", "Medium", "Low"}
FOR = ["new", "casual", "regular", "competitive"]          # one guide covers them all, with a note on each
STRENGTH = {"strong", "moderate", "weak"}
ADVICE = 30                        # words, at most, in the advice of a change: what studies say has its own line
WRITER = r"\b(?:[Ww]e|[Oo]ur|I (?:found|did|could|read|opened|saw))\b"          # a guide is the app's, not one writer's
PERSONAL = r"\b(?:(?:your|my|their|the user's) (?:goals?|plan|week|split|injur(?:y|ies))|block review|Session [A-Z0-9]|the user)\b"


def own_words(plans, goals, activities, activity):
    """What only makes sense for this person: names of splits and sessions, goals, and their other activities."""
    names = [n for p in plans for n in (p.get("name"), (p.get("split") or {}).get("name"), *(p.get("day_labels") or {}).values())]
    return {n.strip() for n in [*names, *(g["goal"] for g in goals), *(a["name"] for a in activities if a["key"] != activity)] if n and n.strip()}


def texts(g):
    """Every sentence shown in the guide, with where it is. Sources keep their papers' own words."""
    yield "summary", g.get("summary")
    for part, keys in (("changes", ("title", "text", "studies", "evidence")), ("points", ("do", "use", "evidence")), ("levels", ("text", "evidence")), ("injuries", ("name", "cause", "action"))):
        for i, x in enumerate(g.get(part) or [], 1):
            for k in keys:
                yield f"{part} {i} {k}", x.get(k)
    for i, x in enumerate(g.get("gaps") or [], 1):
        yield f"gaps {i}", x


def problems(g, exercises, own=()):
    """What has to be fixed, in words the writer can act on. Empty = it can be kept."""
    out, ids = [], {e["id"] for e in exercises}
    muscles, sources = {m for e in exercises for m in e.get("groups") or []}, {s.get("n") for s in g.get("sources") or []}
    for where, t in texts(g):
        found = [m[0] for m in re.finditer(PERSONAL, t or "", re.I)] + [w for w in own if re.search(rf"(?<!\w){re.escape(w)}(?!\w)", t or "")]
        out += [f'{where}: mentions "{w}". Only exercises, exercise types and muscle groups are allowed' for w in dict.fromkeys(found)]
        out += [f'{where}: says "{m[0]}". Leave the writer out of it' for m in [re.search(WRITER, t or "")] if m]
    if not g.get("changes"):
        out.append("changes: missing")
    if [x.get("level") for x in g.get("levels") or []] != FOR or not all((x.get("text") or "").strip() for x in g["levels"]):
        out.append("levels: needs one entry with a text for each of new, casual, regular and competitive, in that order")
    for i, c in enumerate(g.get("changes") or [], 1):
        if len((c.get("text") or "").split()) > ADVICE:
            out.append(f"changes {i}: the advice is over {ADVICE} words. Keep only what to do, and put what studies found in studies")
        if not (c.get("studies") or "").strip():
            out.append(f"changes {i}: studies is missing")
        for link in c.get("links") or []:
            kind, to = (link + [None, None])[:2] if isinstance(link, list) else (None, link)
            if kind not in LINKS:
                out.append(f"changes {i}: can't link to {kind or to}")
            elif (kind == "exercise" and to not in ids) or (kind == "muscle" and to not in muscles):
                out.append(f'changes {i}: "{to}" isn\'t in the exercise list')
    for part in ("changes", "points", "levels", "injuries"):
        for i, x in enumerate(g.get(part) or [], 1):
            if part != "injuries" and x.get("basis") not in BASIS:
                out.append(f"{part} {i}: basis must be studies or judgement")
            if x.get("basis") == "studies" and not x.get("sources"):
                out.append(f"{part} {i}: says it's from studies but names no source")
            if x.get("basis") == "studies" and (x.get("strength") not in STRENGTH or not x.get("evidence")):
                out.append(f"{part} {i}: say how strong the evidence is (strong, moderate or weak) and what it rests on")
            if set(x.get("sources") or []) - sources:
                out.append(f"{part} {i}: names a source that isn't listed")
            if part == "injuries" and not {x.get("risk"), x.get("severity")} <= LEVELS:
                out.append(f"injuries {i}: risk and severity must be High, Medium or Low")
    for s in g.get("sources") or []:
        if not re.match(r"https://", s.get("url") or "") or re.search(r"/rest/|format=json|[?&](?:query|term)=", s["url"]):
            out.append(f"source {s.get('n')}: needs a link to a page a person can read")
    return out
