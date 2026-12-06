// Run with: node --test tests/ui   (needs Chrome and the project's .venv)
// Every screen loads with no JS errors, and the main flow works end to end: start
// today's workout, log a set, see it on the server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

test("every screen loads without errors", { skip: !canRun }, async () => {
  for (const hash of ["#/", "#/progreso", "#/historial", "#/rutina", "#/ajustes"]) {
    await app.open(hash);
    assert.ok((await app.text()).length > 20, `${hash} is empty`);
  }
  assert.deepEqual(app.errors, []);
});

test("today's workout starts from Inicio and shows last time", { skip: !canRun }, async () => {
  await app.open("#/");
  assert.match(await app.text(), /Torso/);
  await app.tap("Empezar entreno");
  await app.waitFor(`return location.hash.startsWith("#/w/")`);
  await app.idle();
  const text = await app.text();
  assert.match(text, /Press banca/);
  assert.match(text, /Última vez.*10×60 · 9×60 · 8×60/s);
});

test("a set typed in reaches the server", { skip: !canRun }, async () => {
  const wid = await app.eval(`return location.hash.slice(4)`);
  await app.tap("+ Serie");                                   // copies last time's first set: 10 × 60
  const w = await app.serverWorkout(wid);
  const bench = w.exercises.find((e) => e.name === "Press banca");
  assert.deepEqual(bench.sets.map((s) => [s.reps, s.weight_kg]), [[10, 60]]);
  assert.deepEqual(app.errors, []);
});

test("the browser version (no native bridge) loads too", { skip: !canRun }, async () => {
  const web = await startApp({ native: false });
  try {
    await web.open("#/");
    assert.match(await web.text(), /Torso/);
    assert.deepEqual(web.errors, []);
  } finally { await web.close(); }
});
