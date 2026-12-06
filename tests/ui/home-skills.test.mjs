// Inicio: a card per skill with data (best this week, typical, success, weekly bests)
// and "Practicar", which goes to today's workout, adds the skill's exercise to it and
// opens the live camera.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
before(async () => {
  if (!canRun) return;
  app = await startApp();
  const today = iso(new Date());
  const hold = (id, seconds, variant = "free") => ({ id, date: today, skill: "handstand", variant, seconds, video: "v1", start_s: 1, end_s: 1 + seconds });
  const r = await fetch(`${app.base}/api/holds`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ holds: [hold("a", 4.2), hold("b", 6.8), hold("c", 30, "wall_chest")],
      attempts: [{ skill: "handstand", video: "v1", date: today, attempts: 8, holds: 3 }] }) });
  assert.ok(r.ok);
});
after(async () => { await app?.close(); });

test("Inicio shows each skill at a glance", { skip: !canRun }, async () => {
  await app.open("#/");
  await app.idle();
  await app.waitFor(`return !!document.querySelector(".skill-home")`);
  const card = await app.eval(`const c = document.querySelector(".skill-home");
    return { title: c.querySelector(".skill-home-name").textContent, inProgress: !!c.closest(".card")?.querySelector("h3")?.textContent.includes("Progresión"),
      stats: [...c.querySelectorAll(".skill-stat")].map((s) => [...s.children].map((x) => x.textContent)),
      practise: [...c.querySelectorAll("button")].map((b) => b.textContent) }`);
  assert.equal(card.title, "Pino");
  assert.ok(card.inProgress);                       // at the foot of "Progresión"
  assert.deepEqual(card.stats, [
    ["Esta semana", "6,8 s", "mejor libre"],    // free: the wall hold doesn't count
    ["Típico", "5,5 s", "4 semanas"],
    ["Éxito", "38 %", "3 de 8"],
  ]);
  assert.deepEqual(card.practise, ["Practicar ›"]);   // the app (the camera is native)
});

test("Practicar starts today's workout with the skill's exercise and opens the camera", { skip: !canRun }, async () => {
  await app.eval(`window.__mock.Pose = { addListener: () => ({ remove() {} }), startLive: () => ({ min: 1, max: 1, zoom: 1 }) }; return true`);
  await app.tap("Practicar ›");
  await app.waitFor(`return location.hash.startsWith("#/w/")`);
  await app.waitFor(`return !!document.querySelector(".live")`, 8000);
  const wid = await app.eval(`return location.hash.slice(4)`);
  await app.eval(`history.back(); return true`);   // close the camera
  await app.waitFor(`return !document.querySelector(".live")`);
  const w = await app.serverWorkout(wid);
  assert.equal(w.name, "Torso");                    // today's routine day, not a free workout
  const pino = w.exercises.find((e) => e.name === "Pino");
  assert.ok(pino, w.exercises.map((e) => e.name).join());
  assert.equal(pino.skill, "handstand");
  // the next time it's the same exercise, not a new one
  const { exercises } = await (await fetch(`${app.base}/api/routine`)).json();
  assert.equal(exercises.filter((e) => e.skill === "handstand").length, 1);
});
