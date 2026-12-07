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
