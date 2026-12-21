"""Offline tests for the coach bot's rules. No network, no Telegram, no Claude.

    .venv/bin/python -m unittest bot/test_bot.py -v
"""
import datetime as dt, json, pathlib, sys, tempfile, unittest
sys.path[:0] = [str(pathlib.Path(__file__).parent)]
import actions, nudge

T = dt.date(2026, 12, 10)          # a Thursday
PLAN = {"days": {"lower": [{"id": "lower:goblet-squat", "exercise": "goblet-squat", "detail": "4 x 6-8", "prog": "old"}]}}
EXS = [{"id": "goblet-squat"}, {"id": "front-squat"}]
PROFILE = {"sports": [{"sport": "football", "usual_day": "Monday"}], "goal": "x"}


def run(id, day, km, title="Run", label=None, zones=None):
    garmin = {"trainingEffectLabel": label}
    for i, z in enumerate(zones or [], 1):
        garmin[f"hrTimeInZone_{i}"] = z
    return {"id": id, "day": str(day), "type": "run", "title": title, "distance_km": km, "data": {"garmin": garmin}}


def ago(n):
    return T - dt.timedelta(days=n)


class Actions(unittest.TestCase):
    def test_tip_fields_are_auto_the_rest_gated(self):
        auto, gated, err = actions.split([
            {"op": "set", "slot": "s", "field": "startW", "value": "20kg"},
            {"op": "set", "slot": "s", "field": "prog", "value": "x"},
            {"op": "set", "slot": "s", "field": "detail", "value": "5 x 5"},
            {"op": "swap", "slot": "s", "exercise": "e"},
            {"op": "profile", "path": "goal", "value": "y"},
            {"op": "delete_everything"}])
        self.assertEqual([o["field"] for o in auto], ["startW", "prog"])
        self.assertEqual(len(gated), 3)
        self.assertEqual(len(err), 1)

    def test_apply_set_swap_profile(self):
        plan, prof = actions.apply_ops([
            {"op": "set", "slot": "lower:goblet-squat", "field": "startW", "value": "22kg"},
            {"op": "swap", "slot": "lower:goblet-squat", "exercise": "front-squat", "prog": "new tip"},
            {"op": "profile", "path": "sports.football.usual_day", "value": "Saturday"}], PLAN, EXS, PROFILE)
        s = plan["days"]["lower"][0]
        self.assertEqual((s["exercise"], s["prog"], s.get("startW")), ("front-squat", "new tip", None))
        self.assertEqual(prof["sports"][0]["usual_day"], "Saturday")
        self.assertEqual(PLAN["days"]["lower"][0]["prog"], "old")          # inputs untouched

    def test_bad_refs_raise(self):
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "set", "slot": "nope", "field": "prog", "value": 1}], PLAN, EXS, PROFILE)
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "swap", "slot": "lower:goblet-squat", "exercise": "made-up"}], PLAN, EXS, PROFILE)

    def test_plan_request_is_gated_and_not_applied(self):
        op = {"op": "plan_request", "summary": "S1: chest press 3 x 6-10\nS2: ...", "why": "agreed"}
        auto, gated, err = actions.split([op, {"op": "plan_request"}])
        self.assertEqual((auto, gated, len(err)), ([], [op], 1))
        plan, prof = actions.apply_ops([op], PLAN, EXS, PROFILE)
        self.assertEqual(plan, PLAN)
        with tempfile.TemporaryDirectory() as d:
            repo = pathlib.Path(d); (repo / "coach").mkdir()
            (repo / "coach" / "decisions.md").write_text("# Coach decisions\n\n## Open questions\n")
            f = actions.save_request(op, repo)
            self.assertIn("S2: ...", f.read_text())
            self.assertIn("plan-requests", (repo / "coach" / "decisions.md").read_text())

    def test_versions(self):
        self.assertEqual(actions.next_version("v3.4.5"), "v3.6.0")
        self.assertEqual(actions.next_version("v3.6.0"), "v3.6.1")

    def test_decisions_go_above_open_questions(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "decisions.md"
            p.write_text("# Coach decisions\n\n- old\n\n## Open questions\n\n- q\n")
            actions.log_decisions(["new line"], p)
            t = p.read_text()
            self.assertLess(t.index("new line"), t.index("## Open questions"))
            self.assertGreater(t.index("new line"), t.index("- old"))


class Nudges(unittest.TestCase):
    def kinds(self, acts, sets=()):
        return sorted(f["key"].split(":")[0] for f in nudge.findings(acts, list(sets), T))

    def test_quiet_normal_week(self):
        acts = [run("a", ago(1), 8, "Easy"), run("b", ago(4), 8, "Easy"), run("c", ago(9), 8.5),
                {"id": "g", "day": str(ago(2)), "type": "gym", "session_key": "upperH"}]
        self.assertEqual(self.kinds(acts), [])

    def test_long_run_spike(self):
        acts = [run("a", ago(10), 8), run("b", ago(1), 12)]
        self.assertIn("spike", self.kinds(acts))

    def test_easy_run_done_hard(self):
        acts = [run("a", ago(1), 10, "Merton - Base", "TEMPO", [16, 43, 470, 2514, 45])]
        self.assertIn("easyhard", self.kinds(acts))

    def test_lower_too_close_to_football(self):
        acts = [{"id": "g", "day": str(ago(2)), "type": "gym", "session_key": "lower"},
                {"id": "f", "day": str(ago(1)), "type": "football", "title": "5-a-side"}]
        self.assertIn("legs48", self.kinds(acts))

    def test_rir_too_easy_and_leg_failure(self):
        g = {"id": "g", "day": str(ago(1)), "type": "gym", "session_key": "upperH"}
        easy = [{"activity_id": "g", "exercise": "Press", "reps": 10, "reps_in_tank": 4, "slot": "upperH:x"}] * 3
        self.assertIn("easygym", self.kinds([g], easy))
        l = {"id": "l", "day": str(ago(1)), "type": "gym", "session_key": "lower"}
        fail = [{"activity_id": "l", "exercise": "Squat", "reps": 8, "reps_in_tank": 0, "slot": "lower:goblet-squat"}]
        self.assertIn("failure", self.kinds([l], fail))

    def test_pain_note(self):
        g = {"id": "g", "day": str(ago(1)), "type": "gym", "session_key": "upperH"}
        sets = [{"activity_id": "g", "exercise": "Press", "reps": 8, "note": "sharp pain in left shoulder"}]
        self.assertIn("pain", self.kinds([g], sets))

    def test_too_little(self):
        acts = [{"id": "g", "day": str(ago(9)), "type": "gym", "session_key": "upperH"}, run("a", ago(7), 8)]
        self.assertEqual(self.kinds(acts), ["nogym", "norun"])

    def test_leg_day_by_exercise_not_name(self):
        ex = [{"id": "squat", "groups": ["legs"]}, {"id": "rdl", "groups": ["hamstrings"]}, {"id": "press", "groups": ["chest"]}]
        plan = {"days": {"s2": [{"id": "s2:squat", "stage": "main", "exercise": "squat"}, {"id": "s2:rdl", "stage": "main", "exercise": "rdl"}],
                         "s1": [{"id": "s1:press", "stage": "main", "exercise": "press"}, {"id": "s1:squat", "stage": "main", "exercise": "squat", "startW": "bodyweight"}]}}
        days, slots = nudge.leg_work(plan, ex)
        self.assertEqual((days, slots), ({"lower", "s2"}, {"s2:squat", "s2:rdl"}))
        acts = [{"id": "g", "day": str(ago(2)), "type": "gym", "session_key": "s2"},
                {"id": "f", "day": str(ago(1)), "type": "football", "title": "5-a-side"}]
        self.assertIn("legs48", [f["key"].split(":")[0] for f in nudge.findings(acts, [], T, days, slots)])


class PullPlan(unittest.TestCase):
    def test_pull(self):
        import pull_plan
        live = {"days": {"a": [{"id": "a:new", "exercise": "new"}]}}
        def call(method, path):
            return (200, [{"version": "v4.0.0", "plan": live}]) if "/plans" in path else (200, [{"id": "new", "name": "New"}])
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t)
            (t / "plan.json").write_text(json.dumps(PLAN)); (t / "exercises.json").write_text("[]")
            self.assertEqual(pull_plan.pull(t, call), "v4.0.0")
            self.assertEqual(json.loads((t / "plan.json").read_text()), live)
            self.assertEqual(json.loads((t / "exercises.json").read_text())[0]["id"], "new")
            self.assertEqual(len(list((t / "original").glob("*/plan.json"))), 1)
            self.assertIsNone(pull_plan.pull(t, call))


if __name__ == "__main__":
    unittest.main()
