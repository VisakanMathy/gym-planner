"""Offline tests for the coach bot's rules. No network, no Telegram, no Claude.

    .venv/bin/python -m unittest bot/test_bot.py -v
"""
import datetime as dt, json, pathlib, sys, tempfile, unittest
sys.path[:0] = [str(pathlib.Path(__file__).parent)]
import actions, loads, nudge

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
        self.assertEqual(set(loads.LOADS), {e["load"] for e in json.loads((actions.REPO / "drafts/exercise-types.json").read_text()).values() if e["load"]}
                         if (actions.REPO / "drafts/exercise-types.json").exists() else set(loads.LOADS))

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
        self.assertIn("replaces any other", got["how_to_use_this_profile"][0])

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
                    self.fail(f"{f.name}: {call}")

    def test_garmin_uses_the_users_own_list(self):
        import garmin_sync
        own = {"padel": "padel", "hiking": "hill-walks"}
        self.assertEqual([garmin_sync.type_of(k, own) for k in ("padel", "hiking", "running", "kayaking", "disc_golf", "")],
                         ["padel", "hill-walks", "run", "kayaking", "disc-golf", "other"])
        self.assertEqual(garmin_sync.type_of("padel", {}), "tennis")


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


class Usage(unittest.TestCase):
    def test_entry_adds_up_every_model(self):
        import usage
        m = {"inputTokens": 1, "cacheCreationInputTokens": 10, "cacheReadInputTokens": 100, "outputTokens": 5}
        e = usage.entry("chat", {"modelUsage": {"a": m, "b": m}, "usage": {"input_tokens": 1}, "total_cost_usd": 0.2})
        self.assertEqual((e["in"], e["stored"], e["reread"], e["out"], e["usd"], e["ok"]), (2, 20, 200, 10, 0.2, True))
        e = usage.entry("chat", {"usage": {"input_tokens": 3, "output_tokens": 4}, "is_error": True})
        self.assertEqual((e["in"], e["out"], e["ok"]), (3, 4, False))

    def test_recording_never_raises(self):
        import usage
        usage.record("chat", None)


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
        bot.remember = lambda role, text, channel="telegram", topic="week": self.saved.append((role, text, channel, topic))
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

    def _review(self, pending):
        act = {"id": "a9", "data": {"review": {"status": "done", "text": "t", "pid": "p1", "suggest": ["x"],
                                                "ops": [{"op": "set", "slot": "s", "field": "detail", "value": "5 x 5"}]}}}
        self.bot.sb.call = lambda method, path, *a, **k: (200, [act])
        reviews, files = [], {"pending.json": pending}
        real = (self.bot.set_review, self.bot.read, self.bot.write, self.bot.tg)
        self.bot.set_review = lambda aid, **f: reviews.append(f)
        self.bot.read = lambda name, default: files.get(name, default)
        self.bot.write = lambda name, data: files.__setitem__(name, data)
        self.bot.tg = lambda *a, **k: None
        self.addCleanup(lambda: setattr(self.bot, "set_review", real[0]) or setattr(self.bot, "read", real[1])
                        or setattr(self.bot, "write", real[2]) or setattr(self.bot, "tg", real[3]))
        return act, reviews, files

    def test_review_yes_in_the_app_closes_the_telegram_offer(self):
        act, reviews, files = self._review({"p1": {"ops": [], "message_id": 5, "activity": "a9"}, "_last": "p1"})
        out = self.bot.chat_approve({"id": "j", "input": {"activity": "a9", "ok": True}})
        self.assertEqual(self.committed, [act["data"]["review"]["ops"]])
        self.assertEqual(reviews, [{"decided": "yes"}])
        self.assertEqual(files["pending.json"], {})
        self.assertIn("v9.9", out["reply"])

    def test_review_answered_on_telegram_first(self):
        _, reviews, _ = self._review({})
        self.assertIn("already", self.bot.chat_approve({"id": "j", "input": {"activity": "a9", "ok": True}})["reply"])
        self.assertEqual((self.committed, reviews), ([], []))


