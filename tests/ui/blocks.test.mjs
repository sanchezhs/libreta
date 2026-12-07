// Training blocks: create one from a template in Bloques, with a goal, and see it on
// Inicio (week n of N, its deload, the goal). Blocks are optional: without one,
// Inicio shows no block card.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

test("without a block, Inicio has no block card", { skip: !canRun }, async () => {
  await app.open("#/");
  await app.idle();
  assert.equal(await app.eval(`return !!document.querySelector(".block-card, .block-next")`), false);
});

test("a block from a template, with a goal, shows on Inicio", { skip: !canRun }, async () => {
  await app.open("#/bloques");
  await app.idle();
  await app.tap("Nuevo bloque");
  await app.waitFor(`return !!document.querySelector("#sheet .panel")`);
  await app.tap("Fuerza");
  assert.equal(await app.eval(`return document.querySelector("#sheet input[aria-label=Nombre]").value`), "Fuerza");
  await app.tap("+ Añadir objetivo");
  await app.eval(`const sel = document.querySelector("#sheet .goal-row select");
    sel.value = [...sel.options].find((o) => o.textContent === "Press banca").value;
    sel.dispatchEvent(new Event("change")); return true`);
  await app.fill("#sheet .goal-row input[aria-label='Peso (kg)']", "62,5");
  await app.fill("#sheet .goal-row input[aria-label=Repeticiones]", "10");
  await app.tap("Crear bloque");
  await app.waitFor(`return !document.querySelector("#sheet .panel")`);

  const { blocks } = await (await fetch(`${app.base}/api/blocks`)).json();
  assert.equal(blocks.length, 1);
  assert.deepEqual([blocks[0].name, blocks[0].weeks, blocks[0].reps_main], ["Fuerza", 5, "4-6"]);
  assert.deepEqual(blocks[0].goals.map((g) => [g.name, g.weight_kg, g.reps]), [["Press banca", 62.5, 10]]);
  await app.waitFor(`return document.querySelector("#view")?.innerText.includes("en curso")`);

  await app.open("#/");
  await app.idle();
  await app.waitFor(`return !!document.querySelector(".block-card")`);
  const card = await app.eval(`const c = document.querySelector(".block-card");
    return { text: c.innerText, weeks: c.querySelectorAll(".block-weeks i").length, deload: !!c.querySelector(".block-weeks i.deload") }`);
  assert.equal(card.weeks, 5);
  assert.ok(card.deload);
  assert.match(card.text, /Semana 1 de 5/);
  assert.match(card.text, /4-6 reps/);
  assert.match(card.text, /Press banca 62,5 kg × 10/);
  assert.match(card.text, /mejor: sin series aún/);   // last week's sets are before the block
});
