// Logging sets fast (points 1, 3, 4, 5, 8 of the UI/UX report): "+ Serie" copies and
// opens the pad on the value that changes; − / + step by the weight step; "+ Varias"
// adds several identical sets; haptics on add/delete/undo; the new-best moment; the
// session bar and folding an exercise as "hecho".
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app, wid;
before(async () => {
  if (!canRun) return;
  app = await startApp();
  await app.open("#/");
  await app.tap("Empezar entreno");
  await app.waitFor(`return location.hash.startsWith("#/w/")`);
  await app.idle();
  wid = await app.eval(`return location.hash.slice(4)`);
});
after(async () => { await app?.close(); });

const card = (name) => `[data-ex="${app.data.exId(name)}"]`;
const values = (name) => app.eval(`return [...document.querySelectorAll('${card(name)} .set')].map((r) => [...r.querySelectorAll("input")].map((i) => i.value))`);
const padState = () => app.eval(`const p = document.querySelector(".pad");
  return p && !p.hidden ? { label: p.querySelector(".pad-label").textContent, value: p.querySelector(".pad-value").textContent,
    focused: document.activeElement?.dataset.field } : null`);
const key = (k) => app.tap(`.pad [data-key="${k}"]`);
const serverSets = async (name) => (await app.serverWorkout(wid)).exercises.find((e) => e.name === name).sets.map((s) => [s.reps, s.weight_kg]);
const haptics = async () => (await app.calls("Haptics")).map((c) => `${c.method}:${c.arg?.style || c.arg?.type || c.arg?.duration}`);

test("+ Serie copies last time's set and opens the pad on reps", { skip: !canRun }, async () => {
  await app.clearCalls();
  await app.tap(`${card("Press banca")} .add-sets button`);
  assert.deepEqual(await values("Press banca"), [["10", "60"]]);
  assert.deepEqual(await padState(), { label: "Serie 1 · reps", value: "10", focused: "reps" });
  assert.deepEqual(await haptics(), ["impact:LIGHT"]);
});

test("the pad: the first key replaces, − / + step, Siguiente moves to kilos", { skip: !canRun }, async () => {
  await key("9");
  assert.equal((await padState()).value, "9");
  await key("plus"); await key("plus"); await key("minus");
  assert.equal((await padState()).value, "10");
  await key("del"); await key("8");             // "1" then "18"
  assert.equal((await padState()).value, "18");
  await key("del"); await key("del"); await key("9");
  await key("next");
  assert.deepEqual(await padState(), { label: "Serie 1 · kg", value: "60", focused: "weight_kg" });
  await key("plus");                            // weight step 2.5 (server default)
  assert.equal((await padState()).value, "62,5");
  await key("done");
  assert.equal(await padState(), null);
  assert.deepEqual(await serverSets("Press banca"), [[9, 62.5]]);
});

test("beating every set of last time is celebrated, once", { skip: !canRun }, async () => {
  // set 1 (9 × 62,5) was already one: Epley puts it above 10 × 60
  await app.clearCalls();
  await app.tap(`${card("Press banca")} .add-sets button`);   // copies 9 × 62.5
  await key("1"); await key("2");                             // 12 × 62.5 beats 10 × 60
  assert.ok(await app.eval(`return document.querySelector('${card("Press banca")} .set:nth-child(2)').classList.contains("best")`));
  assert.ok((await haptics()).includes("notification:SUCCESS"));
  assert.match(await app.text(".toast"), /Mejor que todo/);
  await key("del"); await key("3");                           // still a best: no second celebration
  assert.equal((await haptics()).filter((x) => x === "notification:SUCCESS").length, 1);
  await key("done");
});

