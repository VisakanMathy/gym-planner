"""Tiny Supabase REST helper using .env (secret key: bypasses row security; Mac-side only).

The secret key can reach everybody's rows, so everything about a person is done inside `with acting(their id):`, and goes through
mine(). Outside it, user_id() and mine() raise: a mistake stops the work instead of mixing two people up.
"""
import contextlib, contextvars, json, pathlib, re, urllib.request, urllib.error
HERE = pathlib.Path(__file__).resolve().parents[1]
ENV = {m[1]: m[2].strip().strip('"').strip("'") for l in (HERE / ".env").read_text().splitlines()
       if (m := re.match(r"^\s*([A-Z_]+)\s*=\s*(.*)$", l.strip()))}
URL = ENV["SUPABASE_URL"].rstrip("/")
PRODUCTION = URL == "https://gwwgluttupkbmtyjyfme.supabase.co"      # the database real people use; the same address as in index.html

def only_in_production(what):
    if not PRODUCTION:
        raise SystemExit(f"{what} is only for production, and this folder's .env is for another database")

def never_in_production(what):
    if PRODUCTION:
        raise SystemExit(f"{what} is never for production, and this folder's .env is for production")

def call(method, path, body=None, key=None, token=None, prefer=None):
    key = key or ENV["SUPABASE_SERVICE_ROLE_KEY"]
    h = {"apikey": key, "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    if prefer:
        h["Prefer"] = prefer
    req = urllib.request.Request(URL + path, method=method, headers=h,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            t = r.read()
            return r.status, (json.loads(t) if t else None)
    except urllib.error.HTTPError as e:
        t = e.read()
        try:
            return e.code, json.loads(t)
        except Exception:
            return e.code, t.decode(errors="replace")

_who = contextvars.ContextVar("who", default=None)      # a new thread starts without one

@contextlib.contextmanager
def acting(uid):
    """Everything inside is for this person. Refuses to switch from one person to another halfway."""
    if not re.fullmatch(r"[0-9a-f-]{36}", str(uid or "")):
        raise RuntimeError("no such person")
    if _who.get() not in (None, uid):
        raise RuntimeError("already working for someone else")
    before = _who.set(uid)
    try:
        yield uid
    finally:
        _who.reset(before)

def user_id():
    """The person being worked for."""
    uid = _who.get()
    if not uid:
        raise RuntimeError("nobody to work for: use sb.acting()")
    return uid

def mine(table, query="", uid=None):
    """The REST path for one person's rows. The secret key skips row security, so every read, change and delete goes through this."""
    return f"/rest/v1/{table}?user_id=eq.{uid or user_id()}" + (f"&{query}" if query else "")

def everyone():
    """{user id: email} of everybody with an account."""
    s, r = call("GET", "/auth/v1/admin/users?per_page=1000")
    if s != 200:
        raise RuntimeError(f"Supabase {s}: couldn't look up the users")
    return {u["id"]: u.get("email") for u in r.get("users", [])}

def owner():
    """Whose Mac this is (OWNER_EMAIL in .env), for the scripts run by hand and the Garmin sync."""
    email = ENV.get("OWNER_EMAIL")
    if not email:
        raise RuntimeError("set OWNER_EMAIL in .env")
    uid = next((i for i, e in everyone().items() if e and e.lower() == email.lower()), None)
    if not uid:
        raise RuntimeError("the owner isn't in Supabase")
    return uid

def whose(table, query):
    """Who has rows like these, longest waiting first. Only the ids come back, never what's in the rows."""
    s, r = call("GET", f"/rest/v1/{table}?select=user_id&{query}&limit=500")
    if s != 200:
        raise RuntimeError(f"Supabase {s}: couldn't look for work in {table}")
    return list(dict.fromkeys(x["user_id"] for x in r))
