import { h } from "./core/dom.js";
import { toast } from "./ui/overlays.js";
import { flush, initQueue } from "./data/queue.js";
import { initSaveStatus } from "./views/save-status.js";
import * as nav from "./core/nav.js";
import { applyTheme } from "./ui/theme.js";
import { initPress } from "./ui/press.js";
import { initNative, isNative } from "./platform/native.js";
import { initRest, showRestIdle } from "./features/workout/rest/rest.js";
import { initClips } from "./features/skills/clips.js";
import { renderHome, savedHome } from "./views/home.js";
import { renderWorkout } from "./views/workout/workout.js";
import { renderFinish } from "./views/workout/finish.js";
import { renderHistory, renderExercise } from "./views/history.js";
import { renderRoutine } from "./views/routine.js";
import { renderSettings } from "./views/settings.js";
import { renderProgress } from "./views/progress.js";
import { renderReview } from "./views/review.js";
import { renderCompare } from "./views/compare.js";
import { renderBlocks } from "./views/blocks.js";
import { renderBlock } from "./views/block.js";
import { renderSkillLog } from "./views/skill-log.js";

// [pattern, active tab, render, parent screen for "back" when there is no history,
//  instant: the screen from what the phone has saved, shown until render() is ready]
const routes = [
  [/^#?\/?$/, "home", () => renderHome(), null, savedHome],
  [/^#\/w\/([\w-]+)$/, "home", (m) => renderWorkout(m[1]), "#/"],
  [/^#\/hecho\/([\w-]+)$/, "home", (m) => renderFinish(m[1]), "#/"],
  [/^#\/progreso\/(\d+)$/, "progreso", (m) => renderProgress(Number(m[1])), "#/progreso"],
  [/^#\/progreso$/, "progreso", () => renderProgress(null), null],
  [/^#\/aguante\/(.+)$/, "progreso", (m) => renderReview(decodeURIComponent(m[1])), "#/progreso"],
  [/^#\/comparar\/(\w+)(?:\?(.*))?$/, "progreso", (m) => renderCompare(m[1], m[2]), "#/progreso"],
  [/^#\/skill\/(\w+)(?:\?(.*))?$/, "progreso", (m) => renderSkillLog(m[1], m[2]), "#/progreso"],
  [/^#\/historial$/, "historial", () => renderHistory(), null],
  [/^#\/ejercicio\/(\d+)$/, "historial", (m) => renderExercise(Number(m[1])), "#/historial"],
  [/^#\/rutina$/, "rutina", () => renderRoutine(), null],
  [/^#\/ajustes$/, null, () => renderSettings(), "#/"],
  [/^#\/bloques$/, null, () => renderBlocks(), "#/ajustes"],
  [/^#\/bloques\/(\d+)$/, null, (m) => renderBlock(Number(m[1])), "#/bloques"],
];

let current = null;  // { parent }
let routeSeq = 0;     // only the latest navigation may paint the screen

// Android style: an arrow and the screen's title (Android's back gesture does the same);
// the tabs' own screens show the app's name.
const ARROW = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';
function topbar(info, parent, hash) {
  const left = document.getElementById("topbar-left");
  if (parent) {
    const target = info.prev && nav.canGoBack() ? info.prev : parent;
    const back = h("button", { class: "back icon ghost", "aria-label": `Volver a ${nav.labelOf(target)}`, onclick: () => nav.back(parent) });
    back.innerHTML = ARROW;
    left.replaceChildren(back, h("span", { class: "title" }, nav.labelOf(hash)));
  } else {
    left.replaceChildren(h("a", { href: "#/", class: "brand" }, "Libreta"));
  }
}

async function route() {
  const view = document.getElementById("view");
  const hash = location.hash || "#/";
  const found = routes.find(([re]) => re.test(hash));
  if (!found) { nav.replace("#/"); return; }
  const [re, tab, render, parent, instant] = found;
  const seq = ++routeSeq;
  const before = window.scrollY;
  const info = nav.enter(hash);
  current = { parent };
  document.querySelectorAll(".tabs a").forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  topbar(info, parent, hash);
  const gear = document.querySelector(".topbar .gear");
  if (hash.startsWith("#/ajustes")) gear.setAttribute("aria-current", "page"); else gear.removeAttribute("aria-current");
  // Paint at once what the phone has saved, if this screen can; the real one replaces
  // it below without moving the scroll. Not after an action (refresh, replace): the
  // saved copy would flash the state from before it.
  let shownSaved = false;
  if (instant && (info.kind === "push" || info.kind === "pop")) {
    try {
      const nodes = instant(hash.match(re));
      if (nodes) {
        showRestIdle(false);
        view.replaceChildren(...[nodes].flat());
        view.dataset.saved = "1";
        nav.restoreScroll(info.kind, before);
        shownSaved = true;
      }
    } catch {}
  }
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
    delete view.dataset.saved;
  } catch (e) {
    if (seq !== routeSeq) return;
    if (shownSaved) return;   // keep the saved screen; the save status says it's offline
    view.replaceChildren(h("div", { class: "card" },
      h("p", {}, "No se pudo cargar: ", e.message),
      h("button", { onclick: route }, "Reintentar")));
  }
  if (!shownSaved) nav.restoreScroll(info.kind, before);
}

applyTheme();   // also sets the browser bar color for a forced theme
// The top bar's height, for what sticks under it (the session bar).
const topbarEl = document.querySelector(".topbar");
const measureTopbar = () => document.documentElement.style.setProperty("--topbar-h", `${topbarEl.offsetHeight}px`);
new ResizeObserver(measureTopbar).observe(topbarEl);

// With the keyboard up, the screen shrinks (the Android app resizes, the browser's
// visual viewport shrinks): hide the tabs and the rest bar, as Android apps do, so
// the field and what's under it (suggestions) keep the room.
let fullHeight = 0;
const keyboardCheck = () => {
  const h = window.visualViewport?.height ?? innerHeight;
  const typing = document.activeElement?.matches?.("input:not([type=checkbox]):not([type=radio]), textarea")
    && document.activeElement.getAttribute("inputmode") !== "none";   // the app's pad isn't a keyboard
  if (!typing || h > fullHeight) fullHeight = h;   // the height with no keyboard
  document.body.classList.toggle("keyboard", !!typing && h < fullHeight - 120);
};
window.visualViewport?.addEventListener("resize", keyboardCheck);
window.addEventListener("resize", keyboardCheck);
document.addEventListener("focusin", keyboardCheck);
document.addEventListener("focusout", () => setTimeout(keyboardCheck));
screen.orientation?.addEventListener("change", () => { fullHeight = 0; setTimeout(keyboardCheck, 300); });
keyboardCheck();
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
initClips();   // clips an earlier session couldn't upload
initPress();   // a ripple where a button is pressed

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
