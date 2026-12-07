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

// ---- live: the camera's frames come as "pose" events (scripted here, 30 a second) ----
const SESSION = [[1, "up"], [1, "hand", { split: 0.15 }], [3, "hand"], [1, "up"], [2, "hand"], [1, "up"]];
const VIDEO = { uri: "content://media/video/7", name: "libreta_20261206_120000.mp4", duration: 9 };

async function liveMock() {
  await app.eval(`window.__poseL = {};
    window.__mock.Pose = {
      addListener: (ev, fn) => { window.__poseL[ev] = fn; return { remove() { delete window.__poseL[ev]; } }; },
      startLive: () => ({ min: 0.6, max: 10, zoom: 1 }), pauseRecording: () => ({}), resumeRecording: () => ({}), setZoom: (a) => ({ min: 0.6, max: 10, zoom: a.zoom }), record: () => ({}),
      stopLive: () => ({ video: ${JSON.stringify(VIDEO)} }),
      thumb: () => ({ url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
    }; return true`);
}
/** Send frames to the live screen; returns the status line and timer seen at the end. */
const emit = (frames) => app.eval(`for (const f of ${JSON.stringify(frames)}) window.__poseL.pose({ ...f, rec: true, mirrored: false });
  await new Promise((r) => requestAnimationFrame(r));
  return { status: document.querySelector(".live-status").textContent, timer: document.querySelector(".live-timer").textContent,
    chips: [...document.querySelectorAll(".live-chip")].map((c) => c.textContent) }`);

test("live: Empezar records, holds are counted as they happen, Terminar saves them", { skip: !canRun }, async () => {
  await liveMock();
  await app.clearCalls();
  await app.tap("En directo");
  await app.waitFor(`return document.documentElement.classList.contains("live-on") && !document.querySelector(".live-shutter").disabled`);
  assert.deepEqual((await app.calls("Pose")).filter((c) => c.method === "startLive").map((c) => c.arg), [{ lens: "back", zoom: 1, bitrate: 10000000 }]);
  // the ultra-wide lens (0.6×), chosen before starting and remembered for next time
  assert.deepEqual(await app.eval(`return [...document.querySelectorAll(".live-zoom-btn")].map((b) => [b.textContent, b.classList.contains("on")])`),
    [["0,6×", false], ["1×", true]]);
  await app.tap("0,6×");
  assert.deepEqual((await app.calls("Pose")).filter((c) => c.method === "setZoom").map((c) => c.arg), [{ zoom: 0.6 }]);
  assert.equal(await app.eval(`return JSON.parse(localStorage.getItem("libreta.live.v1")).zoom.back`), 0.6);
  await app.tap(".live-shutter");
  await app.waitFor(`return document.querySelector(".live-shutter").getAttribute("aria-label") === "Terminar vídeo"`);
  assert.deepEqual((await app.calls("Pose")).filter((c) => c.method === "record").map((c) => c.arg), [{ folder: "Movies/Libreta" }]);

  const frames = video(SESSION, 30);
  const mid = await emit(frames.filter((f) => f.t < 4));            // in the middle of the first hold
  assert.equal(mid.status, "Aguantando");
  assert.equal(mid.timer, "1,9 s");
  const end = await emit(frames.filter((f) => f.t >= 4));
  // each hold with how it went: its lean (0°: the test body is straight up); no
  // steadiness yet, there is no history of this type to compare with
  assert.deepEqual(end.chips, ["2,9 s · 0°", "1,9 s · 0°"]);
  assert.equal(await app.eval(`return document.querySelector(".live-tally").textContent`), "2 intentos · 2 aguantes");

  await app.tap(".live-shutter");
  await app.waitFor(`return /2 aguantes/.test(document.getElementById("sheet")?.textContent || "")`);
  assert.ok(!(await app.eval(`return document.documentElement.classList.contains("live-on") || !!document.querySelector(".live")`)));
  await app.tap("Guardar 2 series");
  await app.waitFor(`return !document.getElementById("sheet").open`);
  const { holds } = await (await fetch(`${app.base}/api/holds?video=libreta_20261206_120000`)).json();
  // the same holds as the video analysis of these frames (2-4.9 s, 6-7.9 s)
  assert.deepEqual(holds.map((hd) => [hd.start_s, hd.seconds, hd.has_pose]), [[2, 2.9, true], [6, 1.9, true]]);
  const { attempts } = await (await fetch(`${app.base}/api/holds?video=libreta_20261206_120000`)).json();
  assert.deepEqual(attempts.map((a) => [a.attempts, a.holds]), [[2, 2]]);
  const ex = (await app.serverWorkout(wid)).exercises.find((e) => e.name === "Plancha");
  assert.equal(ex.sets.length, 3);   // the hold from the file test, and these two
  const keep = (await app.calls("KeepAwake")).map((c) => c.method);
  assert.deepEqual(keep, ["keepAwake", "allowSleep"]);
});

