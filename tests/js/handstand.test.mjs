// Run with: node --test tests/js
// The detector was checked against the 171 holds of the offline analysis (identical
// results); these synthetic cases keep its rules from changing by accident.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectHolds } from "../../app/static/analysis/handstand.js";

// A side-on body as 33 landmarks. y grows downward; x is the same for every joint
// except where noted, so the body is a vertical line.
function frame(t, pose, { lean = 0, split = 0, fingers = 0.01 } = {}) {
  const pts = Array.from({ length: 33 }, () => [0.5, 0.5, 0.9]);
  const set = (js, y, dx = 0) => js.forEach((j) => { pts[j] = [0.5 + dx, y, 0.9]; });
  if (pose === "up") {           // standing
    set([11, 12], 0.3); set([13, 14], 0.4); set([15, 16], 0.5); set([23, 24], 0.55); set([27, 28], 0.9);
  } else {                       // handstand: hands down, feet up
    set([15, 16], 0.85); set([19, 20], 0.86, fingers); set([13, 14], 0.75); set([11, 12], 0.65);
    set([23, 24], 0.42, lean / 2); set([25, 26], 0.3, lean * 0.75); set([27, 28], 0.15, lean);
    if (split) { pts[27] = [0.5 + split, 0.3, 0.9]; pts[28] = [0.5 - split, 0.3, 0.9]; }
  }
  return { t, w: 1080, h: 1920, pts };
}
const video = (parts) => {
  const frames = []; let t = 0;
  for (const [seconds, pose, opts] of parts) for (let k = 0; k < seconds * 10; k++) frames.push(frame(Math.round(t++) / 10, pose, opts));
  return frames;
};

test("a straight hold between standing is one hold, without the standing", () => {
  const holds = detectHolds(video([[1, "up"], [3, "hand"], [1, "up"]]));
  assert.equal(holds.length, 1);
  assert.deepEqual([holds[0].start, holds[0].end, holds[0].seconds], [1, 3.9, 2.9]);
  assert.equal(holds[0].metrics.body_deg, 180);
  assert.equal(holds[0].metrics.tilt_deg, 0);
  assert.equal(holds[0].metrics.jitter, 0);
});

test("the kick-up with split legs doesn't count, the hold after it does", () => {
  const holds = detectHolds(video([[1, "up"], [1, "hand", { split: 0.15 }], [2, "hand"], [1, "up"]]));
  assert.equal(holds.length, 1);
  assert.deepEqual([holds[0].start, holds[0].seconds], [2, 1.9]);
});

test("too short to be a hold", () => {
  assert.deepEqual(detectHolds(video([[1, "up"], [1.2, "hand"], [1, "up"]])), []);
});

test("tilt sign follows the back: + legs toward the back, - toward the chest", () => {
  // fingers point to the back side; here the back is to the right (+x)
  const toBack = detectHolds(video([[3, "hand", { lean: 0.03, fingers: 0.01 }]]))[0];
  const toChest = detectHolds(video([[3, "hand", { lean: 0.03, fingers: -0.01 }]]))[0];
  assert.ok(toBack.metrics.tilt_deg > 0 && toChest.metrics.tilt_deg < 0, `${toBack.metrics.tilt_deg} ${toChest.metrics.tilt_deg}`);
});
