import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays, applyTemplate, fmtBest, fmtGoal, fmtRange, formFrom, groupBlocks, isMonday, mondays, nextStart,
  toBody, weekLabel, weekSegments,
} from "../../app/static/features/blocks/logic.js";

const fuerza = { id: 2, name: "Fuerza", weeks: 5, deload_last: true, reps_main: "4-6", reps_acc: "10-15", rir: "1-2",
  sets_factor: 0.5, load_factor: 1, deload_rir: "3-4" };
const hiper = { ...fuerza, id: 1, name: "Hipertrofia", reps_main: "8-12", rir: "0-2" };

test("dates: Mondays, ranges across months and years", () => {
  assert.equal(addDays("2026-12-28", 6), "2027-01-03");
  assert.ok(isMonday("2026-12-28") && !isMonday("2026-12-27"));
  assert.equal(fmtRange("2026-12-21", "2026-12-27"), "21–27 dic");
  assert.equal(fmtRange("2026-12-28", "2027-01-03"), "28 dic – 3 ene");
  const ms = mondays("2026-12-09", { back: 1, ahead: 1 });
  assert.deepEqual(ms, ["2026-11-30", "2026-12-07", "2026-12-14"]);
  assert.deepEqual(mondays("2026-12-09", { back: 0, ahead: 0, keep: "2026-11-23" }), ["2026-11-23", "2026-12-07"]);
});

test("a new block starts after the last one, or this week", () => {
  const b1 = { start_date: "2026-11-23", weeks: 5 };
  assert.equal(nextStart([b1], "2026-12-09"), "2026-12-28");
  assert.equal(nextStart([b1], "2027-02-03"), "2027-02-01");
  assert.equal(nextStart([], "2026-12-09"), "2026-12-07");
});

test("goals and bests read as sets", () => {
  assert.equal(fmtGoal({ name: "Fondos", kind: "reps", weight_kg: 60, reps: 11 }), "Fondos 60 kg × 11");
  assert.equal(fmtGoal({ name: "Dominadas", kind: "reps", weight_kg: null, reps: 15 }), "Dominadas × 15");
  assert.equal(fmtGoal({ name: "Pino", kind: "time", weight_kg: null, reps: 30 }), "Pino 30 s");
  assert.equal(fmtBest({ weight_kg: 52.5, reps: 10 }, "reps"), "52,5 kg × 10");
  assert.equal(fmtBest(null, "reps"), "sin series aún");
});

test("the week strip of a block marks the deload", () => {
  const cur = { week: 3, weeks: 5, deload_start: "2026-12-21" };
  assert.equal(weekLabel(cur), "Semana 3 de 5");
  assert.equal(weekLabel({ ...cur, week: 5 }), "Semana 5 de 5 · descarga");
  assert.deepEqual(weekSegments(cur).map((s) => s.state + (s.deload ? "+d" : "")), ["done", "done", "now", "todo", "todo+d"]);
  assert.ok(!weekSegments({ ...cur, deload_start: null }).some((s) => s.deload));
});

test("templates fill the form; a typed name is kept", () => {
  let f = formFrom(null, { template: hiper, start: "2026-11-23" });
  assert.equal(f.name, "Hipertrofia");
  assert.equal(f.reps_main, "8-12");
  f = applyTemplate(f, fuerza, hiper);
  assert.equal(f.name, "Fuerza");                 // the name followed the template
  f = applyTemplate({ ...f, name: "Fuerza en lastrados" }, hiper, fuerza);
  assert.equal(f.name, "Fuerza en lastrados");     // typed: kept
  assert.equal(f.reps_main, "8-12");
});

test("toBody checks the form", () => {
  const f = { ...formFrom(null, { template: hiper, start: "2026-11-23" }), goal: " Fondos y dominadas ",
    goals: [{ exercise_id: 3, weight_kg: "60", reps: "11" }, { exercise_id: 5, weight_kg: "", reps: 16 }, { exercise_id: null }] };
  const { body } = toBody(f);
  assert.equal(body.goal, "Fondos y dominadas");
  assert.deepEqual(body.goals, [{ exercise_id: 3, weight_kg: 60, reps: 11 }, { exercise_id: 5, weight_kg: null, reps: 16 }]);
  assert.match(toBody({ ...f, start_date: "2026-11-24" }).error, /lunes/);
  assert.match(toBody({ ...f, name: " " }).error, /nombre/);
  assert.match(toBody({ ...f, goals: [{ exercise_id: 3, reps: "" }] }).error, /repeticiones/);
  assert.match(toBody({ ...f, goals: [{ exercise_id: 3, reps: 5 }, { exercise_id: 3, reps: 6 }] }).error, /dos veces/);
});

test("the list groups blocks around today", () => {
  const g = groupBlocks([
    { name: "A", start_date: "2026-10-05", weeks: 5 },
    { name: "B", start_date: "2026-11-23", weeks: 5 },
    { name: "C", start_date: "2026-12-28", weeks: 6 },
  ], "2026-12-09");
  assert.equal(g.current.name, "B");
  assert.deepEqual(g.upcoming.map((b) => b.name), ["C"]);
  assert.deepEqual(g.past.map((b) => b.name), ["A"]);
});
