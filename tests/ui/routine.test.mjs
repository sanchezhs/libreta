// Rutina: exercise names are suggested in a list right under the field (not the
// system's <datalist> popup, which loses its place in the Android app).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

const type = (sel, v) => app.eval(`const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.value = ${JSON.stringify(v)};
  i.dispatchEvent(new Event("input", { bubbles: true })); return 1`);
const shown = () => app.eval(`return [...document.querySelectorAll(".suggest:not([hidden]) .suggest-item")].map((b) => b.textContent)`);

test("no <datalist> left", { skip: !canRun }, async () => {
  await app.open("#/rutina");
  assert.equal(await app.eval(`return document.querySelectorAll("datalist, input[list]").length`), 0);
});

test("typing suggests known exercises under the field; picking one adds it", { skip: !canRun }, async () => {
  await app.open("#/rutina");
  await app.tap("+ Añadir día");
  await app.fill('input[aria-label="Nombre del día"]', "Pierna");
  await type('input[aria-label="Nuevo ejercicio"]', "re");
  assert.deepEqual(await shown(), ["Remo", "Press banca"]);     // starts with, then contains
  // right under the field, in the page
  const gap = await app.eval(`const i = document.querySelector('input[aria-label="Nuevo ejercicio"]').getBoundingClientRect();
    const l = document.querySelector(".suggest:not([hidden])").getBoundingClientRect(); return Math.round(l.top - i.bottom)`);
  assert.ok(gap >= -4 && gap <= 16, `list ${gap}px below the field`);
  await app.tap(".suggest:not([hidden]) .suggest-item");
  assert.deepEqual(await app.eval(`return [...document.querySelectorAll('input[aria-label="Ejercicio"]')].map((i) => i.value)`), ["Remo"]);
  assert.equal(await app.eval(`return document.querySelector('input[aria-label="Nuevo ejercicio"]').value`), "");
  // already in the day: not offered again
  await type('input[aria-label="Nuevo ejercicio"]', "re");
  assert.deepEqual(await shown(), ["Press banca"]);
  await app.eval(`document.activeElement.blur(); return 1`);
  assert.deepEqual(await shown(), []);
  assert.deepEqual(app.errors, []);
});

test("the list is scrolled into sight above the tabs", { skip: !canRun }, async () => {
  const small = await startApp({ height: 700 });
  try {
    await small.open("#/rutina");
    await small.tap("+ Añadir día");
    await small.eval(`const i = document.querySelector('input[aria-label="Nuevo ejercicio"]'); i.focus(); i.value = "re";
      i.dispatchEvent(new Event("input", { bubbles: true })); return 1`);
    await small.waitFor(`const l = document.querySelector(".suggest:not([hidden])"); return l && scrollY > 0
      && l.getBoundingClientRect().bottom <= document.querySelector(".tabs").getBoundingClientRect().top`);
  } finally { await small.close(); }
});
