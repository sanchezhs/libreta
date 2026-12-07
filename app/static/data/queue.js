// The save queue: every change is sent by /api/sync when there is signal, never lost
// before the server confirms it. Also the save status the top bar shows.
import { apiEvents, fetchT, isShowingSaved, setShowingSaved } from "./api.js";
import { isNative, serverUrl } from "../platform/native.js";
import { loadDrafts, mirrorSet } from "./drafts.js";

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

/** Open workouts on the phone, leaving out those whose finish is waiting to be sent. */
export const openDrafts = () => Object.values(loadDrafts()).filter((d) => !isQueued(`finish:${d.id}`));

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

// Save status: what the top bar shows (views/save-status.js). "error" sticks while
// changes are waiting after a failed send; it clears once the queue is empty.
export const queueEvents = new EventTarget();
let lastState = null;
function setStatus(state) {
  const n = Object.keys(loadQueue()).length;
  if (state) lastState = state;
  else if (!n) lastState = null;
  queueEvents.dispatchEvent(new Event("status"));
}
/** { pending: changes not yet on the server, failed: the last send failed, showingSaved } */
export function saveStatus() {
  const pending = Object.keys(loadQueue()).length;
  return { pending, failed: lastState === "error" && pending > 0, showingSaved: isShowingSaved() };
}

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
