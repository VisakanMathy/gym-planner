"""Plan and profile changes the coach asks for, as a list of small ops.

    {"op": "set", "slot": "upperH:dumbbell-chest-press", "field": "startW", "value": "16kg", "why": "..."}
    {"op": "swap", "slot": "lower:nordic-curl", "exercise": "lying-leg-curl", "why": "..."}
    {"op": "profile", "path": "sports.football.usual_day", "value": "Saturday", "why": "..."}

Auto (applied straight away, agreed 2026-12-10): `set` on the tip fields (prog, cues, startW), i.e. weight/rep
bumps under double progression and card tips. Everything else waits for Vis's tap.
Applying writes plan.json / db/profile.json (backup first) and publishes the next plan version through
db/import_plan.py, which also uploads the catalogue and profile.
"""
import copy, datetime as dt, json, pathlib, re, shutil, subprocess, sys

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "db"))

AUTO_FIELDS = {"prog", "cues", "startW"}
GATED_FIELDS = {"detail", "rest", "log", "stage"}
DECISIONS = REPO / "coach" / "decisions.md"


class Bad(ValueError):
    pass


def is_auto(op):
    return op.get("op") == "set" and op.get("field") in AUTO_FIELDS


def split(ops):
    """(auto, gated) after dropping anything malformed; malformed ops come back as error strings."""
    auto, gated, errors = [], [], []
    for op in ops if isinstance(ops, list) else []:
        try:
            check_shape(op)
        except Bad as e:
            errors.append(str(e))
            continue
        (auto if is_auto(op) else gated).append(op)
    return auto, gated, errors


def check_shape(op):
    if not isinstance(op, dict):
        raise Bad(f"not an object: {op!r}")
    kind = op.get("op")
    if kind == "set":
        if not op.get("slot") or op.get("field") not in AUTO_FIELDS | GATED_FIELDS or "value" not in op:
            raise Bad(f"set needs slot, field ({', '.join(sorted(AUTO_FIELDS | GATED_FIELDS))}) and value")
    elif kind == "swap":
        if not op.get("slot") or not op.get("exercise"):
            raise Bad("swap needs slot and exercise")
    elif kind == "profile":
        if not op.get("path") or "value" not in op:
            raise Bad("profile needs path and value")
    elif kind == "plan_request":
        if not str(op.get("summary") or "").strip():
            raise Bad("plan_request needs summary (the agreed plan, in full)")
    else:
        raise Bad(f"unknown op {kind!r}")


def find_slot(plan, slot_id):
    for slots in plan["days"].values():
        for s in slots:
            if s.get("id") == slot_id:
                return s
    raise Bad(f"no slot {slot_id!r} in the plan")


def set_path(obj, path, value):
    """Dotted path; inside a list, a key picks the item that has that value (sports.football → sport == football)."""
    keys = path.split(".")
    for i, k in enumerate(keys):
        last = i == len(keys) - 1
        if isinstance(obj, list):
            hit = [x for x in obj if isinstance(x, dict) and k in [str(v) for v in x.values()]]
            if not hit:
                raise Bad(f"no item {k!r} in {'.'.join(keys[:i]) or 'profile'}")
            if last:
                raise Bad("can't replace a whole list item; name a field")
            obj = hit[0]
        elif isinstance(obj, dict):
            if last:
                obj[k] = value
            else:
                obj = obj.setdefault(k, {})
        else:
            raise Bad(f"{'.'.join(keys[:i])} is not an object")


def apply_ops(ops, plan, exercises, profile):
    """Pure: returns new (plan, profile) or raises Bad. Nothing touches disk."""
    plan, profile = copy.deepcopy(plan), copy.deepcopy(profile)
    ids = {e["id"] for e in exercises}
    for op in ops:
        check_shape(op)
        if op["op"] == "plan_request":
            continue                            # saved for the desk build, not applied to the plan files
        if op["op"] == "set":
            find_slot(plan, op["slot"])[op["field"]] = op["value"]
        elif op["op"] == "swap":
            if op["exercise"] not in ids:
                raise Bad(f"no exercise {op['exercise']!r} in the catalogue")
            s = find_slot(plan, op["slot"])
            s["exercise"] = op["exercise"]
            for k in ("prog", "startW", "cues"):
                s.pop(k, None)                  # tips were about the old exercise
            if "prog" in op:
                s["prog"] = op["prog"]
        else:
            set_path(profile, op["path"], op["value"])
    return plan, profile


