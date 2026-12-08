import { test } from "node:test";
import assert from "node:assert/strict";
import { changingField, nextValues, parseQuick, step } from "../../app/static/features/workout/sets/logic.js";

const set = (reps, weight_kg, seconds = null) => ({ reps, weight_kg, seconds });

test("nextValues copies this workout's last set first", () => {
  const ex = { kind: "reps", sets: [set(10, 60), set(8, 62.5)], last: { sets: [set(12, 50)] } };
  assert.deepEqual(nextValues(ex), { reps: 8, seconds: null, weight_kg: 62.5 });
});
test("nextValues: first sets come from the deload suggestion, else last time by position", () => {
  const last = { sets: [set(10, 60), set(9, 60), set(8, 60)] };
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last }), { reps: 10, seconds: null, weight_kg: 60 });
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last, suggestion: { sets: [set(6, 50)] } }), { reps: 6, seconds: null, weight_kg: 50 });
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last: null }), { reps: null, seconds: null, weight_kg: null });
  assert.deepEqual(nextValues({ kind: "time", sets: [], last: { sets: [set(null, null, 40)] } }), { reps: null, seconds: 40, weight_kg: null });
});

test("changingField: reps by default, kilos when they changed more often", () => {
  assert.equal(changingField({ kind: "reps", sets: [] }), "reps");
  assert.equal(changingField({ kind: "time", sets: [] }), "seconds");
  assert.equal(changingField({ kind: "reps", sets: [set(10, 60), set(9, 60), set(8, 60)] }), "reps");
  assert.equal(changingField({ kind: "reps", sets: [set(5, 60), set(5, 70), set(5, 80)] }), "weight_kg");
  // one set so far: last time's sets decide
  assert.equal(changingField({ kind: "reps", sets: [set(5, 60)], last: { sets: [set(5, 60), set(5, 65), set(5, 70)] } }), "weight_kg");
});

test("parseQuick reads the usual ways of writing sets", () => {
  const r = (count, reps, kg) => ({ count, reps, seconds: null, weight_kg: kg });
  assert.deepEqual(parseQuick("3×10 40"), r(3, 10, 40));
  assert.deepEqual(parseQuick("3x10x40"), r(3, 10, 40));
  assert.deepEqual(parseQuick(" 3 x 10 @ 42,5 kg "), r(3, 10, 42.5));
  assert.deepEqual(parseQuick("4*8"), r(4, 8, null));
  assert.deepEqual(parseQuick("10 40"), r(1, 10, 40));
  assert.deepEqual(parseQuick("12"), r(1, 12, null));
  assert.deepEqual(parseQuick("4×45s", true), { count: 4, seconds: 45, reps: null, weight_kg: null });
  assert.deepEqual(parseQuick("2×1:30 10", true), { count: 2, seconds: 90, reps: null, weight_kg: 10 });
});
test("parseQuick refuses what isn't sets", () => {
  for (const t of ["", "abc", "3×", "0×10", "25×10", "3×10.5", "3×10 abc", "3×10 9999", "3×0", "3×0:00"]) {
    assert.equal(parseQuick(t, t.includes(":")), null, t);
  }
});

test("step: reps by 1, seconds by 5, kilos by the weight step, never below zero", () => {
  assert.equal(step(10, +1, "reps"), 11);
  assert.equal(step(0, -1, "reps"), 0);
  assert.equal(step(null, +1, "reps"), 1);
  assert.equal(step(40, +1, "seconds"), 45);
  assert.equal(step(60, +1, "weight_kg", 2.5), 62.5);
  assert.equal(step(60, -1, "weight_kg", 1.25), 58.75);
  assert.equal(step(1, -1, "weight_kg", 2.5), 0);
});
test("step: kilos off the grid land on it", () => {
  assert.equal(step(61.3, +1, "weight_kg", 2.5), 62.5);
  assert.equal(step(61.3, -1, "weight_kg", 2.5), 60);
  assert.equal(step(22, +1, "weight_kg", 5), 25);
});

test("nextValues: the top set takes the new weight when it's time to go up; the rest follow last time", () => {
  const last = { sets: [set(14, 25), set(8, 25)] };
  const progress = { action: "up", weight_kg: 27.5 };
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last, progress }), { reps: 14, seconds: null, weight_kg: 27.5 });
  assert.deepEqual(nextValues({ kind: "reps", sets: [set(9, 27.5)], last, progress }), { reps: 9, seconds: null, weight_kg: 27.5 });
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last, progress: { action: "keep", weight_kg: 25 } }), { reps: 14, seconds: null, weight_kg: 25 });
  // a deload suggestion wins
  assert.deepEqual(nextValues({ kind: "reps", sets: [], last, progress, suggestion: { sets: [set(8, 25)] } }), { reps: 8, seconds: null, weight_kg: 25 });
});

test("pickExercises: recent first with nothing typed; matches and a new name when typing", async () => {
  const { pickExercises } = await import("../../app/static/features/workout/sets/logic.js");
  const exs = [
    { name: "Curl de bíceps", last_done: null }, { name: "Dominadas", last_done: "2026-12-01" },
    { name: "Press banca", last_done: "2026-12-05" }, { name: "Press militar", last_done: null },
  ];
  const none = pickExercises("", exs);
  assert.deepEqual(none.recent.map((e) => e.name), ["Press banca", "Dominadas"]);
  assert.deepEqual(none.others.map((e) => e.name), ["Curl de bíceps", "Press militar"]);
  assert.equal(none.create, null);
  const typed = pickExercises("press", exs);
  assert.deepEqual(typed.others.map((e) => e.name), ["Press banca", "Press militar"]);
  assert.equal(typed.create, "press");
  const exact = pickExercises("press BANCA", exs);
  assert.deepEqual(exact.others.map((e) => e.name), ["Press banca"]);
  assert.equal(exact.create, null);
  assert.equal(pickExercises("  remo ", exs).create, "remo");
});