test("live: going back while recording finishes and keeps the holds", { skip: !canRun }, async () => {
  await liveMock();
  await app.clearCalls();
  await app.tap("En directo");
  await app.waitFor(`return !document.querySelector(".live-shutter")?.disabled`);
  assert.deepEqual((await app.calls("Pose")).find((c) => c.method === "startLive").arg, { lens: "back", zoom: 0.6, bitrate: 10000000 });
  await app.tap(".live-shutter");
  await app.waitFor(`return document.querySelector(".live-shutter").getAttribute("aria-label") === "Terminar vídeo"`);
  await emit(video([[1, "up"], [3, "hand"], [1, "up"]], 30));
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return /1 aguante/.test(document.getElementById("sheet")?.textContent || "")`);
  await app.tap("Cancelar");
});

test("Ajustes: where live videos go, a listed folder or one typed", { skip: !canRun }, async () => {
  const folder = () => app.eval(`return JSON.parse(localStorage.getItem("libreta.live.v1") || "{}").folder ?? null`);
  await app.open("#/ajustes");
  await app.idle();
  const card = `section:has(h2)`;
  const sel = `select:has(option[value="DCIM/Camera"])`;
  assert.ok(await app.eval(`return [...document.querySelectorAll("h2")].some((e) => e.textContent === "Vídeos en directo")`));
  await app.eval(`const s = document.querySelector('${sel}'); s.value = "DCIM/Camera"; s.dispatchEvent(new Event("change")); return true`);
  assert.equal(await folder(), "DCIM/Camera");
  // another folder: typed, then cleaned up to one Android accepts
  await app.eval(`const s = document.querySelector('${sel}'); s.value = ""; s.dispatchEvent(new Event("change")); return true`);
  await app.fill(`${card} input[placeholder="Movies/Pino"]`, "pino/2026");
  assert.equal(await folder(), "Movies/pino/2026");
  assert.equal(await app.eval(`return document.querySelector('input[placeholder="Movies/Pino"]').value`), "Movies/pino/2026");

  // the next live video goes there
  await app.open(`#/w/${wid}`);
  await app.idle();
  await liveMock();
  await app.clearCalls();
  await app.tap("En directo");
  await app.waitFor(`return !document.querySelector(".live-shutter")?.disabled`);
  await app.tap(".live-shutter");
  await app.waitFor(`return document.querySelector(".live-shutter").getAttribute("aria-label") === "Terminar vídeo"`);
  assert.deepEqual((await app.calls("Pose")).find((c) => c.method === "record").arg, { folder: "Movies/pino/2026" });
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return !document.querySelector(".live")`);
});

test("live: pause leaves out what happens meanwhile, as the video does", { skip: !canRun }, async () => {
  await app.open(`#/w/${wid}`);
  await app.idle();
  await liveMock();
  await app.clearCalls();
  await app.tap("En directo");
  await app.waitFor(`return !document.querySelector(".live-shutter")?.disabled`);
  assert.ok(await app.eval(`return document.querySelector(".live-pause").hidden`));   // only while recording
  await app.tap(".live-shutter");
  await app.waitFor(`return document.querySelector(".live-shutter").getAttribute("aria-label") === "Terminar vídeo"`);
  await emit(video([[1, "up"]], 30));
  await app.tap(".live-pause");
  await app.waitFor(`return document.querySelector(".live").classList.contains("paused")`);
  assert.equal(await app.eval(`return document.querySelector(".live-status").textContent`), "En pausa");
  assert.equal(await app.eval(`return document.querySelector(".live-pause").getAttribute("aria-label")`), "Seguir");
  // while paused the camera says rec: false; a hold then is not in the video, nor counted
  await app.eval(`for (const f of ${JSON.stringify(video([[3, "hand"]], 30))}) window.__poseL.pose({ ...f, rec: false, mirrored: false }); return true`);
  assert.deepEqual(await app.eval(`return [...document.querySelectorAll(".live-chip")].length`), 0);
  await app.tap(".live-pause");
  await app.waitFor(`return !document.querySelector(".live").classList.contains("paused")`);
  const methods = (await app.calls("Pose")).map((c) => c.method).filter((m) => /Recording$/.test(m));
  assert.deepEqual(methods, ["pauseRecording", "resumeRecording"]);
  await app.tap(".live-shutter");
  await app.waitFor(`return !document.querySelector(".live")`);   // nothing counted: a toast, no sheet
  assert.ok(!(await app.eval(`return document.getElementById("sheet")?.open || false`)));
});

