// Comparar: two holds of one type on one clock, both from the start of their hold; one
// at a time (the clips here are tall, so it opens on the later one) or both. Holds are seeded through the API with synthetic skeletons and a real
// (tiny, AV1) clip, so the videos really play and can be checked against the clock.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canRun, startApp } from "./harness.mjs";
import { video } from "../js/fixtures/pose-frames.mjs";
import { makeTrack } from "../../app/static/features/skills/analysis/pose.js";

const CLIP = readFileSync(new URL("./fixtures/clip.mp4", import.meta.url));   // 10 s

let app;
// [id, date, variant, seconds standing before, seconds in the handstand, with a clip, filmed wide]
const HOLDS = [
  ["first#1.0", "2026-06-01", "free", 1, 4, true],
  ["mid#2.0", "2026-08-01", "free", 2, 5, false],        // a record, its clip not uploaded
  ["latest#2.0", "2026-11-01", "free", 2, 6, true],
  ["wall#1.0", "2026-07-01", "wall_chest", 1, 9, true],   // alone in its type
  ["back1#1.0", "2026-07-02", "wall_back", 1, 3, false, true],
  ["back2#1.0", "2026-07-09", "wall_back", 1, 4, false, true],
];
const tracks = {};

before(async () => {
  if (!canRun) return;
  app = await startApp();
  const holds = HOLDS.map(([id, date, variant, before, held, , wide]) => {
    const frames = video([[before, "up"], [held, "hand"], [1, "up"]]).map((f) => (wide ? { ...f, w: f.h, h: f.w } : f));
    const pose = makeTrack(frames, before, before + held, { duration: frames.length / 10 });
    tracks[id] = { start: before, t0: pose.t0, length: pose.f.length / pose.fps };
    return { id, date, skill: "handstand", variant, seconds: held, video: id.split("#")[0], start_s: before, end_s: before + held, metrics: {}, pose };
  });
  const r = await fetch(`${app.base}/api/holds`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ holds }) });
  assert.ok(r.ok, await r.text());
  for (const [id, date, , , , clip] of HOLDS.filter((x) => x[5])) {
    const t = tracks[id];
    const q = new URLSearchParams({ kind: "hold", skill: "handstand", video: id.split("#")[0], date, start: t.t0, end: t.t0 + t.length });
    const c = await fetch(`${app.base}/api/clips/${encodeURIComponent(id)}?${q}`, { method: "PUT", body: CLIP });
    assert.ok(c.ok, await c.text());
  }
});
after(async () => { await app?.close(); });

const SHOWN = ".cmp-col:not([hidden]) .rv-stage";   // the picture on screen
const videos = () => app.eval(`return [...document.querySelectorAll(".cmp-grid video")].map((v) => v.currentTime)`);
const ready = () => app.waitFor(`const vs = [...document.querySelectorAll(".cmp-grid video")];
  return vs.length === 2 && vs.every((v) => v.readyState >= 2) && !document.querySelector(".cmp-grid .rv-stage.skeleton")`);

test("the skill card opens the first hold against the latest record, both clips at their hold's start", { skip: !canRun }, async () => {
  await app.open("#/progreso");
  await app.idle();
  await app.tap("Pino");
  await app.tap("Comparar aguantes");
  await app.waitFor(`return location.hash.startsWith("#/comparar/handstand")`);
  await app.idle();
  await ready();
  const captions = await app.eval(`return [...document.querySelectorAll(".cmp-pick")].map((b) => b.textContent)`);
  assert.match(captions[0], /1 jun.*4 s/);
  assert.match(captions[1], /1 nov.*récord.*6 s/);
  // τ = 0: each clip at its own hold's start (1 s into the first one, 1.5 s into the latest)
  const at0 = await videos();
  assert.ok(Math.abs(at0[0] - (tracks["first#1.0"].start - tracks["first#1.0"].t0)) < 0.05, JSON.stringify(at0));
  assert.ok(Math.abs(at0[1] - (tracks["latest#2.0"].start - tracks["latest#2.0"].t0)) < 0.05, JSON.stringify(at0));
  assert.equal(await app.exists("Cara a la pared"), false);    // one wall hold: no type to switch to
});

test("they play together and stay together", { skip: !canRun }, async () => {
  const gap0 = (await videos()).reduce((a, b) => b - a);
  await app.eval(`document.querySelector("[aria-label=Reproducir]").click(); return true`);
  await new Promise((r) => setTimeout(r, 1500));
  await app.eval(`document.querySelector("[aria-label=Pausa]").click(); return true`);
  await new Promise((r) => setTimeout(r, 300));
  const [a, b] = await videos();
  assert.ok(a > 2, `the first clip moved on: ${a}`);
  assert.ok(Math.abs((b - a) - gap0) < 0.1, `the gap between them stays ${gap0}: ${a}, ${b}`);
});

