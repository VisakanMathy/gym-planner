"""Weekly progress review: Supabase + profile -> Claude -> the app's Coach tab.
Run by launchd on Sunday evening (tools/install_weekly_review.sh).

    .venv/bin/python db/weekly_review.py              # review the week ending today, save it to the app
    .venv/bin/python db/weekly_review.py --dry-run    # print the review, send nothing
    .venv/bin/python db/weekly_review.py --data       # print only the data the review is made from

Review only: it reads, never writes to the database, and proposes nothing that changes the plan.
The week is Monday to today; on a Monday (a Sunday run that slipped past midnight) it is the week just ended.
    --day 2026-12-20                              # review the week ending on that day instead
The scheduled run waits until the Mac is properly awake, because a sleeping Mac cuts the call off.
The previous 3 weeks and 6 weeks of lift history are included for trends.
It is written through the paid API (bot/llm.py), with no tools and the same instructions as the rest of the coach (bot/context.py).
"""
import datetime as dt, json, pathlib, subprocess, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb
from snapshot import bundle
from garmin_sync import tell
sys.path.append(str(pathlib.Path(__file__).resolve().parents[1] / "bot"))
import bot, texts

REPO = pathlib.Path(__file__).resolve().parents[1]


def wait_until_awake(limit_h=24):
    """Return once a 60s nap takes about 60s of wall time, i.e. the Mac did not sleep through it."""
    end = time.time() + limit_h * 3600
    while time.time() < end:
        t = time.time()
        time.sleep(60)
        if time.time() - t < 75:
            return
    raise RuntimeError(f"the Mac was not awake long enough in {limit_h}h")


def review_with_retry(today, scheduled, tries=3):
    for n in range(1, tries + 1):
        try:
            return review(today)
        except (subprocess.TimeoutExpired, RuntimeError) as e:
            print(f"attempt {n} of {tries} failed: {str(e)[-300:]}", flush=True)
            if n == tries:
                raise
            if scheduled:
                wait_until_awake()


def review_day(now):
    if "--day" in sys.argv:
        return dt.date.fromisoformat(sys.argv[sys.argv.index("--day") + 1])
    return now - dt.timedelta(days=1) if now.weekday() == 0 else now


def review(today):
    # caffeinate -i stops the Mac idling to sleep mid-call (closing the lid still sleeps it)
    awake = subprocess.Popen(["/usr/bin/caffeinate", "-i"])
    try:
        return bot.parse(bot.coach(texts.text("weekly"), timeout=300, kind="weekly review", today=today))[0]
    finally:
        awake.terminate()


def busy_lately(today, days=14):
    """Has this person done anything to review? Without it there's nothing to say, and nothing to pay for."""
    s, r = sb.call("GET", sb.mine("activities", f"select=id&status=eq.done&day=gte.{today - dt.timedelta(days=days)}&day=lte.{today}&limit=1"))
    if s != 200:
        raise RuntimeError(f"Supabase {s}: {r}")
    return bool(r)


def one(today, scheduled, dry):
    """Review this person's week. True unless it failed, which they're told."""
    stamp = f"{dt.datetime.now():%Y-%m-%d %H:%M} {sb.user_id()[:8]}"
    try:
        if not busy_lately(today):
            print(f"{stamp} nothing to review")
            return True
        text = f"🏋️ Weekly review, week of {today - dt.timedelta(days=today.weekday()):%d %b}\n\n" + review_with_retry(today, scheduled)
        if dry:
            print(text)
            return True
        tell(text)
        print(f"{stamp} sent ({len(text)} chars)")
        return True
    except Exception as e:
        print(f"{stamp} FAILED: {e}")
        if not dry:
            try:
                tell("⚠️ This week's review couldn't be written.")
            except Exception as e2:
                print(f"{stamp} not told: {e2}")
        return False


def main():
    """Everybody with an account. By hand with --dry-run, --data or --day, only the owner."""
    today = review_day(dt.date.today())
    dry, by_hand = "--dry-run" in sys.argv, bool({"--dry-run", "--data", "--day"} & set(sys.argv))
    scheduled = not sys.stdout.isatty() and not by_hand
    if scheduled:
        wait_until_awake()
    # Freshen Garmin first so Sunday's activities are in.
    subprocess.run([sys.executable, str(REPO / "db" / "garmin_sync.py")], cwd=REPO, timeout=300, capture_output=by_hand)
    if "--data" in sys.argv:
        with sb.acting(sb.owner()):
            return print(json.dumps(bundle(today), indent=1, default=str, ensure_ascii=False))
    good = True
    for uid in [sb.owner()] if by_hand else list(sb.everyone()):
        with sb.acting(uid):
            good = one(today, scheduled, dry) and good
    sys.exit(not good)


if __name__ == "__main__":
    main()
