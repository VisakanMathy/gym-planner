"""Offline tests for the coach bot's rules. No network, no Claude.

    .venv/bin/python -m unittest bot/test_bot.py -v
"""
import datetime as dt, json, pathlib, sys, tempfile, unittest, unittest.mock
sys.path[:0] = [str(pathlib.Path(__file__).parent)]
import actions, loads, nudge, texts

NAMES = ("coach chat new-split sources review nudge fit fit-gym fit-other injuries progression routine routine-activity alternates alternates-new alternates-keep "
         "split suggestions form-goal form-injury apply calendar waiting weekly routine-change routine-around routine-extras guide-rules guide-check").split()
TEXTS = {n: f"[{n}]" for n in NAMES} | {"alternates": "[alternates] {what}", "routine-change": "[routine-change] {key}"}       # stand-ins: the real ones are in the database
texts._got, texts._at = TEXTS, float("inf")

T = dt.date(2026, 12, 10)          # a Thursday
PLAN = {"days": {"lower": [{"id": "lower:goblet-squat", "exercise": "goblet-squat", "detail": "4 x 6-8", "prog": "old"}]}}
EXS = [{"id": "goblet-squat", "load": "one"}, {"id": "front-squat"}]
PROFILE = {"sports": [{"sport": "football", "usual_day": "Monday"}], "goal": "x", "injuries": []}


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
            {"op": "set", "slot": "lower:goblet-squat", "field": "startW", "value": {"now": {"dumbbell_kg": 22}}},
            {"op": "swap", "slot": "lower:goblet-squat", "exercise": "front-squat", "prog": "new tip"},
            {"op": "profile", "path": "sports.football.usual_day", "value": "Saturday"},
            {"op": "profile", "path": "injuries", "value": {"kind": "injury", "name": "Elbow"}}], PLAN, EXS, PROFILE)
        s = plan["days"]["lower"][0]
        self.assertEqual((s["exercise"], s["prog"], s.get("startW")), ("front-squat", "new tip", None))
        self.assertEqual(prof["sports"][0]["usual_day"], "Saturday")
        self.assertEqual(prof["injuries"], [{"kind": "injury", "name": "Elbow"}])
        self.assertEqual(PLAN["days"]["lower"][0]["prog"], "old")          # inputs untouched
        self.assertEqual(PROFILE["injuries"], [])

    def test_bad_refs_raise(self):
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "set", "slot": "nope", "field": "prog", "value": 1}], PLAN, EXS, PROFILE)
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "swap", "slot": "lower:goblet-squat", "exercise": "made-up"}], PLAN, EXS, PROFILE)

    def test_cues_become_a_list(self):
        set_cues = lambda v: actions.apply_ops([{"op": "set", "slot": "lower:goblet-squat", "field": "cues", "value": v}], PLAN, EXS, PROFILE)[0]
        slot = lambda plan: next(x for x in plan["days"]["lower"] if x["id"] == "lower:goblet-squat")
        self.assertEqual(slot(set_cues("Sit back. Chest up!  Knees out."))["cues"], ["Sit back.", "Chest up!", "Knees out."])
        self.assertEqual(slot(set_cues(["Sit back"]))["cues"], ["Sit back"])
        for bad in ("", [], [3], {"a": 1}):
            with self.assertRaises(actions.Bad):
                set_cues(bad)

    def test_tips_are_auto_and_a_list_and_go_with_a_swap(self):
        auto, _, _ = actions.split([{"op": "set", "slot": "s", "field": "tips", "value": ["Right leg first"]}])
        self.assertEqual(len(auto), 1)
        plan, _ = actions.apply_ops([{"op": "set", "slot": "lower:goblet-squat", "field": "tips", "value": "Right leg first. Use straps."}], PLAN, EXS, PROFILE)
        self.assertEqual(plan["days"]["lower"][0]["tips"], ["Right leg first.", "Use straps."])
        plan, _ = actions.apply_ops([{"op": "swap", "slot": "lower:goblet-squat", "exercise": "front-squat"}], plan, EXS, PROFILE)
        self.assertNotIn("tips", plan["days"]["lower"][0])                 # they were about the old exercise
        plan, _ = actions.apply_ops([{"op": "swap", "slot": "lower:goblet-squat", "exercise": "goblet-squat", "tips": ["Heels down"]}], plan, EXS, PROFILE)
        self.assertEqual(plan["days"]["lower"][0]["tips"], ["Heels down"])

    def test_plan_draft(self):
        op = {"op": "plan_draft", "name": "Full body", "goal": "g", "sessions": [
            {"warmup": [{"exercise": "goblet-squat"}], "main": [{"exercise": "front-squat", "detail": "3 x 5", "weight": {"now": {"dumbbell_kg": 20}}, "tip": "t"},
                                                                {"exercise": "front-squat"}, {"exercise": "Zercher Lift"}]},
            {"name": "Legs", "main": [{"exercise": "goblet-squat"}]}]}
        auto, gated, err = actions.split([op, {"op": "plan_draft", "name": "x", "sessions": [{"main": []}]}])
        self.assertEqual((auto, gated, len(err)), ([], [op], 1))
        self.assertEqual(actions.apply_ops([op], PLAN, EXS, PROFILE)[0], PLAN)
        live = {"days": {"a": [{"id": "a:g", "stage": "main", "exercise": "goblet-squat", "detail": "4 x 6-8", "log": True}]}}
        d = actions.draft_plan(op, [{"id": "goblet-squat", "name": "G"}, {"id": "front-squat", "name": "F", "load": "one"}], live)
        one, two = (d["days"][k] for k in d["day_order"])
        self.assertEqual([s["stage"] for s in one], ["warmup", "main", "main", "main"])
        self.assertEqual((one[0]["log"], one[1]["startW"], one[1]["prog"], one[3]["name"]), (False, "20kg", "t", "Zercher Lift"))
        self.assertEqual(len({s["id"] for s in one}), 4)
        self.assertEqual(two[0]["detail"], "4 x 6-8")
        self.assertEqual(list(d["day_labels"].values()), ["Legs"])

    def test_session_draft(self):
        one = {"op": "plan_draft", "kind": "session", "name": "Hotel workout", "goal": "g", "sessions": [{"name": "x", "main": [{"exercise": "goblet-squat"}]}]}
        _, gated, err = actions.split([one, {**one, "sessions": one["sessions"] * 2}])
        self.assertEqual((gated, len(err)), ([one], 1))                          # exactly one session
        d = actions.draft_plan(one, [{"id": "goblet-squat", "name": "G"}], {"days": {}})
        self.assertEqual((d["kind"], d["name"], d["goal"], d["day_labels"], len(d["day_order"])), ("session", "Hotel workout", "", {}, 1))

    def test_versions(self):
        import plans
        self.assertEqual(plans.next_version("v3.4.5"), "v3.6.0")
        self.assertEqual(plans.next_version("v3.6.0"), "v3.6.1")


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
        self.assertEqual(self.kinds(acts), ["nogym"])           # no run is chased through the profile: CoachReadsTheProfile

    def test_leg_day_by_exercise_not_name(self):
        ex = [{"id": "squat", "groups": ["legs"]}, {"id": "rdl", "groups": ["hamstrings"]}, {"id": "press", "groups": ["chest"]}]
        plan = {"days": {"s2": [{"id": "s2:squat", "stage": "main", "exercise": "squat"}, {"id": "s2:rdl", "stage": "main", "exercise": "rdl"}],
                         "s1": [{"id": "s1:press", "stage": "main", "exercise": "press"}, {"id": "s1:squat", "stage": "main", "exercise": "squat", "startW": "bodyweight"}]}}
        days, slots = nudge.leg_work(plan, ex)
        self.assertEqual((days, slots), ({"lower", "s2"}, {"s2:squat", "s2:rdl"}))
        acts = [{"id": "g", "day": str(ago(2)), "type": "gym", "session_key": "s2"},
                {"id": "f", "day": str(ago(1)), "type": "football", "title": "5-a-side"}]
        self.assertIn("legs48", [f["key"].split(":")[0] for f in nudge.findings(acts, [], T, days, slots)])


class Progress(unittest.TestCase):
    def test_history_prompt_and_answer(self):
        import jobs as progress
        def row(day, no, w, r, rir=None, note=None):
            return {"exercise_id": "press", "set_no": no, "weight_kg": w, "reps": r, "seconds": None, "reps_in_tank": rir, "note": note, "activities": {"day": day}}
        hist = progress.group([row("2026-12-14", 2, 16, 6), row("2026-12-14", 1, 16.0, 8, 1, "ok"), row("2026-12-07", 1, 14, 10),
                               row("2026-12-01", 1, 14, 8), row("2026-11-20", 1, 12, 8), row("2026-12-15", 1, None, None)])
        self.assertEqual([d for d, _ in hist["press"]], ["2026-12-14", "2026-12-07", "2026-12-01"])
        items = [{"slot": "s1:press", "exercise": "press", "name": "Press", "set_rep": "3 x 6-10", "load": "hands"}, {"slot": "s1:new", "exercise": "new", "set_rep": "2 x 8"}]
        text = progress.ask(items, hist)
        self.assertIn("2026-12-14: 16kg x 8 @1 RIR, 16kg x 6 | note: ok", text)
        self.assertIn("no logged sets", text)
        self.assertIn("the number is ONE of them", text)
        out = progress.parse('Here: [{"slot":"s1:press","now":{"one_dumbbell_kg":16},"aim":{"both_dumbbells_kg":36},"why":"w"},{"slot":"made:up"},{"slot":"s1:new","now":{},"why":"none"}]', items, hist)
        self.assertEqual([o["slot"] for o in out], ["s1:press", "s1:new"])
        self.assertEqual((out[0]["text"], out[0]["from"]["sets"], out[1]["from"]), ("16kg → aim 18kg each hand", "16kg x 8 @1 RIR, 16kg x 6", None))
        with self.assertRaises(ValueError):
            progress.parse("sorry", items, hist)


class Routine(unittest.TestCase):
    def test_suggested_warmup(self):
        import jobs
        q = {"section": "warmup", "name": "S2", "main": [{"exercise": "squat", "name": "Squat", "set_rep": "3 x 5"}], "have": ["cat-cow"]}
        live = {"days": {"lower": [{"stage": "warmup", "exercise": "hip-circles", "detail": "x 8"}, {"stage": "cooldown", "exercise": "calf-stretch"}]}}
        text = jobs.ask_routine(q, live)
        self.assertIn("lower: hip-circles x 8", text)
        self.assertNotIn("calf-stretch", text)
        out = jobs.parse_routine('[{"exercise":"hip-circles","detail":"x 8","why":"w"},{"exercise":"made-up"},{"exercise":"cat-cow"},{"exercise":"hip-circles"}]',
                                 q, {"hip-circles", "cat-cow"})
        self.assertEqual([o["exercise"] for o in out], ["hip-circles"])
        with self.assertRaises(ValueError):
            jobs.parse_routine("[]", q, set())


class Split(unittest.TestCase):
    EX = [{"id": "leg-press", "name": "Leg press", "load": "plates", "groups": ["legs"]}, {"id": "split-squat", "name": "Split squat", "load": "body", "per": "leg", "groups": ["legs", "chest"]}, {"id": "plank", "name": "Plank", "load": None, "measure": "sec"},
          {"id": "calf-raise", "name": "Calf raise", "load": "hands"}, {"id": "rowing-machine", "name": "Rowing machine", "load": None, "measure": "min"}]
    Q = {"days": "1", "mins": "30", "start_on": "machines"}
    LIVE = {"days": {}}

    def reply(self, n=1, **more):
        return json.dumps({"name": "Runner", "goal": "Run further", "why": ["Because."], "sessions": [{"name": "A", "helps": "Calves for running", "warmup": [{"exercise": "plank", "n": 1, "lo": 20, "hi": 20}],
            "main": [{"exercise": "leg-press", "n": 3, "lo": 8, "hi": 12, "weight": {"now": {"plates_kg": 100}}}, {"exercise": "made-up", "n": 3, "lo": 8}, {"exercise": "split-squat", "n": 2, "lo": 8, "hi": 10, "tip": "2 left"}], **more}] * n})

    def build(self, replies, q=None, live=None, still=lambda: True):
        import jobs, plans
        saved, asked, say = [], [], iter(replies)
        with unittest.mock.patch.multiple(plans, live=lambda: live or self.LIVE, exercises=lambda: self.EX), \
             unittest.mock.patch.object(actions, "put_draft", lambda p: saved.append(p) or "d1"):
            out = jobs.do("split", q or self.Q, lambda p: asked.append(p) or next(say), still)
        return out, saved[0], asked

    def test_a_first_split(self):
        out, p, asked = self.build([self.reply()])
        k = p["day_order"][0]
        self.assertEqual(out, {"draft": "d1"})
        self.assertEqual([(s["stage"], s["exercise"], s["detail"]) for s in p["days"][k]], [("warmup", "plank", "20 sec"), ("main", "leg-press", "3 x 8-12"), ("main", "split-squat", "2 x 8-10 each leg")])
        self.assertFalse(any(s.get("startW") for s in p["days"][k]))          # a weight it made up is left out
        self.assertEqual((p["helps"], p["why"], p["no_days"], p["built"]), ({k: "Calves for running"}, ["Because."], True, p["edited_at"]))
        self.assertIn("Sessions a week: 1", asked[0])

    def test_told_what_was_wrong_then_gives_up(self):
        _, _, asked = self.build(["sorry", self.reply()])
        self.assertIn("couldn't be used", asked[1])
        with self.assertRaises(ValueError):
            self.build([self.reply(2), self.reply(3)])

    def test_a_session_with_no_upper_body_is_asked_again_once(self):
        with unittest.mock.patch.object(self, "EX", [{**e, "groups": ["legs"]} for e in self.EX]):
            out, _, asked = self.build([self.reply(), self.reply()])
        self.assertIn("no upper-body work", asked[1]); self.assertEqual((len(asked), out), (2, {"draft": "d1"}))

    def test_rebuilding_keeps_weights_and_days(self):
        live = {"days": {"a": [{"id": "a:leg-press", "stage": "main", "exercise": "leg-press", "startW": "80kg → aim 90kg"}]}, "split": {"name": "Old", "days": ["a"]}}
        _, p, _ = self.build([self.reply()], live=live)
        self.assertEqual([s.get("startW") for s in p["days"][p["day_order"][0]]], [None, "80kg → aim 90kg", None])
        self.assertFalse(p["no_days"])

    def test_at_home(self):
        import jobs
        self.assertEqual(jobs.usable(self.EX, "home"), {"split-squat", "plank"})
        self.assertEqual(len(jobs.usable(self.EX, "machines")), 5)
        with self.assertRaises(ValueError):                                   # only one main exercise is left without the machine
            self.build([self.reply(), self.reply()], {**self.Q, "start_on": "home"})

    def test_a_backpack_exercise_swaps_for_one_that_needs_nothing(self):
        import jobs
        types = {e["id"]: e for e in json.loads((actions.REPO / "db/shared_exercises.json").read_text())}
        self.assertTrue({"backpack-row", "pike-push-ups"} <= jobs.usable(types.values(), "home"))
        out = {}
        for ex in ("backpack-row", "backpack-overhead-press", "backpack-curl", "push-ups"):
            jobs.add_no_bag({"id": ex, "exercise": ex, "detail": "2 x 8-12"}, out, types, set())
        self.assertEqual({k: [(a["exercise"], a["detail"]) for a in v[1]] for k, v in out.items()},
                         {"backpack-row": [("face-down-y-t-raise", "2 x 6-12")], "backpack-overhead-press": [("pike-push-ups", "2 x 6-12")]})
        out = {"r": ("backpack-row", [{"exercise": "push-ups"}, {"exercise": "face-down-y-t-raise", "detail": "3 x 8"}])}
        jobs.add_no_bag({"id": "r", "exercise": "backpack-row"}, out, types, set())
        self.assertEqual([a["exercise"] for a in out["r"][1]], ["face-down-y-t-raise", "push-ups"])
        out = {}                                                              # already in the session: not offered as a swap
        jobs.add_no_bag({"id": "r", "exercise": "backpack-row"}, out, types, {"face-down-y-t-raise"})
        self.assertEqual(out, {})

    def test_a_home_split_only_swaps_for_home_exercises(self):
        import jobs, plans, sb
        ex = [{**e, "measure": "reps"} for e in self.EX] + [{"id": "push-ups", "name": "Push-ups", "load": "body"}]
        for first, want in (("split-squat", ["push-ups"]), ("leg-press", ["calf-raise", "push-ups"])):
            live = {"days": {"a": [{"id": "a:x", "stage": "main", "exercise": first, "detail": "3 x 8"}]}}
            reply = json.dumps([{"slot": "a:x", "alts": [{"exercise": e, "n": 3, "lo": 8, "hi": 8} for e in ("calf-raise", "push-ups")]}])
            with unittest.mock.patch.multiple(plans, live=lambda: live, exercises=lambda: ex), \
                 unittest.mock.patch.object(sb, "call", lambda *a, **k: (200, [])), unittest.mock.patch.object(sb, "mine", lambda *a: ""), \
                 unittest.mock.patch.object(jobs.texts, "text", lambda *a, **k: ""):
                out = jobs.run_alternates({}, lambda p: reply)
            self.assertEqual([a["exercise"] for a in out["a:x"][1]], want)

    def test_withdrawn_or_bad_answers_save_nothing(self):
        import jobs
        with self.assertRaises(RuntimeError):
            self.build([self.reply()], still=lambda: False)
        for q in ({}, {"days": 9, "mins": 30}, {"days": 3, "mins": 10}):
            with self.assertRaises(ValueError):
                jobs.answers(q)


