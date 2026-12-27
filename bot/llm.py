"""Where every AI call goes. Production uses Anthropic's API, paid per use, with the key ANTHROPIC_API_KEY in .env. With
COACH_AI=claude-code there, the developer version, and in production only the owner's own account, use Claude Code instead (claude_code.py). Models, instructions and checks are the same for both.
Picks the model for each call, lets it open only the texts it's handed, and records what each call cost (usage.py).
"""
import re, time
import anthropic
import awake, claude_code, sb, usage

QUICK, CAREFUL = "claude-haiku-5-5", "claude-sonnet-5-6"
ROUNDS = 8                       # replies in one call, counting those that only open a file or search
EVERYDAY = {"exercise", "session", "week", "other"}          # conversations the quick model may answer
# Haiku got these wrong when tested: it allowed running on a sharply painful knee, and put two gym sessions on one day.
word = lambda *lists: re.compile(r"\b(" + "|".join(x for l in lists for x in l.split()) + ")", re.I)      # the start of a word, or a whole one with \\b
BODY = word(r"pain hurt ach(e|es|ed|ing|y)\b \w+ache\b sore injur sharp twing niggl strain sprain tear\b tore\b torn swell swollen numb tingl tight stiff cramp",
            r"pulled popp click tweak bruis limp\b burning dizz faint breathless heart palpitat surgery operation physio doctor medic pregnan sick\b ill\b unwell",
            r"fever flu\b virus covid vomit blood knee ankle achilles shin tendon joint wrist elbow groin sciatic rehab")
PLANNING = word(r"plan move swap switch instead replac chang resched skip miss cancel add\b adding remov drop\b tomorrow tonight weekend week holiday travel",
                r"(mon|tues|wednes|thurs|fri|satur|sun)day (mon|tue|wed|thu|fri|sat|sun)s?\b january february april june july august september october november",
                r"december deload lighter split program routine schedul goal target race event football hyrox interval marathon minutes mins diet calorie",
                r"rest\sday long\srun lose\sweight weight\sloss (?<!how\s)should\si\s(do|run|train|go)")
SEARCH = {"type": "web_search_20260318", "name": "web_search", "max_uses": 3, "allowed_callers": ["direct"]}
HAND_OVER = {"name": "hand_over", "description": "Passes this to a more experienced coach. Use it before writing anything if it involves pain, illness, injury, goals, "
             "changing sessions or exercises, or if you aren't sure.", "input_schema": {"type": "object", "properties": {}, "additionalProperties": False}}


_owner = None


def route(user=True):
    """api unless .env says otherwise; a typing mistake stops the coach rather than pick one. In production Claude Code only ever answers its
    owner: a personal subscription can't be used for other people. Neither one steps in when the other fails. user: False for what everyone will read."""
    global _owner
    r = sb.ENV.get("COACH_AI") or "api"
    if r not in ("api", "claude-code"):
        raise RuntimeError("COACH_AI in .env must be api or claude-code")
    if r == "claude-code" and sb.PRODUCTION:
        _owner = _owner or sb.owner()
        return r if user and sb.user_id() == _owner else "api"
    return r


class HandOver(Exception):
    """The quick model shouldn't answer this one."""


def pick(kind, topic="other", text="", said=""):
    """The model for a call. text: the message; said: what the user wrote lately, so a painful knee still counts in the next message."""
    if kind != "chat" or topic.split(":")[0] not in EVERYDAY or PLANNING.search(text) or BODY.search(f"{text}\n{said}"):
        return CAREFUL
    return QUICK


_client = None


def client():
    global _client
    if not _client:
        key = sb.ENV.get("ANTHROPIC_API_KEY")
        if not key:
            raise RuntimeError("the coach has no API key yet (ANTHROPIC_API_KEY in .env)")
        _client = anthropic.Anthropic(api_key=key, timeout=120.0)
    return _client


def opener(files):
    return {"name": "open_file", "description": "Opens one of the reference texts for this conversation. Open one only when the answer needs it.",
            "input_schema": {"type": "object", "properties": {"name": {"type": "string", "enum": sorted(files)}}, "required": ["name"], "additionalProperties": False}}


