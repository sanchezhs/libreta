import { h } from "./core/dom.js";
import { toast } from "./ui/overlays.js";
import { flush, initQueue } from "./data/offline.js";
import { initSaveStatus } from "./views/save-status.js";
import * as nav from "./core/nav.js";
import { applyTheme } from "./ui/theme.js";
import { initNative, isNative } from "./platform/native.js";
import { initRest, showRestIdle } from "./features/rest/rest.js";
import { renderHome } from "./views/home.js";
import { renderWorkout } from "./views/workout/workout.js";
import { renderHistory, renderExercise } from "./views/history.js";
import { renderRoutine } from "./views/routine.js";
import { renderSettings } from "./views/settings.js";
import { renderProgress } from "./views/progress.js";
import { renderReview } from "./views/review.js";

// [pattern, active tab, render, parent screen for "back" when there is no history]
const routes = [
  [/^#?\/?$/, "home", () => renderHome(), null],
  [/^#\/w\/([\w-]+)$/, "home", (m) => renderWorkout(m[1]), "#/"],
  [/^#\/progreso\/(\d+)$/, "progreso", (m) => renderProgress(Number(m[1])), "#/progreso"],
  [/^#\/progreso$/, "progreso", () => renderProgress(null), null],
  [/^#\/aguante\/(.+)$/, "progreso", (m) => renderReview(decodeURIComponent(m[1])), "#/progreso"],
  [/^#\/historial$/, "historial", () => renderHistory(), null],
  [/^#\/ejercicio\/(\d+)$/, "historial", (m) => renderExercise(Number(m[1])), "#/historial"],
  [/^#\/rutina$/, "rutina", () => renderRoutine(), null],
  [/^#\/ajustes$/, null, () => renderSettings(), "#/"],
];

let current = null;  // { parent }
let routeSeq = 0;     // only the latest navigation may paint the screen

function topbar(info, parent) {
  const left = document.getElementById("topbar-left");
  if (parent) {
    const target = info.prev && nav.canGoBack() ? info.prev : parent;
    left.replaceChildren(h("button", {
      class: "back", "aria-label": `Volver a ${nav.labelOf(target)}`,
      onclick: () => nav.back(parent),
    }, h("span", { class: "chev", "aria-hidden": "true" }, "‹"), nav.labelOf(target)));
  } else {
    left.replaceChildren(h("a", { href: "#/", class: "brand" }, "Libreta"));
  }
}

async function route() {
  const view = document.getElementById("view");
  const hash = location.hash || "#/";
  const found = routes.find(([re]) => re.test(hash));
  if (!found) { nav.replace("#/"); return; }
  const [re, tab, render, parent] = found;
  const seq = ++routeSeq;
  const before = window.scrollY;
  const info = nav.enter(hash);
  current = { parent };
  document.querySelectorAll(".tabs a").forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  topbar(info, parent);
  const gear = document.querySelector(".topbar .gear");
  if (hash.startsWith("#/ajustes")) gear.setAttribute("aria-current", "page"); else gear.removeAttribute("aria-current");
  // Send pending changes first so the next screen reads fresh data, but never
  // keep the screen waiting on a bad connection: what's queued is shown anyway.
  await Promise.race([flush(), new Promise((r) => setTimeout(r, 2000))]);
  // With a slow connection, an earlier screen (another workout, or yesterday's home)
  // can finish loading after you have already moved on. It must not replace the
  // current one: its inputs would write sets into the workout you just left.
  if (seq !== routeSeq) return;
  showRestIdle(false);   // only the workout screen offers to start a rest
  try {
    const nodes = await render(hash.match(re));
    if (seq !== routeSeq) return;
    view.replaceChildren(...[nodes].flat());
  } catch (e) {
    if (seq !== routeSeq) return;
    view.replaceChildren(h("div", { class: "card" },
      h("p", {}, "No se pudo cargar: ", e.message),
      h("button", { onclick: route }, "Reintentar")));
  }
  nav.restoreScroll(info.kind, before);
}

applyTheme();   // also sets the browser bar color for a forced theme
// The top bar's height, for what sticks under it (the session bar).
const topbarEl = document.querySelector(".topbar");
const measureTopbar = () => document.documentElement.style.setProperty("--topbar-h", `${topbarEl.offsetHeight}px`);
new ResizeObserver(measureTopbar).observe(topbarEl);
nav.setRenderer(route);

// When the connection comes back, swap saved data for fresh data, unless you are
// typing in a field right now (re-rendering would steal the focus).
window.addEventListener("libreta:reconnected", () => {
  if (!document.activeElement?.matches("input, select, textarea")) nav.refresh();
});

// Any action that fails (typically: no connection) says so instead of doing nothing.
window.addEventListener("unhandledrejection", (e) => {
  toast(e.reason?.message || "Algo ha fallado");
});

// Offline support. Service workers only run on https:// or localhost. The Android
// app doesn't need one: its files are inside the APK.
initNative();
initRest();
if ("serviceWorker" in navigator && window.isSecureContext && !isNative) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  // A new version took over while the app was open: this page still runs the old
  // modules, and anything it loads from now on would be new. Reload to run one
  // version, but not in the middle of something (typing, a sheet, the stopwatch):
  // then wait until the app goes to the background.
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!controlled) { controlled = true; return; }   // first install: the page is already up to date
    const busy = () => document.activeElement?.matches("input, select, textarea") || !document.getElementById("sheet")?.hidden;
    if (!busy()) { location.reload(); return; }
    document.addEventListener("visibilitychange", () => { if (document.hidden) location.reload(); }, { once: true });
  });
}
window.addEventListener("hashchange", route);
initSaveStatus();
initQueue();
route();

nav.initSwipeBack(() => !!current?.parent || nav.canGoBack(), () => nav.back(current?.parent || "#/"));

// Tapping the tab you're already on scrolls it back to the top.
document.querySelector(".tabs").addEventListener("click", (e) => {
  const a = e.target.closest("a");
  if (a && a.getAttribute("href") === (location.hash || "#/")) { e.preventDefault(); window.scrollTo({ top: 0, behavior: "smooth" }); }
});

// Re-render home when coming back to the app on a new day.
let lastDay = new Date().toDateString();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  const d = new Date().toDateString();
  if (d !== lastDay && (location.hash === "" || location.hash === "#/")) { lastDay = d; route(); }
});
