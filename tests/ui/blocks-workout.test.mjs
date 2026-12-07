// Training blocks, phase 3, in the workout: each exercise shows the block's range
// (main lift or accessory) and the weight for its top set; when last time reached
// the top of the range, the first set comes pre-filled with the new weight.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app, ex;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = new Date(); today.setHours(12, 0, 0, 0);
const monday = new Date(today); monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
const daysAgo = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return iso(d); };
const call = async (method, path, body) => {
  const r = await fetch(app.base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  assert.ok(r.ok, `${method} ${path}: ${r.status} ${await r.clone().text()}`);
  return r.json();
};
const card = (name) => `[data-ex="${ex[name]}"]`;

before(async () => {
  if (!canRun) return;
  app = await startApp();
  await call("PUT", "/api/settings", { deload_every_weeks: 0 });
  const { days, exercises } = await call("GET", "/api/routine");
  ex = Object.fromEntries(exercises.map((e) => [e.name, e.id]));
  // a normal session 3 days ago: Press banca 12 × 60 (top of 8-12), Remo 10 × 50 (inside 10-15)
  const put = (i, name, reps, kg) => ({ op: "put", id: `p${name}${i}`, ts: 2,
    data: { workout_id: "prev", exercise_id: ex[name], position: i, reps, seconds: null, weight_kg: kg } });
  await call("POST", "/api/sync", { ops: [
    { op: "start", id: "prev", ts: 1, data: { date: daysAgo(3), routine_day_id: days[0].id } },
    put(0, "Press banca", 12, 60), put(1, "Press banca", 9, 60), put(0, "Remo", 10, 50), put(1, "Remo", 9, 50),
    { op: "finish", id: "finish:prev", ts: 9, data: { workout_id: "prev" } }] });
  await call("POST", "/api/blocks", { name: "Hipertrofia", start_date: iso(monday), weeks: 5, deload_last: true,
    reps_main: "8-12", reps_acc: "10-15", rir: "0-2", goals: [{ exercise_id: ex["Press banca"], weight_kg: 65, reps: 10 }] });
});
after(async () => { await app?.close(); });

test("each exercise shows the block's range and the weight for its top set", { skip: !canRun }, async () => {
  await app.open("#/");
  await app.idle();
  await app.tap("Empezar entreno");
  await app.waitFor(`return location.hash.startsWith("#/w/") && !!document.querySelector('${card("Press banca")}')`);
  await app.idle();
  const press = await app.text(card("Press banca"));
  assert.match(press, /Principal · 8-12 reps · RIR 0-2/);
  assert.match(press, /Sube a 62,5 kg/);
  assert.match(press, /12 reps con 60 kg: llegaste al tope de 8-12/);
  const remo = await app.text(card("Remo"));
  assert.match(remo, /Accesorio · 10-15 reps/);
  assert.match(remo, /Mantén 50 kg y busca 11 reps/);
});

test("the top set comes with the new weight; the next follows last time", { skip: !canRun }, async () => {
  await app.tap(`${card("Press banca")} .add-sets button`);
  const first = await app.eval(`return [...document.querySelectorAll('${card("Press banca")} .set input')].map((i) => i.value)`);
  assert.deepEqual(first, ["12", "62,5"]);
  await app.eval(`document.querySelector(".pad [data-key=done]")?.click(); return true`);
  await app.tap(`${card("Remo")} .add-sets button`);
  const remo = await app.eval(`return [...document.querySelectorAll('${card("Remo")} .set input')].map((i) => i.value)`);
  assert.deepEqual(remo, ["10", "50"]);                         // keep: same weight as last time
});