class BarelyFelt(unittest.TestCase):
    def test_the_coach_is_told(self):
        import importlib.util, jobs                    # bot/bot.py, not the bot/ folder
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = importlib.util.module_from_spec(spec); spec.loader.exec_module(bot)
        s = {"weight_kg": 20, "reps": 12, "seconds": None, "reps_in_tank": None, "felt": "barely"}
        self.assertEqual((jobs.fmt(s), bot.fmt_set(s)), ("20kg x 12 (barely felt it)", "20kgx12 (barely felt it)"))
        self.assertNotIn("felt", jobs.fmt({**s, "felt": None}) + bot.fmt_set({**s, "felt": None, "reps_in_tank": 2}))


class Swaps(unittest.TestCase):
    def test_the_coach_is_told_and_pain_is_never_pushed(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = importlib.util.module_from_spec(spec); spec.loader.exec_module(bot)
        live = {"days": {"a": [{"id": f"a:{x}", "exercise": x, "stage": "main", "detail": "3 x 8"} for x in ("squat", "row", "curl")]}}
        a = {"id": "1", "day": "2026-12-26", "type": "gym", "session_key": "a", "data": {"swaps": {
            "a:squat": {"to": "leg-press", "why": "hard"}, "a:row": {"out": True, "why": "hurts"}, "a:curl": 1, "a:gone": {"did": []}}}}
        with unittest.mock.patch.object(bot.plans, "live", return_value=live), unittest.mock.patch.object(bot.sb, "call", return_value=(200, [])), unittest.mock.patch.object(bot.sb, "mine", return_value=""):
            text = bot.session_detail(a)
        self.assertIn("- [a:squat] they swapped squat for leg-press today: too hard", text)
        self.assertIn("- [a:row] they left out row today: it hurts", text)
        self.assertTrue(text.endswith("(skipped): curl"))
        ops = [{"op": "set", "slot": "a:row", "field": "startW", "value": 1}, {"op": "swap", "slot": "a:row", "exercise": "row"},
               {"op": "swap", "slot": "a:row", "exercise": "band-row"}, {"op": "set", "slot": "a:curl", "field": "prog", "value": "x"}]
        got = bot.swap_ops(ops, bot.swaps_today(a), {"a:row": "row", "a:curl": "curl"})
        self.assertEqual(got, [{**ops[2], "was": "row"}, ops[3]])


class ActivitySession(unittest.TestCase):
    def test_warmup_and_cooldown(self):
        import jobs
        live = {"days": {"lower": [{"stage": "warmup", "exercise": "hip-circles"}, {"stage": "main", "exercise": "squat"}]}}
        text = jobs.ask_activity({"name": "Football", "level": "casual"}, live, {"warmup": [{"exercise": "cat-cow"}]})
        self.assertTrue(all(x in text for x in ("ACTIVITY: Football", "hip-circles", "asked you to replace", "cat-cow")))
        self.assertNotIn("squat", text)
        ids = {"hip-circles", "calf-stretch"}
        out = jobs.parse_activity('Here: {"warmup":[{"exercise":"hip-circles","detail":"x 8","why":"w"},{"exercise":"made-up"}],"cooldown":[{"exercise":"calf-stretch"}]}', ids)
        self.assertEqual([[x["exercise"] for x in out[p]] for p in ("warmup", "cooldown")], [["hip-circles"], ["calf-stretch"]])
        for bad in ("sorry", '{"warmup":[{"exercise":"hip-circles"}]}'):
            with self.assertRaises(ValueError):
                jobs.parse_activity(bad, ids)

    def test_recording_goes_to_the_session_at_that_time(self):
        import garmin_sync as g
        app = lambda i, at, mins, t="run", st="done", ext=None: {"id": i, "type": t, "started_at": f"2026-12-26T{at}:00+00:00", "duration_min": mins, "status": st, "external_id": ext}
        rec = lambda at, mins=30, t="run": {"external_id": "9", "type": t, "started_at": f"2026-12-26T{at}:00Z", "duration_min": mins}
        evening = app("e", "18:00", 50)
        self.assertEqual(g.app_session(rec("18:10"), [evening]), (evening, False))
        self.assertEqual(g.app_session(rec("08:00"), [evening]), (None, False))              # this morning's
        self.assertEqual(g.app_session(rec("18:10", t="cycle"), [evening]), (None, False))   # another sport
        self.assertEqual(g.app_session(rec("18:10"), [app("e", "18:00", 50, ext="8")]), (None, False))
        self.assertEqual(g.app_session(rec("18:10"), [app("o", "18:00", None, st="in_progress")]), (None, True))
        self.assertEqual(g.app_session(rec("08:00"), [app("o", "18:00", None, st="in_progress")]), (None, False))
        linked = app("l", "12:00", 5, ext="9")
        self.assertEqual(g.app_session(rec("18:10"), [evening, linked]), (linked, False))    # stays where it was

    def test_linking_keeps_the_warmup_and_takes_the_recordings_numbers(self):
        import garmin_sync as g
        sent, m = [], unittest.mock
        with m.patch.object(g.sb, "call", lambda *a, **k: (sent.append(a), (204, None))[1]):
            g.link({"id": "e", "day": "2026-12-26", "type": "run", "avg_hr": None, "data": {"items": [1]}},
                   {"external_id": "9", "type": "run", "title": "Run", "avg_hr": 150, "distance_km": 5.0, "duration_min": 25.0, "data": {"garmin": {"x": 1}}},
                   "aaaaaaaa-0000-0000-0000-000000000001", [{"id": "copy", "source": "garmin"}], False)
        self.assertEqual(sent[0][2], {"external_id": "9", "avg_hr": 150, "distance_km": 5.0, "duration_min": 25.0, "data": {"items": [1], "garmin": {"x": 1}}})
        self.assertEqual((sent[1][0], "id=eq.copy" in sent[1][1], len(sent)), ("DELETE", True, 2))

    def test_review_waits_for_the_recording(self):
        import importlib.util                          # bot/bot.py, not the bot/ folder
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bot)
        now, m = dt.datetime.now(dt.timezone.utc), unittest.mock
        a = {"source": "app", "type": "run", "external_id": None, "started_at": (now - dt.timedelta(hours=1)).isoformat(), "duration_min": 40}
        with m.patch.object(bot.sb, "mine", lambda *x: ""), m.patch.object(bot.sb, "call", lambda *x: (200, [{"id": 1}])):
            self.assertTrue(bot.waits_for_watch(a))
            self.assertFalse(bot.waits_for_watch({**a, "external_id": "9"}))
            self.assertFalse(bot.waits_for_watch({**a, "type": "gym"}))
            self.assertFalse(bot.waits_for_watch({**a, "started_at": (now - dt.timedelta(hours=5)).isoformat()}))
        with m.patch.object(bot.sb, "mine", lambda *x: ""), m.patch.object(bot.sb, "call", lambda *x: (200, [])):
            self.assertFalse(bot.waits_for_watch(a))


class Alternates(unittest.TestCase):
    TYPES = {"press": {"measure": "reps", "load": "hands"}, "plank": {"measure": "sec"}, "lunge": {"measure": "reps", "per": "leg", "load": "one"},
             "dead-bug": {"measure": "reps", "per": "side"}, "push-ups": {"measure": "reps", "load": "body"}}
    SLOT = {"id": "a:dead-bug", "stage": "main", "exercise": "dead-bug", "detail": "3 x 8 each side", "alts": [{"exercise": "plank", "detail": "old"}, {"exercise": "press", "detail": "x"}]}

    def test_wording(self):
        import jobs
        t = self.TYPES
        self.assertEqual(jobs.write_sr(3, 6, 8, t["lunge"], "main"), "3 x 6-8 each leg")
        self.assertEqual(jobs.write_sr(1, 10, 10, t["press"], "warmup"), "x 10")
        self.assertEqual(jobs.write_sr(3, 20, 30, t["plank"], "main"), "3 x 20-30 sec")
        p = loads.progression
        self.assertEqual(p({"one_dumbbell_kg": 16}, {"both_dumbbells_kg": 36}, "hands"), "16kg → aim 18kg each hand")
        self.assertEqual(p({"added_kg": 0}, {"added_kg": 5}, "body"), "bodyweight → aim bodyweight + 5kg")
        self.assertEqual((p({"added_kg": 0}, {"added_kg": 0}, "body"), p({"band": "blue"}, {}, "band"), p({}, {}, "one")), ("bodyweight", "blue band", ""))
        for bad, load in (({"dumbbell_kg": 40}, "hands"), ("40kg", "hands"), ({"band": "pink"}, "band"), ({"stack_kg": 900}, "stack")):
            with self.assertRaises(ValueError):
                p(bad, {}, load)
        self.assertEqual(p({"in_bag_kg": 4}, {"in_bag_kg": 5}, "bag"), "4kg → aim 5kg")
        self.assertEqual(set(loads.LOADS), {e["load"] for e in json.loads((actions.REPO / "db/shared_exercises.json").read_text()) if e["load"]} | {"band"})

    def test_coach_must_name_the_weight(self):
        ex = [{"id": "press", "load": "hands"}]
        plan = {"days": {"a": [{"id": "a:press", "exercise": "press"}]}}
        op = lambda v: [{"op": "set", "slot": "a:press", "field": "startW", "value": v}]
        self.assertEqual(actions.apply_ops(op({"now": {"both_dumbbells_kg": 40}}), plan, ex, {})[0]["days"]["a"][0]["startW"], "20kg each hand")
        for v in ("40kg", {"now": {"stack_kg": 40}}, {}):
            with self.assertRaises(actions.Bad):
                actions.apply_ops(op(v), plan, ex, {})
        self.assertIn("current progression: now one dumbbell 16kg", actions.describe(op({"now": {"one_dumbbell_kg": 16}})[0]))

    def test_new_and_refreshed(self):
        import jobs
        reply = json.dumps([{"slot": "a:dead-bug", "alts": [{"exercise": "plank", "n": 3, "lo": 20, "hi": 30, "now": {"stack_kg": 9}, "tip": "t"}, {"exercise": "squat", "n": 1, "lo": 5},
                                                              {"exercise": "made-up", "n": 3, "lo": 5}, {"exercise": "lunge", "n": 3, "lo": 8, "hi": 8, "now": {"dumbbell_kg": 20}, "aim": {"dumbbell_kg": 22}}]}])
        new = jobs.parse_alternates(reply, [self.SLOT], {"dead-bug", "press"}, self.TYPES, False)["a:dead-bug"]
        self.assertEqual(new, ("dead-bug", [{"exercise": "plank", "detail": "3 x 20-30 sec", "log": True, "prog": "t"},
                                            {"exercise": "lunge", "detail": "3 x 8 each leg", "log": True, "startW": "20kg → aim 22kg"}]))
        kept = jobs.parse_alternates(reply, [self.SLOT], {"dead-bug"}, self.TYPES, True)["a:dead-bug"][1]
        self.assertEqual([a["exercise"] for a in kept], ["plank", "press"])
        self.assertEqual((kept[0]["detail"], kept[1]), ("3 x 20-30 sec", {"exercise": "press", "detail": "x"}))

    def test_what_goes_stale_and_saving(self):
        ops = [{"op": "set", "slot": "a", "field": "startW"}, {"op": "set", "slot": "b", "field": "prog"}, {"op": "swap", "slot": "c", "exercise": "x"}, {"op": "set", "slot": "c", "field": "detail"}]
        self.assertEqual(actions.stale_alternates(ops), (["a"], ["c"]))
        plan = {"days": {"a": [{"id": "1", "exercise": "x"}, {"id": "2", "exercise": "changed"}]}}
        self.assertEqual(actions.put_alternates(plan, {"1": ("x", [{"exercise": "y"}]), "2": ("was", [{"exercise": "z"}])}), 1)
        self.assertNotIn("alts", plan["days"]["a"][1])


