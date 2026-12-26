"""Who can use the app. New sign-ups are switched off in Supabase, so inviting someone means making their account; they then sign in with
Google, which finds it by the email address.

    .venv/bin/python tools/people.py                    # who has an account, and when they were last here
    .venv/bin/python tools/people.py invite EMAIL       # make an empty account
    .venv/bin/python tools/people.py remove EMAIL       # delete someone's account and everything of theirs. Asks first

Works on the database this folder's .env is for, and says which.
"""
import pathlib, re, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "db"))
import sb

APP = "https://visakanmathy.github.io/gym-planner/"


def clean(email):
    email = email.strip().lower()
    if not re.fullmatch(r"[^@\s,;<>]+@[^@\s,;<>]+\.[a-z]{2,}", email):
        raise SystemExit(f"{email!r} isn't an email address")
    return email


def users():
    s, r = sb.call("GET", "/auth/v1/admin/users?per_page=1000")
    if s != 200:
        raise SystemExit(f"couldn't read the accounts: {s}")
    return r.get("users", [])


def find(email):
    return next((u for u in users() if (u.get("email") or "").lower() == email), None)


def counts(uid):
    """What someone would lose."""
    out = {}
    for t in ("plans", "activities", "sets", "messages"):
        s, r = sb.call("GET", sb.mine(t, "select=id&limit=1000", uid))
        if s != 200:
            raise SystemExit(f"couldn't read their {t}: {s}")
        out[t] = f"{len(r)}{'+' if len(r) == 1000 else ''}"
    return out


def show():
    for u in sorted(users(), key=lambda u: u["created_at"]):
        print(f"{u.get('email')}  invited {u['created_at'][:10]}, " + (f"last signed in {u['last_sign_in_at'][:10]}" if u.get("last_sign_in_at") else "not signed in yet"))


def invite(email):
    email = clean(email)
    if find(email):
        raise SystemExit(f"{email} already has an account")
    # confirmed, so Google can match it: only someone who can prove to Google that the address is theirs gets in. No password is set
    s, r = sb.call("POST", "/auth/v1/admin/users", {"email": email, "email_confirm": True})
    if s >= 300:
        raise SystemExit(f"couldn't make the account: {s} {r}")
    print(f"{email} can now sign in with Google at {APP}" if sb.PRODUCTION else f"made {email}, in the developer version only: they can't get into the real app")
    if sb.PRODUCTION and not sb.ENV.get("ANTHROPIC_API_KEY"):
        print("The coach can't answer them yet: there's no ANTHROPIC_API_KEY in .env")


def remove(email, ask=input):
    u = find(email := clean(email))
    if not u:
        raise SystemExit(f"{email} doesn't have an account")
    if email == (sb.ENV.get("OWNER_EMAIL") or "").lower() or not sb.ENV.get("OWNER_EMAIL"):
        raise SystemExit("that's the owner's account (or OWNER_EMAIL isn't set, so it can't be told apart): not removed")
    print(f"{email} has " + ", ".join(f"{n} {t}" for t, n in counts(u["id"]).items()) + ". All of it goes, for good.")
    if ask("Type their email address to delete it: ").strip().lower() != email:
        raise SystemExit("nothing deleted")
    s, r = sb.call("DELETE", f"/auth/v1/admin/users/{u['id']}")
    if s >= 300:
        raise SystemExit(f"couldn't delete it: {s} {r}")
    print("deleted")


if __name__ == "__main__":
    print("Production, the real app" if sb.PRODUCTION else "Developer version, made-up people")
    match sys.argv[1:]:
        case []: show()
        case ["invite", email]: invite(email)
        case ["remove", email]: remove(email)
        case _: sys.exit(__doc__)
