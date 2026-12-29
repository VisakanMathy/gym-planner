"""Researches an activity and writes the app's guide to it, following the guide-rules text (texts.py). Only the activity and the
exercise list go in: nothing about any user. Only the owner starts it, with tools/guides.py: nothing in the app can. The model is one function (`model`), so another can take its place. Whatever it
writes is checked in code (guides.py, and each source's title against the published record) and sent back until it's right.
"""
import difflib, json, re, time, urllib.parse, urllib.request
import guides, llm, sb, texts

WEB = [{"type": "web_search_20260318", "name": "web_search", "max_uses": 20}, {"type": "web_fetch_20260318", "name": "web_fetch", "max_uses": 30}]
LEVELS = {"new": "new to it", "casual": "casual", "regular": "regular", "competitive": "competitive"}
TRIES = 3


def model(prompt, on_step, timeout=900, paid=False):
    """One run of a model that can search the web and open pages. on_step(kind, text): search, open or write. paid: on the API key, not the owner's own plan."""
    return llm.run("research", llm.CAREFUL, ["You research training evidence carefully and report only what you have opened and checked."], prompt, tools=WEB,
                   on_step=on_step, timeout=timeout, max_tokens=64000, user=not paid)[0]


def parse(text):
    return json.loads(text[text.index("{"):text.rindex("}") + 1])


def published_title(url):
    """The title PubMed has for a link, or None when it isn't a PubMed link or can't be reached."""
    m = re.search(r"/PMC(\d+)", url) or re.search(r"pubmed\.ncbi\.nlm\.nih\.gov/(\d+)", url)
    if not m:
        return None
    q = urllib.parse.urlencode({"db": "pmc" if "/PMC" in url else "pubmed", "id": m[1], "retmode": "json"})
    try:
        with urllib.request.urlopen("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?" + q, timeout=15) as r:
            return json.load(r)["result"][m[1]].get("title")
    except Exception:
        return None


def wrong_titles(g, look=published_title, wait=0.4):
    """Problems with sources whose link leads to a different paper. Marks the ones that were confirmed."""
    out, plain = [], lambda t: re.sub(r"\W+", " ", t.lower()).strip()
    for s in g.get("sources") or []:
        real = look(s.get("url") or "")
        time.sleep(wait)                                    # PubMed allows three a second
        s["confirmed"] = bool(real) and difflib.SequenceMatcher(None, plain(real), plain(s.get("title") or ""), autojunk=False).ratio() > .9
        if real and not s["confirmed"]:
            out.append(f'source {s.get("n")}: the link is to "{real}". Use that title if it is the paper you mean, or fix the link')
    return out


def unfair(g, run, on_step):
    """What a second reader finds when it compares the guide with its sources."""
    on_step("check", "A second reader is comparing each point with its source")
    text = run(texts.text("guide-check") + "\n" + json.dumps({k: g.get(k) for k in ("activity", "changes", "points", "levels", "injuries", "sources")}, ensure_ascii=False), on_step)
    found = json.loads(text[text.index("["):text.rindex("]") + 1])
    return [f'{x["where"]}: {x["problem"]}' for x in found if isinstance(x, dict) and x.get("where") and x.get("problem")]


def write_guide(activity, exercises, own=(), on_step=lambda kind, text: None, run=model, look=published_title):
    """The finished guide. Raises if it still breaks the rules after TRIES."""
    listed = "\n".join(f'{e["id"]} | {e["name"]} | {", ".join(e.get("groups") or [])}' for e in exercises)
    ask = f"{texts.text("guide-rules")}\n\n# This guide\n\nActivity: {activity}\n\nExercise list (id | name | muscle groups):\n{listed}\n"
    todo, prompt, read = [], ask, False
    for n in range(TRIES + 1):                              # one more for what the second reader finds
        text = run(prompt, on_step)
        on_step("check", "Checking the rules and every source")
        try:
            g = parse(text)
            todo = guides.problems(g, exercises, own) + wrong_titles(g, look)
        except (ValueError, AttributeError, TypeError):
            todo = ["the reply wasn't the JSON asked for"]
        if not todo and not read:                           # once: the fixes it asks for are checked by the rules above
            read, todo = True, unfair(g, run, on_step)
        if not todo:
            on_step("done", "Passed every check")
            return g
        for t in todo:
            on_step("fix", t)
        prompt = f"{ask}\n# Your last version\n\n{text}\n\n# Fix these and reply with the whole JSON again\n\n" + "\n".join("- " + t for t in todo)
    raise RuntimeError("still not right after %d tries: %s" % (TRIES + 1, "; ".join(todo[:5])))