class UserProfile(unittest.TestCase):
    OLD = {"about": {"weight_kg": 70}, "_updated_at": "p1",
           "activities": [{"id": "a1", "key": "football", "name": "Football", "days": ["Mon"], "updated_at": "t1"}],
           "goals": [{"id": "g1", "position": 1, "activity": "football", "activity_id": "a1", "goal": "Enjoy it", "updated_at": "t2"}],
           "injuries": [{"id": "i1", "kind": "injury", "name": "Knee", "flares": None, "updated_at": "t3"}]}

    def edit(self, *ops):
        import user_profile
        return user_profile.changes(self.OLD, actions.apply_ops([{"op": "profile", "path": p, "value": v} for p, v in ops], PLAN, EXS, self.OLD)[1])

    def test_only_what_changed_is_written(self):
        self.assertEqual(self.edit(), [])
        self.assertEqual(self.edit(("activities.football.days", ["Sat"])), [("profile_activities", "a1", {"days": ["Sat"]}, "t1")])
        self.assertEqual(self.edit(("about.weight_kg", 71)), [("profile", None, {"about": {"weight_kg": 71}}, "p1")])
        self.assertEqual(self.edit(("activities", {"name": "Padel Tennis"}), ("goals", {"activity": "football", "goal": "Play weekly"})),
                         [("profile_activities", None, {"name": "Padel Tennis", "key": "padel-tennis"}, None),
                          ("profile_goals", None, {"goal": "Play weekly", "activity_id": "a1", "position": 2}, None)])

    def test_unknown_fields_and_whole_lists_are_refused(self):
        import user_profile
        for path, value in (("activities.football.usual_day", "Saturday"), ("activities.football.key", "soccer"), ("injuries", []), ("injuries", ["Knee"]),
                            ("goals.football.activity", "chess"), ("activities", {"name": "Football"})):
            with self.assertRaises(user_profile.Bad, msg=path):
                self.edit((path, value))

    def test_the_coach_sees_no_ids_or_blanks(self):
        import user_profile
        self.assertEqual(user_profile.view(self.OLD)["injuries"], [{"kind": "injury", "name": "Knee"}])
        self.assertNotIn("_updated_at", user_profile.view(self.OLD))
        self.assertNotIn("home_equipment", user_profile.view({**self.OLD, "home_equipment": {"items": ["bands"]}}))      # removed, but still saved on older profiles


def person(goals=("run", "gym"), **run):
    acts = [{"key": "run", "name": "Running", "status": "active", "often": "few_a_week", "months": [], "days": [], **run},
            {"key": "football", "name": "Football", "status": "active", "often": "weekly", "months": [], "days": ["Mon"]},
            {"key": "swim", "name": "Swimming", "status": "active", "often": "weekly", "months": [], "days": []}]
    return {"activities": acts, "injuries": [], "goals": [{"id": k, "position": n, "activity": k, "goal": f"my {k} goal", "lifts": []}
                                                          for n, k in enumerate(goals, 1)]}


class CoachReadsTheProfile(unittest.TestCase):
    def test_seasons(self):
        from user_profile import season
        ski = ["Dec", "Jan", "Feb"]
        self.assertEqual([season(m, d) for m, d in (([], T), (ski, T), (ski, dt.date(2026, 11, 1)), (ski, dt.date(2026, 6, 15)), (["Jan"], dt.date(2026, 12, 21)))],
                         [None, "in season", "starting soon, on 1 Dec", "out of season until Dec", "starting soon, on 1 Jan"])

    def test_goal_order_reaches_the_coach(self):
        from user_profile import for_coach
        got = for_coach(person(("gym", "run")), T)
        self.assertEqual([(g["priority"], g["activity"]) for g in got["goals"]], [(1, "gym"), (2, "run")])

    def test_moving_a_goal_makes_room(self):
        import user_profile
        def move(pid, pos):
            new = [dict(g, position=pos) if g["id"] == pid else dict(g) for g in person(("run", "football", "gym"))["goals"]]
            user_profile.place_goals(person(("run", "football", "gym"))["goals"], new)
            return [g["id"] for g in sorted(new, key=lambda g: g["position"])], sorted(g["position"] for g in new)
        self.assertEqual(move("gym", 1), (["gym", "run", "football"], [1, 2, 3]))
        self.assertEqual(move("run", 3), (["football", "gym", "run"], [1, 2, 3]))
        self.assertEqual(move("run", 99), (["football", "gym", "run"], [1, 2, 3]))
        with self.assertRaises(user_profile.Bad):
            move("run", "first")

    def keys(self, profile, acts):
        return [f["key"].split(":")[0] for f in nudge.findings(acts, [], T, profile=profile)]

    def test_only_the_top_goal_is_chased_and_only_in_season(self):
        gym = {"id": "g", "day": str(ago(1)), "type": "gym", "session_key": "upperH", "data": {}}
        acts = [run("r", ago(7), 5), {"id": "f", "day": str(ago(12)), "type": "football", "data": {}}, gym]
        self.assertEqual(self.keys(person(), acts), ["norun"])
        self.assertEqual(self.keys(person(("football", "run")), acts), ["nofootball"])
        self.assertEqual(self.keys(person(("gym", "run")), acts), [])
        self.assertEqual(self.keys(person(months=["Jun"]), acts), [])
        self.assertEqual(self.keys(person(status="inactive"), acts), [])                # not in my life now
        self.assertEqual(self.keys(person(status="wanted"), acts), [])                  # wanted, not planned yet
        self.assertEqual(self.keys(person(often="monthly"), acts), [])                   # less than weekly
        self.assertEqual(self.keys(person(), [gym]), [])                       # never logged: nothing to go quiet

    def test_known_injury_in_a_note(self):
        p = person()
        p["injuries"] = [{"kind": "injury", "name": "Left ankle", "flares": "not_any_more", "severity": None}]
        text = lambda note: nudge.findings([dict(run("r", ago(1), 5), data={"notes": {"a": note}})], [], T, profile=p)[0]["text"]
        self.assertIn("Known injury: Left ankle (was resolved, so it may be back)", text("ankle pain at the end"))
        self.assertNotIn("Known injury", text("sore calf, sharp pain"))

    def test_which_sessions_get_a_review(self):
        self.assertEqual([k for k in ("gym", "run", "football", "swim", "kayaking") if nudge.reviewed(person(("run", "football")), k)], ["gym", "run", "football"])

    def test_injury_notes(self):
        import issues
        row = lambda i, **k: {"id": i, "kind": "injury", "name": "Elbow", "side": "left", "since": None, "severity": "mild", "flares": "weekly",
                              "triggers": ["gripping"], "exercises": [], "gap": None, **k}
        rows = [row("a"), row("b", severity="severe"), row("c", flares="not_any_more"), row("d")]
        self.assertEqual(issues.describe(rows[0], {}), 'injury "Elbow", side: left, severity: mild, flares up: weekly, set off by: gripping')
        self.assertEqual(issues.describe(row("w", kind="weaker_side", exercises=["row"]), {"row": "Cable row"}), "weaker left side, noticed on: Cable row")
        answer = "Here: " + json.dumps([{"n": n, "joints": "Elbow", "muscles": "Forearm", "plan": "Curl through it." if n < 4 else ""} for n in (1, 2, 3, 4, 9)])
        got = issues.parse(answer, rows)
        self.assertEqual({k: v["plan"] for k, v in got.items()}, {"a": "Curl through it.", "b": issues.SEVERE, "c": issues.SETTLED})


class OneUser(unittest.TestCase):
    def test_every_query_names_the_user(self):
        """Reads, changes and deletes go through sb.mine; a bare path is only for adding a row, which names the user in it."""
        import re
        root = pathlib.Path(__file__).resolve().parents[1]
        for f in [*root.glob("db/*.py"), *root.glob("bot/*.py")]:
            if f.name not in ("sb.py", "test_bot.py"):
                for call in re.findall(r"call\(\s*\"(?:GET|PATCH|DELETE)\",\s*f?\"/rest/v1/[^\n]*", f.read_text()):
                    if f.name == "usage.py" and "coach_usage?select=*&at=gte." in call:
                        continue                       # the owner's own report of what everyone's calls cost; it's only printed
                    if re.search(r'"GET", f?"/rest/v1/shared_exercises\?', call):
                        continue                       # the same for everyone, and nobody's own
                    self.fail(f"{f.name}: {call}")

    def test_garmin_uses_the_users_own_list(self):
        import garmin_sync
        own = {"padel": "padel", "hiking": "hill-walks"}
        self.assertEqual([garmin_sync.type_of(k, own) for k in ("padel", "hiking", "running", "kayaking", "disc_golf", "")],
                         ["padel", "hill-walks", "run", "kayaking", "disc-golf", "other"])
        self.assertEqual(garmin_sync.type_of("padel", {}), "tennis")


class SeveralPeople(unittest.TestCase):
    """Two people in a made-up database that behaves like the real one: the filters in each request decide which rows it touches."""
    A, B = "aaaaaaaa-0000-0000-0000-000000000001", "bbbbbbbb-0000-0000-0000-000000000002"

    def setUp(self):
        import sb
        PaidApi.bot()
        self.sb, self.old, self.log = sb, (sb.call, sb.everyone), []
        ex = lambda u, i: {"user_id": u, "id": i, "name": i, "groups": [], "load": "one"}
        plan = lambda e: {"name": e, "days": {"a": [{"id": f"a:{e}", "exercise": e, "stage": "main", "detail": "3 x 8"}]}, "day_order": ["a"], "day_labels": {}}
        self.t = {"plans": [{"user_id": self.A, "active": True, "version": "v4.0.0", "plan": plan("squat")}, {"user_id": self.B, "active": True, "version": "v7.0.0", "plan": plan("press")}],
                  "exercises": [ex(self.A, "squat"), ex(self.B, "press")],
                  "coach_jobs": [{"user_id": u, "id": f"job-{u[0]}", "kind": "chat", "status": "pending", "created_at": n, "input": {"text": f"secret of {u[0]}", "topic": "week"}} for n, u in enumerate((self.A, self.B))],
                  "messages": [{"user_id": u, "role": "me", "text": f"secret of {u[0]}", "topic": "week", "created_at": f"{dt.date.today()}T09:00"} for u in (self.A, self.B)],
                  "profile": [{"user_id": u, "data": {"about": {"name": f"Person{u[0].upper()}"}}, "updated_at": "x"} for u in (self.A, self.B)]}
        sb.call, sb.everyone = self.call, lambda: {self.A: "a@x", self.B: "b@x"}

    def tearDown(self):
        self.sb.call, self.sb.everyone = self.old

    def call(self, method, path, body=None, **k):
        import urllib.parse
        name, _, q = path.removeprefix("/rest/v1/").partition("?")
        self.log.append((method, path, body))
        rows = self.t.setdefault(name, [])
        if name == "rpc/coach_publish":
            live = next(x for x in self.t["plans"] if x["user_id"] == body["who"] and x["active"])
            if live["plan"] != body["was"]:
                return 200, False
            live["active"] = False
            self.t["plans"].append({"user_id": body["who"], "active": True, "version": body["version"], "plan": body["plan"]})
            return 200, True
        if method == "POST":
            rows += [dict(x) for x in (body if isinstance(body, list) else [body])]
            return 201, None
        want = [(c, v[3:]) for c, v in urllib.parse.parse_qsl(q) if v.startswith("eq.")] + [("active", True) for c, v in urllib.parse.parse_qsl(q) if v == "is.true"]
        hit = [x for x in rows if all(x.get(c) == v for c, v in want)]
        if method == "PATCH":
            for x in hit:
                x.update(body)
        return 200, json.loads(json.dumps(hit))

    def test_nothing_works_without_naming_the_person(self):
        import plans, threading
        for f in (self.sb.user_id, lambda: self.sb.mine("plans"), plans.live, lambda: actions.commit([{"op": "set", "slot": "a:squat", "field": "prog", "value": "x"}], "n")):
            with self.assertRaisesRegex(RuntimeError, "nobody"):
                f()
        for bad in (None, "", "x&user_id=neq.x"):
            with self.assertRaises(RuntimeError), self.sb.acting(bad):
                pass
        with self.sb.acting(self.A):
            with self.assertRaisesRegex(RuntimeError, "someone else"), self.sb.acting(self.B):
                pass
            self.assertEqual(self.sb.user_id(), self.A)
            got = []
            t = threading.Thread(target=lambda: got.append(self.sb._who.get())); t.start(); t.join()
            self.assertEqual(got, [None])                                   # a new thread belongs to nobody until it's told
        with self.assertRaises(RuntimeError):
            self.sb.user_id()

    def test_a_change_reaches_only_that_persons_split(self):
        import plans
        before = json.dumps(self.t["plans"][1])
        with self.sb.acting(self.A):
            self.assertEqual(actions.commit([{"op": "set", "slot": "a:squat", "field": "prog", "value": "Slow down"}], "n"), "v4.0.1")
            self.assertEqual(plans.live()["days"]["a"][0]["prog"], "Slow down")
            with self.assertRaises(actions.Bad):                              # the other person's exercise doesn't exist for this one
                actions.commit([{"op": "swap", "slot": "a:squat", "exercise": "press"}], "n")
            stale = plans.live()
            self.t["plans"][-1]["plan"]["name"] = "edited in the app"
            with self.assertRaisesRegex(RuntimeError, "same time"):
                plans.publish({"days": {}}, stale, "n")
        self.assertEqual(json.dumps(self.t["plans"][1]), before)

    def test_what_the_coach_is_sent_is_about_one_person(self):
        import context, research, snapshot
        m = unittest.mock
        sent = {}
        for u in (self.A, self.B):
            with self.sb.acting(u), m.patch.object(snapshot, "summary", lambda b: "TODAY"), m.patch.object(research, "in_use", lambda a: {}):
                sent[u] = json.dumps(context.build("chat", "hello", "exercise:x", t=TEXTS))
        self.assertIn("squat", sent[self.A]); self.assertIn("secret of a", sent[self.A]); self.assertNotIn("press", sent[self.A]); self.assertNotIn("secret of b", sent[self.A])
        self.assertIn("press", sent[self.B]); self.assertNotIn("squat", sent[self.B]); self.assertNotIn("secret of a", sent[self.B])
        self.assertNotIn("Person", sent[self.A] + sent[self.B])

    def test_someone_without_a_split_yet(self):
        import context, research, snapshot
        new, m = "cccccccc-0000-0000-0000-000000000003", unittest.mock
        with self.sb.acting(new), m.patch.object(research, "in_use", lambda a: {}):
            for kind in ("chat", *context.JOBS):
                context.build(kind, "hello", "splits", t=TEXTS)
            self.assertEqual(PaidApi.bot().legs(), nudge.leg_work({"days": {}}, []))

    def test_answers_go_to_whoever_asked_and_one_person_holds_up_nobody(self):
        import threading, time
        bot, m = PaidApi.bot(), unittest.mock
        slow, done, nap = threading.Event(), [], time.sleep

        def coach(text, **k):
            if self.sb.user_id() == self.A:
                slow.wait(5)
            if "fail" in text:
                raise RuntimeError("x")
            return f"answer to {text}"

        class Stop(BaseException): pass

        def tick(_):
            nap(.02)
            b = [x for x in self.t["messages"] if x["user_id"] == self.B and x["role"] == "agent"]
            if b and not slow.is_set():
                done.append(len([x for x in self.t["messages"] if x["user_id"] == self.A and x["role"] == "agent"]))
                slow.set()
            if all(j["status"] == "done" for j in self.t["coach_jobs"]):
                raise Stop()
        with m.patch.object(bot, "coach", coach), m.patch.object(bot, "log", lambda *a: None), m.patch.object(bot.time, "sleep", tick):
            end = threading.Timer(8, slow.set); end.start()
            with self.assertRaises(Stop):
                bot.for_each("chat", lambda: self.sb.whose("coach_jobs", "status=eq.pending"), bot.chat_work, 0)
            end.cancel()
        self.assertEqual(done, [0])                                           # B was answered while A's was still being written
        for u in (self.A, self.B):
            self.assertEqual([x["text"] for x in self.t["messages"] if x["user_id"] == u and x["role"] == "agent"], [f"answer to secret of {u[0]}"])

    def test_the_weekly_review_is_each_persons_own(self):
        import weekly_review as w
        m, new = unittest.mock, "cccccccc-0000-0000-0000-000000000003"
        self.sb.everyone = lambda: {self.A: "a@x", self.B: "b@x", new: "c@x"}
        self.t["activities"] = [{"user_id": u, "status": "done", "id": u[0]} for u in (self.A, self.B)]

        def review(today, scheduled):
            if self.sb.user_id() == self.A:
                raise RuntimeError("x")
            return "about " + self.sb.user_id()[0]
        with m.patch.object(w, "review_with_retry", review), m.patch.object(w.subprocess, "run"), m.patch.object(w, "wait_until_awake"), \
             m.patch.object(w.sys, "argv", ["w"]), m.patch("builtins.print"), self.assertRaises(SystemExit):
            w.main()
        got = {u: [x["text"] for x in self.t["messages"] if x["user_id"] == u and x["role"] == "agent"] for u in (self.A, self.B, new)}
        self.assertIn("couldn't", got[self.A][0]); self.assertIn("about b", got[self.B][0]); self.assertEqual((len(got[self.B]), got[new]), (1, []))

    def test_garmin_only_fills_the_owners_rows(self):
        import garmin_sync as g
        with unittest.mock.patch.dict(self.sb.ENV, {"OWNER_EMAIL": "B@x"}):
            g.tell_owner("key expires")
        self.assertEqual(self.t["messages"][-1]["user_id"], self.B)
        with unittest.mock.patch.dict(self.sb.ENV, clear=True), self.assertRaisesRegex(RuntimeError, "OWNER_EMAIL"):
            g.tell_owner("x")

    def test_finding_work_never_reads_it(self):
        self.sb.whose("coach_jobs", "status=eq.pending")
        self.assertIn("select=user_id&", self.log[-1][1])


