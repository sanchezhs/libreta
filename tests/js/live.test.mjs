// Run with: node --test tests/js
// The live counter: camera frames in, where you are and the hold so far out; the
// holds it saves are exactly what the video analysis finds in the same frames.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as handstand from "../../app/static/features/skills/analysis/handstand.js";
import { liveTracker } from "../../app/static/features/skills/analysis/live.js";
import { video } from "./fixtures/pose-frames.mjs";

const SESSION = [[1, "up"], [1, "hand", { split: 0.15 }], [3, "hand"], [1, "up"], [2, "hand"], [1, "up"]];

const run = (frames) => {
  const tr = liveTracker(handstand);
  return { tr, out: frames.map((f) => tr.push(f)) };
};

test("the saved holds are detectHolds() of the same frames", () => {
  const frames = video(SESSION);
  const { tr } = run(frames);
  assert.deepEqual(tr.finish(), handstand.detectHolds(frames));
  assert.equal(tr.finish().length, 2);
});

test("camera frames at 30 a second are kept at 10, as the detector expects", () => {
  const { tr, out } = run(video(SESSION, 30));
  const gaps = tr.frames.slice(1).map((f, i) => f.t - tr.frames[i].t);
  assert.ok(gaps.every((g) => g > 0.06 && g < 0.14), "about 0.1 s apart");
  assert.equal(tr.frames.length, Math.round(tr.frames.at(-1).t * 10) + 1);   // one per slot, none missing
  assert.equal(out.filter((o) => o === null).length, out.length - tr.frames.length);
  const at10 = handstand.detectHolds(video(SESSION));
  assert.deepEqual(tr.finish().map((h) => [h.start, h.seconds]), at10.map((h) => [h.start, h.seconds]));
});

test("the state follows the body: out, the kick-up, the hold", () => {
  const { out } = run(video(SESSION));
  const at = (t) => out.find((o) => o && Math.abs(o.t - t) < 1e-6);
  assert.equal(at(0.5).state, "out");
  assert.equal(at(1.5).state, "position");    // split legs: upside down, not a hold yet
  assert.equal(at(3).state, "hold");
  assert.equal(at(3).hold, 1);                 // the hold started at 2 s
  assert.equal(at(5.5).state, "out");
});

test("a hold is announced once it counts, and its end with its length", () => {
  const { out } = run(video(SESSION));
  const events = out.filter((o) => o?.event).map((o) => [o.event, o.t, o.ended]);
  assert.deepEqual(events, [["start", 3.5, 0], ["end", 5.3, 2.9], ["start", 7.5, 0], ["end", 8.3, 1.9]]);
});

test("a short balance that doesn't count is never announced", () => {
  const { out } = run(video([[1, "up"], [1, "hand"], [2, "up"]]));
  assert.deepEqual(out.filter((o) => o?.event), []);
  assert.ok(out.some((o) => o?.state === "hold" && !o.counts));
});

test("a hold still going when you stop is saved", () => {
  const frames = video([[1, "up"], [3, "hand"]]);
  const { tr, out } = run(frames);
  assert.equal(out.at(-1).hold, 2.9);
  assert.deepEqual(tr.finish().map((h) => [h.start, h.seconds]), [[1, 2.9]]);
});

test("a few lost frames inside a hold don't end it", () => {
  const frames = video([[1, "up"], [4, "hand"], [1, "up"]]);
  for (const k of [25, 26]) frames[k] = { ...frames[k], pts: null };   // the pose lost for 0.2 s
  const { out } = run(frames);
  assert.deepEqual(out.filter((o) => o?.event).map((o) => o.event), ["start", "end"]);
});

test("tries are counted, held or not; a kick-up that comes straight down is not one", () => {
  const frames = video([[1, "up"], [1, "hand", { split: 0.15 }], [1, "up"], [0.3, "hand", { split: 0.15 }], [1, "up"], [3, "hand"], [1, "up"]]);
  assert.deepEqual(handstand.attempts(frames).map((a) => a.start), [1, 3.3 + 1]);   // 1 s down; the 0.3 s one doesn't count
  const { tr } = run(frames);
  assert.equal(tr.attempts(), 2);
  assert.equal(tr.finish().length, 1);
});

test("when a hold ends, it comes measured as the analysis measures it", () => {
  const { out } = run(video(SESSION));
  const ends = out.filter((o) => o?.event === "end");
  assert.deepEqual(ends.map((o) => [o.last.start, o.last.seconds]), [[2, 2.9], [6, 1.9]]);
  assert.ok("tilt_deg" in ends[0].last.metrics && "jitter" in ends[0].last.metrics);
});