test("+ Varias adds several identical sets from \"3×8 60\"", { skip: !canRun }, async () => {
  await app.tap(`${card("Remo")} .add-many`);
  assert.equal(await app.eval(`return document.querySelector("#sheet input").value`), "3×10 50");   // target 3, last time 10×50
  await app.fill("#sheet input", "3×8 52,5");
  assert.equal(await app.text("#quick-read"), "3 series de 8 reps × 52,5 kg");
  await app.fill("#sheet input", "3×");
  assert.ok(await app.eval(`return document.querySelector("#sheet button[type=submit]").disabled`));
  await app.tap("#sheet .quick-counts button:nth-child(1)");                  // "2×" keeps the rest
  assert.equal(await app.eval(`return document.querySelector("#sheet input").value`), "2×10 50");
  await app.fill("#sheet input", "3×8 52,5");
  await app.tap("#sheet button[type=submit]");
  await app.waitFor(`return document.getElementById("sheet").hidden`);
  assert.deepEqual(await values("Remo"), [["8", "52,5"], ["8", "52,5"], ["8", "52,5"]]);
  assert.deepEqual(await serverSets("Remo"), [[8, 52.5], [8, 52.5], [8, 52.5]]);
});

test("delete and undo vibrate differently", { skip: !canRun }, async () => {
  await app.clearCalls();
  await app.tap(`${card("Remo")} .set:last-child .set-del`);
  assert.equal((await values("Remo")).length, 2);
  await app.tap(".toast-action");
  assert.equal((await values("Remo")).length, 3);
  assert.deepEqual(await haptics(), ["impact:MEDIUM", "impact:LIGHT"]);
});

test("the session bar counts sets and follows the exercise you're on", { skip: !canRun }, async () => {
  const bar = () => app.text(".session-bar");
  assert.match(await bar(), /⏱ 0 min/);
  assert.match(await bar(), /5 series/);
  assert.match(await bar(), /Ahora: Press banca/);        // 2 of 3 sets
  await app.tap(`${card("Press banca")} .ex-done`);        // done: folds, the bar moves on
  assert.match(await app.text(card("Press banca")), /9×62,5 · 13×62,5 kg/);
  assert.equal(await app.eval(`return document.querySelectorAll('${card("Press banca")} input').length`), 0);
  assert.match(await bar(), /Ahora: Plancha/);             // Remo has its 3
  await app.open(`#/w/${wid}`);                            // kept on the device
  assert.match(await app.text(card("Press banca")), /9×62,5/);
  await app.tap(`${card("Press banca")} .ex-done`);        // unfold
  assert.equal(await app.eval(`return document.querySelectorAll('${card("Press banca")} .set').length`), 2);
  assert.deepEqual(app.errors, []);
});

test("with the pad off in Ajustes, the system keyboard is used", { skip: !canRun }, async () => {
  await app.eval(`(await import("/static/features/workout/sets/settings.js")).setSetEntrySettings({ pad: false }); return true`);
  await app.open(`#/w/${wid}`);
  assert.equal(await app.eval(`return document.querySelector('${card("Remo")} input').getAttribute("inputmode")`), "numeric");
  await app.eval(`(await import("/static/features/workout/sets/settings.js")).setSetEntrySettings({ pad: true }); return true`);
});

test("back closes the pad first, and only the pad", { skip: !canRun }, async () => {
  await app.open("#/");                                     // Inicio → the workout, like a user
  await app.open(`#/w/${wid}`, { reload: false });
  await app.waitFor(`return !!document.querySelector('${card("Remo")} input')`);
  await app.eval(`document.querySelector('${card("Remo")} input').focus(); return 1`);
  assert.ok(await padState());
  await app.eval(`history.back(); return 1`);
  await app.waitFor(`return document.querySelector(".pad").hidden`);
  assert.equal(await app.eval(`return location.hash`), `#/w/${wid}`);
  // Listo leaves no extra history entry: back on the workout's own, one back leaves it
  const idx = await app.eval(`return history.state.idx`);
  await app.eval(`document.querySelector('${card("Remo")} input').focus(); return 1`);
  await key("next"); await key("done");
  await app.waitFor(`return !history.state?.pad`);
  assert.equal(await app.eval(`return history.state.idx`), idx);
  await app.eval(`history.back(); return 1`);
  await app.waitFor(`return location.hash === "#/"`);
});