class PullPlan(unittest.TestCase):
    def test_pull(self):
        import pull_plan
        live = {"days": {"a": [{"id": "a:new", "exercise": "new"}]}}
        def call(method, path):
            return (200, [{"version": "v4.0.0", "plan": live}]) if "/plans" in path else (200, [{"id": "new", "name": "New"}])
        with tempfile.TemporaryDirectory() as t:
            t = pathlib.Path(t)
            (t / "plan.json").write_text(json.dumps(PLAN)); (t / "exercises.json").write_text("[]")
            self.assertEqual(pull_plan.pull(t, call, "me"), "v4.0.0")
            self.assertEqual(json.loads((t / "plan.json").read_text()), live)
            self.assertEqual(json.loads((t / "exercises.json").read_text())[0]["id"], "new")
            self.assertEqual(len(list((t / "original").glob("*/plan.json"))), 1)
            self.assertIsNone(pull_plan.pull(t, call, "me"))



class SharedExercises(unittest.TestCase):
    def setUp(self):
        import plans, shared_exercises
        self.plans, self.shared = plans, shared_exercises
        self.file = json.loads((pathlib.Path(shared_exercises.__file__).with_suffix(".json")).read_text())

    def test_the_file_is_sound(self):
        self.assertEqual(self.shared.problems(self.file), [])
        self.assertTrue(self.shared.problems([*self.file, {**self.file[0], "id": "another"}]))          # the same name twice

    def test_a_persons_own_version_wins_and_is_never_shared(self):
        def call(method, path, *a, **k):
            return (200, [{"id": "plank", "name": "Plank"}, {"id": "squat", "name": "Squat"}]) if "shared_exercises" in path else \
                   (200, [{"id": "squat", "name": "My squat", "source": "me"}, {"id": "sled", "name": "Sled", "source": "me"}])
        with unittest.mock.patch.object(self.plans.sb, "call", call), self.plans.sb.acting("00000000-0000-4000-8000-000000000001"):
            self.assertEqual([(e["id"], e["name"]) for e in self.plans.exercises()], [("plank", "Plank"), ("sled", "Sled"), ("squat", "My squat")])
            self.assertEqual([e["name"] for e in self.plans.shared_exercises()], ["Plank", "Squat"])

    def test_copies_only_when_nothing_differs(self):
        e = self.file[0]
        self.assertTrue(self.shared.same({**e, "source": "plan"}, e))
        self.assertFalse(self.shared.same({**e, "cues": ["Mine"]}, e))
        self.assertFalse(self.shared.same(e, None))



class NoWatch(unittest.TestCase):
    def summary(self, rows, metrics=()):
        import snapshot
        def get(table, query, uid):
            return {"activities": rows, "daily_metrics": list(metrics)}.get(table, [])
        with unittest.mock.patch.object(snapshot, "get", get), unittest.mock.patch.object(snapshot.user_profile, "load", lambda uid=None: {}), unittest.mock.patch.object(snapshot.user_profile, "for_coach", lambda p, t: {}):
            return snapshot.summary(snapshot.bundle(dt.date(2026, 12, 25), "me"))

    RUN = {"day": "2026-12-23", "type": "run", "session_key": None, "title": "Running", "status": "done", "duration_min": 29.99, "distance_km": 5, "avg_hr": None, "data": {}}

    def test_what_was_logged_by_hand_reaches_the_coach(self):
        t = self.summary([{**self.RUN, "effort": 7, "notes": "legs heavy\nafter football"}])
        self.assertIn("run 5.0km 30min 6:00/km felt 7/10", t); self.assertIn("notes: said: legs heavy after football", t)

    def test_nothing_is_made_up_without_a_watch(self):
        t = self.summary([{**self.RUN, "type": "football", "distance_km": None, "effort": None, "notes": None}])
        self.assertNotIn("RUNNING", t); self.assertIn("no watch is connected", t); self.assertNotIn("0.0", t)
        self.assertIn("no watch is connected", self.message.training(t, {"days": {}}, {}, dt.date(2026, 12, 25)))

    def test_with_a_watch_nothing_changes(self):
        t = self.summary([{**self.RUN, "avg_hr": 150}], [{"day": "2026-12-24", "sleep_score": 80, "sleep_min": 420, "hrv_ms": 60}])
        self.assertNotIn("no watch", t); self.assertIn("HR150", t); self.assertIn("- Thu 24: 80 / 7.0 / 60", t)

    def setUp(self):
        import message
        self.message = message



class Strength(unittest.TestCase):
    EX = [{"id": "squat", "name": "Goblet squat", "groups": ["legs", "quads"], "load": "one"}, {"id": "curl", "name": "Curl", "groups": ["arms", "biceps"], "load": "hands"},
          {"id": "pull", "name": "Lat pulldown", "groups": ["back", "lats"], "load": "stack"}, {"id": "plank", "name": "Plank", "groups": ["core"], "load": "body"}]
    DAY = dt.date(2026, 12, 26)

    def rows(self, *sets):
        import strength
        return strength.by_muscle([dict(zip(("exercise_id", "day", "weight_kg", "reps", "seconds"), s)) for s in sets], self.EX, self.DAY)

    def test_now_and_where_it_was(self):
        import strength
        r = self.rows(("squat", "2026-12-06", 18, 10, None), ("squat", "2026-12-20", 22, 8, None), ("squat", "2026-12-20", 24, 7, None), ("curl", "2026-12-20", 8, 9, None))
        self.assertEqual(strength.text(r), "- biceps: Curl 8kg each hand x9. 0.3 sets a week\n- quads: Goblet squat 24kg x7 (was 18kg x10). 1 sets a week")

    def test_what_is_left_out(self):
        import strength
        self.assertEqual(self.rows(("squat", "2026-10-01", 30, 5, None), ("squat", "2026-12-20", 30, None, None), ("gone", "2026-12-20", 30, 5, None)), [])
        r = self.rows(("pull", "2026-12-06", 13.6, 12, None), ("pull", "2026-12-20", 40, 8, None), ("plank", "2026-12-20", None, None, 45))
        self.assertEqual(strength.text(r), "- lats: Lat pulldown 40kg x8. 0.7 sets a week\n- core: Plank 45s. 0.3 sets a week")          # another machine isn't progress

    def test_the_muscles_match_the_app(self):
        import re, strength
        app = (pathlib.Path(__file__).resolve().parents[1] / "app.js").read_text()
        block = app[app.index("const PARENTS"):app.index("const TOP")]
        self.assertEqual({b: re.findall(r"'([^']+)'", some) for some, b in re.findall(r"\[([^\[\]]*)\],\['([a-z]+)'\]\]", block)}, strength.MUSCLES)


