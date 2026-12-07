// Talking to the server: api() with a time limit and a clear "Sin conexión" error.
import { todayISO } from "../core/format.js";
import { isNative, serverUrl } from "../platform/native.js";

// fetch with a time limit: in a gym with one bar of signal a request can hang for
// minutes, and the app must not freeze waiting for it. Paths like "/api/..." go to
// the server: the same origin in the browser, the configured one in the Android app.
export async function fetchT(url, opts = {}, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url.startsWith("/") ? serverUrl() + url : url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

export class OfflineError extends Error {}

/** A server path as a full URL, for what the page loads by itself (<video src>). */
export const mediaUrl = (path) => serverUrl() + path;

/**
 * Send a file (a Blob) to the server with PUT. Slow links get time: two minutes.
 * Throws OfflineError without connection, Error(detail) with its status if refused.
 */
export async function upload(path, blob, type = "application/octet-stream") {
  let res;
  try { res = await fetchT(path, { method: "PUT", headers: { "Content-Type": type }, body: blob }, 120000); }
  catch { throw new OfflineError("Sin conexión"); }
  if (!res.ok) {
    let msg = `Error ${res.status}`;
    try { const j = await res.json(); if (typeof j.detail === "string") msg = j.detail; } catch {}
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return res.json();
}

// True while the screen shows data the service worker kept from a previous visit.
let showingSaved = false;
export const isShowingSaved = () => showingSaved;
export const setShowingSaved = (v) => { showingSaved = v; };
// "get" after every GET: the save status (queue.js) shows whether the data is live.
export const apiEvents = new EventTarget();

// The Android app has no service worker: it keeps the last answer to each GET
// itself (localStorage) and serves it the same way, marked X-Libreta-Offline.
const SAVED = "libreta.get:";
function savedCopy(url) {
  let body = null;
  try { body = localStorage.getItem(SAVED + url); } catch {}
  return body == null
    ? new Response("{}", { status: 503, headers: { "X-Libreta-Offline": "1" } })
    : new Response(body, { status: 200, headers: { "Content-Type": "application/json", "X-Libreta-Offline": "1" } });
}
function keepCopy(url, res) {
  res.clone().text().then((t) => { try { localStorage.setItem(SAVED + url, t); } catch {} }, () => {});
}

/** The Android app's saved answer to a GET, without asking the server (null if none):
 *  to paint a screen at once and refresh it when the answer comes. Marked _offline. */
export function savedJSON(path) {
  if (!isNative) return null;
  try {
    const v = JSON.parse(localStorage.getItem(SAVED + path));
    if (v && typeof v === "object" && !Array.isArray(v)) { v._offline = true; return v; }
  } catch {}
  return null;
}

export async function api(path, { method = "GET", body, today = false } = {}) {
  const url = today ? `${path}${path.includes("?") ? "&" : "?"}today=${todayISO()}` : path;
  let res;
  try {
    res = await fetchT(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (isNative && method === "GET" && res.ok) keepCopy(path, res);   // keyed without ?today, like sw.js
  } catch {
    if (isNative && method === "GET") res = savedCopy(path);
    else throw new OfflineError(method === "GET" ? "Sin conexión" : "Sin conexión: esto necesita internet. Inténtalo luego.");
  }
  if (method === "GET") { showingSaved = res.headers.get("X-Libreta-Offline") === "1"; apiEvents.dispatchEvent(new Event("get")); }
  if (res.status === 503 && res.headers.get("X-Libreta-Offline")) throw new OfflineError("Sin conexión y sin datos guardados de esta pantalla");
  if (!res.ok) {
    let msg = `Error ${res.status}`;
    try { const j = await res.json(); if (typeof j.detail === "string") msg = j.detail; } catch {}
    throw new Error(msg);
  }
  const json = await res.json();
  if (showingSaved && json && typeof json === "object" && !Array.isArray(json)) json._offline = true;
  return json;
}

export const uuid = () =>
  crypto.randomUUID ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      });
