"""The coach's instructions and reference texts. They live in the locked coach_texts table, not in this public repo.

    .venv/bin/python bot/texts.py                 # what's there
    .venv/bin/python bot/texts.py get NAME        # print the newest version
    .venv/bin/python bot/texts.py put NAME FILE   # save FILE as a new version (older ones stay, to go back to)

Only the secret key can read the table. Nothing about a user goes in it: every user's coach gets the same texts.
"""
import pathlib, sys, time, urllib.parse
TABLE = "/rest/v1/coach_texts"
KEEP = 60                      # seconds the texts are reused before looking for a newer version
_got, _at = {}, 0.0


def load(call):
    """{name: newest text}. Raises when they can't be read: a coach without its safety rules must not answer."""
    s, rows = call("GET", f"{TABLE}?select=name,version,text&order=name,version")
    texts = {r["name"]: r["text"] for r in rows} if s == 200 else {}
    if not texts.get("coach", "").strip():
        raise RuntimeError(f"couldn't read the coach's instructions ({s})")
    return texts


def text(name, **fill):
    """One text, with {what} and the like filled in. Other curly brackets are left alone: many texts show JSON."""
    global _got, _at
    if not _got or time.time() - _at > KEEP:
        import sb
        _got, _at = load(sb.call), time.time()
    out = _got[name].strip()
    for k, v in fill.items():
        out = out.replace("{" + k + "}", str(v))
    return out


def put(call, name, text):
    """Saves a new version and gives back its number, or None when nothing changed."""
    if not text.strip():
        raise ValueError("that text is empty")
    s, rows = call("GET", f"{TABLE}?select=version,text&name=eq.{urllib.parse.quote(name)}&order=version.desc&limit=1")
    if s != 200:
        raise RuntimeError(f"couldn't read {name}: {s}")
    if rows and rows[0]["text"] == text:
        return None
    version = rows[0]["version"] + 1 if rows else 1
    s, r = call("POST", TABLE, {"name": name, "version": version, "text": text})
    if s not in (200, 201):
        raise RuntimeError(f"couldn't save {name}: {s} {r}")
    return version


if __name__ == "__main__":
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "db"))
    import sb
    match sys.argv[1:]:
        case []:
            for n, t in load(sb.call).items():
                print(f"{n}: {len(t):,} characters")
        case ["get", name]:
            print(load(sb.call)[name])
        case ["put", name, file]:
            print(name, put(sb.call, name, pathlib.Path(file).read_text()) or "unchanged")
        case _:
            sys.exit(__doc__)