test("Ajustes: the live camera and its quality", { skip: !canRun }, async () => {
  await app.open("#/ajustes");
  await app.idle();
  const pick = (value) => app.eval(`const s = [...document.querySelectorAll("select")].find((x) => x.querySelector('option[value="${value}"]'));
    s.value = "${value}"; s.dispatchEvent(new Event("change")); return true`);
  await pick("front");
  await pick("low");
  assert.deepEqual(await app.eval(`const s = JSON.parse(localStorage.getItem("libreta.live.v1")); return [s.lens, s.quality]`), ["front", "low"]);
  await app.open(`#/w/${wid}`);
  await app.idle();
  await liveMock();
  await app.clearCalls();
  await app.tap("En directo");
  await app.waitFor(`return !document.querySelector(".live-shutter")?.disabled`);
  assert.deepEqual((await app.calls("Pose")).find((c) => c.method === "startLive").arg, { lens: "front", zoom: 1, bitrate: 5000000 });
  assert.ok(!(await app.exists("Cambiar cámara")));
  await app.eval(`history.back(); return true`);
  await app.waitFor(`return !document.querySelector(".live")`);
});

test("live: the type can be chosen, before or while recording, for the holds that follow", { skip: !canRun }, async () => {
  await app.open(`#/w/${wid}`);
  await app.idle();
  await liveMock();
  await app.eval(`window.__mock.Pose.stopLive = () => ({ video: { uri: "content://media/video/8", name: "libreta_20261206_130000.mp4", duration: 9 } }); return true`);
  await app.tap("En directo");
  await app.waitFor(`return !document.querySelector(".live-shutter")?.disabled`);
  const on = () => app.eval(`return document.querySelector(".live-mode.on").textContent`);
  assert.equal(await on(), "Auto");                    // optional: detected unless chosen
  await app.tap(".live-mode[data-v='wall_chest']");
  assert.equal(await on(), "Pared");
  await app.tap(".live-shutter");
  await app.waitFor(`return document.querySelector(".live-shutter").getAttribute("aria-label") === "Terminar vídeo"`);
  const frames = video(SESSION, 30);
  await emit(frames.filter((f) => f.t < 5.5));          // the first hold, at the wall
  await app.tap(".live-mode[data-v='free']");            // then away from it
  await emit(frames.filter((f) => f.t >= 5.5));
  await app.tap(".live-shutter");
  await app.waitFor(`return /2 aguantes/.test(document.getElementById("sheet")?.textContent || "")`);
  await app.tap("Guardar 2 series");
  await app.waitFor(`return !document.getElementById("sheet").open`);
  const { holds } = await (await fetch(`${app.base}/api/holds?video=libreta_20261206_130000`)).json();
  assert.deepEqual(holds.map((hd) => hd.variant), ["wall_chest", "free"]);
});

