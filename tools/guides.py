"""The app's activity guides: the same ones for everybody. Only run by hand, by the owner: nothing anyone does in the app starts research.

    .venv/bin/python tools/guides.py                        # what there is, and what people do that has none
    .venv/bin/python tools/guides.py needed                 # only the sports people do that have no guide, for a regular look. Changes nothing
    .venv/bin/python tools/guides.py write KEY "Name"       # research one and keep it as a draft in drafts/guides/, to read first
    .venv/bin/python tools/guides.py write KEY "Name" --api # the same, on the API key instead of the owner's Claude plan
    .venv/bin/python tools/guides.py review                 # every draft in one file to read: drafts/guides/Guides to review.md
    .venv/bin/python tools/guides.py publish KEY            # put the draft in the app, for everyone

KEY is what the app calls the activity, e.g. football or run. Works on the database this folder's .env is for, and says which.
Each guide keeps what wrote it. Ones written on a personal plan are to be written again with --api before the app charges anyone.
"""
import collections, json, pathlib, re, sys, time
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "db"), str(ROOT / "bot")]
import guides, llm, plans, research, sb

DRAFTS = ROOT / "drafts" / "guides"


def someone():
    """Whose Claude sign-in it runs on: the owner's, or anybody's on the developer version."""
    return sb.owner() if sb.PRODUCTION else sorted(sb.everyone())[0]


def missing(acts, have):
    """[(activity, how many people do it)] for those without a guide, most wanted first."""
    n = collections.Counter(a["key"] for a in acts if a["status"] != "inactive")
    return [(k, c) for k, c in n.most_common() if k not in have]


def wanted(acts, have, drafts):
    """One line for each guide that's needed: how many people, never who."""
    return [f"{k}: {n} {'person' if n == 1 else 'people'}{', a draft is waiting to be read' if k in drafts else ''}" for k, n in missing(acts, have)]


def needed():
    have = {r["activity"] for r in research.get("/rest/v1/guides?select=activity&user_id=is.null&level=eq.all")}
    lines = wanted(research.get("/rest/v1/profile_activities?select=key,status"), have, {f.stem for f in DRAFTS.glob("*.json")})
    print("\n".join(["Guides needed:", *lines]) if lines else "No guides needed")


def show():
    rows = research.get("/rest/v1/guides?select=activity,level,version,wrote,checked_on&user_id=is.null&order=activity,version")
    new = {r["activity"]: r for r in rows if r["level"] == "all"}
    for k, r in new.items():
        print(f"{k:16} version {r['version']}, checked {r['checked_on']}, written by {r['wrote'] or 'not known'}")
    old = sorted({f"{r['activity']} ({r['level']})" for r in rows if r["level"] != "all" and r["activity"] not in new})
    if old:
        print("only an older one for one level:", ", ".join(old))
    print("no guide yet:", ", ".join(f"{k} ({n})" for k, n in missing(research.get("/rest/v1/profile_activities?select=key,status"), new)) or "none")


def write(key, name, paid):
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", key):
        raise SystemExit(f"{key!r} isn't an activity's key")
    with sb.acting(someone()):
        wrote = "api" if paid else llm.route()
        if not paid and wrote != "claude-code":
            raise SystemExit("this folder uses the API key. Add --api if that's what you want")
        print(f"Researching {name} with {'the API key' if paid else 'your Claude plan'}", flush=True)
        steps, start = [], time.time()

        def step(kind, text):
            steps.append({"kind": kind, "text": str(text)[:300], "at": round(time.time() - start)})
            print(f"{steps[-1]['at']:>5}s {kind:7} {steps[-1]['text'][:140]}", flush=True)
        g = research.write_guide(name, plans.shared_exercises(), on_step=step, run=lambda p, s: research.model(p, s, paid=paid))
    DRAFTS.mkdir(parents=True, exist_ok=True)
    (DRAFTS / f"{key}.json").write_text(json.dumps({"key": key, "name": name, "wrote": wrote, "guide": g, "steps": steps}, ensure_ascii=False, indent=1))
    print("Draft kept. Read it, then: tools/guides.py publish", key)


def summary(d):
    """One draft, short enough to read next to twenty others."""
    g = d["guide"]
    how = lambda x: "judgement" if x["basis"] != "studies" else f"{x['strength']} evidence: {x['evidence']}"
    ok = sum(bool(s.get("confirmed")) for s in g["sources"])
    return "\n".join([f"## {d['name']}", "", g["summary"], *(["", "**Not much research exists on this one.**"] if g.get("enough_research") is False else []), "", "**What changes in the gym**", "",
                      *(f"- **{c['title']}.** {c['text']}\n  - *What studies say:* {c['studies']} *({how(c)})*" for c in g["changes"]), "", "**By level**", "",
                      *(f"- **{research.LEVELS[x['level']].capitalize()}:** {x['text']} *({how(x)})*" for x in g["levels"]), "", "**Injuries to watch**", "",
                      *(f"- **{x['name']}** ({x['risk'].lower()} risk): {x['action']}" for x in g.get("injuries") or []), "", "**What studies can't say yet**", "", *(f"- {x}" for x in g.get("gaps") or []), "",
                      f"Sources: {len(g['sources'])}, {ok} with a title confirmed on PubMed.", *(f"{s['n']}. [{s['title']}]({s['url']}) ({s['year']}, {s['type']})" for s in g["sources"]), ""])


def review():
    drafts = sorted((json.loads(f.read_text()) for f in DRAFTS.glob("*.json")), key=lambda d: d["name"])
    (DRAFTS / "Guides to review.md").write_text("\n".join([f"# Guides to review ({len(drafts)})", "", "Drafts: none of these is in the app until it's published.", "", *(f"- {d['name']}" for d in drafts), "", *map(summary, drafts)]))
    print(len(drafts), "drafts in", DRAFTS / "Guides to review.md")


def publish(key):
    d = json.loads((DRAFTS / f"{key}.json").read_text())
    bad = guides.problems(d["guide"], plans.shared_exercises())
    if bad:
        raise SystemExit("not published:\n" + "\n".join(bad))
    r = research.save(d["key"], d["guide"], d["steps"], d["wrote"])
    print(f"{d['name']}: version {r['version']} is in the app, for everyone")


def main(a):
    print("Production, the real app" if sb.PRODUCTION else "The developer version")
    if not a:
        return show()
    if a == ["needed"]:
        return needed()
    if a[0] == "write" and len(a) in (3, 4) and a[3:] in ([], ["--api"]):
        return write(a[1], a[2], bool(a[3:]))
    if a == ["review"]:
        return review()
    if a[0] == "publish" and len(a) == 2:
        return publish(a[1])
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
