import { test } from "node:test";
import assert from "node:assert/strict";
import { currentExercise, elapsedMin, fmtElapsed, setsLogged } from "../../app/static/features/workout/session/logic.js";
import { beatsLastBest } from "../../app/static/features/workout/records/logic.js";

const set = (reps, weight_kg, seconds = null) => ({ reps, weight_kg, seconds });
const ex = (id, sets, target_sets = 3, last = null) => ({ id, name: `E${id}`, kind: "reps", target_sets, sets, last });

test("elapsedMin: minutes since the start; null when unknown or absurd", () => {
  const start = "2026-12-06T10:00:00Z";
  assert.equal(elapsedMin({ started_at: start }, Date.parse("2026-12-06T10:42:30Z")), 42);
  assert.equal(elapsedMin({}, Date.now()), null);
  assert.equal(elapsedMin({ started_at: start }, Date.parse("2026-12-07T10:00:00Z")), null);
  assert.equal(elapsedMin({ started_at: start }, Date.parse("2026-12-06T09:00:00Z")), null);
  assert.equal(fmtElapsed(7), "7 min");
  assert.equal(fmtElapsed(65), "1 h 05");
});

test("setsLogged counts filled sets only", () => {
  assert.equal(setsLogged({ exercises: [ex(1, [set(10, 60), set(null, null)]), ex(2, [set(8, 40)])] }), 2);
});

test("currentExercise: first not done with its target unmet", () => {
  const w = { exercises: [ex(1, [set(10, 60), set(9, 60), set(8, 60)]), ex(2, [set(10, 50)]), ex(3, [])] };
  assert.equal(currentExercise(w).id, 2);
  assert.equal(currentExercise(w, new Set([2])).id, 3);
  assert.equal(currentExercise(w, new Set([1, 2, 3])), null);
  const full = { exercises: [ex(1, [set(1, 1)], 1), ex(2, [set(1, 1)], 1)] };
  assert.equal(currentExercise(full, new Set([1])).id, 2);
});

test("beatsLastBest: better than every set last time, not only the one at its position", () => {
  const last = { date: "2026-11-29", sets: [set(10, 60), set(9, 60), set(8, 60)] };
  const w = { is_deload: false };
  const e = ex(1, [], 3, last);
  assert.equal(beatsLastBest(w, e, set(11, 60)), true);
  assert.equal(beatsLastBest(w, e, set(10, 60)), false);   // ties the best
  assert.equal(beatsLastBest(w, e, set(8, 62.5)), false);  // beats 8×60, not 10×60 (Epley)
  assert.equal(beatsLastBest(w, e, set(10, 62.5)), true);
  assert.equal(beatsLastBest({ is_deload: true }, e, set(12, 60)), false);
  assert.equal(beatsLastBest(w, ex(1, [], 3, null), set(12, 60)), false);
  assert.equal(beatsLastBest(w, ex(1, [], 3, { sets: [set(10, null)] }), set(12, 20)), false);
  const plank = { ...ex(2, [], 2, { sets: [set(null, null, 40), set(null, null, 35)] }), kind: "time" };
  assert.equal(beatsLastBest(w, plank, set(null, null, 45)), true);
});

test("workoutSummary: sets, volume, time, and which exercises beat last time", async () => {
  const { workoutSummary } = await import("../../app/static/features/workout/session/summary.js");
  const last = { date: "2026-11-29", sets: [set(10, 60), set(9, 60)] };
  const w = {
    is_deload: false, started_at: "2026-12-08T10:00:00Z", finished_at: "2026-12-08T10:52:10Z",
    exercises: [
      { ...ex(1, [set(11, 60), set(9, 60)], 2, last), name: "Press" },          // set 1 beats all of last time
      { ...ex(2, [set(10, 60), set(10, 60)], 2, last), name: "Remo" },          // set 2 beats its pair only
      { ...ex(3, [set(8, 60), set(null, null)], 2, last), name: "Fondos" },     // worse
      { ...ex(4, [], 2, last), name: "Curl" },                                  // not done
    ],
  };
  const s = workoutSummary(w);
  assert.equal(s.minutes, 52);
  assert.equal(s.sets, 5);
  assert.equal(s.volume, (11 + 9 + 10 + 10 + 8) * 60);
  assert.equal(s.worked, 3);
  assert.deepEqual(s.improved, [{ id: 1, name: "Press", best: true }, { id: 2, name: "Remo", best: false }]);
  assert.equal(s.holds, null);
  assert.deepEqual(workoutSummary({ ...w, is_deload: true }).improved, []);
  assert.equal(workoutSummary({ ...w, started_at: null }).minutes, null);
  const open = workoutSummary({ ...w, finished_at: null }, Date.parse("2026-12-08T10:30:00Z"));
  assert.equal(open.minutes, 30);
});
