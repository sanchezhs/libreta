// The rest timer is optional: off unless chosen, and even when on it starts by hand
// unless "Empezar solo" is ticked. Logging sets never requires it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";

let app;
before(async () => { if (canRun) app = await startApp(); });
after(async () => { await app?.close(); });

const bar = () => app.eval(`const b = document.querySelector(".rest-bar"); return b && !b.hidden ? b.className + " " + b.innerText : "hidden"`);
// "+ Serie" opens the number pad, which covers the bar while typing: add and close it
const addSet = async () => { await app.tap("+ Serie"); await app.tap(".pad [data-key='done']"); };
const setRest = (patch) => app.eval(`const m = await import("/static/features/workout/rest/rest.js"); m.setRestSettings(${JSON.stringify(patch)}); return m.restSettings()`);

test("off by default: no bar, logging sets starts nothing", { skip: !canRun }, async () => {
  await app.open("#/");
  await app.tap("Empezar entreno");
  await app.idle();
  assert.equal(await bar(), "hidden");
  await addSet();
  assert.equal(await bar(), "hidden");
});

test("with a length chosen, it is offered but starts by hand", { skip: !canRun }, async () => {
  const s = await setRest({ secs: 90 });
  assert.equal(s.auto, false);
  assert.match(await bar(), /idle.*Empezar 1:30/s);
  await addSet();                                  // logging a set doesn't start it
  assert.match(await bar(), /idle/);
  await app.tap(".rest-bar button");                         // "Empezar 1:30"
  assert.match(await bar(), /running.*1:(29|30)/s);
  await app.tap("Saltar");
  assert.match(await bar(), /idle/);
});

test("with \"Empezar solo\" ticked, logging a set starts it", { skip: !canRun }, async () => {
  await setRest({ auto: true });
  await addSet();
  assert.match(await bar(), /running/);
  await app.tap("Saltar");
  await setRest({ secs: 0, auto: false });
  assert.equal(await bar(), "hidden");
  assert.deepEqual(app.errors, []);
});
