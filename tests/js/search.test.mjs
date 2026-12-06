import { test } from "node:test";
import assert from "node:assert/strict";
import { matchNames } from "../../app/static/core/search.js";

const names = ["Press banca", "Press inclinado con mancuernas", "Remo con barra", "Curl de bíceps", "Elevaciones laterales", "Dominadas"];

test("starts-with first, then a word that starts with it, then anywhere", () => {
  assert.deepEqual(matchNames("pre", names), ["Press banca", "Press inclinado con mancuernas"]);
  assert.deepEqual(matchNames("barra", names), ["Remo con barra"]);
  assert.deepEqual(matchNames("omin", names), ["Dominadas"]);         // inside a word
  assert.deepEqual(matchNames("con", names), ["Press inclinado con mancuernas", "Remo con barra"]);
});
test("case and accents don't matter; the exact name and empty input give nothing", () => {
  assert.deepEqual(matchNames("BICEPS", names), ["Curl de bíceps"]);
  assert.deepEqual(matchNames("press banca", names), []);
  assert.deepEqual(matchNames("  ", names), []);
});
test("at most `limit`", () => {
  assert.equal(matchNames("e", names, 3).length, 3);
});
