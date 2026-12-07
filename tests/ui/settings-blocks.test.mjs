// Ajustes: deloads are no longer a setting of their own. One card, "Bloques y
// descargas", says where training stands (the block now and its deload, or none) and
// leads to Bloques; the weight step has its own card.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monday = new Date(); monday.setHours(12, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
const card = (title) => `return [...document.querySelectorAll("#view section.card")].find((c) => c.querySelector("h2")?.textContent === ${JSON.stringify(title)})?.innerText ?? null`;

before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

test("without a block: no deloads planned, nothing about a cycle", { skip: !canRun }, async () => {
  await app.open("#/ajustes");
  const text = await app.eval(card("Bloques y descargas"));
  assert.match(text, /Sin bloque\s+Sin descargas programadas/);
  assert.equal(await app.eval(card("Descargas")), null);                     // the old card is gone
  assert.doesNotMatch(await app.text(), /Frecuencia|Cada \d+ semanas/);
  assert.match(await app.eval(card("Pesos")), /Saltos de peso/);
  // nor on Inicio
  await app.open("#/");
  assert.doesNotMatch(await app.text(), /Próxima descarga|Semana de descarga/);
});

test("with a block: its week and its deload, and the way to Bloques", { skip: !canRun }, async () => {
  const r = await fetch(`${app.base}/api/blocks`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Hipertrofia", start_date: iso(monday), weeks: 5, deload_last: true }) });
  assert.ok(r.ok, await r.text());
  await app.open("#/ajustes");
  const text = await app.eval(card("Bloques y descargas"));
  assert.match(text, /Hipertrofia · semana 1 de 5/);
  assert.match(text, /descarga \d+/);
  await app.tap("Bloques ›");
  await app.waitFor(`return location.hash === "#/bloques"`);
  await app.open("#/");
  assert.match(await app.text(), /Próxima descarga/);
});