test("another hold of the type replaces one side; without its clip it shows its skeleton", { skip: !canRun }, async () => {
  await app.eval(`document.querySelector(".cmp-pick").click(); return true`);
  await app.waitFor(`return !!document.querySelector("#sheet .hold-list")`);
  const options = await app.eval(`return [...document.querySelectorAll("#sheet .hold-list li")].map((li) => li.textContent)`);
  assert.equal(options.length, 2);                              // the other free ones, not the wall one
  assert.match(options[0], /1 ago.*récord.*5 s/);
  await app.eval(`document.querySelector("#sheet .hold-list a").click(); return true`);
  await app.waitFor(`return decodeURIComponent(location.hash).includes("a=mid#2.0&b=latest#2.0")`);
  await app.idle();
  await app.waitFor(`return document.querySelectorAll(".cmp-grid .rv-stage").length === 2
    && document.querySelector(".cmp-grid .rv-stage").classList.contains("skeleton")
    && !document.querySelectorAll(".cmp-grid .rv-stage")[1].classList.contains("skeleton")`);
});

test("back leaves Comparar, whatever holds you swapped", { skip: !canRun }, async () => {
  // here from Progreso, then one swap (the test above): back goes to Progreso
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return location.hash === "#/progreso"`);
});

test("the hold review offers to compare it with the record", { skip: !canRun }, async () => {
  await app.open(`#/aguante/${encodeURIComponent("first#1.0")}`);
  await app.idle();
  await app.tap("Comparar con otro aguante");
  await app.waitFor(`return decodeURIComponent(location.hash).includes("a=first#1.0")`);
  await app.idle();
  const captions = await app.eval(`return [...document.querySelectorAll(".cmp-pick")].map((b) => b.textContent)`);
  assert.match(captions[1], /1 nov/);                           // the latest record
});

test("full screen: the player over everything and the bars hidden; back or its button leaves it", { skip: !canRun }, async () => {
  // on the comparison opened from the review above
  const hash = await app.eval(`return location.hash`);
  const bars = async () => (await app.calls("SystemBars")).map((c) => c.method);
  const full = () => app.eval(`return !!document.querySelector(".rv-player[data-full]")`);
  await app.clearCalls();
  await app.eval(`document.querySelector("[aria-label='Pantalla completa']").click(); return true`);
  assert.ok(await full());
  assert.deepEqual(await bars(), ["hide"]);
  const h = await app.eval(`return Math.round(document.querySelector("${SHOWN}").getBoundingClientRect().height)`);
  assert.ok(h > 650, `the stage fills the screen: ${h} px of 915`);
  await app.eval(`history.back(); return true`);                // the phone's back
  await app.waitFor(`return !document.querySelector(".rv-player[data-full]")`);
  assert.deepEqual(await bars(), ["hide", "show"]);
  assert.equal(await app.eval(`return location.hash`), hash);   // still here
  await app.eval(`document.querySelector("[aria-label='Pantalla completa']").click(); return true`);
  await app.eval(`document.querySelector("[aria-label='Salir de pantalla completa']").click(); return true`);
  await app.waitFor(`return !document.querySelector(".rv-player[data-full]") && !history.state?.playerFull`);
  assert.equal(await app.eval(`return location.hash`), hash);
});

test("the time bar: dragging pauses and moves both clips, letting go plays on", { skip: !canRun }, async () => {
  await app.open(`#/comparar/handstand?a=${encodeURIComponent("first#1.0")}&b=${encodeURIComponent("latest#2.0")}`);
  await app.idle();
  await ready();
  const state = () => app.eval(`return document.querySelector(".rv-player").dataset.state`);
  const until = (st) => app.waitFor(`return document.querySelector(".rv-player").dataset.state === ${JSON.stringify(st)}`);
  const now = () => app.eval(`return Number(document.querySelector(".rv-scrub").getAttribute("aria-valuenow"))`);
  const { from, to } = await app.eval(`const s = document.querySelector(".rv-scrub");
    return { from: Number(s.getAttribute("aria-valuemin")), to: Number(s.getAttribute("aria-valuemax")) }`);
  await app.eval(`document.querySelector("[aria-label=Reproducir]").click(); return true`);
  await until("playing");
  await app.drag(".rv-scrub", [[0.2, 0.5], [0.4, 0.5], [0.6, 0.5]]);
  const t = await now();
  assert.ok(Math.abs(t - (from + 0.6 * (to - from))) < 0.4, `at 60 % of ${from}…${to}: ${t}`);
  await until("playing");                                         // it was playing: it plays on
  // paused, a drag leaves it paused, both clips where the bar says
  await app.eval(`document.querySelector("[aria-label=Pausa]").click(); return true`);
  await until("paused");
  await app.drag(".rv-scrub", [[0.5, 0.5], [0.3, 0.5]]);
  assert.equal(await state(), "paused");
  await app.waitFor(`return [...document.querySelectorAll(".cmp-grid video")].every((v) => !v.seeking)`);
  const tau = await now(), [a, b] = await videos();
  const at = (id) => tau + tracks[id].start - tracks[id].t0;
  assert.ok(Math.abs(a - at("first#1.0")) < 0.1 && Math.abs(b - at("latest#2.0")) < 0.1, JSON.stringify({ tau, a, b }));
});

