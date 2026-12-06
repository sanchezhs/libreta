// Run with: node --test tests/js
// The rules of docs/architecture.md, checked on every module of app/static: each
// import resolves to a file, and dependencies only run down the layers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STATIC = resolve(dirname(fileURLToPath(import.meta.url)), "../../app/static");
const SKIP = new Set(["vendor", "lab"]);          // third-party code; a test page
const RANK = { core: 0, platform: 1, data: 2, ui: 3, features: 4, views: 5, "app.js": 6 };

function modules(dir = STATIC) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return SKIP.has(name) ? [] : modules(p);
    return name.endsWith(".js") && name !== "sw.js" ? [p] : [];
  });
}
/** Relative imports of a module, static and dynamic: [specifier, resolved path]. */
function imports(file) {
  const src = readFileSync(file, "utf8");
  return [...src.matchAll(/(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)].map((m) => [m[1], resolve(dirname(file), m[1])]);
}
/** "features/rest", "core", "app.js"…: the layer (and feature) a path belongs to. */
function place(p) {
  const parts = relative(STATIC, p).split("/");
  return { layer: parts[0], feature: parts[0] === "features" ? parts[1] : null, rel: parts.join("/") };
}

const files = modules();

test("there are modules in every layer", () => {
  for (const layer of Object.keys(RANK)) assert.ok(files.some((f) => place(f).layer === layer), `no module in ${layer}`);
});

test("every relative import resolves to a file", () => {
  const missing = files.flatMap((f) => imports(f).filter(([, p]) => !existsSync(p))
    .map(([spec]) => `${place(f).rel} → ${spec}`));
  assert.deepEqual(missing, []);
});

test("dependencies only run down the layers, and features don't import each other", () => {
  const broken = [];
  for (const f of files) {
    const from = place(f);
    for (const [spec, p] of imports(f)) {
      const to = place(p);
      if (to.layer === "vendor") {
        if (from.feature !== "skills") broken.push(`${from.rel} → ${spec} (vendor code belongs to features/skills)`);
        continue;
      }
      if (!(to.layer in RANK)) { broken.push(`${from.rel} → ${spec} (outside the layers)`); continue; }
      if (RANK[to.layer] > RANK[from.layer]) broken.push(`${from.rel} → ${spec} (up from ${from.layer} to ${to.layer})`);
      if (from.feature && to.feature && from.feature !== to.feature) broken.push(`${from.rel} → ${spec} (feature to feature)`);
    }
  }
  assert.deepEqual(broken, []);
});

test("only platform/native.js touches window.Capacitor", () => {
  const touching = files.filter((f) => /\bCapacitor\b/.test(readFileSync(f, "utf8").replace(/\/\/.*$/gm, "")))
    .map((f) => place(f).rel);
  assert.deepEqual(touching, ["platform/native.js"]);
});
