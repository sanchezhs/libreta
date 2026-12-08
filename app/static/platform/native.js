// The Android app (Capacitor, see mobile/): native features behind small helpers.
// In the browser every helper is a no-op or falls back to the web API, so the PWA
// works as before. No imports from npm: the native shell injects window.Capacitor
// and its plugins (Capacitor.Plugins.*) before any of this runs.

const cap = window.Capacitor;
export const isNative = !!cap?.isNativePlatform?.();
const plugin = (name) => (isNative ? cap.Plugins?.[name] : null);
/** A plugin of the native shell by name (null outside the app), for the platform/ wrappers. */
export const nativePlugin = plugin;

// ---------- server ----------
// The PWA is served by the server itself, so "/api/..." is enough. The app loads
// its files from the APK (https://localhost) and must call the server by name.
// The default comes from the build (mobile/server.txt, not in git: build-www.mjs
// writes it into index.html); Ajustes can change it.
const SERVER_KEY = "libreta.server";
export const DEFAULT_SERVER = window.LIBRETA_SERVER || "";
export const serverUrl = () => {
  if (!isNative) return "";
  try { return (localStorage.getItem(SERVER_KEY) || DEFAULT_SERVER).replace(/\/+$/, ""); }
  catch { return DEFAULT_SERVER; }
};
export const setServerUrl = (url) => {
  try { url ? localStorage.setItem(SERVER_KEY, url.trim()) : localStorage.removeItem(SERVER_KEY); } catch {}
};

/** A URL the page can load for a file of the app's own (e.g. a clip in its folder). */
export const fileUrl = (path) => cap?.convertFileSrc?.(path) ?? path;

// ---------- notifications ----------
// A hold that reaches its target while the screen is off or the app is in the
// background: JS timers are paused then, so the OS has to fire the alert.
let asked = false;
async function canNotify(n) {
  let { display } = await n.checkPermissions();
  if (display !== "granted" && !asked) { asked = true; ({ display } = await n.requestPermissions()); }
  return display === "granted";
}

/** Schedule alerts: [{ id, at (ms timestamp), title, body, channel? }]. Past ones are
 *  skipped. Returns false if notifications aren't allowed (or this isn't the app). */
export async function notifyAt(alerts) {
  const n = plugin("LocalNotifications");
  if (!n) return false;
  try {
    if (!(await canNotify(n))) return false;
    const now = Date.now();
    const list = alerts.filter((a) => a.at > now + 500).map((a) => ({
      id: a.id, title: a.title, body: a.body,
      schedule: { at: new Date(a.at), allowWhileIdle: true },
      channelId: a.channel || "timer",
    }));
    if (list.length) await n.schedule({ notifications: list });
    return true;
  } catch { return false; }
}

/** Cancel these alerts: the scheduled ones, and any already in the notification shade
 *  (back in the app, "target reached" or "rest over" no longer has anything to say). */
export async function cancelNotify(ids) {
  const n = plugin("LocalNotifications");
  if (!n || !ids.length) return;
  try { await n.cancel({ notifications: ids.map((id) => ({ id })) }); } catch {}
  try { await n.removeDeliveredNotifications({ notifications: ids.map((id) => ({ id, title: "", body: "" })) }); } catch {}
}

async function setupChannel() {
  const n = plugin("LocalNotifications");
  if (!n) return;
  try {
    await n.createChannel({
      id: "timer", name: "Cronómetro y descanso", description: "Objetivo de tiempo cumplido, fin del descanso",
      importance: 5, visibility: 1, vibration: true,
    });
    await n.createChannel({
      id: "reminder", name: "Recordatorio de entreno", description: "Qué entreno toca hoy",
      importance: 4, visibility: 1, vibration: true,
    });
  } catch {}
}

// ---------- vibration, screen ----------
/** Tactile feedback (platform/haptics.js says which, when). Returns false outside the app. */
export function nativeHaptic({ impact, notification }) {
  const hp = plugin("Haptics");
  if (!hp) return false;
  (impact ? hp.impact({ style: impact }) : hp.notification({ type: notification })).catch?.(() => {});
  return true;
}

/** Vibrate: a number (ms) or a pattern [on, off, on…], like navigator.vibrate. */
export function vibrate(p) {
  const hp = plugin("Haptics");
  if (!hp) { try { navigator.vibrate?.(p); } catch {} return; }
  const on = Array.isArray(p) ? p.filter((_, i) => i % 2 === 0) : [p];
  const gaps = Array.isArray(p) ? p.filter((_, i) => i % 2 === 1) : [];
  let t = 0;
  on.forEach((ms, i) => {
    setTimeout(() => hp.vibrate({ duration: ms }).catch(() => {}), t);
    t += ms + (gaps[i] || 0);
  });
}

/** Returns true if the native shell handled it; false means use the Wake Lock API. */
export async function keepAwake(on) {
  const k = plugin("KeepAwake");
  if (!k) return false;
  try { await (on ? k.keepAwake() : k.allowSleep()); } catch {}
  return true;
}

/** Run cb(true) when the app goes to the background (or the screen turns off) and
 *  cb(false) when it comes back. Returns a function that stops listening. */
export function onBackground(cb) {
  const vis = () => cb(document.visibilityState === "hidden");
  document.addEventListener("visibilitychange", vis);
  // The native events too: the WebView doesn't always report "hidden" in time.
  const app = plugin("App"), subs = [];
  if (app) {
    // addListener gives the handle or a promise of it, depending on the Capacitor version
    const add = (ev, fn) => Promise.resolve(app.addListener(ev, fn)).then((s) => subs.push(s), () => {});
    add("pause", () => cb(true));
    add("resume", () => cb(false));
  }
  return () => { document.removeEventListener("visibilitychange", vis); subs.forEach((s) => s.remove()); };
}

// ---------- app version ----------
/** The installed app: { code (versionCode, grows with each commit), name }, or null
 *  outside the app. */
export async function appVersion() {
  const app = plugin("App");
  if (!app) return null;
  try { const i = await app.getInfo(); return { code: Number(i.build), name: i.version }; }
  catch { return null; }
}

/** Open a URL in the phone's browser, outside the app. In the app, going to another
 *  host does it: Capacitor hands it to Android instead of loading it in the WebView. */
export function openExternal(url) {
  if (isNative) location.href = url;
  else window.open(url, "_blank", "noopener");
}

// ---------- app shell ----------
export function initNative() {
  if (!isNative) return;
  document.documentElement.classList.add("native");
  setupChannel();
  // Android's back button needs nothing here: with no listener, Capacitor goes back
  // in the WebView's history (hash routes, open sheets) and leaves the app at the start.
}

// ---------- status bar ----------
/** The phone's status bar icons (clock, battery) for the app's theme: "dark" → light
 *  icons, "light" → dark icons, "auto" → follow the phone. Android picks them from the
 *  phone's setting, so a theme forced in Ajustes would leave them invisible. */
export function setStatusBarTheme(theme) {
  const style = { dark: "DARK", light: "LIGHT" }[theme] || "DEFAULT";
  plugin("SystemBars")?.setStyle({ style }).catch(() => {});
}

/** Full screen: the status and navigation bars hidden (a swipe from the edge shows them
 *  for a moment), or back. Outside the app, nothing. */
export function setSystemBarsHidden(hidden) {
  const bars = plugin("SystemBars");
  (hidden ? bars?.hide() : bars?.show())?.catch(() => {});
}
