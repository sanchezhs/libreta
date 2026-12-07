// Training blocks, phase 2, end to end: a block that ended is offered for review on
// Inicio; its summary shows each exercise's first → last session (deload left out) and
// the stall rule; the review is saved once. Also: the current block's deload week on
// Inicio and postponing it, editing a template, and blocks as bands in Progreso.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app, A, B, ex;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monday = new Date(); monday.setHours(12, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
const day = (weeks, days = 0) => { const d = new Date(monday); d.setDate(d.getDate() + weeks * 7 + days); return iso(d); };
const call = async (method, path, body) => {
  const r = await fetch(app.base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${method} ${path}: ${r.status} ${await r.clone().text()}`);
  return r.json();
};

before(async () => {
  if (!canRun) return;
  app = await startApp();
  await call("PUT", "/api/settings", { deload_every_weeks: 0 });   // only the blocks plan deloads
  const { days, exercises } = await call("GET", "/api/routine");
  ex = Object.fromEntries(exercises.map((e) => [e.name, e.id]));
  // A: Hipertrofia, 5 weeks, ended last week's Sunday... (weeks -6 to -2; deload week -2)
  A = (await call("POST", "/api/blocks", { name: "Hipertrofia", start_date: day(-6), weeks: 5, deload_last: true, reps_main: "8-12",
    goals: [{ exercise_id: ex["Press banca"], weight_kg: 62.5, reps: 10 }] })).id;
  // B: Fuerza, 2 weeks: last week and this one, which is its deload
  B = (await call("POST", "/api/blocks", { name: "Fuerza", start_date: day(-1), weeks: 2, deload_last: true, reps_main: "4-6" })).id;
  const sets = (wid, name, list) => list.map(([reps, kg], i) => ({ op: "put", id: `${wid}-${name}-${i}`, ts: 2,
    data: { workout_id: wid, exercise_id: ex[name], position: i, reps, seconds: null, weight_kg: kg } }));
  const workout = (wid, date, ...groups) => call("POST", "/api/sync", { ops: [
    { op: "start", id: wid, ts: 1, data: { date, routine_day_id: days[0].id } }, ...groups.flat(),
    { op: "finish", id: `finish:${wid}`, ts: 9, data: { workout_id: wid } }] });
  await workout("pre", day(-8, 2), sets("pre", "Remo", [[10, 50], [10, 50]]));
  await workout("a1", day(-5, 2), sets("a1", "Press banca", [[8, 60], [8, 60]]), sets("a1", "Remo", [[10, 50], [9, 50]]));
  await workout("a2", day(-4, 2), sets("a2", "Press banca", [[10, 60], [9, 60]]), sets("a2", "Remo", [[10, 50], [10, 50]]));
  await workout("a3", day(-3, 2), sets("a3", "Press banca", [[10, 62.5], [8, 62.5]]), sets("a3", "Remo", [[10, 50], [8, 50]]));
  await workout("a4", day(-2, 2), sets("a4", "Press banca", [[5, 60]]));   // A's deload week: left out
  await workout("b1", day(-1, 3), sets("b1", "Press banca", [[5, 70]]));   // in B: the chart reaches past A's deload
});
after(async () => { await app?.close(); });

test("Inicio offers the review of the block that ended, and shows this week's deload", { skip: !canRun }, async () => {
  await app.open("#/");
  await app.idle();
  await app.waitFor(`return !!document.querySelector(".block-review-due")`);
  const due = await app.text(".block-review-due");
  assert.match(due, /Bloque terminado/i);
  assert.match(due, /Hipertrofia/);
  const card = await app.text(".block-card");
  assert.match(card, /Fuerza/);
  assert.match(card, /Semana 2 de 2 · descarga/);
  assert.match(card, /Descarga esta semana/);
  assert.ok(await app.exists("Posponer a la semana que viene"));     // the deload note under today's card
});

test("the summary: first → last session, deload left out, stall rule, goal reached", { skip: !canRun }, async () => {
  await app.tap("Ver resumen");
  await app.waitFor(`return location.hash === "#/bloques/${A}" && !!document.querySelector(".block-sum")`);
  const rows = await app.eval(`return [...document.querySelectorAll(".block-sum-row")].map((r) => r.innerText.replace(/\\s+/g, " "))`);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^Press banca · objetivo ↑ mejora 8\/8 a 60 kg → 10\/8 a 62,5 kg · 3 sesiones/);   // goal first; deload's 5×60 not used
  assert.match(rows[1], /^Remo estancado 10\/9 a 50 kg → 10\/8 a 50 kg · 3 sesiones/);   // never beat the 10/10 from before the block
  assert.match(await app.text(".block-card"), /✓ conseguido/);
  assert.match(await app.text(".block-card"), /^Terminado/i);   // the eyebrow is in capitals by CSS
});

test("saving the review stops Inicio from offering it; it shows in the list", { skip: !canRun }, async () => {
  await app.fill("textarea[aria-label=Reseña]", "Press banca bien. Cambiar el remo por remo con barra.");
  await app.tap("Guardar reseña");
  await app.waitFor(`return document.querySelector("textarea[aria-label=Reseña]")?.value.startsWith("Press banca bien")`);
  assert.ok(!(await app.exists("Saltar")));
  const { blocks } = await call("GET", "/api/blocks");
  assert.equal(blocks.find((b) => b.id === A).review, "Press banca bien. Cambiar el remo por remo con barra.");
  await app.open("#/bloques");
  await app.idle();
  assert.match(await app.text("#view"), /Cambiar el remo por remo con barra/);
  await app.open("#/");
  await app.idle();
  await app.waitFor(`return !!document.querySelector(".block-card")`);
  assert.equal(await app.eval(`return !!document.querySelector(".block-review-due")`), false);
});

test("postponing the deload lengthens the block by a week", { skip: !canRun }, async () => {
  await app.tap("Posponer a la semana que viene");
  await app.waitFor(`return /Semana 2 de 3/.test(document.querySelector(".block-card")?.innerText || "")`);
  const { blocks } = await call("GET", "/api/blocks");
  assert.equal(blocks.find((b) => b.id === B).weeks, 3);
  assert.doesNotMatch(await app.text(".block-card"), /Descarga esta semana/);
});

test("a template can be edited from Bloques; blocks keep their values", { skip: !canRun }, async () => {
  await app.open("#/bloques");
  await app.idle();
  await app.eval(`[...document.querySelectorAll("button.block-row")].find((b) => b.querySelector("strong").textContent === "Fuerza").click(); return true`);
  await app.waitFor(`return !!document.querySelector("#sheet input[aria-label=Nombre]")`);
  await app.fill("#sheet input[aria-label=Nombre]", "Fuerza lastrados");
  await app.tap("Guardar");
  await app.waitFor(`return !document.querySelector("#sheet .panel")`);
  const { templates, blocks } = await call("GET", "/api/blocks");
  assert.ok(templates.some((t) => t.name === "Fuerza lastrados"));
  assert.equal(blocks.find((b) => b.id === B).name, "Fuerza");
});

test("Progreso draws the blocks behind an exercise's line", { skip: !canRun }, async () => {
  await app.open(`#/progreso/${ex["Press banca"]}`);
  await app.idle();
  await app.waitFor(`return document.querySelectorAll(".viz rect.viz-band").length > 0`);
  const bands = await app.eval(`return { n: document.querySelectorAll(".viz rect.viz-band:not(.deload)").length,
    deload: document.querySelectorAll(".viz rect.viz-band.deload").length }`);
  assert.ok(bands.n >= 1, JSON.stringify(bands));
  assert.ok(bands.deload >= 1, JSON.stringify(bands));
});
