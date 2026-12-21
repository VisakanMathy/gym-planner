"""What an exercise's weight means, from loads.js (shared with the app), and turning the coach's answers into the stored text.

The coach never writes "16kg each hand" itself. It fills in a named field, {"one_dumbbell_kg": 16} or
{"both_dumbbells_kg": 32}, so the number can't be read two ways, and the wording is made here.
"""
import json, pathlib, re

LOADS = json.loads(re.search(r"const LOADS = (\{.*\});", (pathlib.Path(__file__).resolve().parents[1] / "loads.js").read_text(), re.S).group(1))
BANDS = ("yellow", "green", "blue", "black", "red")
MEASURE = {"reps": "reps", "sec": "seconds", "min": "minutes"}


def describe(t):
    """One exercise's type in words, for the coach: "reps, each leg; weight: two dumbbells; ... Answer with one_dumbbell_kg"."""
    out = MEASURE.get(t.get("measure") or "reps") + (f" on each {t['per']}" if t.get("per") else "")
    l = LOADS.get(t.get("load"))
    return out + (f"; {l['means']}" if l else "; no weight")


def legend():
    return ("How weights work. Each exercise has a load type that says what its number means, in the plan, in the logs and in your answers:\n"
            + "\n".join(f"- {k}: {l['means']}. Field: {' or '.join(l['fields'])}" for k, l in LOADS.items())
            + '\nGive a weight as an object with that field, e.g. {"one_dumbbell_kg": 16}, {"band": "blue"} or {"added_kg": 0}; {} for none.')


def value(v, load):
    """The stored number (or band colour) from a named field. None if it's empty; ValueError if it's the wrong field for this load."""
    if not v or not load:
        return None
    if not isinstance(v, dict) or len(v) != 1:
        raise ValueError(f"weight must be one named field, not {v!r}")
    (k, x), = v.items()
    if k not in LOADS[load]["fields"]:
        raise ValueError(f"{k} doesn't fit a {load} exercise; use {' or '.join(LOADS[load]['fields'])}")
    if x in (None, ""):
        return None
    if load == "band":
        if str(x).lower() not in BANDS:
            raise ValueError(f"no {x} band")
        return str(x).lower()
    x = float(x) * LOADS[load]["fields"][k]
    if not 0 <= x <= 400:
        raise ValueError(f"{x}kg is out of range")
    return x


def words(v, load):
    if v is None:
        return ""
    return f"{v} band" if load == "band" else (f"bodyweight + {v:g}kg" if v else "bodyweight") if load == "body" else f"{v:g}kg"


def progression(now, aim, load):
    """The stored current progression, "16kg → aim 18kg each hand"; the same wording as writeProg() in plan-drafts.js."""
    a, b = words(value(now, load), load), words(value(aim, load), load)
    b = "" if b == a else b
    return (a + (f"{' ' if a else ''}→ aim {b}" if b else "") + (" each hand" if load == "hands" else "")) if a or b else ""