class PaidApi(unittest.TestCase):
    """Anthropic's own library against a stand-in for its service on this machine: nothing is sent out and nothing is billed."""
    def setUp(self):
        import anthropic, http.server, llm, sb, threading, usage
        self.llm, self.usage, self.asked, self.replies, self.rows, self.spent = llm, usage, [], [], [], []
        case = self

        class Fake(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass

            def do_POST(self):
                case.asked.append((dict(self.headers), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                r = case.replies.pop(0)
                if isinstance(r, int):
                    body = json.dumps({"type": "error", "error": {"type": "api_error", "message": "x"}}).encode()
                    self.send_response(r); self.send_header("Content-Type", "application/json"); self.send_header("x-should-retry", "false")
                else:
                    body = case.sse(case.asked[-1][1]["model"], *r)
                    self.send_response(200); self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.api = anthropic.Anthropic(api_key="test", base_url=f"http://127.0.0.1:{self.server.server_port}")
        self.old = sb.call, sb.user_id

        def call(method, path, body=None, **k):
            if method == "POST":
                self.rows.append(body)
                return 201, None
            return 200, [{"usd": x} for x in self.spent]
        sb.call, sb.user_id = call, lambda *a: "me"

    def tearDown(self):
        import sb
        sb.call, sb.user_id = self.old
        self.server.shutdown(); self.server.server_close()

    @staticmethod
    def sse(model, stop, *blocks):
        out = [{"type": "message_start", "message": {"id": "m", "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None,
                "usage": {"input_tokens": 1000, "cache_creation_input_tokens": 2000, "cache_read_input_tokens": 4000, "output_tokens": 1}}}]
        for n, b in enumerate(blocks):
            text, tool = b.get("text"), b.get("input")
            start = {**b, **({"text": ""} if text is not None else {}), **({"input": {}} if tool is not None else {})}
            out.append({"type": "content_block_start", "index": n, "content_block": start})
            if text is not None:
                out += [{"type": "content_block_delta", "index": n, "delta": {"type": "text_delta", "text": x}} for x in (text[:3], text[3:]) if x]
            if tool is not None:
                out.append({"type": "content_block_delta", "index": n, "delta": {"type": "input_json_delta", "partial_json": json.dumps(tool)}})
            out.append({"type": "content_block_stop", "index": n})
        out += [{"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 500}}, {"type": "message_stop"}]
        return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in out).encode()

    say = staticmethod(lambda t: {"type": "text", "text": t})
    use = staticmethod(lambda tool, **x: {"type": "tool_use", "id": "t1", "name": tool, "input": x})

    @staticmethod
    def bot():
        import importlib.util                          # bot/bot.py, not the bot/ folder
        if "coach_bot" not in sys.modules:
            spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
            sys.modules["coach_bot"] = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(sys.modules["coach_bot"])
        return sys.modules["coach_bot"]

    def go(self, model, **k):
        return self.llm.run(k.pop("kind", "chat"), model, ["shared", "person"], "the question", api=self.api, **k)

    def test_pain_and_planning_never_reach_the_quick_model(self):
        pick, q, c = self.llm.pick, self.llm.QUICK, self.llm.CAREFUL
        for text in ("What weight should I use on dumbbell press?", "How do I brace on a squat?", "Is 8 reps enough on lateral raises?", "How many press ups should I be able to do?"):
            self.assertEqual(pick("chat", "exercise:bench", text), q, text)
            self.assertEqual(pick("chat", "goals", text), c); self.assertEqual(pick("weekly review", "week", text), c)
        for text in ("sharp pain in my knee", "my kneecap feels off", "legs are really sore", "shoulder is achy", "bit of a headache", "I tweaked my back", "feel ill", "got shin splints",
                     "heart was racing", "could I do upper v sunday?", "swap this one for something else", "no football on monday", "thinking of a jog today and then legs tomorrow"):
            self.assertEqual(pick("chat", "exercise:bench", text), c, text)
        self.assertEqual(pick("chat", "exercise:bench", "How do I brace?", said="my hamstring is killing me, it hurts"), c)
        self.assertEqual((pick("chat", "other", "How should I do dead bugs?"), pick("chat", "other", "Should I do legs today?"), pick("chat", "other", "What should I do today?")), (q, c, c))

    def test_what_is_sent(self):
        self.replies = [("end_turn", self.say("Go for 20kg."))]
        seen = []
        self.assertEqual(self.go(self.llm.QUICK, files={"lifts.md": "x"}, on_text=seen.append), ("Go for 20kg.", {}))
        self.assertEqual(seen, ["Go ", "Go for 20kg."])
        head, a = self.asked[0]
        self.assertEqual([x["cache_control"] for x in a["system"]], [{"type": "ephemeral"}] * 2)
        self.assertEqual([x["name"] for x in a["tools"]], ["open_file", "hand_over"]); self.assertNotIn("fallbacks", a)
        self.replies = [("end_turn", self.say("Rest it."))]
        self.go(self.llm.CAREFUL)
        head, a = self.asked[1]
        self.assertEqual(a["fallbacks"], "default"); self.assertIn("server-side-fallback-2026-07-01", str(head)); self.assertNotIn("tools", a)
        self.assertNotIn("me", [str(v) for v in (a.get("metadata") or {}).values()])

    def test_the_coach_cannot_search_the_web(self):
        import claude_code, research
        chat, guide = (" ".join(claude_code.command("m", "s", f, r)) for f, r in (({"lifts.md": "x"}, False), ({}, True)))
        self.assertIn("Read", chat); self.assertNotIn("Web", chat); self.assertIn("WebSearch", guide)
        for model in (self.llm.QUICK, self.llm.CAREFUL):
            self.replies = [("end_turn", self.say("Fine."))]
            self.go(model, files={"lifts.md": "x"})
            self.assertNotIn("web", str(self.asked[-1][1]["tools"]))
        self.assertTrue(research.WEB)

    def test_it_opens_only_what_it_was_handed(self):
        self.replies = [("tool_use", self.say("Let me look."), self.use("open_file", name="lifts.md")), ("tool_use", self.use("open_file", name="../.env")), ("end_turn", self.say("Done."))]
        seen = []
        self.assertEqual(self.go(self.llm.CAREFUL, files={"lifts.md": "bench 40kg"}, on_text=seen.append)[0], "Done.")
        last = self.asked[-1][1]["messages"]
        self.assertEqual(last[2]["content"][0]["content"], "bench 40kg"); self.assertTrue(last[4]["content"][0]["is_error"])
        self.assertEqual(len(self.rows), 1); self.assertEqual(self.rows[0]["written"], 1500)

    def test_handing_over(self):
        for r in (("tool_use", self.use("hand_over")), ("refusal",)):
            self.replies = [r]
            with self.assertRaises(self.llm.HandOver):
                self.go(self.llm.QUICK, files={"a.md": "x"})
        self.assertEqual([r["ok"] for r in self.rows], [False, False])

    def test_the_quick_model_cannot_change_the_week(self):
        import coach_bot as bot, context
        run, build, asked = self.llm.run, context.build, []
        move = '<actions>[{"op": "schedule", "id": "x"}]</actions>'
        self.llm.run = lambda kind, model, *a: asked.append(model) or (("Moved." + move, {}) if model == self.llm.QUICK else ("Better not.", {}))
        context.build = lambda *a, **k: {"system": [], "message": "", "files": {}, "said": ""}
        try:
            self.assertEqual(bot.coach("How do I brace?", topic="exercise:x"), "Better not.")
        finally:
            self.llm.run, context.build = run, build
        self.assertEqual(asked, [self.llm.QUICK, self.llm.CAREFUL])

    def test_failures_are_plain_and_unfinished_answers_are_not_used(self):
        for r, words in ((("max_tokens", self.say("half an ans")), "cut off"), (("refusal",), "can't help"), (("end_turn",), "empty"), (400, "turned the request down"), (529, "busy")):
            self.replies = [r]
            with self.assertRaisesRegex(RuntimeError, words):
                self.go(self.llm.CAREFUL)
        self.replies = [("tool_use", self.use("open_file", name="a.md"))] * self.llm.ROUNDS
        with self.assertRaisesRegex(RuntimeError, "without answering"):
            self.go(self.llm.CAREFUL, files={"a.md": "x"})

    @unittest.mock.patch("sb.PRODUCTION", False)               # whichever .env is on this machine
    def test_the_developer_version_uses_claude_code(self):
        import claude_code, sb
        run, env, got = claude_code.run, dict(sb.ENV), []
        claude_code.run = lambda *a: got.append(a) or ("Hi.", {})
        try:
            sb.ENV["COACH_AI"] = "claude-code"
            self.assertEqual(self.llm.run("chat", self.llm.QUICK, ["s"], "q"), ("Hi.", {}))
            self.assertEqual((self.asked, len(got)), ([], 1)); self.assertTrue(got[0][9])
            sb.ENV["COACH_AI"] = "claude_code"
            with self.assertRaisesRegex(RuntimeError, "COACH_AI"):
                self.llm.run("chat", self.llm.QUICK, ["s"], "q")
            sb.ENV.pop("COACH_AI"); sb.ENV.pop("ANTHROPIC_API_KEY", None); self.llm._client = None
            with self.assertRaisesRegex(RuntimeError, "no API key"):               # production never falls back to the subscription
                self.llm.run("chat", self.llm.QUICK, ["s"], "q")
            self.assertEqual(len(got), 1)
        finally:
            claude_code.run = run
            sb.ENV.clear(); sb.ENV.update(env)

    def test_in_production_claude_code_only_answers_its_owner(self):
        import claude_code, sb
        me, other = "00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b"
        env, got = dict(sb.ENV), []
        m = unittest.mock.patch.object
        def ask(who, **k):
            sb._who.set(None)
            with sb.acting(who):
                return self.llm.run("chat", self.llm.CAREFUL, ["s"], "q", **k)
        before, sb.user_id = sb._who.get(), self.old[1]                                 # the real one; tearDown restores it too
        try:
            sb.ENV["COACH_AI"] = "claude-code"
            with m(sb, "PRODUCTION", True), m(sb, "owner", lambda: me), m(self.llm, "_owner", None), m(self.llm, "client", lambda: "paid"), \
                 m(claude_code, "run", lambda *a: got.append("claude code") or ("Hi.", {})), m(self.llm, "one", lambda api, *a: (_ for _ in ()).throw(RuntimeError(api))):
                self.assertEqual(ask(me), ("Hi.", {}))
                with self.assertRaisesRegex(RuntimeError, "paid"):
                    ask(other)
                with self.assertRaisesRegex(RuntimeError, "paid"):                      # a guide, which everyone reads
                    ask(me, user=False)
                self.assertEqual(got, ["claude code"])
                with m(claude_code, "run", unittest.mock.Mock(side_effect=RuntimeError("signed out"))), self.assertRaisesRegex(RuntimeError, "signed out"):
                    ask(me)                                                             # it doesn't move on to the paid one
                sb._who.set(None)
                with self.assertRaisesRegex(RuntimeError, "nobody to work for"):
                    self.llm.run("chat", self.llm.CAREFUL, ["s"], "q")
            with m(sb, "PRODUCTION", True), m(sb, "owner", unittest.mock.Mock(side_effect=RuntimeError("set OWNER_EMAIL"))), m(self.llm, "_owner", None), self.assertRaisesRegex(RuntimeError, "OWNER_EMAIL"):
                ask(other)
        finally:
            sb._who.set(before)
            sb.ENV.clear(); sb.ENV.update(env)

    def test_the_mac_stays_awake_while_the_coach_writes(self):
        import awake
        with unittest.mock.patch.object(awake.subprocess, "Popen") as start:
            with self.assertRaises(ValueError), awake.awake():
                self.assertIn("-w", start.call_args[0][0])
                start.return_value.terminate.assert_not_called()
                raise ValueError("no answer")
            self.assertIn("-t", start.call_args[0][0])                       # a little longer, to save it
            start.return_value.terminate.assert_called_once()
        with unittest.mock.patch.object(awake, "CAFFEINATE", "/nowhere"), awake.awake():
            pass                                                             # not a Mac: it answers all the same

    def test_the_coach_says_it_is_there(self):
        import importlib.util, sb
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = importlib.util.module_from_spec(spec); spec.loader.exec_module(bot)
        m = unittest.mock.patch.object
        with m(bot, "_here", [None]), m(sb, "call", return_value=(204, None)) as call, m(bot, "log"):
            look = bot.here(lambda: ["a"])
            self.assertEqual((look(), look()), (["a"], ["a"]))
            self.assertEqual(call.call_count, 1)                             # not at every look
            bot._here[0] -= bot.HERE_EVERY
            call.side_effect = OSError("no connection")
            self.assertEqual(look(), ["a"])                                  # it works on all the same
            self.assertEqual(call.call_count, 2)
            bot._here[0] = None
            with self.assertRaises(RuntimeError):
                bot.here(unittest.mock.Mock(side_effect=RuntimeError("Supabase 500")))()
            self.assertEqual(call.call_count, 2)                             # couldn't look for work: not there

    def test_a_sleep_does_not_stop_the_clock(self):
        import awake
        def after(*steps, timeout=900):                                      # (real seconds, seconds awake) between looks
            now, stopped = [0, 0], []
            w = awake.Watch(timeout, lambda: stopped.append(1), real=lambda: now[0], up=lambda: now[1])
            for real, up in steps:
                now[0] += real
                now[1] += up
                if w.check():
                    break
            return bool(stopped), w.slept
        self.assertEqual(after((890, 890)), (False, False))
        self.assertEqual(after((890, 890), (11, 11)), (True, False))         # too long, but awake all along
        self.assertEqual(after((36000, 5), (30, 30)), (False, False))        # just woken: it may still finish
        self.assertEqual(after((36000, 5), (121, 121)), (True, True))
        self.assertEqual(after((890, 890), (36000, 5), (6, 6)), (True, True))

    def test_an_answer_the_mac_slept_through_is_asked_again(self):
        import claude_code
        a = ("split", "m", ["s"], "q", {}, None, 900)
        with unittest.mock.patch.object(claude_code, "once", side_effect=[claude_code.Slept("x"), ("Hi.", {})]) as once, unittest.mock.patch("builtins.print"):
            self.assertEqual(claude_code.run(*a), ("Hi.", {}))
            once.side_effect = claude_code.Slept("the Mac went to sleep")    # twice: they're told
            with self.assertRaisesRegex(RuntimeError, "went to sleep"):
                claude_code.run(*a)
            self.assertEqual(once.call_count, 4)
            once.side_effect = RuntimeError("signed out")                    # anything else isn't tried again
            with self.assertRaisesRegex(RuntimeError, "signed out"):
                claude_code.run(*a)
            self.assertEqual(once.call_count, 5)
        # the real thing: a program that never answers, stopped as if after a sleep
        with tempfile.TemporaryDirectory() as t, unittest.mock.patch("builtins.print"):
            f = pathlib.Path(t) / "stuck"
            f.write_text("#!/bin/sh\nexec sleep 30\n")
            f.chmod(0o755)
            class Woken(claude_code.awake.Watch):
                def __init__(self, timeout, stop):
                    super().__init__(0, stop, every=0.1)
                    self.asleep = True
            with unittest.mock.patch.object(claude_code, "CLAUDE", f), unittest.mock.patch.object(claude_code.awake, "Watch", Woken), \
                    self.assertRaisesRegex(claude_code.Slept, "went to sleep"):
                claude_code.run(*a)

    def test_reading_claude_codes_answer(self):
        import claude_code
        text = lambda t: json.dumps({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": t}}})
        end = lambda **k: json.dumps({"type": "result", "usage": {"input_tokens": 5, "output_tokens": 7}, **k})
        seen = []
        self.assertEqual(claude_code.read([text("Go "), "junk", text("on."), end(result="Go on. ")], "chat", "m", seen.append, None, True), "Go on.")
        self.assertEqual(seen, ["Go ", "Go on."]); self.assertEqual((self.rows[0]["read"], self.rows[0]["written"], self.rows[0]["usd"]), (5, 7, 0))
        for lines in ([end(result="x", is_error=True)], []):
            with self.assertRaises(RuntimeError):
                claude_code.read(lines, "chat", "m", None, None, True)

    def test_daily_limit(self):
        self.spent = [self.usage.DAY_USD * .7]
        self.replies = [("end_turn", self.say("Hi."))]
        self.go(self.llm.CAREFUL)
        with self.assertRaisesRegex(RuntimeError, "limit"):
            self.go(self.llm.CAREFUL, kind="nudge")
        self.spent = [self.usage.DAY_USD]
        with self.assertRaisesRegex(RuntimeError, "limit"):
            self.go(self.llm.CAREFUL)
        self.assertEqual(len(self.asked), 1)

    def test_cost(self):
        self.replies = [("end_turn", self.say("Hi."))] * 2
        self.go(self.llm.CAREFUL); self.go(self.llm.QUICK)
        # Sonnet: 1000 read + 2000 stored x1.25 + 4000 re-read x.05 at $2, 500 written at $10. Haiku: re-read x.1 at $.10, written at $.50
        self.assertAlmostEqual(self.rows[0]["usd"], .0124); self.assertAlmostEqual(self.rows[1]["usd"], .00064)
        self.assertEqual(self.rows[0]["user_id"], "me")
        self.usage.record("chat", [object()])                            # never raises


if __name__ == "__main__":
    unittest.main()


class AppChat(unittest.TestCase):
    """A tap in the app's chat: the changes come from the coach's own answer, once, never from what the app sent."""
    def setUp(self):
        sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "db"))
        import importlib.util                          # bot/bot.py, not the bot/ folder
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = sys.modules.get("coach_bot")
        if not bot:
            bot = sys.modules["coach_bot"] = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(bot)
        self.bot, self.saved, self.patched, self.committed = bot, [], [], []
        self.orig = {"id": "c1", "input": {"topic": "goal:g1"}, "output": {"reply": "r", "ops": [{"op": "set", "slot": "s", "field": "detail", "value": "5 x 5"}], "suggest": ["s detail: 5 x 5"]}}
        self.real = (bot.sb.call, bot.sb.mine, bot.jobs.patch, bot.remember, bot.actions.commit)
        bot.sb.mine = lambda table, query="": f"/rest/v1/{table}?{query}"
        bot.sb.call = lambda method, path, *a, **k: (200, [self.orig])
        bot.jobs.patch = lambda job, body, only=None: self.patched.append((job["id"], body)) or (200, [job])
        bot.remember = lambda role, text, channel="app", topic="week": self.saved.append((role, text, channel, topic))
        bot.actions.commit = lambda ops, note, **k: self.committed.append(ops) or "v9.9"

    def tearDown(self):
        self.bot.sb.call, self.bot.sb.mine, self.bot.jobs.patch, self.bot.remember, self.bot.actions.commit = self.real

    def test_yes_applies_the_coachs_ops_and_marks_it_decided(self):
        out = self.bot.chat_approve({"id": "a1", "input": {"chat": "c1", "ok": True, "ops": [{"op": "profile"}]}})
        self.assertEqual(self.committed, [self.orig["output"]["ops"]])
        self.assertIn("v9.9", out["reply"])
        self.assertEqual(self.patched[0][1]["output"]["decided"], "yes")
        self.assertEqual([s[2:] for s in self.saved], [("app", "goal:g1")] * 2)      # back in the conversation it came from

    def test_no_changes_nothing(self):
        self.assertEqual(self.bot.chat_approve({"id": "a1", "input": {"chat": "c1", "ok": False}})["reply"], "Left as it is.")
        self.assertEqual(self.committed, [])

    def test_decided_once(self):
        self.orig["output"]["decided"] = "no"
        self.assertIn("already", self.bot.chat_approve({"id": "a1", "input": {"chat": "c1", "ok": True}})["reply"])
        self.assertEqual(self.committed, [])

    def _review(self, **more):
        act = {"id": "a9", "data": {"review": {"status": "done", "text": "t", "suggest": ["x"],
                                                "ops": [{"op": "set", "slot": "s", "field": "detail", "value": "5 x 5"}], **more}}}
        self.bot.sb.call = lambda method, path, *a, **k: (200, [act])
        reviews, real = [], self.bot.set_review
        self.bot.set_review = lambda aid, **f: reviews.append(f)
        self.addCleanup(setattr, self.bot, "set_review", real)
        return act, reviews

    def test_yes_to_a_reviews_change(self):
        act, reviews = self._review()
        out = self.bot.chat_approve({"id": "j", "input": {"activity": "a9", "ok": True}})
        self.assertEqual(self.committed, [act["data"]["review"]["ops"]])
        self.assertEqual(reviews, [{"decided": "yes"}])
        self.assertIn("v9.9", out["reply"])

    def test_a_review_is_answered_once(self):
        _, reviews = self._review(decided="no")
        self.assertIn("already", self.bot.chat_approve({"id": "j", "input": {"activity": "a9", "ok": True}})["reply"])
        self.assertEqual((self.committed, reviews), ([], []))

    def test_a_nudge_that_isnt_saved_is_tried_again(self):
        b, wrote = self.bot, []
        real = {n: getattr(b, n) for n in ("remember", "coach", "legs")}
        state = b.plans.state, b.plans.keep
        nudges = (b.nudge.fetch, b.nudge.findings, b.user_profile.load, b.user_profile.for_coach)
        b.plans.state, b.plans.keep = (lambda name, default: default), (lambda name, data: wrote.append(name))
        b.coach, b.legs = (lambda *a, **k: "Easy week."), (lambda: ())
        b.nudge.fetch, b.nudge.findings = (lambda today: ([], [])), (lambda *a: [{"key": "k", "kind": "load", "text": "x"}])
        b.user_profile.load, b.user_profile.for_coach = (lambda: {}), (lambda p, today: {})
        try:
            b.remember = lambda *a, **k: False
            b.check_nudges()
            self.assertEqual(wrote, [])
            b.remember = lambda *a, **k: True
            b.check_nudges()
            self.assertEqual(wrote, ["nudged"])
        finally:
            for n, v in real.items():
                setattr(b, n, v)
            b.nudge.fetch, b.nudge.findings, b.user_profile.load, b.user_profile.for_coach = nudges
            b.plans.state, b.plans.keep = state


class Topics(unittest.TestCase):
    def test_only_vis_orders_the_goals(self):
        auto, gated, errors = actions.split([{"op": "profile", "path": "goals.run.position", "value": 1},
                                             {"op": "profile", "path": "goals", "value": {"goal": "10 pull-ups", "position": 1}}])
        self.assertEqual([o["value"] for o in gated], [{"goal": "10 pull-ups"}])
        self.assertIn("only the user", errors[0])
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "profile", "path": "goals.run.position", "value": 1}], {"days": {}}, [], {"goals": []})

    def test_a_conversation_is_whole_and_the_rest_is_a_glimpse(self):
        import topics
        rows = {"eq": [{"role": "me", "text": "x" * 900, "topic": "goal:g1", "created_at": "2026-12-25T10:00:00"}],
                "neq": [{"role": "me", "text": "knee sore " + "y" * 900, "topic": "week", "created_at": "2026-12-25T09:00:00"}]}
        call = lambda method, path, *a, **k: (200, rows["neq" if "topic=neq." in path else "eq"] if "/messages" in path else [{"id": "g1", "goal": "Sub-20 5k", "position": 1}])
        import message
        about, here, rest = topics.conversation("goal:g1", None, None, call=call, mine=lambda t, q="": f"/rest/v1/{t}?{q}")
        self.assertIn("Sub-20 5k", about)
        text = message.talk(here, rest, dt.date(2026, 12, 25))
        self.assertIn("x" * 700, text)
        self.assertIn("knee sore", text)
        self.assertNotIn("y" * 600, text)

    def test_a_topic_from_the_app_is_checked(self):
        import topics
        self.assertEqual(topics.of({"topic": "goal:g1&user_id=eq.1"}), "week")
        self.assertEqual(topics.of({}), "week")
        self.assertEqual(topics.of({"topic": "session:3f2a-1"}), "session:3f2a-1")


class Guides(unittest.TestCase):
    EX = [{"id": "lat-pulldown", "groups": ["back", "lats"]}, {"id": "dead-hang", "groups": ["grip"]}]
    OWN = {"Upper H", "Lower", "Run 5k in under 20 minutes", "Running"}

    def guide(self, **change):
        c = {"title": "Leave 48 hours before heavy pulling", "text": "Or do fewer sets.", "studies": "Grip took two days to recover.", "basis": "studies", "strength": "weak", "evidence": "one study, 16 players", "sources": [1],
             "links": [["exercise", "lat-pulldown"], ["type", "Rows"], ["muscle", "back"]], **change}
        levels = [{"level": n, "text": "Start light.", "basis": "judgement", "sources": []} for n in ("new", "casual", "regular", "competitive")]
        return {"summary": "Keep it simple.", "changes": [c], "points": [], "injuries": [], "levels": levels,
                "sources": [{"n": 1, "title": "Running injuries", "url": "https://pubmed.ncbi.nlm.nih.gov/1/"}]}

    def test_a_guide_about_the_activity_is_kept(self):
        import guides
        self.assertEqual(guides.problems(self.guide(text="Ease off lowering and other lower body work."), self.EX, self.OWN), [])

    def test_nothing_about_the_person(self):
        import guides
        for text in ("Cut sets on Upper H.", "Your goal comes first.", "Move Running.", "Ask at the block review.", "RDLs in Session B."):
            self.assertTrue(guides.problems(self.guide(text=text), self.EX, self.OWN), text)
        g = self.guide(); g["injuries"] = [{"name": "Finger", "risk": "Low", "severity": "Low", "action": "Rest from Upper H"}]
        self.assertIn("injuries 1 action", guides.problems(g, self.EX, self.OWN)[0])

    def test_links_sources_and_basis(self):
        import guides
        for change in ({"links": [["session", "upperH"]]}, {"links": [["exercise", "nope"]]}, {"links": [["muscle", "wings"]]}, {"links": ["back"]},
                       {"sources": []}, {"sources": [9]}, {"basis": "probably"}, {"strength": None}, {"evidence": ""}):
            self.assertTrue(guides.problems(self.guide(**change), self.EX), change)
        g = self.guide(); g["sources"][0]["url"] = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=1&format=json"
        self.assertTrue(guides.problems(g, self.EX))

    def test_advice_is_short_and_studies_have_their_own_line(self):
        import guides
        self.assertIn("over 30 words", guides.problems(self.guide(text="word " * 31), self.EX)[0])
        self.assertIn("studies is missing", guides.problems(self.guide(studies=" "), self.EX)[0])
        for text in ("No study we found tests this.", "I found no trial."):
            self.assertIn("Leave the writer out", guides.problems(self.guide(studies=text), self.EX)[0])
        self.assertEqual(guides.problems(self.guide(studies="A grade I strain healed. No study was found."), self.EX), [])

    def test_every_level_has_its_note(self):
        import guides
        for levels in (None, self.guide()["levels"][:3], self.guide()["levels"][::-1], [{**x, "text": " "} for x in self.guide()["levels"]]):
            self.assertIn("levels: needs", guides.problems({**self.guide(), "levels": levels}, self.EX)[0])

    def test_own_words(self):
        import guides
        own = guides.own_words([{"name": "Push / Pull", "day_labels": {"a": "Upper H"}, "split": {"name": "Upper/Lower"}}], [{"goal": "12 dips"}],
                               [{"key": "climb", "name": "Climbing"}, {"key": "run", "name": "Running"}], "climb")
        self.assertEqual(own, {"Push / Pull", "Upper H", "Upper/Lower", "12 dips", "Running"})


class Research(unittest.TestCase):
    def setUp(self):
        import research
        self.r, self.g = research, Guides().guide()

    def go(self, replies, **kw):
        asked, steps = [], []
        def run(prompt, on_step):
            if prompt.startswith("[guide-check]"):
                return json.dumps(kw.get("second", []) if not len(asked) > 1 else [])
            asked.append(prompt); return replies[min(len(asked), len(replies)) - 1]
        real, self.r.time.sleep = self.r.time.sleep, lambda s: None
        try:
            return self.r.write_guide("climbing", [{"name": e["id"], **e} for e in Guides.EX], Guides.OWN,
                                      lambda k, t: steps.append((k, t)), run, kw.get("look", lambda u: "Running injuries.")), asked, steps
        finally:
            self.r.time.sleep = real

    def test_a_broken_rule_goes_back_to_be_fixed(self):
        bad = Guides().guide(text="Cut sets on Upper H.")
        g, asked, steps = self.go(["Here it is: " + json.dumps(bad), json.dumps(self.g)])
        self.assertEqual((len(asked), g["changes"][0]["text"]), (2, "Or do fewer sets."))
        self.assertIn('mentions "Upper H"', asked[1])
        self.assertEqual([k for k, _ in steps], ["check", "fix", "check", "check", "done"])

    def test_the_second_reader_sends_it_back_once(self):
        _, asked, steps = self.go([json.dumps(self.g)], second=[{"where": "changes 1", "problem": "the trial had 16 players"}])
        self.assertEqual(len(asked), 2)
        self.assertIn("changes 1: the trial had 16 players", asked[1])

    def test_a_published_guide_is_for_everyone_and_says_what_wrote_it(self):
        import sb
        calls = []
        def call(method, path, body=None, **kw):
            calls.append((method, path, body)); return (200, [{"version": 2}]) if method == "GET" else (201, [body])
        with unittest.mock.patch.object(sb, "call", call):
            row = self.r.save("climb", self.g, [], "claude-code")
        self.assertEqual((row["activity"], row["level"], row["version"], row["wrote"], "user_id" in row), ("climb", "all", 3, "claude-code", False))
        self.assertIn("user_id=is.null", calls[0][1])

    def test_the_owner_sees_which_guides_are_needed(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("guides_tool", pathlib.Path(__file__).resolve().parents[1] / "tools" / "guides.py")
        tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
        acts = [{"key": k, "status": s} for k, s in (("run", "active"), ("yoga", "active"), ("judo", "active"), ("judo", "paused"), ("golf", "inactive"))]
        self.assertEqual(tool.wanted(acts, {"run"}, {"yoga"}), ["judo: 2 people", "yoga: 1 person, a draft is waiting to be read"])
        self.assertEqual(tool.wanted(acts[:1], {"run"}, set()), [])

    def test_nothing_in_the_app_starts_research(self):
        root = pathlib.Path(__file__).resolve().parents[1]
        for f in [*root.glob("*.js"), *(f for f in (root / "bot").glob("*.py") if f.name not in ("research.py", "test_bot.py"))]:
            self.assertNotRegex(f.read_text(), r"write_guide|kind:\s*'research'", f.name)

    def test_the_guide_is_picked_for_them(self):
        row = lambda i, level, v=1, who=None, a="run": {"id": i, "activity": a, "level": level, "version": v, "user_id": who}
        rows = [row("old", "casual"), row("a1", "all"), row("a2", "all", 2), row("mine", "regular", 1, "me"), row("theirs", "all", 9, "you"), row("other", "all", 1, None, "swim")]
        pick = lambda rows, me="me", level="casual": (self.r.pick(rows, "run", level, me) or {}).get("id")
        self.assertEqual((pick(rows), pick(rows, "new"), pick(rows[:1], "new"), pick(rows[:1], "new", "regular"), pick([])), ("mine", "a2", "old", None, None))

    def test_only_their_own_level_is_sent(self):
        row = {"guide": self.g, "sources": [], "level": "all", "checked_on": "2026-12-25"}
        self.assertEqual([self.r.as_text("Run", row, x).count("Start light.") for x in ("new", None)], [1, 4])

    def test_the_guide_reads_well_and_its_sources_are_cut_for_the_coach(self):
        import message
        g = {**self.g, "sources": [{**self.g["sources"][0], "authors": "A", "year": 2020, "who": "W", "found": "F"}]}
        t = self.r.as_text("Climbing", {"guide": g, "sources": g["sources"], "level": "casual", "checked_on": "2026-12-25"})
        self.assertIn("What studies say: Grip took two days to recover.", t); self.assertIn("weak evidence: one study, 16 players", t); self.assertIn("pubmed", t); self.assertNotIn("pubmed", message.no_sources(t))

    def test_nothing_personal_is_sent(self):
        _, asked, _ = self.go([json.dumps(self.g)])
        for w in Guides.OWN - {"Lower"}:
            self.assertNotIn(w, asked[0])

    def test_a_link_to_another_paper_is_caught(self):
        with self.assertRaises(RuntimeError):
            self.go([json.dumps(self.g)], look=lambda u: "Knitting patterns for beginners")
        g, _, _ = self.go([json.dumps(self.g)], look=lambda u: None)          # can't be checked: kept, but not marked as confirmed
        self.assertFalse(g["sources"][0]["confirmed"])


class FitToTime(unittest.TestCase):
    SLOTS = [{"id": "l:cardio", "stage": "warmup", "detail": "3 minutes"}, {"id": "l:squat", "stage": "main", "detail": "4 x 6-8", "rest": 120},
             {"id": "l:split", "stage": "main", "detail": "3 x 8 each leg", "rest": 90}, {"id": "l:calf", "stage": "main", "detail": "3 x 12"}, {"id": "l:calm", "stage": "cooldown", "detail": "45 sec each side"}]
    ROW = {"id": "r", "day": "2026-12-30", "part": "evening", "type": "gym", "session_key": "l", "title": "Lower", "mins": 20, "details": None}

    def setUp(self):
        import fit
        self.f = fit

    def test_estimates(self):
        s = self.f.seconds
        self.assertEqual([s(self.SLOTS[0]), s(self.SLOTS[1]), s(self.SLOTS[2]), s(self.SLOTS[4])], [195, 4*32+3*120+75, 3*64+2*90+75, 105])
        self.assertLess(s(self.SLOTS[1], 2), s(self.SLOTS[1]))
        self.assertEqual(s({"stage": "warmup", "detail": "2 rounds of 10"}), 2*40+10+15)

    def test_too_long_goes_back_and_the_split_is_untouched(self):
        whole = json.dumps({"keep": [{"slot": s["id"]} for s in self.SLOTS], "note": "All of it."})
        short = json.dumps({"keep": [{"slot": "l:cardio"}, {"slot": "l:squat", "sets": 3}], "note": "Squats matter most."})
        asked, answers = [], [whole, short]
        got = self.f.fit(self.ROW, self.SLOTS, None, lambda p, kind: asked.append(p) or answers.pop(0))
        self.assertEqual((got["keep"], len(asked)), ({"l:cardio": None, "l:squat": 3}, 2))
        self.assertIn("over the 20", asked[1])
        with self.assertRaises(ValueError):
            self.f.fit(self.ROW, self.SLOTS, None, lambda p, kind: whole)
        self.assertEqual(self.SLOTS[1]["detail"], "4 x 6-8")

    def test_bad_answers(self):
        for bad in ({"keep": [{"slot": "x"}], "note": "a"}, {"keep": [{"slot": "l:cardio"}], "note": "a"}, {"keep": [{"slot": "l:squat"}]}):
            with self.assertRaises(ValueError):
                self.f.parse(json.dumps(bad), self.SLOTS)
        self.assertEqual(self.f.parse('{"keep":[{"slot":"l:squat","sets":9}],"note":"a"}', self.SLOTS)[0], {"l:squat": 5})
        self.assertEqual(self.f.parse('{"note":"Easy 4 km."}', []), (None, "Easy 4 km."))

    def test_done_again_only_when_the_time_or_session_changes(self):
        plan = {"days": {"l": self.SLOTS}}
        done = {**self.ROW, "fit": {"basis": self.f.basis(self.ROW, self.SLOTS)}}
        self.assertEqual([bool(self.f.due([r], plan)) for r in (self.ROW, done, {**done, "mins": 30}, {**self.ROW, "mins": None})], [True, False, True, False])
        self.assertTrue(self.f.due([done], {"days": {"l": self.SLOTS[:2]}}))

    def test_the_coach_can_set_it(self):
        w = actions.weekplan
        ok = lambda **o: w.problem({"op": "schedule", **o}, dt.date(2026, 12, 25))
        self.assertIsNone(ok(id="3f2a91bc", mins=45)); self.assertIsNone(ok(id="3f2a91bc", mins=0))
        self.assertTrue(ok(id="3f2a91bc", mins=5)); self.assertTrue(ok(id="3f2a91bc", mins="45")); self.assertTrue(ok(add="swim", mins=45))
        ops, _ = w.fill([{"op": "schedule", "id": "3f2a91bc", "mins": 45}, {"op": "schedule", "id": "77aa0011", "day": "2026-12-29", "part": "lunch", "mins": 30}], WeekPlan.ROWS, WeekPlan.PLAN, [])
        self.assertEqual([w.describe(o) for o in ops], ["Lower, Fri 25 Dec, morning: 45 min", "Football: Mon 28 Dec, evening → Tue 29 Dec, lunch, 30 min"])
        import sb
        sent, was, mine = [], sb.call, sb.mine
        sb.call, sb.mine = lambda m, p, b=None, **k: (200, WeekPlan.ROWS) if m == "GET" else sent.append(b) or (200, [1]), lambda t, q="", uid=None: t
        try:
            w.save(ops)
        finally:
            sb.call, sb.mine = was, mine
        self.assertEqual(sent[0], {"mins": 45, "fit": None})            # its notes and day stay
        self.assertEqual((sent[1]["mins"], sent[1]["day"]), (30, "2026-12-29"))


class WhatIsSent(unittest.TestCase):
    """bot/context.py: each call gets what it needs, and nothing that says who the user is."""
    def user(self, name, place):
        acts = [{"key": "run", "name": "Running", "status": "active", "often": "weekly", "level": "regular", "details": {"Notes": f"with {name} in the park"}}]
        return {"p": {"about": {"name": name, "sex": "female"}, "activities": acts, "goals": [{"priority": 1, "goal": f"{name}'s first 10k", "activity": "run"}]},
                "plan": {"split": {"name": "Two days", "days": ["a"]}, "days": {"a": [{"id": "a:squat", "stage": "main", "exercise": "squat", "tips": ["Heels down"]}], "home": []}},
                "ex": [{"id": "squat", "name": "Squat"}], "guides": {"run": f"guide text\n## Sources\n- study"}, "coming": f"- [1] Fri: Running, {name}@mail.com",
                "summary": f'TODAY Thu 10 Dec 2026\nACTIVITIES, last 4 weeks\n- Wed 09 Dec run 5km "{place} Running"\nLIFTS, last 2\n- Squat: 20kgx8\nRECOVERY, last 7 days\n- Wed 09: 80'}

    def build(self, kind, topic="other", name="Samira Okafor", place="Leeds"):
        import context, topics
        was = context.others, context.weekplan.in_calendar, topics.conversation
        context.others, context.weekplan.in_calendar = (lambda plan: "beside"), (lambda: "")
        topics.conversation = lambda *a: ("about", [{"role": "me", "text": f"it's {name}", "topic": "week", "created_at": "2026-12-10T09:00:00"}], [])
        try:
            return context.build(kind, "the question", topic, today=T, u=self.user(name, place), t=TEXTS)
        finally:
            context.others, context.weekplan.in_calendar, topics.conversation = was

    def test_no_call_says_who_the_user_is(self):
        import context, message
        for kind, topic in [*((k, "other") for k in context.JOBS), ("session review", "session:1"), *(("chat", t) for t in message.EXTRA)]:
            sent = json.dumps(self.build(kind, topic))
            for w in ("Samira", "Okafor", "Leeds", "@mail.com"):
                self.assertNotIn(w, sent, f"{kind} {topic}")

    def test_everyone_gets_the_same_instructions(self):
        one, two = (self.build("chat", "week", n, p)["system"][0].split("# The user")[0] for n, p in (("Samira Okafor", "Leeds"), ("Tom", "Bath")))
        self.assertEqual(one, two)
        self.assertIn("[coach]\n\n[chat]", one)

    def test_only_what_the_conversation_needs(self):
        week, lift = self.build("chat", "week"), self.build("chat", "exercise:squat")
        self.assertNotIn("20kgx8", week["message"]); self.assertIn("20kgx8", week["files"]["lifts.md"])
        self.assertIn("20kgx8", lift["message"]); self.assertIn("Heels down", lift["system"][1]); self.assertNotIn("Heels down", week["system"][1])
        self.assertIn("[apply]", self.build("chat", "act:1")["message"]); self.assertNotIn("[apply]", week["message"])
        self.assertIn("[form-goal]", self.build("chat", "goals")["message"])

    def test_jobs_that_fill_something_in_get_no_files_or_chat_rules(self):
        fit = self.build("fit to time")
        self.assertEqual(fit["files"], {}); self.assertNotIn("[chat]", fit["system"][0]); self.assertNotIn("guide-run.md", fit["system"][1])
        ideas = self.build("suggestions")["message"]
        self.assertIn("guide text", ideas); self.assertNotIn("study", ideas)

    def test_the_guides_reach_the_coach(self):
        import context, research, snapshot
        m, asked = unittest.mock, []
        me = {"activities": [{"key": "climb", "name": "Climbing", "status": "active", "level": None}], "goals": [], "injuries": []}
        row = {"id": "g1", "guide": {}, "sources": [], "activity": "climb", "level": "all", "version": 1, "user_id": None}
        with m.patch.object(context.plans, "live", lambda: {"days": {}}), m.patch.object(context.plans, "exercises", lambda: []), m.patch.object(context.user_profile, "load", lambda: me), m.patch.object(context, "gym_weeks", lambda t: ""), \
             m.patch.object(context.weekplan, "rows", lambda t: []), m.patch.object(snapshot, "bundle", lambda t: {}), m.patch.object(snapshot, "summary", lambda b: ""), \
             m.patch.object(research, "get", lambda p: asked.append(p) or [row]), m.patch.object(research, "as_text", lambda n, r, level: "the guide"), m.patch.object(research.sb, "user_id", lambda: "me"):
            self.assertEqual(context.load(T)["guides"], {"climb": "the guide"})
        self.assertIn("climb", asked[0]); self.assertIn("or=(user_id.is.null,user_id.eq.me)", asked[0])          # shared or their own, never someone else's

    def test_no_instructions_no_answer(self):
        with self.assertRaises(RuntimeError):
            texts.load(lambda *a: (200, []))
        with self.assertRaises(RuntimeError):
            texts.load(lambda *a: (401, None))

    def test_the_instructions_stay_out_of_this_public_repo(self):
        import ast
        for f in [p for d in ("bot", "db") for p in (pathlib.Path(__file__).parents[1] / d).glob("*.py") if not p.name.startswith("test_")]:
            tree = ast.parse(f.read_text())
            skip = {id(n.body[0].value) for n in ast.walk(tree) if isinstance(n, (ast.Module, ast.FunctionDef, ast.ClassDef)) and n.body and isinstance(n.body[0], ast.Expr)}
            for n in ast.walk(tree):
                text = n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else "".join(v.value for v in n.values if isinstance(v, ast.Constant)) if isinstance(n, ast.JoinedStr) else ""
                self.assertFalse(len(text) > 220 and id(n) not in skip, f"{f.name}:{getattr(n, 'lineno', 0)} looks like an instruction: put it in coach_texts (bot/texts.py)")


class Suggestions(unittest.TestCase):
    def setUp(self):
        import suggest
        self.s, self.now = suggest, dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc).timestamp()
        self.goals = [{"position": 1, "activity_id": "r", "goal": "5k", "due": None, "lifts": [], "updated_at": "2026-12-01T00:00:00+00:00"}]

    def act(self, age_days=None, **kw):
        a = {"id": "r", "key": "run", "status": "active", "often": "weekly", "days": [], "months": [], "level": "regular", "guide_id": "g", "coach": {}, "updated_at": "2026-12-01T00:00:00Z", **kw}
        if age_days is not None:
            at = dt.datetime.fromtimestamp(self.now - age_days * 86400, dt.timezone.utc).isoformat()
            a["coach"] = {"suggestions": {"items": [], "at": at, "basis": self.s.basis([a], self.goals)}}
        return a

    def test_when_they_are_written(self):
        due = lambda a, goals=None: bool(self.s.due([a], goals or self.goals, self.now))
        self.assertTrue(due(self.act()))                                               # never written
        self.assertFalse(due(self.act(guide_id=None)))                                 # no guide in use
        self.assertFalse(due(self.act(3)))
        self.assertTrue(due(self.act(8)))                                              # a week old
        new = [{**self.goals[0], "goal": "10k"}]
        self.assertTrue(due(self.act(3), new))                                         # my goal changed
        just = [{**new[0], "updated_at": "2026-12-25T11:58:00+00:00"}]
        self.assertFalse(due(self.act(3), just))                                       # still editing: wait

    def test_only_whole_suggestions_are_kept(self):
        x = {"title": "Sprint weekly", "text": "4 x 15 sec.", "why": "Keeps speed."}
        self.assertEqual(self.s.parse("ok " + json.dumps({"run": [x, {"title": "no"}, "x"], "nope": [x]}), {"run"}), {"run": [x]})


class WeekPlan(unittest.TestCase):
    ROWS = [{"id": "3f2a91bc-1", "day": "2026-12-25", "part": "morning", "type": "gym", "session_key": "lower", "title": "Lower", "slot": "2026-12-21|gym|lower", "source": "agent", "created_at": "2026-12-25T08:00:00+00:00"},
            {"id": "77aa0011-2", "day": "2026-12-28", "part": "evening", "type": "football", "session_key": None, "title": "Football", "slot": "2026-12-28|football|Mon", "source": "agent", "created_at": "2026-12-25T08:00:00+00:00"}]
    PLAN = {"days": {"lower": [], "full": []}, "split": {"days": ["lower"]}, "day_labels": {"lower": "Lower", "full": "Home"}}
    OPS = [{"op": "schedule", "id": "3f2a91bc", "day": "2026-12-30", "part": "morning", "why": "heavy legs"}, {"op": "schedule", "id": "77aa0011", "skip": True},
           {"op": "schedule", "add": "full", "day": "2026-12-31", "part": "lunch"}, {"op": "schedule", "add": "Swimming", "day": "2026-12-31", "part": "evening"}]

    def fill(self, ops):
        return actions.weekplan.fill(ops, self.ROWS, self.PLAN, [{"key": "swim", "name": "Swimming"}])

    def test_shape(self):
        ok = lambda **o: actions.weekplan.problem({"op": "schedule", **o}, dt.date(2026, 12, 25))
        self.assertIsNone(ok(id="3f2a91bc", day="2026-12-30", part="morning"))
        self.assertIsNone(ok(id="3f2a91bc", skip=True))
        for bad in ({"id": "3f2a91bc", "day": "2026-12-30", "part": "11:15"}, {"id": "3f2a91bc", "day": "2026-12-24", "part": "lunch"}, {"id": "3f2a91bc", "day": "soon", "part": "lunch"},
                    {"day": "2026-12-30", "part": "lunch"}, {"add": "swim", "skip": True}, {"id": "*", "day": "2026-12-30", "part": "lunch"}):
            self.assertTrue(ok(**bad), bad)

    def test_moves_wait_for_a_tap_and_say_what_changes(self):
        ops, notes = self.fill(self.OPS + [{"op": "schedule", "id": "deadbeef", "skip": True}, {"op": "schedule", "add": "golf", "day": "2026-12-31", "part": "lunch"}])
        self.assertEqual([actions.describe(o) for o in ops], ["Lower: Fri 25 Dec, morning → Wed 30 Dec, morning (heavy legs)", "Football: skip Mon 28 Dec, evening", "Home: Thu 31 Dec, lunch", "Swimming: Thu 31 Dec, evening"])
        self.assertEqual(len(notes), 2)
        self.assertFalse(actions.is_auto(ops[0]))

    def test_an_event_of_mine_goes_in_at_its_own_time(self):
        w = actions.weekplan
        k = w.ref("abc")
        events = {k: {"id": "abc", "name": "Jog\nwith Sam", "day": "2026-12-30", "at": "17:30", "mins": 40}}
        op = {"op": "schedule", "add": "swim", "event": k, "day": "2026-12-26", "part": "lunch"}
        self.assertIsNone(w.problem(op))
        self.assertTrue(w.problem({"op": "schedule", "id": "3f2a91bc", "event": k}))
        self.assertTrue(w.problem({"op": "schedule", "add": "swim", "event": "all of them"}))
        ops, notes = w.fill([op, {**op, "event": "00000000"}], self.ROWS, self.PLAN, [{"key": "swim", "name": "Swimming"}], events)
        self.assertEqual((len(ops), len(notes)), (1, 1))
        self.assertEqual((ops[0]["day"], ops[0]["part"], ops[0]["start"], ops[0]["mins"], ops[0]["google_id"]), ("2026-12-30", "evening", "17:30", 40, "abc"))
        self.assertEqual(actions.describe(ops[0]), "Swimming: Wed 30 Dec, 17:30, 40 min")
        self.assertEqual(w.with_parts(ops, {"0": "morning"}), ops)
        self.assertEqual(w.calendar_lines(events), f'- [{k}] Wed 30 Dec (2026-12-30) at 17:30, 40 min: "Jog\\nwith Sam"')

    def test_only_the_part_of_the_day_comes_from_the_app(self):
        ops, _ = self.fill(self.OPS)
        got = actions.weekplan.with_parts(ops, {"0": "evening", "1": "lunch", "2": "midnight", "9": "lunch"})
        self.assertEqual([o.get("part") for o in got], ["evening", None, "lunch", "evening"])
        self.assertEqual(got[0]["day"], "2026-12-30")
        self.assertEqual(actions.weekplan.with_parts(ops, "x"), ops)

    def test_a_move_leaves_the_plan_alone(self):
        ops, _ = self.fill(self.OPS)
        real, saved = (actions.weekplan.save, actions.commit_plan, actions.weekplan.planned_now), []
        actions.weekplan.save, actions.commit_plan, actions.weekplan.planned_now = saved.append, lambda *a, **k: self.fail("published"), lambda ops: {}
        try:
            v = actions.commit(ops, "x")
        finally:
            actions.weekplan.save, actions.commit_plan, actions.weekplan.planned_now = real
        self.assertEqual((v, saved), (None, [ops]))
        self.assertIn("week", actions.saved(v, ops))
        self.assertIn("profile", actions.saved(None, [{"op": "profile"}]))

    def test_done_and_old_split_rows_are_left_out(self):
        did = [{"day": "2026-12-26", "type": "gym", "session_key": "lower", "created_at": "2026-12-26T10:00:00+00:00"}]
        ids = lambda acts, plan=self.PLAN: [r["id"][:8] for r in actions.weekplan.still_open(self.ROWS, acts, plan)]
        self.assertEqual(ids([]), ["3f2a91bc", "77aa0011"])
        self.assertEqual(ids(did), ["77aa0011"])
        self.assertEqual(ids([], {**self.PLAN, "split": {"days": ["full"]}}), ["77aa0011"])
        self.assertIn("[3f2a91bc] Fri 25 Dec (2026-12-25), morning: Lower (gym lower)", actions.weekplan.lines(self.ROWS))

    def test_unticked_days_are_left_out(self):
        ball = lambda **k: {"activities": [{"key": "football", "status": "active", "often": "weekly", "days": ["Mon"], **k}], "goals": [{"activity": "football"}]}
        ids = lambda profile, rows=self.ROWS: [r["id"][:8] for r in actions.weekplan.still_open(rows, [], self.PLAN, profile)]
        self.assertEqual(ids(ball()), ["3f2a91bc", "77aa0011"])
        self.assertEqual(ids(ball(days=[])), ["3f2a91bc"])
        self.assertEqual(ids(ball(status="inactive")), ["3f2a91bc"])
        flexible = [{**self.ROWS[1], "slot": "2026-12-28|football|1"}]
        self.assertEqual(ids(ball(days=[]), flexible), ["77aa0011"])
        self.assertEqual(ids({**ball(days=[]), "goals": []}, flexible), [])

    def test_what_vis_added_reaches_the_coach(self):
        mine = [{**self.ROWS[0], "id": f"aaaa000{i}-1", "slot": None, "source": "me", "type": t, "session_key": k, "title": n} for i, (t, k, n) in enumerate([("gym", "full", "Home"), ("gym", "custom", "Gym"), ("kayaking", None, "Kayaking")])]
        got = actions.weekplan.still_open(mine, [], self.PLAN)
        self.assertEqual([r["title"] for r in got], ["Home", "Gym", "Kayaking"])
        self.assertIn("Kayaking (kayaking), their choice", actions.weekplan.lines(got))


class OneSet(unittest.TestCase):
    """One set of suggested changes per conversation: it's built up, and accepted or discarded as a whole."""
    DAY, NEXT = str(dt.date.today()), str(dt.date.today() + dt.timedelta(days=1))
    RUN, UPPER = "3d67b854-0a70-43fe-8871-1466ac1906aa", "b7403fa8-ee06-457e-b5a6-53829b6c573d"

    def setUp(self):
        AppChat.setUp(self)
        import waiting
        self.w, m, me = waiting, unittest.mock, self
        row = lambda i, day, t, key, title: {"id": i, "day": day, "part": "morning", "type": t, "session_key": key, "title": title, "status": "planned", "source": "agent", "start": None, "details": None, "mins": None, "fit": None}
        self.sched = [row(self.RUN, self.DAY, "run", None, "Running"), row(self.UPPER, self.NEXT, "gym", "upperV", "Upper V")]
        self.chats, self.fail_insert, self.said_to_coach = [], False, []

        def call(method, path, body=None, prefer=None):
            table = path.split("/rest/v1/")[1].split("?")[0]
            if table == "coach_jobs":
                if "id=eq." in path:
                    return 200, [j for j in self.chats if f"id=eq.{j['id']}&" in path + "&"]
                return 200, [j for j in self.chats if j["output"].get("ops") and not j["output"].get("decided")]
            if table != "schedule":
                return 200, []
            if method == "POST":
                if self.fail_insert:
                    return 400, "no"
                self.sched += [{"id": f"new{len(self.sched)}", "status": "planned", **b} for b in body]
                return 201, None
            hit = [r for r in self.sched if r["id"] in path and (r["status"] == "planned" or "status=eq.planned" not in path)]
            if method == "PATCH":
                for r in hit:
                    r.update(body)
            return 200, [dict(r) for r in hit]
        b = self.bot
        b.sb.call = call
        b.jobs.patch = lambda job, body, only=None: next(j for j in self.chats if j["id"] == job["id"]).update(body) or (200, [job])
        b.actions.commit = self.real[4]
        plan = {"days": {"upperV": []}, "split": {"days": ["upperV"]}, "day_labels": {"upperV": "Upper V"}}
        for p in (m.patch.object(b.sb, "user_id", lambda: "u"), m.patch.object(b.plans, "live", lambda: plan), m.patch.object(b.user_profile, "load", lambda: {"activities": [{"key": "climb", "name": "Climbing"}]}),
                  m.patch.object(b.weekplan, "rows", lambda today=None: [dict(r) for r in me.sched if r["status"] == "planned"])):
            p.start()
            self.addCleanup(p.stop)

    tearDown = AppChat.tearDown

    def say(self, ops, topic="week", **q):
        """A message, and the changes the coach answers it with."""
        self.bot.coach = lambda text, **k: self.said_to_coach.append(k["waiting"]) or "ok" + (f"<actions>{json.dumps(ops)}</actions>" if ops else "")
        job = {"id": f"c{len(self.chats)}", "kind": "chat", "input": {"text": "x", "topic": topic, **q}, "output": {}}
        self.chats.append(job)
        out = self.bot.chat_reply(job)
        kept = out.pop("replaces", [])
        job["output"] = out
        self.bot.replaced(kept)
        return job["id"]

    def run(self, result=None):
        real = getattr(sys.modules.get("coach_bot"), "coach", None)
        try:
            return super().run(result)
        finally:
            if real:
                sys.modules["coach_bot"].coach = real

    tap = lambda self, chat, ok=True, **q: self.bot.chat_approve({"id": "a", "input": {"chat": chat, "ok": ok, **q}})["reply"]
    open = lambda self, topic="week": self.w.find(topic)
    climbs = lambda self: [r for r in self.sched if r["type"] == "climb" and r["status"] == "planned"]
    CLIMB = {"op": "schedule", "add": "climb", "day": DAY, "part": "morning", "why": "Climb instead of the run"}
    MOVE = {"op": "schedule", "id": RUN[:8], "day": NEXT, "part": "morning"}
    SKIP = {"op": "schedule", "id": UPPER[:8], "skip": True}

    def test_two_messages_before_a_tap_make_one_climb(self):
        """26 Dec 2026: both answers held the same three changes, and accepting both planned the climb twice."""
        first, second = self.say([self.MOVE, self.CLIMB, self.SKIP]), self.say([self.CLIMB, self.MOVE, self.SKIP])
        ops, kept = self.open()
        self.assertEqual((len(ops), [j["id"] for j in kept]), (3, [second]))
        self.assertIn("Done", self.tap(second))
        self.assertIn("changed since", self.tap(first))
        self.assertEqual(len(self.climbs()), 1)
        self.assertEqual([(r["day"], r["status"]) for r in self.sched[:2]], [(self.NEXT, "planned"), (self.NEXT, "skipped")])

    def test_a_message_adds_to_the_set(self):
        self.say([self.MOVE, self.CLIMB])
        last = self.say([self.SKIP])
        self.assertIn("1. Running", self.said_to_coach[1])
        self.assertEqual([o["title"] for o in self.open()[0]], ["Running", "Climbing", "Upper V"])
        self.assertEqual(len(self.chats[1]["output"]["suggest"]), 3)
        self.tap(last)
        self.assertEqual((len(self.climbs()), self.sched[1]["status"]), (1, "skipped"))

    def test_a_question_leaves_the_set_alone(self):
        first = self.say([self.MOVE])
        self.say([])
        self.assertEqual([j["id"] for j in self.open()[1]], [first])

    def test_changing_and_dropping(self):
        self.say([self.MOVE, self.CLIMB])
        self.say([{"op": "schedule", "id": self.RUN[:8], "mins": 45}])
        self.assertEqual([(o["day"], o.get("mins")) for o in self.open()[0]], [(self.NEXT, 45), (self.DAY, None)])
        self.say([{**self.CLIMB, "day": self.NEXT, "change": 2}])
        self.assertEqual([o["day"] for o in self.open()[0]], [self.NEXT, self.NEXT])
        self.say([{"op": "drop", "change": 1}])
        self.assertEqual([o["title"] for o in self.open()[0]], ["Climbing"])
        self.say([{"op": "drop", "change": "all"}])
        self.assertEqual(self.open(), ([], []))

    def test_discard(self):
        self.say([self.CLIMB]); last = self.say([self.SKIP])
        self.assertEqual(self.tap(last, ok=False), "Left as it is.")
        self.assertEqual((self.open(), self.climbs(), self.sched[1]["status"]), (([], []), [], "planned"))

    def test_each_conversation_has_its_own(self):
        self.say([self.CLIMB]); self.say([self.SKIP], topic="splits")
        self.assertEqual([len(self.open(t)[0]) for t in ("week", "splits")], [1, 1])

    def test_nothing_happens_when_part_of_it_no_longer_fits(self):
        last = self.say([self.CLIMB, self.SKIP])
        self.sched[1]["status"] = "skipped"
        self.assertIn("Nothing has changed yet", self.tap(last))
        self.assertEqual(self.climbs(), [])
        self.assertIn("Done", self.tap(last))
        self.assertEqual(len(self.climbs()), 1)

    def test_all_or_nothing_when_saving_fails(self):
        last, before = self.say([self.MOVE, self.SKIP, self.CLIMB]), [dict(r) for r in self.sched]
        self.fail_insert = True
        self.assertIn("Couldn't apply", self.tap(last))
        self.assertEqual(self.sched, before)

    def test_whats_already_planned_isnt_added_again(self):
        self.tap(self.say([self.CLIMB]))
        self.say([self.CLIMB])
        self.assertEqual(self.open()[0], [])

    def test_the_part_i_picked_is_kept(self):
        first = self.say([self.CLIMB])
        self.say([self.SKIP], open={"chat": first, "parts": {"0": "evening"}})
        self.assertEqual(self.open()[0][0]["part"], "evening")

    def test_shapes(self):
        for bad in ({"op": "drop"}, {"op": "drop", "change": "2"}, {**self.CLIMB, "change": "all"}):
            with self.assertRaises(actions.Bad):
                actions.check_shape(bad)


class Summary(unittest.TestCase):
    """The short line a done session shows on the Train page."""
    def setUp(self):
        import importlib.util
        bot = sys.modules.get("coach_bot")
        if not bot:
            sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "db"))
            spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
            bot = sys.modules["coach_bot"] = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(bot)
        self.split = bot.split_summary

    def test_the_coachs_summary_comes_out_of_the_review(self):
        self.assertEqual(self.split("<summary>Strong session.</summary>\nChest press: repeat 16kg."), ("Strong session.", "Chest press: repeat 16kg."))

    def test_without_one_the_opening_sentences(self):
        s, rest = self.split("Solid effort on little sleep. Three lifts went to failure. Next time stop short.\n\nRow: repeat.")
        self.assertEqual(s, "Solid effort on little sleep. Three lifts went to failure. Next time stop short.")
        self.assertTrue(rest.endswith("Row: repeat."))


