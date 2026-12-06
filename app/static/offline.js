// Offline-safe saving: the queue of changes (sent by /api/sync when there is signal),
// the local copy of open workouts, the plan for starting one with no signal, and the
// save status icon in the top bar.
import { api, apiEvents, fetchT, isShowingSaved, setShowingSaved } from "./api.js";
import { h } from "./dom.js";
import { toast } from "./ui.js";
import { isNative, serverUrl } from "./native.js";

// Every set change goes to a queue persisted in localStorage *before* it is sent,
// and leaves it only when the server confirms. Locking the phone, closing the tab
// or losing signal never loses a change: the queue is flushed on the next chance.
const QKEY = "libreta.queue.v1";
let memQueue = {};
let retryTimer = null;
let lastTs = 0;

function loadQueue() {
  try { return JSON.parse(localStorage.getItem(QKEY) || "{}"); } catch { return memQueue; }
}
function saveQueue(q) {
  memQueue = q;
  try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch {}
}
export const pendingOps = () => Object.values(loadQueue());

function nextTs() {
  lastTs = Math.max(Date.now(), lastTs + 1);
  return lastTs;
}

export function queuePut(id, data) {
  const q = loadQueue();
  q[id] = { op: "put", id, ts: nextTs(), data };
  saveQueue(q);
  mirrorSet(id, data);
  scheduleFlush();
}
export function queueDel(id) {
  const q = loadQueue();
  q[id] = { op: "del", id, ts: nextTs() };
  saveQueue(q);
  mirrorSet(id, null);
  scheduleFlush(0);
}
/** Create a workout (works offline: the server gets it with the next sync). */
export function queueStart(wid, data) {
  const q = loadQueue();
  q[wid] = { op: "start", id: wid, ts: nextTs(), data };
  saveQueue(q);
}
export function queueFinish(wid) {
  const q = loadQueue();
  q[`finish:${wid}`] = { op: "finish", id: `finish:${wid}`, ts: nextTs(), data: { workout_id: wid } };
  saveQueue(q);
}
export const isQueued = (id) => id in loadQueue();

// ---------- local copy of open workouts ----------
// Every open workout is mirrored on the phone and kept up to date with each set,
// so without a connection it is shown exactly as you left it (and one started
// offline exists here before the server knows about it).
const DKEY = "libreta.drafts.v1";
const loadDrafts = () => { try { return JSON.parse(localStorage.getItem(DKEY) || "{}"); } catch { return {}; } };
const saveDrafts = (d) => { try { localStorage.setItem(DKEY, JSON.stringify(d)); } catch {} };
export const getDraft = (id) => loadDrafts()[id] || null;
export const openDrafts = () => Object.values(loadDrafts()).filter((d) => !isQueued(`finish:${d.id}`));
export function putDraft(w) {
  const d = loadDrafts();
  const { _offline, ...clean } = w;
  d[w.id] = clean;
  saveDrafts(d);
}
export function dropDraft(id) { const d = loadDrafts(); delete d[id]; saveDrafts(d); }

function mirrorSet(setId, data) {
  const drafts = loadDrafts();
  let changed = false;
  for (const w of Object.values(drafts)) {
    for (const ex of w.exercises) {
      const i = ex.sets.findIndex((s) => s.id === setId);
      if (i >= 0) { if (data) Object.assign(ex.sets[i], data); else ex.sets.splice(i, 1); changed = true; }
    }
    if (data && w.id === data.workout_id && !w.exercises.some((ex) => ex.sets.some((s) => s.id === setId))) {
      const ex = w.exercises.find((e) => e.id === data.exercise_id);
      if (ex) { ex.sets.push({ id: setId, ...data }); ex.sets.sort((a, b) => a.position - b.position); changed = true; }
    }
  }
  if (changed) saveDrafts(drafts);
}

// The plan (routine days + last session + deload suggestion) is kept on the phone
// so a workout can be started with no signal at all.
const PKEY = "libreta.plan.v1";
export async function getPlan() {
  try {
    const p = await api("/api/plan", { today: true });
    try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch {}
    return p;
  } catch {
    try { return JSON.parse(localStorage.getItem(PKEY)); } catch { return null; }
  }
}

