// Rest between sets. Optional and off by default: Ajustes → Descanso sets how long it
// is, whether it starts by itself when a set is logged, and whether the Android app
// notifies when it ends. A bar above the tabs counts down; it can be lengthened,
// shortened or skipped, and ignoring it does nothing: it never blocks anything.
//
// Like the stopwatch, it is measured from a timestamp and kept in localStorage, so a
// locked phone or a killed app doesn't lose it.

import { h } from "./dom.js";
import { fmtDur } from "./format.js";
import { beep } from "./timer.js";
import { cancelNotify, notifyAt, onBackground, vibrate } from "./native.js";

const SKEY = "libreta.rest.settings.v1";
const RKEY = "libreta.rest.v1";
const NOTIFY_ID = 7101;
export const REST_CHOICES = [60, 90, 120, 150, 180, 240, 300];
const DEFAULTS = { secs: 0, auto: true, notify: true };   // secs 0 = off

export function restSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SKEY)) }; } catch { return { ...DEFAULTS }; }
}
export function setRestSettings(patch) {
  const s = { ...restSettings(), ...patch };
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch {}
  if (!s.secs) stop();
  draw();
}

// { end (ms), total (s), label } while resting; null otherwise.
let rest = null;
try { rest = JSON.parse(localStorage.getItem(RKEY)); } catch {}
const keep = () => { try { rest ? localStorage.setItem(RKEY, JSON.stringify(rest)) : localStorage.removeItem(RKEY); } catch {} };

let idle = false;        // the workout screen is open: offer a "start" button
let doneAt = 0;          // when the last rest ended (shows "¡Listo!" for a moment)
let tick = null;
let bar = null;

const left = () => (rest ? Math.ceil((rest.end - Date.now()) / 1000) : 0);

/** Start (or restart) the rest. label: what comes next, for the notification. */
export function startRest(label) {
  const { secs } = restSettings();
  if (!secs) return;
  rest = { end: Date.now() + secs * 1000, total: secs, label: label || null };
  doneAt = 0;
  keep();
  run();
}

/** A set was just logged: start the rest if the user wants that. */
export function autoRest(label) {
  const s = restSettings();
  if (s.secs && s.auto) startRest(label);
}

/** The workout screen calls this with true; any other screen resets it (app.js). */
export function showRestIdle(on) { idle = on; draw(); }

function adjust(delta) {
  if (!rest) return;
  rest.end += delta * 1000;
  rest.total = Math.max(1, rest.total + delta);
  keep();
  if (left() <= 0) finish(false); else draw();
}

function stop() {
  rest = null; keep();
  clearInterval(tick); tick = null;
  cancelNotify([NOTIFY_ID]);
  draw();
}

function finish(alert) {
  stop();
  doneAt = Date.now();
  if (alert) { beep(990, 250); setTimeout(() => beep(1320, 400), 300); vibrate([200, 100, 300]); }
  draw();
  setTimeout(draw, 6000);   // "¡Listo!" goes away by itself
}

function run() {
  clearInterval(tick);
  tick = setInterval(() => {
    if (left() <= 0) finish(document.visibilityState === "visible");
    else draw();
  }, 250);
  draw();
}

function draw() {
  bar ||= document.body.appendChild(h("div", { class: "rest-bar", role: "region", "aria-label": "Descanso" }));
  const { secs } = restSettings();
  const justDone = !rest && doneAt && Date.now() - doneAt < 6000;
  const show = rest || justDone || (idle && secs);
  bar.hidden = !show;
  document.body.classList.toggle("has-rest", !!show);
  if (!show) return;
  bar.style.bottom = `${document.querySelector(".tabs")?.offsetHeight || 0}px`;   // right on top of the tabs

  if (rest) {
    const l = Math.max(0, left());
    const pct = Math.min(100, 100 - (l / rest.total) * 100);
    bar.className = "rest-bar running";
    bar.replaceChildren(
      h("div", { class: "rest-progress", style: `width:${pct}%` }),
      h("span", { class: "rest-label" }, "Descanso"),
      h("span", { class: "rest-clock num", role: "timer" }, fmtDur(l)),
      h("button", { class: "ghost", "aria-label": "15 segundos menos", onclick: () => adjust(-15) }, "−15"),
      h("button", { class: "ghost", "aria-label": "15 segundos más", onclick: () => adjust(15) }, "+15"),
      h("button", { class: "ghost", onclick: stop }, "Saltar"));
  } else if (justDone) {
    bar.className = "rest-bar done";
    bar.replaceChildren(
      h("span", { class: "rest-label", role: "status" }, "¡Listo! A por la siguiente serie"),
      h("button", { class: "ghost", onclick: () => { doneAt = 0; draw(); } }, "OK"));
  } else {
    bar.className = "rest-bar idle";
    bar.replaceChildren(
      h("span", { class: "rest-label muted" }, "Descanso"),
      h("button", { class: "ghost", onclick: () => startRest() }, `Empezar ${fmtDur(secs)}`));
  }
}

export function initRest() {
  if (rest) {
    if (left() > 0) run();
    else if (Date.now() - rest.end < 60_000) finish(false);   // ended while the app was closed
    else stop();
  }
  // With the screen off or the app in the background, the Android app hands the end
  // of the rest to the OS; back in the app, the bar and the beep take over again.
  onBackground((away) => {
    if (!away) { cancelNotify([NOTIFY_ID]); if (rest && left() <= 0) finish(false); return; }
    if (!rest || !restSettings().notify) return;
    notifyAt([{ id: NOTIFY_ID, at: rest.end, title: "Descanso terminado",
      body: rest.label ? `Siguiente: ${rest.label}` : "A por la siguiente serie" }]);
  });
}
