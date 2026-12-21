"""What the coach's Claude calls use, one line per call in coach/state/usage.jsonl (local, not in git).

    .venv/bin/python bot/usage.py             # last 30 days, by feature and by day
    .venv/bin/python bot/usage.py --days 7

Counts come from Claude's own end-of-call report and include any helper agents the coach started. Failed calls are kept
too: they use tokens as well. "API value" is what the call would cost at API prices; the coach runs on the Claude login.
"""
import collections, datetime as dt, json, pathlib, sys

FILE = pathlib.Path(__file__).resolve().parents[1] / "coach" / "state" / "usage.jsonl"
KEYS = {"in": ("inputTokens", "input_tokens"), "stored": ("cacheCreationInputTokens", "cache_creation_input_tokens"),
        "reread": ("cacheReadInputTokens", "cache_read_input_tokens"), "out": ("outputTokens", "output_tokens")}


def entry(kind, result, now=None):
    """One record from the CLI's final "result" event. modelUsage covers every model used; usage is the fallback."""
    models = result.get("modelUsage") or {}
    parts, col = (list(models.values()), 0) if models else ([result.get("usage") or {}], 1)
    return {"at": (now or dt.datetime.now()).isoformat(timespec="seconds"), "kind": kind, "models": sorted(models),
            **{k: sum(int(p.get(names[col]) or 0) for p in parts) for k, names in KEYS.items()},
            "usd": result.get("total_cost_usd"), "ok": not result.get("is_error")}


def record(kind, result, file=None):
    """Never raises: losing a count must not lose the coach's answer."""
    try:
        file = file or FILE
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open("a") as f:
            f.write(json.dumps(entry(kind, result)) + "\n")
    except Exception as e:
        print("usage not recorded:", e, flush=True)


def table(title, groups):
    print(f"\n{title:<22}{'calls':>6}{'new in':>10}{'stored':>10}{'re-read':>11}{'written':>9}{'total':>11}{'API value':>11}")
    for name, rows in groups:
        n = {k: sum(r[k] for r in rows) for k in KEYS}
        print(f"{name:<22}{len(rows):>6}{n['in']:>10,}{n['stored']:>10,}{n['reread']:>11,}{n['out']:>9,}{sum(n.values()):>11,}"
              f"{'$%.2f' % sum(r.get('usd') or 0 for r in rows):>11}")


def main():
    days = int(sys.argv[sys.argv.index("--days") + 1]) if "--days" in sys.argv else 30
    since = (dt.date.today() - dt.timedelta(days=days - 1)).isoformat()
    rows = [r for r in map(json.loads, FILE.read_text().splitlines()) if r["at"] >= since] if FILE.exists() else []
    if not rows:
        return print(f"No coach calls recorded in the last {days} days.")
    for title, key in (("By feature", lambda r: r["kind"]), ("By day", lambda r: r["at"][:10])):
        g = collections.defaultdict(list)
        for r in rows:
            g[key(r)].append(r)
        table(title, sorted(g.items()))
    table("", [("Total", rows)])


if __name__ == "__main__":
    main()
