const assert = require('node:assert/strict');
const { validateCompletion } = require('./stress-completion');
const proof = { valid: true, timeout: false, requested_s: 90, combat_s: 90, physics_hz: 60, observation_frames: 5400,
 rounds: [{ round: 1, effective_ticks: 2700, combat_s: 45 }, { round: 2, effective_ticks: 2700, combat_s: 45 }] };
assert(validateCompletion(proof, 90));
for (const broken of [null, { ...proof, valid: false }, { ...proof, timeout: true },
 { ...proof, combat_s: 89.99 }, { ...proof, rounds: proof.rounds.slice(0, 1) },
 { ...proof, requested_s: 45 }, { ...proof, observation_frames: 0 },
 { ...proof, rounds: [{ round: 1, effective_ticks: 0, combat_s: 90 }] },
 { ...proof, rounds: [{ round: 1, effective_ticks: 1, combat_s: 90 }] }]) {
 assert(!validateCompletion(broken, 90));
}
const split = { ...proof, requested_s: 45, combat_s: 45,
 rounds: [{ round: 1, effective_ticks: 2699, combat_s: 44.9833333333333 },
 { round: 2, effective_ticks: 1, combat_s: 0.0166666666666667 }] };
assert(validateCompletion(split, 45));
assert(!validateCompletion({ ...split, rounds: split.rounds.slice(0, 1) }, 45));
const boss = { ...proof, boss_cycles_required: true,
 rounds: proof.rounds.map(round => ({ ...round, boss_cycle_complete: true })) };
assert(validateCompletion(boss, 90));
assert(!validateCompletion({ ...boss, rounds: [boss.rounds[0], proof.rounds[1]] }, 90));
assert(!validateCompletion({ ...boss, rounds: [{ ...boss.rounds[0], boss_cycle_complete: false }, boss.rounds[1]] }, 90));
console.log('PASS stress completion rejects missing, short, interrupted and inconsistent evidence; every required boss round has proof (15 checks)');
