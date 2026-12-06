// The app's frame (points 9 and 12 of the UI/UX report): tabs with icons, an arrow
// and a title instead of "‹ Inicio", and Inicio painted at once from the copy saved
// on the phone, then refreshed from the server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

test("tabs have an icon and a label; the active one is marked", { skip: !canRun }, async () => {
  await app.open("#/historial");
  const tabs = await app.eval(`return [...document.querySelectorAll(".tabs a")].map((a) =>
    [a.querySelector("svg") ? "icon" : "", a.innerText.trim(), a.getAttribute("aria-current")])`);
  assert.deepEqual(tabs, [["icon", "Inicio", null], ["icon", "Progreso", null], ["icon", "Historial", "page"], ["icon", "Rutina", null]]);
});

test("inner screens: an arrow back and the screen's title", { skip: !canRun }, async () => {
  await app.open("#/");
  assert.equal(await app.text("#topbar-left"), "Libreta");
  await app.tap(".gear");
  await app.idle();
  assert.equal(await app.text("#topbar-left"), "Ajustes");
  assert.equal(await app.eval(`return document.querySelector(".topbar .back").getAttribute("aria-label")`), "Volver a Inicio");
  await app.tap(".topbar .back");
  await app.waitFor(`return location.hash === "#/" || location.hash === ""`);
});

test("Inicio paints at once from the saved copy, then from the server", { skip: !canRun }, async () => {
  await app.open("#/");   // the app has now saved /api/home
  // A server that never answers: the saved Inicio must show anyway, marked as saved.
  await app.eval(`window.__realFetch = window.fetch;
    window.fetch = (url, o) => String(url).includes("/api/home") ? new Promise(() => {}) : window.__realFetch(url, o);
    location.hash = "#/historial"; return true`);
  await app.idle();
  await app.eval(`location.hash = "#/"; return true`);
  await app.waitFor(`return document.querySelector("#view").dataset.saved === "1"`, 1000);
  assert.match(await app.text(), /Torso/);
  // The server answers: the real Inicio replaces it.
  await app.eval(`window.fetch = window.__realFetch; location.hash = "#/historial"; return true`);
  await app.idle();
  await app.eval(`location.hash = "#/"; return true`);
  await app.idle();
  assert.match(await app.text(), /Torso/);
  assert.deepEqual(app.errors, []);
});

test("without a saved copy (the browser) Inicio waits for the server as before", { skip: !canRun }, async () => {
  const web = await startApp({ native: false });
  try {
    await web.open("#/");
    assert.equal(await web.eval(`return localStorage.getItem("libreta.get:/api/home")`), null);
    assert.match(await web.text(), /Torso/);
  } finally { await web.close(); }
});

test("the tabs hide while the keyboard is up, and come back after", { skip: !canRun }, async () => {
  const kb = await startApp({ height: 800 });
  try {
    await kb.open("#/rutina");
    await kb.tap("+ Añadir día");
    const tabsHidden = () => kb.eval(`return getComputedStyle(document.querySelector(".tabs")).visibility === "hidden"`);
    await kb.eval(`document.querySelector('input[aria-label="Nombre del día"]').focus(); return 1`);
    assert.equal(await tabsHidden(), false);                       // focused, no keyboard yet
    await kb.resize(800 - 300);                                     // the keyboard takes 300 px
    await kb.waitFor(`return document.body.classList.contains("keyboard")`);
    assert.equal(await tabsHidden(), true);
    await kb.resize(800);                                           // keyboard down
    await kb.waitFor(`return !document.body.classList.contains("keyboard")`);
    await kb.eval(`document.activeElement.blur(); return 1`);
    await kb.resize(500);                                           // smaller window, nothing focused
    assert.equal(await kb.eval(`return document.body.classList.contains("keyboard")`), false);
  } finally { await kb.close(); }
});
