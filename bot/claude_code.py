"""Claude Code on this Mac, on its owner's own subscription. Chosen with COACH_AI=claude-code in .env: for everything in the developer version, and
only for the owner's own account in production (llm.route checks). Only for the owner's own use and testing: a personal subscription may not answer other people. Everyone else goes through the paid API (llm.py).
"""
import json, os, pathlib, subprocess, tempfile
import awake, usage

CLAUDE = pathlib.Path.home() / ".local" / "bin" / "claude"
PASS = "<hand_over/>"            # what the quick model replies instead of calling the hand_over tool it has on the API


def command(model, system_file, files, research):
    allowed = ["WebSearch", "WebFetch"] if research else ["Read(./**)", "WebSearch"] if files else []
    return [str(CLAUDE), "-p", "--model", model, "--system-prompt-file", str(system_file), "--setting-sources", "", "--strict-mcp-config",
            "--disable-slash-commands", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence",
            "--tools", ",".join(a.split("(")[0] for a in allowed), *(["--allowedTools", *allowed] if allowed else [])]


def run(kind, model, system, message, files, on_text, timeout, research=False, on_step=None, hand_over=None, user=True):
    """Same as llm.run: (text, pages). hand_over: when the model may pass the question on. Asked once more if the Mac slept through it."""
    a = kind, model, system, message, files, on_text, timeout, research, on_step, hand_over, user
    try:
        return once(*a)
    except Slept:
        print(f"{kind}: the Mac slept through the answer, asking again", flush=True)
    return once(*a)


class Slept(RuntimeError):
    """The answer never came, because the Mac was asleep."""


def once(kind, model, system, message, files, on_text, timeout, research, on_step, hand_over, user):
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}      # never the paid route by accident
    if hand_over:
        system = [*system, f"{hand_over} To do it, reply with only {PASS}"]
    with tempfile.TemporaryDirectory() as tmp:              # only this call's files are within reach, and they go with it
        (pathlib.Path(tmp) / "system.md").write_text("\n\n".join(system))
        here = pathlib.Path(tmp) / "files"
        here.mkdir()
        for name, text in files.items():
            (here / name).write_text(text)
        p = subprocess.Popen(command(model, here.parent / "system.md", files, research), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, text=True, env=env, cwd=here)
        try:
            with awake.Watch(timeout, p.kill) as w:
                p.stdin.write(message)
                p.stdin.close()
                text = read(p.stdout, kind, model, on_text, on_step, user)
        except (RuntimeError, OSError):
            if w.slept:
                raise Slept("the Mac went to sleep while the coach was answering, try again") from None
            raise
        finally:
            p.kill()
            p.wait()
    if hand_over and PASS in text:
        import llm
        raise llm.HandOver()
    return text, {}


def read(lines, kind, model, on_text, on_step, user):
    buf = ""
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        ev = e.get("event") or {}
        if ev.get("type") == "message_start":
            buf = ""                                        # what came before was only a lead-in to a file or a search
        elif (ev.get("delta") or {}).get("type") == "text_delta":
            buf += ev["delta"]["text"]
            if on_text and not PASS.startswith(buf.strip()[:len(PASS)]):
                on_text(buf)
        elif e.get("type") == "assistant" and on_step:
            for b in e["message"].get("content") or []:
                x = b.get("input") or {}
                if b.get("type") == "tool_use" and (x.get("query") or x.get("url")):
                    on_step("search" if x.get("query") else "open", x.get("query") or x["url"])
        elif e.get("type") == "result":
            ok = not e.get("is_error") and bool(e.get("result"))
            usage.save({"kind": kind, "model": f"{model} (Claude Code)", **{k: int((e.get("usage") or {}).get(a) or 0) for k, a in usage.KEYS.items()},
                        "searches": 0, "usd": 0, "ok": ok}, user)              # nothing is billed
            if not ok:
                raise RuntimeError("Claude Code didn't answer: " + str(e.get("result") or e.get("subtype"))[:200])
            return e["result"].strip()
    raise RuntimeError("Claude Code stopped before it finished")
