// Run with: node --test tests/js
import { test } from "node:test";
import assert from "node:assert/strict";
import { clipFile, clipJobs, clipWindow, failId, failedTries, holdId, holdNote, variantAt } from "../../app/static/features/skills/logic.js";

const past = (date, variant, jitter) => ({ date, variant, metrics: { jitter } });
const HISTORY = [past("2026-11-20", "free", 2), past("2026-11-25", "free", 3), past("2026-12-01", "free", 2.5),
  past("2026-12-02", "wall_chest", 0.5), past("2026-09-01", "free", 9)];   // too old to count

test("a hold's steadiness against your typical of the same type, last 4 weeks", () => {
  const note = (jitter, variant = "free") => holdNote({ variant, metrics: { jitter, tilt_deg: 3.2 } }, HISTORY, "2026-12-06");
  assert.deepEqual(note(1.5), { tilt: 3.2, steady: "more" });    // typical 2.5
  assert.equal(note(2.6).steady, "same");
  assert.equal(note(3.5).steady, "less");
  assert.equal(note(0.4, "wall_chest").steady, null);            // one past hold: no typical yet
});

test("the type chosen at each moment of a live video", () => {
  const choices = [{ t: 0, variant: null }, { t: 40.5, variant: "wall_chest" }, { t: 90, variant: "free" }];
  assert.equal(variantAt(choices, 10), null);
  assert.equal(variantAt(choices, 40.5), "wall_chest");
  assert.equal(variantAt(choices, 89.9), "wall_chest");
  assert.equal(variantAt(choices, 120), "free");
  assert.equal(variantAt([], 5), null);
});

import { skillSummary } from "../../app/static/features/skills/logic.js";

test("a skill at a glance: this week's best, typical with its trend, success, weekly bests", () => {
  const skill = { main: "free" };
  const hold = (date, seconds, variant = "free") => ({ date, seconds, variant });
  const holds = [
    hold("2026-10-05", 2), hold("2026-10-12", 2), hold("2026-10-19", 3), hold("2026-10-26", 3),   // 4 weeks before
    hold("2026-11-16", 4), hold("2026-11-23", 5), hold("2026-11-30", 4), hold("2026-11-30", 6),
    hold("2026-12-03", 7), hold("2026-12-04", 5), hold("2026-12-05", 20, "wall_chest"),           // this week (Mon 30 Nov)
  ];
  const tries = [{ date: "2026-12-03", attempts: 6, holds: 2 }, { date: "2026-11-20", attempts: 4, holds: 1 },
    { date: "2026-10-01", attempts: 9, holds: 0 }];   // too old
  const s = skillSummary(skill, holds, tries, "2026-12-06");
  assert.equal(s.week, 7);                                  // free only: not the 20 s at the wall
  // the last 4 weeks with holds: 26 Oct (3), 16 Nov (4), 23 Nov (5), this one (5.5); before: 2, 2, 3
  assert.deepEqual(s.typical, { now: 4.5, before: 2 });
  assert.deepEqual(s.success, { held: 3, tries: 10 });
  assert.equal(s.bests.length, 8);
  assert.deepEqual(s.bests.slice(-3), [4, 5, 7]);
  assert.deepEqual(skillSummary(skill, [], [], "2026-12-06"), { week: null, typical: null, success: null, bests: Array(8).fill(null) });
});

test("failed tries are the ones no hold overlaps", () => {
  const tries = [{ start: 2, end: 3 }, { start: 10, end: 25 }, { start: 30, end: 31.2 }, { start: 40, end: 50 }];
  const holds = [{ start: 11.5, end: 24 }, { start: 41, end: 42.6 }];
  assert.deepEqual(failedTries(tries, holds), [{ start: 2, end: 3 }, { start: 30, end: 31.2 }]);
  assert.deepEqual(failedTries(tries, []), tries);
});

test("a clip's window: the pose track's frames for a hold, else ± 1.5 s inside the video", () => {
  const pose = { t0: 9.9, fps: 10, f: new Array(150).fill(null) };      // 15 s of track
  assert.deepEqual(clipWindow({ start: 11.5, end: 24, pose }, 60), [9.9, 24.9]);
  assert.deepEqual(clipWindow({ start: 0.8, end: 2 }, 60), [0, 3.5]);
  assert.deepEqual(clipWindow({ start: 57, end: 59.5 }, 60), [55.5, 60]);
  assert.deepEqual(clipWindow({ start: 57, end: 59.5 }), [55.5, 61]);    // duration unknown
});