# ---------------------------------------------------------------- kept in the database
def get(path):
    s, r = sb.call("GET", path)
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {r}")
    return r


def save(activity, g, steps, wrote):
    """A new version, for everyone. wrote: 'api' or 'claude-code', so the ones to write again are easy to find."""
    old = get(f"/rest/v1/guides?select=version&user_id=is.null&activity=eq.{activity}&level=eq.all&order=version.desc&limit=1")
    s, r = sb.call("POST", "/rest/v1/guides", {"activity": activity, "level": "all", "version": (old[0]["version"] if old else 0) + 1, "sources": g["sources"], "wrote": wrote,
                                               "guide": {**{k: v for k, v in g.items() if k != "sources"}, "steps": steps}}, prefer="return=representation")
    if s >= 300:
        raise RuntimeError(f"Supabase {s}: {r}")
    return r[0]


# ---------------------------------------------------------------- the guides in use, as files any model can read
def as_text(name, row, level=None):
    """level: the reader's, so only the note for theirs goes in; all of them when it isn't known."""
    g, tag = row["guide"], lambda x: "judgement" if x["basis"] != "studies" else f'{x.get("strength")} evidence: {x.get("evidence")}; sources {", ".join(map(str, x.get("sources") or []))}'
    link = lambda c: ", ".join(l[1] for l in c.get("links") or [])
    return "\n".join([f"# {name}: activity guide", "", f"Level: {LEVELS.get(row['level'], 'everyone')}. Checked {row['checked_on']}.", "", g.get("summary") or "", "", "## What changes in the gym",
                      *(f'- **{c["title"]}.** {c["text"]} ({link(c)}){" What studies say: " + c["studies"] if c.get("studies") else ""} [{tag(c)}]' for c in g["changes"]), "", "## What matters",
                      *(f'- {p["do"]} {p["use"]} [{tag(p)}]' for p in g.get("points") or []), "", *(["## By level", *(f'- {LEVELS[x["level"]]}: {x["text"]} [{tag(x)}]' for x in g["levels"] if level in (None, x["level"])), ""] if g.get("levels") else []), "## Injuries to watch",
                      *(f'- **{x["name"]}** ({x["risk"]} risk): {x.get("cause") or ""} {x["action"]}' for x in g.get("injuries") or []), "", "## Sources",
                      *(f'{s["n"]}. [{s["authors"]} {s["year"]}: {s["title"]}]({s["url"]}). {s["who"]}. {s["found"]}' for s in row["sources"]), ""])


def pick(rows, activity, level, me):
    """The guide for one of my activities, without me choosing: my own if I have one, then the app's, then an older one for my level."""
    mine = [r for r in rows if r["activity"] == activity and (r.get("user_id") in (None, me)) and (r.get("user_id") or r["level"] in ("all", level))]
    return max(mine, key=lambda r: (r.get("user_id") == me, r["level"] == "all", r["level"] == level, r["version"]), default=None)


def in_use(activities):
    """{activity key: the guide as text} for everything they do that has one."""
    acts = [a for a in activities if a["status"] != "inactive"]
    if not acts:
        return {}
    rows = get(f"/rest/v1/guides?select=*&activity=in.({','.join(a['key'] for a in acts)})&or=(user_id.is.null,user_id.eq.{sb.user_id()})")     # never someone else's
    found = {a["key"]: (a, pick(rows, a["key"], a.get("level"), sb.user_id())) for a in acts}
    return {k: as_text(a["name"], r, a.get("level")) for k, (a, r) in found.items() if r}
