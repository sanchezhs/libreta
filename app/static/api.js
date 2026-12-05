// Talking to the server: api() with a time limit and a clear "Sin conexión" error.
import { todayISO } from "./format.js";

// fetch with a time limit: in a gym with one bar of signal a request can hang for
// minutes, and the app must not freeze waiting for it.
export async function fetchT(url, opts = {}, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

export class OfflineError extends Error {}

// True while the screen shows data the service worker kept from a previous visit.
let showingSaved = false;
export const isShowingSaved = () => showingSaved;
export const setShowingSaved = (v) => { showingSaved = v; };
// "get" after every GET: the save status (offline.js) shows whether the data is live.
export const apiEvents = new EventTarget();

export async function api(path, { method = "GET", body, today = false } = {}) {
  const url = today ? `${path}${path.includes("?") ? "&" : "?"}today=${todayISO()}` : path;
  let res;
  try {
    res = await fetchT(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new OfflineError(method === "GET" ? "Sin conexión" : "Sin conexión: esto necesita internet. Inténtalo luego.");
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
