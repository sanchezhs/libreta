// A newer Android app published on the server: Inicio offers it, "Ahora no" hides
// that version, Ajustes shows the installed one and checks.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

const installed = (code) => app.eval(`window.__mock.App = { ...(window.__mock.App || {}),
  getInfo: () => ({ build: "${code}", version: "1.${code} (abc${code})" }) }; return true`);
const publish = (code) => {
  mkdirSync(join(app.dir, "apk"), { recursive: true });
  writeFileSync(join(app.dir, "apk", "libreta.apk"), "PK");
  writeFileSync(join(app.dir, "apk", "latest.json"),
    JSON.stringify({ version_code: code, version_name: `1.${code} (def${code})`, size: 32e6, published: "2026-12-06T20:00:00" }));
};
const home = async () => {   // Inicio drawn again with the mock in place
  await app.open("#/historial", { reload: false });
  await app.open("#/", { reload: false });
};
const banner = () => app.eval(`return document.querySelector(".update-card")?.innerText ?? null`);

test("no banner when nothing is published or the app is current", { skip: !canRun }, async () => {
  await app.open("#/");
  await installed(42);
  await home();
  assert.equal(await banner(), null);
  publish(42);
  await home();
  assert.equal(await banner(), null);
});

test("a newer version: Inicio offers it until you say not now", { skip: !canRun }, async () => {
  publish(45);
  await home();
  await app.waitFor(`return !!document.querySelector(".update-card")`);
  assert.match(await banner(), /1\.45 \(def45\) · 32 MB/);
  await app.tap("Ahora no");
  assert.equal(await banner(), null);
  await home();
  assert.equal(await banner(), null);   // not for this version again
  publish(46);
  await home();
  await app.waitFor(`return !!document.querySelector(".update-card")`);   // but for the next one
});

test("Ajustes: the installed version and a check", { skip: !canRun }, async () => {
  await app.open("#/ajustes", { reload: false });
  await app.waitFor(`return /Versión 1\\.42 \\(abc42\\)/.test(document.querySelector("#view").innerText)`);
  await app.tap("Buscar actualización");
  await app.waitFor(`return [...document.querySelectorAll("button")].some((b) => b.textContent === "Descargar 1.46 (def46)")`);
  assert.deepEqual(app.errors, []);
});
