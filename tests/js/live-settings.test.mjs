// Run with: node --test tests/js
// The folder for live videos, as typed in Ajustes: always somewhere Android accepts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { videoFolder } from "../../app/static/features/skills/settings.js";

test("a typed folder ends up inside Movies or DCIM, with safe names", () => {
  assert.equal(videoFolder("Pino"), "Movies/Pino");
  assert.equal(videoFolder("Movies/Pino"), "Movies/Pino");
  assert.equal(videoFolder("movies/pino/2026"), "Movies/pino/2026");
  assert.equal(videoFolder("dcim/camera"), "DCIM/Camera");
  assert.equal(videoFolder("DCIM/Entrenos"), "DCIM/Entrenos");
  assert.equal(videoFolder(" /Movies//a/../b/ "), "Movies/a/b");
  assert.equal(videoFolder("Movies"), "Movies/Libreta");
  assert.equal(videoFolder("Vídeos de pino"), "Movies/Vídeos de pino");
  assert.equal(videoFolder("a:b*c?"), "Movies/abc");
  assert.equal(videoFolder("Download/x"), "Movies/Download/x");
});

test("nothing typed is no folder", () => {
  for (const s of ["", "  ", "/", "../..", null]) assert.equal(videoFolder(s), null);
});
