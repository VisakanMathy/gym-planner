"""What each AI call used and cost, one row a call in the locked `coach_usage` table, and the daily limit for each person.

    .venv/bin/python bot/usage.py             # last 30 days, by feature, model and day
    .venv/bin/python bot/usage.py --days 7

The dollars are worked out here from the counts the API reports and the prices below. The bill itself is in the Claude Console.
"""
import collections, datetime as dt, pathlib, sys
sys.path.append(str(pathlib.Path(__file__).resolve().parents[1] / "db"))
import sb

# Dollars per million tokens: read, written. platform.claude.com/docs/en/about-claude/pricing, 10 Dec 2026. Haiku costs more over 100,000 tokens a
# message, which no call here comes near.
PRICES = {"claude-haiku-5-5": (.10, .50), "claude-sonnet-5-6": (2, 10), "claude-sonnet-5-5": (2, 10), "claude-sonnet-5": (2, 10), "claude-opus-5-6": (4, 20)}
REREAD = {"claude-haiku-5-5": .1, "claude-sonnet-5": .1}               # share of the read price for text it was sent minutes ago; .05 for the rest
STORED, SEARCH = 1.25, .01                                              # keeping text ready for five minutes; one web search
DAY_USD, BACKGROUND = .50, .6     # a person's limit for a day; jobs nobody is waiting for stop at this share, so there's some left to chat
KEYS = {"read": "input_tokens", "stored": "cache_creation_input_tokens", "reread": "cache_read_input_tokens", "written": "output_tokens"}


def cost(model, n, searches=0):
    into, out = PRICES.get(model, PRICES["claude-opus-5-6"])            # an unknown model counts as the dearest
    return ((n["read"] + n["stored"] * STORED + n["reread"] * REREAD.get(model, .05)) * into + n["written"] * out) / 1e6 + searches * SEARCH


def entry(kind, replies, ok=True):
    """One row from the API's replies. After a declined question, `iterations` lists each model that ran; otherwise the reply's own usage is all there is."""
    total, usd, searches, models = dict.fromkeys(KEYS, 0), 0, 0, []
    for r in replies:
        tried = r.usage.iterations or []
        parts = tried if any(i.type == "fallback_message" for i in tried) else [r.usage]
        found = getattr(r.usage.server_tool_use, "web_search_requests", 0) or 0
        searches, usd = searches + found, usd + found * SEARCH
        for p in parts:
            n, model = {k: getattr(p, a, 0) or 0 for k, a in KEYS.items()}, getattr(p, "model", None) or r.model
            usd += cost(model, n)
            models.append(model)
            total = {k: total[k] + n[k] for k in KEYS}
    return {"kind": kind, "model": ", ".join(sorted(set(models))), **total, "searches": searches, "usd": round(usd, 6), "ok": ok}


def record(kind, replies, ok=True, user=True):
    """Never raises: losing a count must not lose the coach's answer."""
    try:
        if replies:
            save(entry(kind, replies, ok), user)
    except Exception as e:
        print("usage not recorded:", e, flush=True)


def save(row, user=True):
    """Never raises either."""
    try:
        s, r = sb.call("POST", "/rest/v1/coach_usage", {**row, "user_id": sb.user_id() if user else None}, prefer="return=minimal")
        if s not in (200, 201):
            print("usage not recorded:", s, r, flush=True)
    except Exception as e:
        print("usage not recorded:", e, flush=True)


def allow(kind):
    """Raises once today's limit is used up, or when it can't be checked."""
    start = dt.datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0).astimezone(dt.timezone.utc)
    s, rows = sb.call("GET", sb.mine("coach_usage", f"select=usd&at=gte.{start:%Y-%m-%dT%H:%M:%SZ}"))
    if s != 200:
        raise RuntimeError("couldn't check today's limit")
    if sum(float(r["usd"]) for r in rows) >= DAY_USD * (1 if kind == "chat" else BACKGROUND):
        raise RuntimeError("today's limit is used up. It starts again at midnight")


def table(title, groups):
    print(f"\n{title:<34}{'calls':>6}{'read':>10}{'stored':>10}{'re-read':>11}{'written':>9}{'searches':>9}{'cost':>9}")
    for name, rows in groups:
        n = {k: sum(r[k] for r in rows) for k in (*KEYS, "searches")}
        print(f"{name:<34}{len(rows):>6}{n['read']:>10,}{n['stored']:>10,}{n['reread']:>11,}{n['written']:>9,}{n['searches']:>9}{'$%.3f' % sum(float(r['usd']) for r in rows):>9}")


def main():
    days = int(sys.argv[sys.argv.index("--days") + 1]) if "--days" in sys.argv else 30
    s, rows = sb.call("GET", f"/rest/v1/coach_usage?select=*&at=gte.{dt.date.today() - dt.timedelta(days=days - 1)}&order=at")
    if s != 200:
        raise SystemExit(f"couldn't read the usage: {s} {rows}")
    if not rows:
        return print(f"No coach calls recorded in the last {days} days.")
    for title, key in (("By feature", lambda r: r["kind"]), ("By model", lambda r: r["model"]), ("By day", lambda r: r["at"][:10])):
        g = collections.defaultdict(list)
        for r in rows:
            g[key(r)].append(r)
        table(title, sorted(g.items()))
    table("", [("Total", rows)])


if __name__ == "__main__":
    main()