def answer(blocks):
    """(what it said after its last search or file, the pages it cites there)."""
    text, pages = "", {}
    for b in blocks:
        if b.type == "text":
            text += b.text
            pages |= {c.url: c.title for c in b.citations or [] if getattr(c, "url", None)}
        elif b.type not in ("thinking", "redacted_thinking", "fallback"):
            text, pages = "", {}
    return text.strip(), pages


@awake.awake()
def run(kind, model, system, message, files=None, on_text=None, timeout=900, tools=None, on_step=None, user=True, max_tokens=16000, api=None):
    """One call, as many rounds as its searches and files take. system: a list of texts, the most widely shared first; each is kept
    ready for five minutes, so the next message costs less. Raises HandOver when the quick model passes it on, RuntimeError when there's no answer."""
    files = files or {}
    if not api and route(user) == "claude-code":
        return claude_code.run(kind, model, system, message, files, on_text, timeout, bool(tools), on_step, HAND_OVER["description"] if model == QUICK else None, user)
    api, end = api or client(), time.time() + timeout
    if user:
        usage.allow(kind)
    tools = list(tools or []) + ([opener(files), SEARCH] if files else []) + ([HAND_OVER] if model == QUICK else [])
    ask = {"model": model, "max_tokens": max_tokens, "output_config": {"effort": "medium"},
           "system": [{"type": "text", "text": s, "cache_control": {"type": "ephemeral"}} for s in system]}
    if tools:
        ask["tools"] = tools
    if model != QUICK:                                      # a wrongly declined question is tried on another model; Haiku has no such option
        ask |= {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    messages, spent, ok = [{"role": "user", "content": message}], [], False
    try:
        for _ in range(ROUNDS):
            r = one(api, {**ask, "messages": messages}, on_text, on_step, end)
            spent.append(r)
            if r.stop_reason == "refusal":
                if model == QUICK:
                    raise HandOver()
                raise RuntimeError("it can't help with that one")
            if r.stop_reason not in ("end_turn", "tool_use", "pause_turn"):
                raise RuntimeError(f"the answer was cut off ({r.stop_reason})")
            if r.stop_reason == "end_turn":
                text, pages = answer(r.content)
                if not text:
                    raise RuntimeError("the answer came back empty")
                ok = True
                return text, pages
            messages.append({"role": "assistant", "content": r.content})        # as it came: the API checks it's unchanged
            if r.container:
                ask["container"] = r.container.id
            if r.stop_reason == "tool_use":
                calls = [b for b in r.content if b.type == "tool_use"]
                if any(b.name == "hand_over" for b in calls):
                    raise HandOver()
                messages.append({"role": "user", "content": [opened(b, files) for b in calls]})
        raise RuntimeError("it kept looking things up without answering")
    finally:
        usage.record(kind, spent, ok, user)


def opened(b, files):
    name = b.input.get("name") if b.name == "open_file" and isinstance(b.input, dict) else None
    found = files.get(name)
    return {"type": "tool_result", "tool_use_id": b.id, "content": found or "There's no such file.", "is_error": not found}


def one(api, ask, on_text, on_step, end):
    """One request, passing on the text as it's written."""
    buf = ""
    try:
        with api.beta.messages.stream(**ask) as s:
            for e in s:
                if time.time() > end:
                    raise RuntimeError("it took too long")
                if e.type == "text":
                    buf += e.text
                    if on_text:
                        on_text(buf)
                elif e.type == "content_block_stop" and e.content_block.type in ("tool_use", "server_tool_use"):
                    buf, x = "", e.content_block.input or {}               # what came before was only a lead-in
                    if on_step and isinstance(x, dict) and (x.get("query") or x.get("url")):
                        on_step("search" if x.get("query") else "open", x.get("query") or x["url"])
            return s.get_final_message()
    except anthropic.APIStatusError as e:
        print(f"api error {e.status_code}, request {e.request_id}: {e.message}", flush=True)
        busy = e.status_code == 429 or e.status_code >= 500
        raise RuntimeError("the AI service is busy, try again in a minute" if busy else f"the AI service turned the request down ({e.status_code})") from None
    except anthropic.APIError as e:
        print("api error:", type(e).__name__, flush=True)
        raise RuntimeError("couldn't reach the AI service, try again in a minute") from None
