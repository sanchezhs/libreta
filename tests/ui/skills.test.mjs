// Handstand holds from video in the Android app: the native pose engine (the Pose
// plugin, scripted here) instead of the browser's WASM. "Elegir vídeos" opens the
// system picker, the plugin's landmarks go through the same detector, and saving
// makes one set per hold plus the hold itself (angles, skeleton) on the server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { canRun, startApp } from "./harness.mjs";
import { video } from "../js/fixtures/pose-frames.mjs";

let app, wid;
before(async () => {
  if (!canRun) return;
  app = await startApp();
  // the timed exercise of the seed becomes the handstand, its type detected per hold
  const r = await fetch(`${app.base}/api/exercises/${app.data.exId("Plancha")}`, { method: "PATCH",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skill: "handstand", skill_variant: null }) });
  assert.ok(r.ok, await r.text());
  await app.open("#/");
  await app.tap("Empezar entreno");
  await app.waitFor(`return location.hash.startsWith("#/w/")`);
  await app.idle();
  wid = await app.eval(`return location.hash.slice(4)`);
});
after(async () => { await app?.close(); });

const card = () => `[data-ex="${app.data.exId("Plancha")}"]`;

/** The plugin's answer for a clip: standing, a 3 s handstand, standing again. */
const clip = () => {
  const frames = video([[1, "up"], [3, "hand"], [1, "up"]]).map(({ t, pts }) => ({ t, pts }));
  return { width: 1080, height: 1920, duration: 5, delegate: "GPU", decoder: "test", frames };
};

test("a picked video is analysed natively and its hold saved as a set", { skip: !canRun }, async () => {
  await app.eval(`window.__mock.Pose = {
    pickVideos: () => ({ videos: [{ uri: "content://test/clip1", name: "clip1.mp4", lastModified: 1, size: 1 }] }),
    analyzeVideo: () => (${JSON.stringify(clip())}),
    thumb: () => ({ url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
  }; return true`);
  await app.clearCalls();
  await app.tap("Analizar vídeos");
  await app.tap("Elegir vídeos");
  await app.waitFor(`return /1 aguante/.test(document.getElementById("sheet").textContent)`);
  const calls = (await app.calls("Pose")).map((c) => c.method);
  assert.ok(calls.includes("pickVideos") && calls.includes("analyzeVideo"), calls.join());
  const analyse = (await app.calls("Pose")).find((c) => c.method === "analyzeVideo").arg;
  assert.deepEqual(analyse, { uri: "content://test/clip1", fps: 10 });
  // no "don't leave the app" warning: the native analysis doesn't stop in the background
  assert.ok(!(await app.exists("No cambies de app")));
  await app.tap("Guardar 1 serie");
  await app.waitFor(`return !document.getElementById("sheet").open`);

  const ex = (await app.serverWorkout(wid)).exercises.find((e) => e.name === "Plancha");
  assert.deepEqual(ex.sets.map((s) => s.seconds), [3]);
  const { holds: list } = await (await fetch(`${app.base}/api/holds?skill=handstand`)).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].video, "clip1");
  assert.equal(list[0].variant, "free");
  assert.equal(list[0].seconds, 2.9);
  assert.ok(list[0].has_pose);
});

test("a cancelled picker changes nothing", { skip: !canRun }, async () => {
  await app.eval(`window.__mock.Pose.pickVideos = () => ({ videos: [] }); return true`);
  await app.clearCalls();
  await app.tap("Analizar vídeos");
  await app.tap("Elegir vídeos");
  await new Promise((r) => setTimeout(r, 300));
  const calls = (await app.calls("Pose")).map((c) => c.method);
  assert.deepEqual(calls, ["pickVideos"]);
  assert.ok(await app.exists("Elegir vídeos"));
});