test("ids of holds and failures, and the clip's file name on the phone", () => {
  assert.equal(holdId({ stem: "VID_1", start: 10 }), "VID_1#10.0");
  assert.equal(failId("VID_1", 72.44), "VID_1#f72.4");
  assert.equal(clipFile("VID_1#f72.4"), "VID_1_f72.4.mp4");
  assert.equal(clipFile("a b#1.0"), "a_b_1.0.mp4");
});

test("the clips of analysed videos: kept holds and failed tries, readable videos only", () => {
  const videos = [
    { file: { uri: "content://v/1" }, stem: "VID_1", duration: 60,
      holds: [{ start: 10, end: 20, seconds: 9.5, variant: "free" }, { start: 30, end: 34, seconds: 3.9, variant: "wall_chest", keep: false }],
      tries: [{ start: 2, end: 3 }, { start: 9, end: 21 }, { start: 29.5, end: 35 }] },
    { file: { name: "En directo" }, stem: "live", duration: 30, holds: [{ start: 1, end: 5, seconds: 4, variant: "free" }], tries: [] },
    { file: { uri: "content://v/2" }, stem: "VID_2", error: "HEVC", holds: [], tries: [] },
  ];
  assert.deepEqual(clipJobs(videos, { skill: "handstand", date: "2026-12-05", workoutId: "w1" }), [
    { id: "VID_1#10.0", file: "VID_1_10.0.mp4", uri: "content://v/1", start: 8.5, end: 21.5,
      meta: { kind: "hold", skill: "handstand", video: "VID_1", date: "2026-12-05", start: 8.5, end: 21.5 } },
    { id: "VID_1#f2.0", file: "VID_1_f2.0.mp4", uri: "content://v/1", start: 0.5, end: 4.5,
      meta: { kind: "fail", skill: "handstand", video: "VID_1", date: "2026-12-05", start: 0.5, end: 4.5, try_start: 2, try_end: 3, workout_id: "w1" } },
  ]);
});

import { clipTime, holdSpan } from "../../app/static/features/skills/logic.js";

test("hold time: 0 is the start of the hold, whatever its video or clip", () => {
  // a track from 15.8 s at 10 fps, 132 frames; the hold 17.3 → 27.5; the clip cut at the track
  const hold = { start_s: 17.3, end_s: 27.5, pose: { t0: 15.8, fps: 10, f: new Array(132) }, clip: { start_s: 15.8 } };
  const span = holdSpan(hold);
  assert.equal(span.start, 17.3);
  assert.ok(Math.abs(span.from + 1.5) < 1e-9 && Math.abs(span.to - 11.6) < 1e-9 && Math.abs(span.length - 10.2) < 1e-9, JSON.stringify(span));
  assert.ok(Math.abs(clipTime(hold, 0) - 1.5) < 1e-9);          // the hold starts 1.5 s into its clip
  assert.ok(Math.abs(clipTime(hold, span.from)) < 1e-9);        // the track's first frame is the clip's first
  // no start saved (older rows): the track's start stands in
  assert.deepEqual(holdSpan({ pose: { t0: 2, fps: 10, f: new Array(11) } }), { start: 2, end: 3, from: 0, to: 1, length: 1 });
});

import { comparePair, records } from "../../app/static/features/skills/logic.js";

const HOLDS = [
  { id: "f1", date: "2026-06-01", variant: "free", seconds: 5 },
  { id: "w1", date: "2026-06-02", variant: "wall_chest", seconds: 30 },
  { id: "f2", date: "2026-07-01", variant: "free", seconds: 8 },
  { id: "f3", date: "2026-08-01", variant: "free", seconds: 6 },
  { id: "f4", date: "2026-09-01", variant: "free", seconds: 12 },
  { id: "f5", date: "2026-10-01", variant: "free", seconds: 9, has_pose: false },   // no skeleton: not playable
  { id: "f6", date: "2026-11-01", variant: "free", seconds: 10 },
];