def describe(op):
    why = f" ({op['why']})" if op.get("why") else ""
    if op["op"] == "set":
        v = op["value"] if isinstance(op["value"], str) else json.dumps(op["value"], ensure_ascii=False)
        return f"{op['slot']} {op['field']}: {v[:160]}{why}"
    if op["op"] == "swap":
        return f"{op['slot']}: swap to {op['exercise']}{why}"
    if op["op"] == "plan_request":
        return f"plan rebuild, built at the desk: {op['summary'].splitlines()[0][:160]}"
    return f"profile {op['path']} = {json.dumps(op['value'], ensure_ascii=False)[:160]}{why}"


def next_version(active):
    m = re.match(r"v(\d+)\.(\d+)\.(\d+)", active or "")
    v = tuple(int(x) for x in m.groups()) if m else (0, 0, 0)
    return "v3.6.0" if v < (3, 6, 0) else f"v{v[0]}.{v[1]}.{v[2] + 1}"


def active_version():
    import sb
    s, r = sb.call("GET", "/rest/v1/plans?select=version&active=is.true")
    return r[0]["version"] if s == 200 and r else None


def commit(ops, note, *, dry=False, repo=REPO):
    """Apply ops to the files and publish. Returns the new version (or the would-be version when dry)."""
    import pull_plan
    pull_plan.pull(repo)                        # start from what is live: Vis may have published a draft from the app
    plan = json.loads((repo / "plan.json").read_text())
    exercises = json.loads((repo / "exercises.json").read_text())
    profile = json.loads((repo / "db" / "profile.json").read_text())
    new_plan, new_profile = apply_ops(ops, plan, exercises, profile)
    version = next_version(active_version())
    if dry:
        return version
    stamp = dt.datetime.now().strftime("%Y-%m-%d-%H%M")
    bak = repo / "original" / f"backup-{stamp}-coach"
    bak.mkdir(parents=True, exist_ok=True)
    for f in ("plan.json", "exercises.json", "db/profile.json"):
        shutil.copy(repo / f, bak / pathlib.Path(f).name)
    (repo / "plan.json").write_text(json.dumps(new_plan, indent=1, ensure_ascii=False) + "\n")
    (repo / "db" / "profile.json").write_text(json.dumps(new_profile, indent=1, ensure_ascii=False) + "\n")
    r = subprocess.run([sys.executable, str(repo / "db" / "import_plan.py"), version, note[:300]],
                       cwd=repo, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        shutil.copy(bak / "plan.json", repo / "plan.json")
        shutil.copy(bak / "profile.json", repo / "db" / "profile.json")
        raise RuntimeError(f"publish failed, files restored: {(r.stderr or r.stdout)[-300:]}")
    log_decisions([f"{version} by coach: {describe(op)}" for op in ops])
    return version


def save_request(op, repo=REPO):
    """An agreed plan rebuild: saved in full for the desk (Claude Code, adjust-plan skill) and logged."""
    d = repo / "coach" / "plan-requests"
    d.mkdir(parents=True, exist_ok=True)
    f = d / f"{dt.datetime.now():%Y-%m-%d-%H%M}.md"
    f.write_text(f"# Plan rebuild agreed {dt.date.today()}\n\nWhy: {op.get('why', '')}\n\n{op['summary'].strip()}\n")
    log_decisions([f"Vis agreed a plan rebuild, waiting for the desk build: coach/plan-requests/{f.name}"],
                  repo / "coach" / "decisions.md")
    return f


def log_decisions(lines, path=DECISIONS):
    """Dated lines go above the 'Open questions' section, newest at the bottom of the log."""
    text = path.read_text() if path.exists() else "# Coach decisions\n\n"
    add = "".join(f"- {dt.date.today()}: {l}\n" for l in lines)
    cut = text.find("\n## Open questions")
    text = text.rstrip("\n") + "\n" + add if cut < 0 else text[:cut].rstrip("\n") + "\n" + add + text[cut:]
    path.write_text(text)
