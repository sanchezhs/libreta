// Run with: node --test tests/js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClock } from "../../app/static/features/skills/player/clock.js";

// a fake wall clock and frame queue: advance(ms) moves time and runs one frame
function fake(opts) {
  let ms = 0, queue = [];
  const clock = createClock({ ...opts, now: () => ms, frame: (fn) => queue.push(fn) });
  const seen = [];
  clock.onTick((t) => seen.push(Math.round(t * 1000) / 1000));
  const advance = (d) => { ms += d; const q = queue; queue = []; q.forEach((fn) => fn()); };
  return { clock, seen, advance };
}

test("plays at its speed from where it is, and stops at the end", () => {
  const { clock, advance } = fake({ from: -1.5, to: 3 });
  assert.equal(clock.time(), -1.5);
  clock.play();
  advance(1000);
  assert.equal(clock.time(), -0.5);
  clock.setRate(0.5);
  advance(1000);
  assert.equal(clock.time(), 0);
  clock.setRate(1);
  advance(5000);                       // past the end
  assert.equal(clock.time(), 3);
  assert.ok(!clock.playing() && clock.ended());
  clock.play();                        // again: from the start
  assert.equal(clock.time(), -1.5);
});

test("pause keeps the time; seek stays inside and isn't the end any more", () => {
  const { clock, advance } = fake({ from: 0, to: 10 });
  clock.play();
  advance(2000);
  clock.pause();
  advance(5000);
  assert.equal(clock.time(), 2);
  clock.seek(20);
  assert.equal(clock.time(), 10);
  clock.seek(-4);
  assert.equal(clock.time(), 0);
  clock.seek(9.9);                     // (play within 0.05 s of the end starts again)
  clock.play();
  advance(100);
  assert.ok(clock.ended());
  clock.seek(4);
  assert.ok(!clock.ended());
});

test("follows the leading video while it can, then carries on from there", () => {
  const { clock, advance } = fake({ from: 0, to: 10 });
  let video = 1.25;
  clock.play();
  clock.follow(() => video);
  assert.equal(clock.time(), 1.25);
  video = 2.5;
  advance(16);
  assert.equal(clock.time(), 2.5);
  video = null;                        // its clip ended: the wall clock goes on from 2.5
  advance(500);
  assert.equal(clock.time(), 3);
});

test("stands still while a clip buffers, still playing", () => {
  const { clock, advance } = fake({ from: 0, to: 10 });
  clock.play();
  advance(1000);
  clock.stall(true);
  advance(3000);
  assert.equal(clock.time(), 1);
  assert.ok(clock.playing());
  clock.stall(false);
  advance(1000);
  assert.equal(clock.time(), 2);
});

test("draws each frame while playing, and once on a change while paused", () => {
  const { clock, seen, advance } = fake({ from: 0, to: 1 });
  clock.seek(0.5);
  advance(0);
  advance(100);                        // paused: nothing more
  assert.deepEqual(seen, [0.5]);
  clock.play();
  advance(250); advance(250);
  assert.deepEqual(seen, [0.5, 0.75, 1]);
  advance(250);                        // stopped at the end
  assert.equal(seen.length, 3);
});
