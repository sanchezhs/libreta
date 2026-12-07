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

import { blockBands, blockState, fmtSessionSets, nextTemplate, verdict } from "../../app/static/features/blocks/logic.js";

test("a session's sets, short", () => {
  assert.equal(fmtSessionSets([{ reps: 10, weight_kg: 50 }, { reps: 10, weight_kg: 50 }], "reps"), "10/10 a 50 kg");
  assert.equal(fmtSessionSets([{ reps: 15, weight_kg: 110 }, { reps: 8, weight_kg: 100 }], "reps"), "15×110 · 8×100 kg");
  assert.equal(fmtSessionSets([{ reps: 12, weight_kg: null }, { reps: 8, weight_kg: 0 }], "reps"), "12/8 reps");
  assert.equal(fmtSessionSets([{ seconds: 42 }, { seconds: 30 }], "time"), "42/30 s");
  assert.equal(fmtSessionSets([], "reps"), "—");
});

test("verdicts, next template, a block's state", () => {
  assert.equal(verdict({ trend: "up", stalled: false }).text, "↑ mejora");
  assert.equal(verdict({ trend: "same", stalled: true }).text, "estancado");
  const ts = [{ id: 1, name: "Hipertrofia" }, { id: 2, name: "Fuerza" }, { id: 3, name: "Pico" }];
  assert.equal(nextTemplate(ts, 1).name, "Fuerza");
  assert.equal(nextTemplate(ts, 3).name, "Hipertrofia");
  assert.equal(nextTemplate(ts, null).name, "Hipertrofia");
  const b = { start_date: "2026-11-23", weeks: 5, end_date: "2026-12-27" };
  assert.equal(blockState(b, "2026-12-09"), "Semana 3 de 5");
  assert.equal(blockState(b, "2026-12-27"), "Semana 5 de 5");
  assert.equal(blockState(b, "2026-12-28"), "Terminado");
  assert.equal(blockState(b, "2026-11-01"), "Empieza el 23 nov");
});

test("chart bands only for blocks in range", () => {
  const blocks = [{ name: "A", start_date: "2026-10-05", end_date: "2026-11-08", deload_start: "2026-11-02" },
    { name: "B", start_date: "2026-11-23", end_date: "2026-12-27", deload_start: null }];
  assert.deepEqual(blockBands(blocks, "2026-11-10", "2026-12-31").map((b) => b.label), ["B"]);
  assert.deepEqual(blockBands(blocks, "2026-11-01", "2026-11-30").map((b) => [b.label, b.deload]), [["A", "2026-11-02"], ["B", null]]);
});

import { fmtProgress, fmtRepsRange } from "../../app/static/features/blocks/logic.js";

test("the workout's range line and next weight, in words", () => {
  assert.equal(fmtRepsRange({ text: "8-12", source: "block", main: true, rir: "0-2" }), "Principal · 8-12 reps · RIR 0-2");
  assert.equal(fmtRepsRange({ text: "10-15", source: "block", main: false, rir: null }), "Accesorio · 10-15 reps");
  assert.equal(fmtRepsRange({ text: "8-10", source: "routine" }), null);
  const from = { weight_kg: 25, reps: 14 };
  assert.deepEqual(fmtProgress({ action: "up", why: "above", weight_kg: 27.5, reps: 8, from, range: [8, 12] }), {
    up: true, text: "Sube a 27,5 kg", detail: "La última vez, 14 reps con 25 kg: llegaste al tope de 8-12. Con el nuevo peso, desde 8 reps." });
  assert.equal(fmtProgress({ action: "keep", why: "in", weight_kg: 50, reps: 11, from: { weight_kg: 50, reps: 10 }, range: [8, 12] }).text,
    "Mantén 50 kg y busca 11 reps");
  assert.match(fmtProgress({ action: "keep", why: "below", weight_kg: 60, reps: 4, from: { weight_kg: 60, reps: 3 }, range: [4, 6] }).detail,
    /por debajo de 4-6/);
  assert.equal(fmtProgress(null), null);
});

import { trainingNow } from "../../app/static/features/blocks/logic.js";

test("Ajustes: the block now, with its deload; the next one; or none", () => {
  const a = { name: "Hipertrofia", start_date: "2026-11-23", weeks: 5, deload_last: true };
  const b = { name: "Fuerza", start_date: "2026-12-28", weeks: 6, deload_last: true };
  assert.deepEqual(trainingNow([a, b], "2026-12-07"), { title: "Hipertrofia · semana 3 de 5", detail: "descarga 21–27 dic" });
  assert.deepEqual(trainingNow([{ ...a, deload_last: false }], "2026-12-07").detail, "sin descarga");
  assert.equal(trainingNow([b], "2026-12-07").title, "Sin bloque ahora · Fuerza empieza el 28 dic");
  assert.deepEqual(trainingNow([], "2026-12-07"), { title: "Sin bloque", detail: "Sin descargas programadas" });
});