class AroundAnActivity(unittest.TestCase):
    ACT = {"id": "a1", "key": "climb", "routine": {"warmup": [{"exercise": "cat-cow", "detail": "x 10", "why": "w", "tips": ["slowly"]}], "cooldown": [{"exercise": "hip-circles", "detail": "x 5"}]}}
    OP = {"op": "routine", "activity": "climb", "warmup": [{"exercise": "cat-cow", "detail": "x 6"}, {"exercise": "hip-circles", "detail": "x 8"}], "why": "shorter"}

    def rows(self, *ops):
        import sb
        with unittest.mock.patch.object(sb, "call", lambda *a, **k: (200, [self.ACT])), unittest.mock.patch.object(sb, "mine", lambda t, q="": t), \
                unittest.mock.patch.object(actions.plans, "exercises", lambda: [{"id": "cat-cow"}, {"id": "hip-circles"}, {"id": "press", "load": "hands"}]):
            return actions.new_routines(ops)

    def test_it_waits_for_a_tap_and_reads_plainly(self):
        auto, gated, err = actions.split([self.OP, {"op": "routine", "activity": "climb"}, {"op": "routine", "activity": "climb", "warmup": ["cat-cow"]}])
        self.assertEqual((auto, gated, len(err)), ([], [self.OP], 2))
        self.assertEqual(actions.describe(self.OP), "Climb warm-up: cat cow x 6, hip circles x 8 (shorter)")

    def test_only_the_part_sent_changes(self):
        [(rid, r)] = self.rows(self.OP)
        self.assertEqual((rid, [x["exercise"] for x in r["warmup"]], r["cooldown"]), ("a1", ["cat-cow", "hip-circles"], self.ACT["routine"]["cooldown"]))
        self.assertEqual(r["warmup"][0], {"exercise": "cat-cow", "detail": "x 6", "why": "w", "tips": ["slowly"]})

    def test_extras_can_be_added_with_a_progression(self):
        op = {"op": "routine", "activity": "climb", "main": [{"exercise": "press", "detail": "3 x 8-10", "weight": {"now": {"one_dumbbell_kg": 12}, "aim": {"one_dumbbell_kg": 14}}}]}
        [(_, r)] = self.rows(op)
        self.assertEqual((r["main"][0]["detail"], r["main"][0]["startW"]), ("3 x 8-10", "12kg → aim 14kg each hand"))
        self.assertEqual(r["warmup"], self.ACT["routine"]["warmup"])
        import jobs
        ask = jobs.ask_routine({"around": "a1", "section": "main", "name": "Climbing", "have": ["cat-cow"], "main": [], "routine": r}, {"days": {"u": [{"stage": "main", "exercise": "press", "detail": "4 x 8"}]}})
        self.assertIn("[routine-extras]", ask); self.assertIn("- press 4 x 8", ask)

    def test_made_up_exercises_and_activities_are_refused(self):
        for bad in ({**self.OP, "warmup": [{"exercise": "made-up"}]}, {**self.OP, "activity": "chess"}):
            with self.assertRaises(actions.Bad):
                self.rows(bad)

    def test_a_later_cooldown_keeps_the_warmup_on_the_list(self):
        import waiting
        [op] = waiting.merge([self.OP], [{"op": "routine", "activity": "climb", "cooldown": []}])
        self.assertEqual((op["warmup"], op["cooldown"]), (self.OP["warmup"], []))

    def test_saving_it_does_not_publish_a_plan(self):
        with unittest.mock.patch.object(actions, "new_routines", return_value=[("a1", {})]), unittest.mock.patch.object(actions, "save_routines") as save, \
                unittest.mock.patch.object(actions, "commit_plan") as plan:
            self.assertIsNone(actions.commit([self.OP], "x"))
        save.assert_called_once(); plan.assert_not_called()

    def test_the_coach_sees_it_and_suggests_one_part(self):
        import jobs, topics
        text = topics.subject("act:a1", None, lambda *a: (200, [{**self.ACT, "name": "Climbing"}]), lambda t, q="": t)
        self.assertIn("Warm-up: cat-cow x 10", text); self.assertIn("[routine-change] climb", text)
        ask = jobs.ask_routine({"around": "a1", "section": "warmup", "name": "Climbing", "have": ["cat-cow"], "main": [{"name": "Climbing", "exercise": "climb"}], "routine": self.ACT["routine"]}, {"days": {}})
        self.assertIn("[routine-around]", ask); self.assertIn("SESSION: Climbing", ask)

    def test_the_coach_reads_what_they_wrote(self):
        import importlib.util                          # bot/bot.py, not the bot/ folder
        spec = importlib.util.spec_from_file_location("coach_bot", pathlib.Path(__file__).parent / "bot.py")
        bot = importlib.util.module_from_spec(spec); spec.loader.exec_module(bot)
        self.assertIn("what they wrote about it: 8 routes, two hard", bot.session_detail({"day": "2026-12-10", "type": "climb", "notes": "8 routes,\ntwo hard", "data": {}}))