test("records: the holds of one type that beat every earlier one", () => {
  assert.deepEqual(records(HOLDS, "free").map((x) => x.id), ["f1", "f2", "f4"]);
  assert.deepEqual(records(HOLDS, "wall_chest").map((x) => x.id), ["w1"]);
  assert.deepEqual(records(HOLDS, "wall_back"), []);
});

test("which two holds to compare: always one type, the earlier first", () => {
  const ids = (p) => p && [p.variant, p.a, p.b];
  assert.deepEqual(ids(comparePair(HOLDS, { main: "free" })), ["free", "f1", "f4"]);        // first vs latest record
  assert.deepEqual(ids(comparePair(HOLDS, { a: "f3" })), ["free", "f3", "f4"]);             // vs the latest record
  assert.deepEqual(ids(comparePair(HOLDS, { a: "f4" })), ["free", "f2", "f4"]);             // the latest: vs the record before
  assert.deepEqual(ids(comparePair(HOLDS, { a: "f6", b: "f2" })), ["free", "f2", "f6"]);    // asked for both, in date order
  assert.deepEqual(ids(comparePair(HOLDS, { a: "f2", b: "w1" })), ["free", "f2", "f4"]);    // another type: not with it
  assert.equal(comparePair(HOLDS, { variant: "wall_chest" })?.variant, "free");             // one hold of it: the main one
  assert.equal(comparePair(HOLDS.slice(0, 2)), null);                                       // nothing has two
  // the first is still the record: vs the latest hold
  const flat = [{ id: "x", date: "2026-01-01", variant: "free", seconds: 9 }, { id: "y", date: "2026-02-01", variant: "free", seconds: 4 }];
  assert.deepEqual(ids(comparePair(flat, {})), ["free", "x", "y"]);
  assert.deepEqual(ids(comparePair(flat, { a: "x" })), ["free", "x", "y"]);
});

import { logEntries, logSorts, selectLog } from "../../app/static/features/skills/logic.js";

test("a skill's log: holds and failed tries in one list, filtered and sorted", () => {
  const hold = (id, date, variant, seconds, metrics = {}, start_s = 0) => ({ id, date, video: "v", start_s, variant, seconds, metrics });
  const holds = [
    hold("a", "2026-12-01", "free", 10, { jitter: 2, tilt_deg: -4 }),
    hold("b", "2026-12-03", "free", 20, { jitter: 1, tilt_deg: 6 }, 5),
    hold("c", "2026-12-03", "wall_chest", 30, { tilt_deg: 1 }, 40),
  ];
  const fails = [{ id: "f", date: "2026-12-03", video: "v", start_s: 9, try_start: 10, try_end: 12 }];
  const skill = { review: { summary: [{ key: "seconds", better: "higher", label: "Aguante" }, { key: "jitter", better: "lower", label: "Inestabilidad" },
    { key: "tilt_deg", better: "zero", label: "Inclinación" }, { key: "body_deg", label: "Cuerpo" }] } };
  const sorts = logSorts(skill);
  assert.deepEqual(sorts.map((s) => s.key), ["recent", "seconds", "jitter", "tilt_deg"]);   // no direction, no sort
  assert.equal(sorts[2].label, "Mejor inestabilidad");
  const ids = (o) => selectLog(logEntries(holds, fails), o, sorts).map((e) => e.id);
  assert.deepEqual(ids({}), ["c", "f", "b", "a"]);                       // newest first, later in the video first
  assert.deepEqual(ids({ kind: "fail" }), ["f"]);
  assert.deepEqual(ids({ kind: "hold", variant: "free" }), ["b", "a"]);
  assert.deepEqual(ids({ variant: "free" }), ["f", "b", "a"]);            // a failed try has no type: it stays
  assert.deepEqual(ids({ sort: "seconds" }), ["c", "b", "a", "f"]);
  assert.deepEqual(ids({ sort: "jitter" }), ["b", "a", "c", "f"]);         // lower is better; none, last
  assert.deepEqual(ids({ sort: "tilt_deg", kind: "hold" }), ["c", "a", "b"]);   // nearest to 0°
  assert.equal(logEntries([], fails)[0].seconds, 2);
});
