"""Exercise timing and load aggregation across a Stage 40 round boundary."""
import copy
import json
import runpy
from pathlib import Path
from types import SimpleNamespace


summarize = runpy.run_path(str(Path(__file__).with_name("b192-summarize.py")))["summarize"]


def report(data):
    artifact = SimpleNamespace(name="stage40-fixture.json", read_text=lambda **_: json.dumps(data))
    return summarize(artifact)


frames = 4800
ticks = list(range(frames))
durations = [1000 / 60] * (2 * frames)
durations[frames:frames + 301] = [21] * 301
durations[frames - 1:frames + 1] = [55, 65]
full_run = {
    "completion": {
        "valid": True, "timeout": False, "requested_s": 150, "combat_s": 160,
        "physics_hz": 60, "observation_frames": frames * 2, "boss_cycles_required": True,
        "rounds": [
            {"round": number, "epoch": number * 2 - 1, "effective_ticks": frames, "combat_s": 80,
             "boss_cycle_complete": True}
            for number in (1, 2)
        ],
    },
    "raw_frames": {
        "mode": "formal", "workload_scenario": "B", "requested_seconds": 150,
        "boss_complete": True, "controlled_boss": False, "measurement_timeout": False,
        "physics_hz": 60, "effective_sim_seconds": 80, "measured_wall_s": 160,
        "round_contexts": [{"stage": 40, "round": number, "epoch": number * 2 - 1} for number in (1, 2)],
        "round": [1] * frames + [2] * frames, "ms": durations,
        "combat_wall_seconds": [tick / 60 for tick in ticks] * 2,
        "load_samples": [
            {"round": 1, "tick": 0, "ordinary": 10},
            {"round": 1, "tick": 2400, "ordinary": 20},
            {"round": 2, "tick": 0, "ordinary": 26},
        ],
    },
}

observed = report(full_run)
assert observed["formal_duration_met"] and observed["timing_pass"], observed
assert observed["sim_s"] == 160 and observed["sim_wall"] == 1, observed
assert observed["load"]["weighted_ordinary"] == 20.5, observed["load"]
assert observed["longest_over33_ms"] == 65, observed["longest_over33_ms"]
assert observed["worst5"]["round"] == 2 and observed["worst5"]["frames"] == 301, observed["worst5"]
assert [(spike["round"], spike["ms"]) for spike in observed["unclassified_over50"]] == [(1, 55), (2, 65)]
assert observed["timestamp_basis"] == "round_start"

legacy = report({"raw_frames": full_run["raw_frames"]})
assert not legacy["formal_duration_met"] and not legacy["timing_pass"]
assert legacy["sim_wall"] is None and legacy["load"]["weighted_ordinary"] is None

incomplete = copy.deepcopy(full_run)
incomplete["completion"]["rounds"][0]["boss_cycle_complete"] = False
assert not report(incomplete)["formal_duration_met"]
incomplete = copy.deepcopy(full_run)
incomplete["completion"]["rounds"][1]["effective_ticks"] -= 1
assert not report(incomplete)["formal_duration_met"]
incomplete = copy.deepcopy(full_run)
incomplete["raw_frames"]["round"][frames] = 1
incomplete["raw_frames"]["round"][-1] = 1
assert not report(incomplete)["formal_duration_met"]
incomplete = copy.deepcopy(full_run)
incomplete["raw_frames"]["round_contexts"][1]["epoch"] = 4
assert not report(incomplete)["formal_duration_met"]

missing_gauge = copy.deepcopy(full_run)
missing_gauge["raw_frames"]["load_samples"].pop()
assert report(missing_gauge)["load"]["weighted_ordinary"] is None

print("PASS B192 Stage 40 timing, round-local windows, and fail-closed completion and load evidence")
