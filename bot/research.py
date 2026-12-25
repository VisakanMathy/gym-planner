"""Researches an activity and writes its guide, following the guide-rules text (texts.py). Only the activity, the level and the
exercise list go in: nothing about the user. The model is one function (`model`), so another can take its place. Whatever it
writes is checked in code (guides.py, and each source's title against the published record) and sent back until it's right.
"""
import difflib, functools, json, re, time, urllib.parse, urllib.request, uuid
import guides, jobs, llm, plans, sb, texts

WEB = [{"type": "web_search_20260318", "name": "web_search", "max_uses": 20}, {"type": "web_fetch_20260318", "name": "web_fetch", "max_uses": 30}]
LEVELS = {"new": "new to it", "casual": "casual", "regular": "regular", "competitive": "competitive"}
TRIES = 3
class Stopped(Exception):
    """Withdrawn in the app."""


def model(prompt, on_step, timeout=900, private=False):
    """One run of a model that can search the web and open pages. on_step(kind, text): search, open or write. private: only the user will read it."""
    return llm.run("research", llm.CAREFUL, ["You research training evidence carefully and report only what you have opened and checked."], prompt, tools=WEB,
                   on_step=on_step, timeout=timeout, max_tokens=64000, user=private)[0]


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
    text = run(texts.text("guide-check") + "\n" + json.dumps({k: g.get(k) for k in ("activity", "level", "changes", "points", "injuries", "sources")}, ensure_ascii=False), on_step)
    found = json.loads(text[text.index("["):text.rindex("]") + 1])
    return [f'{x["where"]}: {x["problem"]}' for x in found if isinstance(x, dict) and x.get("where") and x.get("problem")]


def write_guide(activity, level, exercises, own=(), on_step=lambda kind, text: None, run=model, look=published_title):
    """The finished guide. Raises if it still breaks the rules after TRIES."""
    listed = "\n".join(f'{e["id"]} | {e["name"]} | {", ".join(e.get("groups") or [])}' for e in exercises)
    ask = f"{texts.text("guide-rules")}\n\n# This guide\n\nActivity: {activity}\nLevel: {LEVELS[level]}\n\nExercise list (id | name | muscle groups):\n{listed}\n"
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


# ---------------------------------------------------------------- asked for in the app: a coach_jobs row of kind 'research'
def get(path):
    s, r = sb.call("GET", path)
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {r}")
    return r


def progress(job):
    """Shows each step in the app. Raises Stopped once I've stopped it there."""
    steps, last = [], [0]

    def step(kind, text):
        steps.append({"kind": kind, "text": str(text)[:300], "at": round(time.time() - start)})
        if kind in ("search", "open") and time.time() - last[0] < 1.5:
            return
        last[0] = time.time()
        s, r = jobs.patch(job, {"output": {"steps": steps[-80:]}}, only="working")
        if s == 200 and not r:
            raise Stopped()
    start = time.time()
    return step, steps


def save(activity, level, g, steps, private=False):
    """A new version: for everyone, with nothing in the row to say who asked, or private to the user."""
    whose = f"eq.{sb.user_id()}" if private else "is.null"
    old = get(f"/rest/v1/guides?select=version&user_id={whose}&activity=eq.{activity}&level=eq.{level}&order=version.desc&limit=1")
    row = {"activity": activity, "level": level, "version": (old[0]["version"] if old else 0) + 1, "sources": g["sources"],
           "guide": {**{k: v for k, v in g.items() if k != "sources"}, "steps": steps}, **({"user_id": sb.user_id()} if private else {})}
    s, r = sb.call("POST", "/rest/v1/guides", row, prefer="return=representation")
    if s >= 300:
        raise RuntimeError(f"Supabase {s}: {r}")
    return r[0]


def work(log=print, write=write_guide, tell=None):
    """One request, if there is one. True when something was done."""
    todo = get(sb.mine("coach_jobs", "select=id,kind,input&status=eq.pending&kind=eq.research&order=created_at&limit=1"))
    if not todo:
        return False
    job = todo[0]
    s, got = jobs.patch(job, {"status": "working"}, only="pending")
    if s != 200 or not got:
        return True
    try:
        a = get(sb.mine("profile_activities", f"select=id,key,name,level&id=eq.{uuid.UUID(str(job['input'].get('activity')))}"))
        if not a or a[0]["level"] not in LEVELS:
            raise RuntimeError("the activity needs a level first")
        a = a[0]
        own = guides.own_words([p["plan"] for p in get(sb.mine("plans", "select=plan&or=(active.is.true,version.eq.draft)"))],
                               get(sb.mine("profile_goals", "select=goal")), get(sb.mine("profile_activities", "select=key,name")), a["key"])
        step, steps = progress(job)
        private = llm.route() == "claude-code"              # their own subscription, so it's for them alone. The paid API writes for everyone
        g = write(a["name"], a["level"], plans.exercises() if private else plans.shared_exercises(), own, step, functools.partial(model, private=private))
        row = save(a["key"], a["level"], g, steps, private)
        jobs.patch(job, {"status": "done", "output": {"guide": row["id"]}})
        if tell:                                            # lights the dot in the app, and starts that activity's conversation
            tell("agent", f"The {a['name'].lower()} guide is ready to read.", "app", f"act:{a['id']}")
        log("guide written:", a["key"], a["level"], "version", row["version"], "private" if private else "shared")
    except Stopped:
        log("research stopped in the app")
    except Exception as e:
        log("research failed:", e)
        jobs.patch(job, {"status": "failed", "error": str(e)[:300]}, only="working")
    return True


# ---------------------------------------------------------------- the guides in use, as files any model can read
def as_text(name, row):
    g, tag = row["guide"], lambda x: "judgement" if x["basis"] != "studies" else f'{x.get("strength")} evidence: {x.get("evidence")}; sources {", ".join(map(str, x.get("sources") or []))}'
    link = lambda c: ", ".join(l[1] for l in c.get("links") or [])
    return "\n".join([f"# {name}: activity guide", "", f"Level: {LEVELS[row['level']]}. Checked {row['checked_on']}.", "", g.get("summary") or "", "", "## What changes in the gym",
                      *(f'- **{c["title"]}.** {c["text"]} ({link(c)}) [{tag(c)}]' for c in g["changes"]), "", "## What matters",
                      *(f'- {p["do"]} {p["use"]} [{tag(p)}]' for p in g.get("points") or []), "", "## Injuries to watch",
                      *(f'- **{x["name"]}** ({x["risk"]} risk): {x.get("cause") or ""} {x["action"]}' for x in g.get("injuries") or []), "", "## Sources",
                      *(f'{s["n"]}. [{s["authors"]} {s["year"]}: {s["title"]}]({s["url"]}). {s["who"]}. {s["found"]}' for s in row["sources"]), ""])


def in_use(activities):
    """{activity key: the guide as text} for the ones this user chose in the app."""
    chosen = {a["guide_id"]: a for a in activities if a.get("guide_id") and a["status"] != "inactive"}
    rows = get(f"/rest/v1/guides?select=*&id=in.({','.join(chosen)})&or=(user_id.is.null,user_id.eq.{sb.user_id()})") if chosen else []      # never someone else's
    return {chosen[r["id"]]["key"]: as_text(chosen[r["id"]]["name"], r) for r in rows}
