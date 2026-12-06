// Run with: node --test tests/js
import { test } from "node:test";
import assert from "node:assert/strict";
import { holdNote, variantAt } from "../../app/static/features/skills/logic.js";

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