test("Progreso: the skill's success rate, from the tries saved with each video", { skip: !canRun }, async () => {
  // a video with tries and no hold counts too
  await fetch(`${app.base}/api/holds`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ holds: [], attempts: [{ skill: "handstand", video: "fallos", date: new Date().toISOString().slice(0, 10), attempts: 4, holds: 0 }] }) });
  await app.open("#/progreso");
  await app.idle();
  await app.tap("Pino");   // its section
  const tile = await app.eval(`const t = [...document.querySelectorAll(".tile")].find((x) => x.firstChild.textContent === "Éxito");
    return t && [...t.children].map((c) => c.textContent)`);
  // the file (1 of 1), the two live videos (2 of 2 each) and this one (0 of 4)
  assert.deepEqual(tile, ["Éxito", "56 %", "5 de 9 intentos"]);
});

// last: it adds a hold and tries, which the counts above don't expect
test("each hold and failed try becomes a clip on the server, and the phone's copy goes", { skip: !canRun }, async () => {
  // a 1 s try that comes down (a failure), then a 3 s hold
  const frames = video([[1, "up"], [1, "hand"], [1, "up"], [3, "hand"], [1, "up"]]).map(({ t, pts }) => ({ t, pts }));
  // what the phone's cut gives: enough of an MP4 for the server's check
  const mp4 = `data:video/mp4;base64,${Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypisom", "latin1"), Buffer.alloc(4000)]).toString("base64")}`;
  await app.open(`#/w/${wid}`);
  await app.eval(`window.__mock.Pose = {
    pickVideos: () => ({ videos: [{ uri: "content://test/clip2", name: "clip2.mp4", lastModified: 1765000000000, size: 1 }] }),
    analyzeVideo: () => (${JSON.stringify({ width: 1080, height: 1920, duration: 7, delegate: "GPU", decoder: "test", frames })}),
    thumb: () => ({ url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
    clip: (a) => ({ name: a.name, path: "${mp4}", bytes: 4012, existed: false }),
    deleteClip: () => ({}),
  }; return true`);
  await app.clearCalls();
  await app.tap("Analizar vídeos");
  await app.tap("Elegir vídeos");
  await app.waitFor(`return /1 aguante/.test(document.getElementById("sheet").textContent)`);
  assert.ok(!(await app.exists("Recortar en la galería")));     // no option: always in the app
  await app.tap("Guardar 1 serie");
  await app.waitFor(`return !document.getElementById("sheet").open`);

  const calls = await app.calls("Pose");
  const cut = calls.filter((c) => c.method === "clip").map((c) => c.arg);
  assert.equal(cut.length, 2, JSON.stringify(cut));
  const [hold, fail] = cut;
  assert.ok(/^clip2_3\.\d\.mp4$/.test(hold.name) && hold.uri === "content://test/clip2" && hold.start < 3 && hold.end > 6, JSON.stringify(hold));
  assert.ok(/^clip2_f1\.\d\.mp4$/.test(fail.name) && fail.start >= 0 && fail.end > 2, JSON.stringify(fail));
  assert.deepEqual(calls.filter((c) => c.method === "deleteClip").map((c) => c.arg.name), [hold.name, fail.name]);
  assert.equal(await app.eval(`return localStorage.getItem("libreta.clips.pending.v1")`), "{}");

  const { clips } = await (await fetch(`${app.base}/api/clips?skill=handstand`)).json();
  assert.deepEqual(clips.map((c) => [c.kind, c.bytes]), [["fail", 4012], ["hold", 4012]]);
  const h = clips.find((c) => c.kind === "hold"), f = clips.find((c) => c.kind === "fail");
  assert.equal(h.hold_id, h.id);
  assert.ok(f.try_start >= 1 && f.try_end <= 2.2, JSON.stringify(f));

  // the hold's review plays its clip, no gallery needed
  await app.open(`#/aguante/${encodeURIComponent(h.id)}`);
  await app.waitFor(`return !!document.querySelector(".rv-stage video")?.getAttribute("src")`);
  const src = await app.eval(`return document.querySelector(".rv-stage video").getAttribute("src")`);
  assert.equal(src, `${app.base}/api/clips/${encodeURIComponent(h.id)}/video`);
});
