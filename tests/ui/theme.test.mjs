// The theme picked in Ajustes also sets the phone's status bar icons: a forced dark
// theme on a phone in light mode would otherwise leave clock and battery invisible.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

const styles = async () => (await app.calls("SystemBars")).map((c) => c.arg.style);
const pick = (label) => app.eval(`[...document.querySelectorAll('[aria-label=Tema] button')].find((b) => b.textContent === ${JSON.stringify(label)}).click(); return true`);

test("the status bar icons follow the app's theme", { skip: !canRun }, async () => {
  await app.open("#/ajustes");
  await app.idle();
  assert.equal((await styles()).at(-1), "DEFAULT");   // at start: follow the phone
  await app.clearCalls();
  await pick("Oscuro");
  assert.deepEqual(await styles(), ["DARK"]);         // light icons on the dark header
  assert.equal(await app.eval(`return document.documentElement.dataset.theme`), "dark");
  await pick("Claro");
  await pick("Automático");
  assert.deepEqual(await styles(), ["DARK", "LIGHT", "DEFAULT"]);
});

test("a forced theme is applied again when the app starts", { skip: !canRun }, async () => {
  await pick("Oscuro");
  await app.clearCalls();
  await app.open("#/ajustes");   // a real new load (reloading inside an evaluate can lose Chrome's answer)
  await app.waitFor(`return (window.__calls || []).some((c) => c.plugin === "SystemBars")`);
  assert.deepEqual(await styles(), ["DARK"]);
});

const pickPalette = (label) => app.eval(`[...document.querySelectorAll('[aria-label=Colores] button')].find((b) => b.textContent === ${JSON.stringify(label)}).click(); return true`);
const accent = () => app.eval(`return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()`);

test("the palette changes the colours, in light and dark, and stays", { skip: !canRun }, async () => {
  await app.open("#/ajustes");
  await app.idle();
  await pick("Claro");
  await pickPalette("Acero naranja");
  assert.equal(await app.eval(`return document.documentElement.dataset.palette`), "steel");
  assert.equal(await accent(), "#c25a00");
  await pickPalette("Acero azul");
  assert.equal(await accent(), "#1673b8");
  await pick("Oscuro");
  assert.equal(await accent(), "#3fb6ff");             // the dark one wins over the light override
  await app.open("#/ajustes");                         // a new load: index.html applies it before the app
  assert.equal(await app.eval(`return document.documentElement.dataset.palette`), "steel-blue");
  await app.idle();
  await pickPalette("Clásico");
  assert.equal(await app.eval(`return document.documentElement.dataset.palette ?? null`), null);
  assert.equal(await accent(), "#7d9dff");             // the classic dark accent
  await pick("Automático");
});

test("every palette in Ajustes has its colours, and its swatch follows light / dark", { skip: !canRun }, async () => {
  await app.open("#/ajustes");
  await app.idle();
  await pick("Claro");
  const names = await app.eval(`return [...document.querySelectorAll('[aria-label=Colores] button')].map((b) => b.textContent)`);
  assert.deepEqual(names, ["Clásico", "Acero naranja", "Acero azul", "Océano", "Terracota", "Violeta", "Grafito"]);
  for (const [name, light, dark] of [["Océano", "#0b6f68", "#4fd1c1"], ["Terracota", "#a8401f", "#f08a63"], ["Violeta", "#6741d9", "#b197fc"], ["Grafito", "#4a7300", "#c6f432"]]) {
    await pick("Claro");
    await pickPalette(name);
    assert.equal(await accent(), light, name);
    await pick("Oscuro");
    assert.equal(await accent(), dark, name);
    assert.match(await app.eval(`return document.querySelector(".swatch.on .swatch-art").getAttribute("style")`), new RegExp(dark));
  }
  await pickPalette("Clásico");
  await pick("Automático");
});