class Topics(unittest.TestCase):
    def test_only_vis_orders_the_goals(self):
        auto, gated, errors = actions.split([{"op": "profile", "path": "goals.run.position", "value": 1},
                                             {"op": "profile", "path": "goals", "value": {"goal": "10 pull-ups", "position": 1}}])
        self.assertEqual([o["value"] for o in gated], [{"goal": "10 pull-ups"}])
        self.assertIn("only Vis", errors[0])
        with self.assertRaises(actions.Bad):
            actions.apply_ops([{"op": "profile", "path": "goals.run.position", "value": 1}], {"days": {}}, [], {"goals": []})

    def test_a_conversation_is_whole_and_the_rest_is_a_glimpse(self):
        import topics
        rows = {"eq": [{"role": "me", "text": "x" * 900, "topic": "goal:g1", "created_at": "2026-12-25T10:00:00"}],
                "neq": [{"role": "me", "text": "knee sore " + "y" * 900, "topic": "week", "created_at": "2026-12-25T09:00:00"}]}
        call = lambda method, path, *a, **k: (200, rows["neq" if "topic=neq." in path else "eq"] if "/messages" in path else [{"id": "g1", "goal": "Sub-20 5k", "position": 1}])
        text = topics.conversation("goal:g1", None, None, call=call, mine=lambda t, q="": f"/rest/v1/{t}?{q}")
        self.assertIn("Sub-20 5k", text)
        self.assertIn("x" * 900, text)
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
        c = {"title": "Leave 48 hours before heavy pulling", "text": "Or do fewer sets.", "basis": "studies", "strength": "weak", "evidence": "one study, 16 players", "sources": [1],
             "links": [["exercise", "lat-pulldown"], ["type", "Rows"], ["muscle", "back"]], **change}
        return {"summary": "Keep it simple.", "changes": [c], "points": [], "injuries": [],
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

    def test_own_words(self):
        import guides
        own = guides.own_words([{"name": "Push / Pull", "day_labels": {"a": "Upper H"}, "split": {"name": "Upper/Lower"}}], [{"goal": "12 dips"}],
                               [{"key": "climb", "name": "Climbing"}, {"key": "run", "name": "Running"}], "climb")
        self.assertEqual(own, {"Push / Pull", "Upper H", "Upper/Lower", "12 dips", "Running"})


class Research(unittest.TestCase):
    def setUp(self):
        import research
        self.r, self.g = research, Guides().guide()
        self.was, research.RULES = research.RULES, pathlib.Path(tempfile.mkstemp()[1])
        research.RULES.write_text("RULES")

    def tearDown(self):
        self.r.RULES.unlink(); self.r.RULES = self.was

    def go(self, replies, **kw):
        asked, steps = [], []
        def run(prompt, on_step):
            if prompt.startswith("Check this activity guide"):
                return json.dumps(kw.get("second", []) if not len(asked) > 1 else [])
            asked.append(prompt); return replies[min(len(asked), len(replies)) - 1]
        real, self.r.time.sleep = self.r.time.sleep, lambda s: None
        try:
            return self.r.write_guide("climbing", "casual", [{"name": e["id"], **e} for e in Guides.EX], Guides.OWN,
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

    def test_a_job_becomes_a_shared_guide(self):
        import jobs, sb
        calls, me = [], {"id": "a", "key": "climb", "name": "Climbing", "level": "casual"}
        def call(method, path, body=None, **kw):
            calls.append((method, path, body))
            if method != "GET": return 200, [{"id": "new", **(body or {})}]
            return 200, ([{"id": "j", "kind": "research", "input": {"activity": "11111111-1111-1111-1111-111111111111"}}] if "coach_jobs" in path
                         else [me] if "select=id,key" in path else [{"version": 2}] if "guides" in path else [])
        was, sb.call, mine, sb.mine = sb.call, call, sb.mine, lambda t, q="", uid=None: f"/rest/v1/{t}?{q}"
        try:
            self.assertTrue(self.r.work(lambda *a: None, lambda *a: self.g))
        finally:
            sb.call, sb.mine = was, mine
        row = next(b for m, p, b in calls if m == "POST")
        self.assertEqual((row["activity"], row["level"], row["version"], "user_id" in row), ("climb", "casual", 3, False))
        self.assertEqual(calls[-1][2], {"status": "done", "output": {"guide": "new"}})

    def test_the_guide_reads_well_and_its_sources_are_cut_for_the_coach(self):
        import context
        g = {**self.g, "sources": [{**self.g["sources"][0], "authors": "A", "year": 2020, "who": "W", "found": "F"}]}
        t = self.r.as_text("Climbing", {"guide": g, "sources": g["sources"], "level": "casual", "checked_on": "2026-12-25"})
        self.assertIn("weak evidence: one study, 16 players", t); self.assertIn("pubmed", t); self.assertNotIn("pubmed", context.trim(t))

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
        got = self.f.fit(self.ROW, self.SLOTS, None, lambda p, kind: asked.append(p) or answers.pop(0), "ctx")
        self.assertEqual((got["keep"], len(asked)), ({"l:cardio": None, "l:squat": 3}, 2))
        self.assertIn("over the 20", asked[1])
        with self.assertRaises(ValueError):
            self.f.fit(self.ROW, self.SLOTS, None, lambda p, kind: whole, "ctx")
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
        sb.call, sb.mine = lambda m, p, b=None, **k: sent.append(b) or (200, [1]), lambda t, q="", uid=None: t
        try:
            w.save(ops)
        finally:
            sb.call, sb.mine = was, mine
        self.assertEqual(sent[0], {"mins": 45, "fit": None})            # its notes and day stay
        self.assertEqual((sent[1]["mins"], sent[1]["day"]), (30, "2026-12-29"))


class ApplySuggestions(unittest.TestCase):
    def test_only_an_activitys_conversation_says_how(self):
        import topics
        call, mine = lambda *a: (200, []), lambda t, q="": t
        said = lambda t: topics.conversation(t, None, None, call, mine)
        self.assertIn("apply the suggestions to their ongoing split", said("act:a1"))
        self.assertNotIn("apply the suggestions", said("week"))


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
        real, saved = (actions.weekplan.save, actions.commit_plan), []
        actions.weekplan.save, actions.commit_plan = saved.append, lambda *a, **k: self.fail("published")
        try:
            v = actions.commit(ops, "x")
        finally:
            actions.weekplan.save, actions.commit_plan = real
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
        self.assertIn("Kayaking (kayaking), Vis chose this", actions.weekplan.lines(got))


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
