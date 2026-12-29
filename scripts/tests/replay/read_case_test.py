import json
from pathlib import Path

def read(name):
    return json.loads(Path(name).read_text())

selected = read("selected_test.json")
case = read("case_test.json")
report = read("report_test.json")
assert case["instance"] == selected
assert case["stimulus"] == read("steps_test.json")
assert case["seed"] == 7
assert case["expected"]["cycle"] == report["failure"]["cycle"] == 19
assert case["replay_cycle"] == report["replay"]["cycle"] == 4
print(case["kind"], case["expected"]["path"], case["expected"]["phase"])
