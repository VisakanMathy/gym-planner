"""The app on this Mac against the developer database, and the coach that answers in it, with buttons to be each of the made-up people (tools/dev_people.py).

    .venv/bin/python tools/dev_app.py [port]        # default 8770, only reachable from this Mac
"""
import atexit, http.server, json, pathlib, re, signal, subprocess, sys
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "db"))
import sb

TYPES = {".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml"}
BAR = """<div style="background:#6546b0;color:#fff;text-align:center;font:13px -apple-system;padding:6px">Developer version, made-up people:
%s</div><script>async function devBe(email){ await db.auth.signOut(); localStorage.clear();
const { error } = await db.auth.signInWithPassword({ email, password:%s }); if(error) alert(error.message); location.reload(); }
addEventListener('DOMContentLoaded', () => { window.showLogin = () => { setTabs(null); document.getElementById('root').innerHTML =      // no Google or email here: these people are made up
  '<div class="slide login"><h2 class="ex-name">Who do you want to be?</h2><p class="ex-detail">Pick Sam, Priya or Alex in the purple bar above.</p></div>'; }; if(document.querySelector('.login')) showLogin(); });</script>"""


def page():
    b = (ROOT / "index.html").read_text()
    b, n = re.subn(r"const GYM_CONFIG = \{.*?\};", lambda m: "const GYM_CONFIG = " + json.dumps({"url": sb.URL, "key": sb.ENV["SUPABASE_ANON_KEY"]}) + ";", b)
    assert n == 1 and "gwwgluttupkbmtyjyfme" not in b, "the page would still reach production"
    who = " ".join(f'<button onclick="devBe(\'{w}@example.com\')" style="margin:0 3px;padding:2px 10px;border-radius:9px;border:0">{w.title()}</button>' for w in ("sam", "priya", "alex"))
    b, n = re.subn(r'<div class="wrap">', lambda m: BAR % (who, json.dumps(sb.ENV["DEV_PASSWORD"])) + m[0], b, count=1)
    assert n == 1
    return b.encode()


class App(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?")[0].lstrip("/") or "index.html"
        f = ROOT / name
        if "/" in name or name.startswith(".") or f.suffix not in TYPES or not f.is_file() or name in ("plan.json", "exercises.json"):
            return self.send_error(404)
        b = page() if name == "index.html" else f.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", TYPES[f.suffix] + "; charset=utf-8"); self.send_header("Cache-Control", "no-store"); self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def log_message(self, *a): pass


if __name__ == "__main__":
    sb.never_in_production("tools/dev_app.py")
    page()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8770
    print(f"http://localhost:{port}", flush=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), App)      # first: if the port is taken there's a coach already
    coach = subprocess.Popen([sys.executable, "-u", str(ROOT / "bot" / "bot.py"), "run"])
    atexit.register(coach.terminate)                         # they start and stop together
    signal.signal(signal.SIGTERM, lambda *a: sys.exit())
    server.serve_forever()