test("a tap on a picture plays and pauses", { skip: !canRun }, async () => {
  const until = (st) => app.waitFor(`return document.querySelector(".rv-player").dataset.state === ${JSON.stringify(st)}`);
  await until("paused");
  await app.drag(SHOWN, [[0.5, 0.5]]);
  await until("playing");
  await app.drag(SHOWN, [[0.5, 0.5]]);
  await until("paused");
});

test("full screen, playing: the controls go after 2 s; the first tap only brings them back", { skip: !canRun }, async () => {
  const get = () => app.eval(`const p = document.querySelector(".rv-player"); return [p.dataset.state, p.dataset.controls]`);
  await app.eval(`document.querySelector("[aria-label='Pantalla completa']").click(); return true`);
  await app.drag(SHOWN, [[0.5, 0.5]]);           // play
  assert.deepEqual(await get(), ["playing", "shown"]);
  await app.waitFor(`return document.querySelector(".rv-player").dataset.controls === "hidden"`, 4000);
  await app.drag(SHOWN, [[0.5, 0.5]]);
  assert.deepEqual(await get(), ["playing", "shown"]);             // still playing
  await app.drag(SHOWN, [[0.5, 0.5]]);
  assert.deepEqual(await get(), ["paused", "shown"]);              // now it pauses; paused, they stay
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return !("full" in document.querySelector(".rv-player").dataset)`);
});

test("tall clips: one at a time, the later one first; a swipe shows the other at the same instant", { skip: !canRun }, async () => {
  await app.open(`#/comparar/handstand?a=${encodeURIComponent("first#1.0")}&b=${encodeURIComponent("latest#2.0")}`);
  await app.idle();
  await ready();
  const look = () => app.eval(`return { cols: [...document.querySelectorAll(".cmp-col")].map((c) => !c.hidden),
    on: [...document.querySelectorAll(".cmp-layout button")].map((b) => b.getAttribute("aria-pressed")),
    state: document.querySelector(".rv-player").dataset.state,
    t: document.querySelector(".rv-scrub").getAttribute("aria-valuenow") }`);
  await app.eval(`document.querySelector("[aria-label='Fotograma siguiente']").click(); return true`);
  await app.waitFor(`return document.querySelector(".rv-scrub").getAttribute("aria-valuenow") === "0.1"`);
  const before = await look();
  assert.deepEqual(before.cols, [false, true]);
  assert.deepEqual(before.on, ["false", "true", "false"]);
  // as big as fits with the controls still above the tab bar
  const [stageH, controls, nav] = await app.eval(`return [document.querySelector("${SHOWN}").getBoundingClientRect().height,
    document.querySelector(".rv-controls").getBoundingClientRect().bottom, document.querySelector("nav").getBoundingClientRect().top]`);
  assert.ok(stageH > 400 && controls <= nav, JSON.stringify({ stageH, controls, nav }));
  await app.drag(SHOWN, [[0.8, 0.5], [0.5, 0.52], [0.2, 0.5]]);   // right to left
  const after = await look();
  assert.deepEqual(after.cols, [true, false]);
  assert.deepEqual(after.on, ["true", "false", "false"]);
  assert.equal(after.t, before.t);                                 // same instant
  assert.equal(after.state, "paused");                             // a swipe isn't a tap
  await app.tap("Después");
  assert.deepEqual((await look()).cols, [false, true]);
});

test("Juntos: both side by side, and it stays chosen", { skip: !canRun }, async () => {
  await app.tap("Juntos");
  const boxes = () => app.eval(`return [...document.querySelectorAll(".cmp-grid .rv-stage")].map((s) => { const r = s.getBoundingClientRect(); return [r.left, r.top, r.width]; })`);
  const [[x0, y0, w0], [x1, y1]] = await boxes();
  assert.ok(w0 > 0 && x1 > x0 && Math.abs(y1 - y0) < 2, JSON.stringify(await boxes()));
  await app.open(`#/comparar/handstand?a=${encodeURIComponent("mid#2.0")}&b=${encodeURIComponent("latest#2.0")}`);
  await app.idle();
  await app.waitFor(`return document.querySelector(".cmp-grid")?.dataset.layout === "both"`);
});

test("wide clips: both by default, one above the other", { skip: !canRun }, async () => {
  await app.eval(`sessionStorage.removeItem("libreta.compare.layout"); return true`);
  await app.open(`#/comparar/handstand?tipo=wall_back`);
  await app.idle();
  await app.waitFor(`const g = document.querySelector(".cmp-grid"); return g?.dataset.layout === "both" && g.dataset.dir === "rows"`);
  const [a, b] = await app.eval(`return [...document.querySelectorAll(".cmp-grid .rv-stage")].map((s) => { const r = s.getBoundingClientRect(); return [r.left, r.top, r.width]; })`);
  assert.ok(b[1] > a[1] && Math.abs(b[0] - a[0]) < 2 && a[2] > 300, JSON.stringify([a, b]));
});
