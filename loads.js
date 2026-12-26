// How each kind of exercise is loaded and what its weight number MEANS. The one definition, used by the app (as a script)
// and by the coach (bot/loads.py reads the same JSON). An exercise's `load` in the catalogue is one of these keys.
// fields: the names the coach must answer with -> what to multiply by to get the stored number.
const LOADS = {
  "hands":  {"unit": "kg each hand", "info": "", "means": "two dumbbells; the number is ONE of them, never the pair added up", "fields": {"one_dumbbell_kg": 1, "both_dumbbells_kg": 0.5}, "step": 2},
  "one":    {"unit": "kg", "info": "one dumbbell", "means": "a single dumbbell; the number is that dumbbell", "fields": {"dumbbell_kg": 1}, "step": 2},
  "stack":  {"unit": "kg", "info": "on the machine or cable", "means": "a machine or cable; the number is what is set on the stack", "fields": {"stack_kg": 1}, "step": null},
  "plates": {"unit": "kg", "info": "plates added", "means": "a plate-loaded machine; the number is all the plates added, without the machine", "fields": {"plates_kg": 1}, "step": 5},
  "bar":    {"unit": "kg", "info": "including the bar", "means": "a barbell; the number is the plates plus the 20kg bar", "fields": {"bar_and_plates_kg": 1}, "step": 5},
  "body":   {"unit": "kg added", "info": "", "means": "bodyweight; the number is only extra weight added, 0 for none", "fields": {"added_kg": 1}, "step": null},
  "bag":    {"unit": "kg in bag", "info": "in the bag", "means": "a backpack with things in; the number is what was put in it, 0 for an empty one", "fields": {"in_bag_kg": 1}, "step": 1},
  "band":   {"unit": "band", "info": "", "means": "a resistance band, named by colour", "fields": {"band": null}, "step": null}
};
