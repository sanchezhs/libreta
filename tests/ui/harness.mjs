// UI tests: the real app in headless Chrome against a real server with a fresh
// database. No dependencies: Chrome is driven over the DevTools protocol (CDP).
//
//   const app = await startApp();        // server + seed + Chrome, as the Android app
//   await app.open("#/");                // load a screen and wait for it
//   await app.tap("Empezar entreno");    // a button or link by its text, or a selector
//   app.calls()                          // native plugin calls made so far (Haptics…)
//   await app.close();
//
// "As the Android app" means a fake window.Capacitor that records every plugin call
// (and grants notifications), so native code paths run and can be checked. A test
// scripts a plugin's answers with window.__mock.<Plugin>.<method> = (arg) => value.

import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = ["google-chrome-stable", "google-chrome", "chromium"].map((c) => `/usr/bin/${c}`).find(existsSync);
export const canRun = !!CHROME && existsSync(join(ROOT, ".venv/bin/uvicorn"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function waitFor(fn, ms = 10000, what = "condition") {
  const t0 = Date.now();
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch {}
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// ---------- the native bridge, faked ----------
const NATIVE_MOCK = `
  window.__calls = [];
  const plugin = (name) => new Proxy({}, { get: (_, method) => (arg, ...rest) => {
    window.__calls.push({ plugin: name, method, arg: arg ?? null });
    // a test can script a plugin: window.__mock.Pose = { analyzeVideo: (arg) => … }
    const own = window.__mock?.[name]?.[method];
    if (own) return Promise.resolve().then(() => own(arg, ...rest));
    if (method === "checkPermissions" || method === "requestPermissions") return Promise.resolve({ display: "granted" });
    if (method === "addListener") return Promise.resolve({ remove() {} });
    return Promise.resolve({});
  } });
  window.Capacitor = { isNativePlatform: () => true,
    Plugins: { Haptics: plugin("Haptics"), LocalNotifications: plugin("LocalNotifications"), KeepAwake: plugin("KeepAwake"), App: plugin("App"), Pose: plugin("Pose"), SystemBars: plugin("SystemBars") } };
  window.__mock = {};
  window.LIBRETA_SERVER = location.origin;`;

// ---------- a minimal CDP client ----------
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.listeners = [];
    this.ws.addEventListener("message", (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) {
        const { ok, ko } = this.pending.get(d.id); this.pending.delete(d.id);
        d.error ? ko(new Error(`${d.error.message}`)) : ok(d.result);
      } else if (d.method) this.listeners.forEach((l) => l(d));
    });
  }
  ready() {
    return new Promise((r, ko) => {
      const timer = setTimeout(() => ko(new Error("Chrome's debugging socket didn't open in 15 s")), 15000);
      this.ws.addEventListener("open", () => { clearTimeout(timer); r(); }, { once: true });
    });
  }
  /** A CDP command; one Chrome never answers (a page navigating away mid-evaluate…)
   *  fails after `ms` and says which, instead of hanging the whole run. */
  send(method, params = {}, ms = 30000) {
    const id = ++this.id;
    return new Promise((ok, ko) => {
      const timer = setTimeout(() => { this.pending.delete(id); ko(new Error(`no answer from Chrome to ${method} in ${ms / 1000} s`)); }, ms);
      this.pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, ko: (e) => { clearTimeout(timer); ko(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(fn) { this.listeners.push(fn); }
}

// ---------- seed data ----------
/** A routine day for today (bench press 3 × 8-12, a timed plank) and last week's session. */
async function seed(base) {
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const today = new Date();
  const weekday = (today.getDay() + 6) % 7;
  await call("POST", "/api/routine/days", { name: "Torso", weekday, exercises: [
    { name: "Press banca", target_sets: 3, target_reps: "8-12", kind: "reps" },
    { name: "Remo", target_sets: 3, target_reps: "10-12", kind: "reps" },
    { name: "Plancha", target_sets: 2, target_reps: "30-45s", kind: "time" },
  ] });
  const { days } = await call("GET", "/api/routine");
  const day = days[0];
  const exId = (name) => day.exercises.find((e) => e.name === name).id;
  const before = new Date(today); before.setDate(before.getDate() - 7);
  const wid = "seed-last-week";
  const set = (i, ex, reps, kg) => ({ op: "put", id: `seed-${ex}-${i}`, ts: 2 + i,
    data: { workout_id: wid, exercise_id: exId(ex), position: i, reps, seconds: null, weight_kg: kg } });
  await call("POST", "/api/sync", { ops: [
    { op: "start", id: wid, ts: 1, data: { date: iso(before), routine_day_id: day.id } },
    set(0, "Press banca", 10, 60), set(1, "Press banca", 9, 60), set(2, "Press banca", 8, 60),
    set(0, "Remo", 10, 50), set(1, "Remo", 10, 50),
    { op: "finish", id: `finish:${wid}`, ts: 99, data: { workout_id: wid } },
  ] });
  return { day, exId };
}

// ---------- the app ----------
export async function startApp({ native = true, width = 412, height: startHeight = 915 } = {}) {
  let height = startHeight;
  const dir = mkdtempSync(join(tmpdir(), "libreta-ui-"));
  const port = await freePort(), cdpPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const log = openSync(join(dir, "server.log"), "a");   // stdout and stderr, one file
  const server = spawn(join(ROOT, ".venv/bin/uvicorn"), ["app.main:app", "--host", "127.0.0.1", "--port", String(port), "--timeout-keep-alive", "75"],
    // its log: copied to $LIBRETA_UI_LOGS (a folder), if set, when the app closes
    { cwd: ROOT, env: { ...process.env, LIBRETA_DB: join(dir, "test.db") }, stdio: ["ignore", log, log] });
  await waitFor(() => fetch(base + "/api/settings").then((r) => r.ok), 15000, "the server");
  const data = await seed(base);

  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${join(dir, "chrome")}`,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--mute-audio", "about:blank"], { stdio: "ignore" });
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json())
    .find((t) => t.type === "page"), 15000, "Chrome");
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.ready();
  const errors = [];
  cdp.on((e) => {
    if (e.method === "Runtime.exceptionThrown") errors.push(e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
    if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") errors.push(e.params.args.map((a) => a.value ?? a.description).join(" "));
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  const emulate = async () => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // focus events without a window; off and on, since a new document can lose it
    // while CDP still thinks it's on (and ignores a second "on")
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  };
  await emulate();
  if (native) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: NATIVE_MOCK });

  const evaluate = async (expr) => {
    const r = await cdp.send("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  // Find by visible text (buttons, links, labels) or by CSS selector.
  const FIND = `const find = (q) => { try { const el = document.querySelector(q); if (el) return el; } catch {}
    const all = [...document.querySelectorAll("button, a, label, [role=button], summary")].filter((el) => el.offsetParent !== null);
    return all.find((el) => el.textContent.trim() === q) || all.find((el) => el.textContent.trim().startsWith(q)) || null; };`;

  let loads = 0;
  const app = {
    base, data, errors,
    dir,   // the server's data folder (its database is test.db)
    eval: evaluate,
    /** Text of the current screen (#view), or of a selector. */
    text: (sel = "#view") => evaluate(`return document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`),
    async open(hash = "#/", { reload = true } = {}) {
      if (reload) {
        // Every screen is the same document: going to another hash wouldn't load it,
        // and reloading after a hash change races the old page's requests. A new query
        // string makes it a real load.
        const url = `${base}/?_=${++loads}${hash}`;
        await cdp.send("Page.navigate", { url });
        await waitFor(() => evaluate(`return location.href === ${JSON.stringify(url)} && document.readyState === "complete"`), 15000, "page load");
        await emulate();   // re-applied, in case a new document dropped it
      } else await evaluate(`location.hash = ${JSON.stringify(hash)}`);
      await app.idle();
    },
    /** Wait until the screen has rendered and pending saves are sent. */
    async idle() {
      // a screen painted from the saved copy (data-saved) is still waiting for the server
      try {
        await waitFor(() => evaluate(`const v = document.querySelector("#view"); return !!v.children.length && !v.dataset.saved`), 15000, "the screen");
      } catch (e) {
        const state = await evaluate(`const v = document.querySelector("#view");
          return JSON.stringify({ hash: location.hash, saved: v?.dataset.saved, text: v?.innerText.slice(0, 80), ready: document.readyState,
            calls: (window.__calls || []).length, cap: typeof window.Capacitor,
            js: performance.getEntriesByType("resource").filter((r) => r.name.endsWith(".js")).map((r) => r.name.replace(location.origin + "/static/", "")) })`).catch((x) => x.message);
        const health = await fetch(base + "/api/settings").then((r) => r.status, (x) => x.message);
        throw new Error(`${e.message}: ${state}; server: ${health}; errors: ${JSON.stringify(errors)}`);
      }
      await sleep(150);
    },
    async waitFor(expr, ms = 5000) { return waitFor(() => evaluate(expr), ms, expr); },
    async exists(q) { return evaluate(`${FIND} return !!find(${JSON.stringify(q)})`); },
    async tap(q) {
      const ok = await evaluate(`${FIND} const el = find(${JSON.stringify(q)}); if (!el) return false; el.click(); return true;`);
      if (!ok) throw new Error(`nothing to tap: ${q}`);
      await sleep(120);
    },
    /**
     * A real pointer (Chrome's mouse input, so pointer capture works) pressed on `sel`,
     * moved through `points` and released: [[fx, fy], …] as fractions of its box. One
     * point is a tap.
     */
    async drag(sel, points) {
      const b = await evaluate(`const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height]`);
      if (!b) throw new Error(`nothing to drag: ${sel}`);
      const at = ([fx, fy]) => ({ x: b[0] + fx * b[2], y: b[1] + fy * b[3] });
      const send = (type, p, buttons) => cdp.send("Input.dispatchMouseEvent", { type, ...at(p), button: "left", buttons, clickCount: 1 });
      await send("mousePressed", points[0], 1);
      for (const p of points.slice(1)) { await send("mouseMoved", p, 1); await sleep(40); }
      await send("mouseReleased", points.at(-1), 0);
      await sleep(80);
    },
    /** Type into an input found by selector: value, then input + change, like a user leaving it. */
    async fill(sel, value) {
      const ok = await evaluate(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false;
        el.focus(); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true;`);
      if (!ok) throw new Error(`no input: ${sel}`);
      await sleep(80);
    },
    /** Change the viewport height, as the keyboard does in the Android app. */
    async resize(h) {
      height = h;
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      await sleep(150);
    },
    calls: (plugin) => evaluate(`return (window.__calls || []).filter((c) => ${plugin ? `c.plugin === ${JSON.stringify(plugin)}` : "true"})`),
    clearCalls: () => evaluate(`window.__calls = []; return true`),
    /** The workout as the server has it, after the app has sent its queue. */
    async serverWorkout(wid) {
      await evaluate(`const m = await import("/static/data/queue.js"); await m.flush(); return true`);
      return (await fetch(`${base}/api/workouts/${wid}`)).json();
    },
    async screenshot(path) {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path, Buffer.from(data, "base64"));
    },
    async close() {
      try { cdp.ws.close(); } catch {}
      chrome.kill(); server.kill();
      await sleep(200);
      if (process.env.LIBRETA_UI_LOGS) copyFileSync(join(dir, "server.log"), join(process.env.LIBRETA_UI_LOGS, `server-${port}.log`));
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return app;
}
