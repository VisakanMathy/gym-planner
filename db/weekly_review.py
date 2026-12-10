"""Weekly progress review: Supabase + profile -> Claude -> Telegram (through the coach bot).
Run by launchd on Sunday evening (tools/install_weekly_review.sh).

    .venv/bin/python db/weekly_review.py              # review the week ending today, send to Telegram
    .venv/bin/python db/weekly_review.py --dry-run    # print the review, send nothing
    .venv/bin/python db/weekly_review.py --data       # print only the data bundle Claude would get

Review only: it reads, never writes to the database, and proposes nothing that changes the plan.
The week is Monday to today. The previous 3 weeks and 6 weeks of lift history are included for trends.
Claude runs through the local `claude` CLI (your Claude Code login), with no tools.
"""
import collections, datetime as dt, json, pathlib, subprocess, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import sb
from snapshot import bundle
from garmin_sync import telegram

REPO = pathlib.Path(__file__).resolve().parents[1]
CLAUDE = pathlib.Path.home() / ".local" / "bin" / "claude"
LIMIT = 4000                      # Telegram caps a message at 4096 characters


PROMPT = """You are my coach doing my weekly progress review. Below is my profile, goals, targets, rules and \
the last few weeks of training data as JSON.

Write it for a Telegram message I read on my phone in under a minute. Plain text, no markdown \
(no asterisks, #, or tables). HARD LIMIT: 700 characters. Fewer is better. Short lines.

The main thing I want is what to try next week. Use exactly this shape:

➡️ Next week
🏃 <the runs: how many, and for each the type, distance and target pace or HR cap>
🏋️ <the weights to try: only lifts that change, e.g. "Row 18kg, calf raise 14kg, OHP test 14kg". \
Say "rest the same" for everything else in a few words.>
🎯 <one focus or fix for the week, e.g. a form cue for a lift that hurt, or "keep easy runs easy">

📊 <ONE line on why: the week's headline, e.g. "Gym moving fast, running light (1 run, 7 km).">

Rules: only what matters for the goal (running first, strength in support). Weight increases follow my \
double-progression rule; never add weight to a lift my notes say is causing pain. Respect my week rules \
(Lower at least 48h before intervals, the long run or football). No per-lift lists, no stats, no caveats \
about missing data. This is advice only.

DATA:
"""


def review(data):
    r = subprocess.run([str(CLAUDE), "-p", "--model", "opus", "--tools", "", "--no-session-persistence",
                        "--output-format", "text"],
                       input=PROMPT + json.dumps(data, default=str, ensure_ascii=False),
                       capture_output=True, text=True, timeout=600, cwd=REPO)
    if r.returncode != 0 or not r.stdout.strip():
        raise RuntimeError(f"claude exited {r.returncode}: {(r.stderr or r.stdout)[-500:]}")
    return r.stdout.strip()


def chunks(text):
    out, cur = [], ""
    for para in text.split("\n\n"):
        if cur and len(cur) + len(para) + 2 > LIMIT:
            out.append(cur)
            cur = ""
        cur = f"{cur}\n\n{para}" if cur else para
        while len(cur) > LIMIT:
            out.append(cur[:LIMIT])
            cur = cur[LIMIT:]
    return out + ([cur] if cur else [])


def main():
    today = dt.date.today()
    stamp = dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    try:
        # Freshen Garmin first so Sunday's activities are in.
        subprocess.run([sys.executable, str(REPO / "db" / "garmin_sync.py")], cwd=REPO, timeout=300,
                       capture_output="--dry-run" in sys.argv or "--data" in sys.argv)
        data = bundle(today)
        if "--data" in sys.argv:
            print(json.dumps(data, indent=1, default=str, ensure_ascii=False))
            return
        text = f"🏋️ Weekly review, week of {today - dt.timedelta(days=today.weekday()):%d %b}\n\n" + review(data)
        print(f"{stamp} review:\n{text}\n")
        if "--dry-run" in sys.argv:
            return
        for part in chunks(text):
            telegram(part)
        print(f"{stamp} sent ({len(text)} chars)")
    except Exception as e:
        print(f"{stamp} FAILED: {e}")
        if "--dry-run" not in sys.argv and "--data" not in sys.argv:
            telegram(f"⚠️ The weekly gym review failed: {e}"[:LIMIT] + "\nLog: ~/Library/Logs/gym-weekly-review.log")
        sys.exit(1)


if __name__ == "__main__":
    main()
