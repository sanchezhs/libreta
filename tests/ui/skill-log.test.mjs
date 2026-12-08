// A skill's log (#/skill/<slug>): its holds and failed tries, filtered and sorted, as a
// list or a table, reached from its Progreso card. Holds and a failed try's clip are
// seeded through the API.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canRun, startApp } from "./harness.mjs";

const CLIP = readFileSync(new URL("./fixtures/clip.mp4", import.meta.url));
const today = new Date();
const daysAgo = (n) => new Date(today.getTime() - n * 86400000).toISOString().slice(0, 10);

let app;
async function seed(app) {
  const hold = (id, date, variant, seconds, metrics, start_s) =>
    ({ id, date, skill: "handstand", variant, seconds, video: "v", start_s, end_s: start_s + seconds, metrics });
  const holds = [
    hold("v#1.0", daysAgo(9), "free", 8, { jitter: 2, tilt_deg: -5, shoulder_deg: 170 }, 1),
    hold("v#20.0", daysAgo(2), "free", 12, { jitter: 1, tilt_deg: 2, shoulder_deg: 175 }, 20),
    hold("v#40.0", daysAgo(2), "wall_chest", 25, { jitter: 3, tilt_deg: 1, shoulder_deg: 178 }, 40),
  ];
  const r = await fetch(`${app.base}/api/holds`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ holds }) });
  assert.ok(r.ok, await r.text());
  const q = new URLSearchParams({ kind: "fail", skill: "handstand", video: "v", date: daysAgo(2), start: 8, end: 13, try_start: 9.5, try_end: 11.5 });
  const c = await fetch(`${app.base}/api/clips/${encodeURIComponent("v#f9.5")}?${q}`, { method: "PUT", body: CLIP });
  assert.ok(c.ok, await c.text());
}
before(async () => {
  if (!canRun) return;
  app = await startApp();
  await seed(app);
});
after(async () => { await app?.close(); });

const rows = () => app.eval(`return [...document.querySelectorAll(".log-list li")].map((li) => li.textContent.replace(/\\s+/g, " ").trim())`);
const hash = () => app.eval(`return decodeURIComponent(location.hash)`);

test("the card leads to the log: holds and failed tries by day, newest first", { skip: !canRun }, async () => {
  await app.open("#/progreso");
  await app.idle();
  await app.tap("Pino");
  assert.equal(await app.exists("Revisar aguantes"), false);     // the card no longer lists them
  await app.tap("Aguantes y fallos");
  await app.waitFor(`return location.hash === "#/skill/handstand"`);
  await app.idle();
  const days = await app.eval(`return document.querySelectorAll(".log-day").length`);
  assert.equal(days, 2);
  const r = await rows();
  assert.equal(r.length, 4);
  assert.match(r[0], /Pared.*récord.*25 s/);     // later in the video first
  assert.match(r[1], /Libre.*récord.*12 s/);
  assert.match(r[2], /Fallo.*2 s/);
  assert.match(r[3], /Libre.*récord.*8 s/);       // the first of its type
});

test("filters and sort live in the address, in place; back leaves the screen", { skip: !canRun }, async () => {
  await app.tap("Fallidos");
  assert.equal(await hash(), "#/skill/handstand?kind=fail");
  assert.equal((await rows()).length, 1);
  await app.tap("Aguantes");
  await app.tap("Libre");
  assert.deepEqual((await rows()).map((x) => x.match(/[\d,]+ s/)[0]), ["12 s", "8 s"]);
  await app.eval(`const s = document.querySelector("select[aria-label=Ordenar]"); s.value = "tilt_deg"; s.dispatchEvent(new Event("change")); return true`);
  assert.equal(await hash(), "#/skill/handstand?kind=hold&type=free&sort=tilt_deg");
  assert.deepEqual((await rows()).map((x) => x.match(/[\d,]+ s/)[0]), ["12 s", "8 s"]);   // +2° before −5°
  assert.equal(await app.eval(`return document.querySelectorAll(".log-day").length`), 0);   // not by day: dates on rows
  // a hold's review and back: the same filters
  await app.eval(`document.querySelector(".log-list a").click(); return true`);
  await app.waitFor(`return location.hash.startsWith("#/aguante/")`);
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return decodeURIComponent(location.hash) === "#/skill/handstand?kind=hold&type=free&sort=tilt_deg"`);
  await app.idle();
  assert.equal((await rows()).length, 2);
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return location.hash === "#/progreso"`);
});

test("Tabla: the holds and their metrics", { skip: !canRun }, async () => {
  await app.open("#/skill/handstand?view=table");
  await app.idle();
  const table = await app.eval(`return [...document.querySelectorAll(".log-table tr")].map((tr) => [...tr.children].map((c) => c.textContent))`);
  assert.deepEqual(table[0], ["Fecha", "Tipo", "Aguante", "Inestabilidad", "Inclinación", "Hombro"]);
  assert.equal(table.length, 4);                  // the three holds; no failed try
  assert.equal(await app.exists("Fallidos"), false);
});

test("a failed try plays its clip in a sheet", { skip: !canRun }, async () => {
  await app.open("#/skill/handstand?kind=fail");
  await app.idle();
  await app.eval(`document.querySelector(".log-fail a").click(); return true`);
  await app.waitFor(`const v = document.querySelector("#sheet video"); return !!v && v.readyState >= 1`);
});

test("a narrow phone: the table scrolls in its box, never the screen", { skip: !canRun }, async () => {
  const narrow = await startApp({ width: 340 });
  try {
    await seed(narrow);
    await narrow.open("#/skill/handstand?view=table");
    await narrow.idle();
    const look = () => narrow.eval(`const box = document.querySelector(".log-table .viz-table-scroll"), seg = document.querySelector(".log .seg");
      return { page: document.documentElement.scrollWidth, vw: innerWidth, box: box.scrollWidth > box.clientWidth,
        seg: Math.round(seg.getBoundingClientRect().width), tabs: Math.round(document.querySelector("nav.tabs").getBoundingClientRect().bottom) }`);
    const table = await look();
    assert.equal(table.page, table.vw, JSON.stringify(table));   // nothing wider than the screen
    assert.ok(table.box, "the table is wider than its box, and scrolls in it");
    assert.equal(table.tabs, 915, "the tab bar at the bottom of the screen");
    await narrow.tap("Lista");
    const seg = await narrow.eval(`return Math.round(document.querySelector(".log .seg").getBoundingClientRect().width)`);
    assert.equal(seg, table.seg, "Lista | Tabla keep their size");
  } finally { await narrow.close(); }
});
