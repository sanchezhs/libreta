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