let debounce = null;
function scheduleFlush(delay = 400) {
  setStatus();
  clearTimeout(debounce);
  debounce = setTimeout(flush, delay);
}

// Concurrent callers share the in-flight request and then send whatever is left,
// so "await flush()" always means "the server has everything queued so far".
let inflight = null;
export function flush() {
  if (inflight) return inflight.then(() => flush());
  inflight = doFlush().finally(() => { inflight = null; });
  return inflight;
}

async function doFlush() {
  clearTimeout(debounce);
  const ops = Object.values(loadQueue());
  if (!ops.length) { setStatus(); return true; }
  setStatus("saving");
  try {
    const res = await fetchT("/api/sync", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops }),
    }, 6000);
    if (!res.ok) throw new Error(res.status);
    const q = loadQueue();
    for (const op of ops) if (q[op.id] && q[op.id].ts === op.ts) delete q[op.id];
    saveQueue(q);
    clearTimeout(retryTimer);
    if (Object.keys(q).length) return doFlush();
    lastState = null;
    if (isShowingSaved()) reconnected();
    setStatus();
    return true;
  } catch {
    setStatus("error");
    clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, 5000);
    return false;
  }
}

function beacon() {
  // The Android app calls another origin, and a JSON beacon can't pass CORS; the
  // app keeps running for a while in the background, so a normal flush is enough.
  if (isNative) { flush(); return; }
  const ops = Object.values(loadQueue());
  if (!ops.length || !navigator.sendBeacon) return;
  navigator.sendBeacon(serverUrl() + "/api/sync", new Blob([JSON.stringify({ ops })], { type: "application/json" }));
}

// Back online after showing saved data: tell the app so it can reload the screen.
function reconnected() {
  setShowingSaved(false);
  window.dispatchEvent(new Event("libreta:reconnected"));
}

// Save status in the top bar, as an icon: "saved" shows a check that fades after 3 s;
// "saving" a small spinner; offline a crossed cloud that stays (it matters), with the
// number of changes still on the phone. Tapping it says it in words; screen readers
// get the words too.
const ICONS = {
  saved: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  saving: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  offline: '<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 7 18z"/><path d="M4 4l16 16"/>',
};
let lastState = null, lastKey = null, fadeTimer = null;
function setStatus(state) {
  const el = document.getElementById("sync");
  if (!el) return;
  const n = Object.keys(loadQueue()).length;
  if (state) lastState = state;
  else if (!n) lastState = null;
  const [key, cls, text, badge] =
    lastState === "error" && n ? ["offline", "error", `Sin conexión · ${n} sin enviar (a salvo en el móvil; se enviarán solos)`, String(n)]
    : n ? ["saving", "pending", "Guardando…", ""]
    : isShowingSaved() ? ["offline", "offline", "Sin conexión · estás viendo los datos guardados en el móvil", ""]
    : ["saved", "", "Guardado", ""];
  if (key === lastKey && el.dataset.text === text) return;
  const first = lastKey == null;
  lastKey = key;
  el.dataset.text = text;
  el.className = `sync ${cls}`.trim();
  el.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[key]}</svg>`
    + (badge ? `<span class="sync-badge" aria-hidden="true">${badge}</span>` : "");
  el.append(h("span", { class: "sr-only" }, text));
  el.title = text;
  clearTimeout(fadeTimer);
  // nothing to tell when the app opens with everything saved; after saving, a check for 3 s
  if (key === "saved") { if (first) el.classList.add("hide"); else fadeTimer = setTimeout(() => el.classList.add("hide"), 3000); }
}
document.addEventListener("click", (e) => {
  const el = e.target.closest?.("#sync");
  if (el && !el.classList.contains("hide")) toast(el.dataset.text);
});

export function initQueue() {
  memQueue = loadQueue();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") beacon(); else flush();
  });
  window.addEventListener("pagehide", beacon);
  apiEvents.addEventListener("get", () => setStatus());
  window.addEventListener("pageshow", () => flush());
  window.addEventListener("online", () => flush().then((ok) => { if (ok && isShowingSaved()) reconnected(); }));
  setStatus();
  flush();
}
