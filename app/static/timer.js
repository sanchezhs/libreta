// Stopwatch for timed sets (planks, L-sits, holds). It counts up, beeps and vibrates
// when each target time is reached, and "Parar" writes the time into the set.
//
// Time is measured from a start timestamp, not by counting ticks, so a locked phone
// or a throttled tab never loses seconds. A running timer is also kept in
// localStorage: if the phone kills the app mid-hold, reopening the workout resumes it.

import { h } from "./dom.js";
import { sheet } from "./ui.js";
import { fmtDur } from "./format.js";
import { cancelNotify, keepAwake, notifyAt, onBackground, vibrate } from "./native.js";

const KEY = "libreta.timer.v1";
const NOTIFY_IDS = [7001, 7002, 7003, 7004];   // one per target; only one timer runs at a time
const COUNTDOWN = 3;

// Android app: notify when a target is reached with the screen off (Ajustes; on by default).
const NKEY = "libreta.timer.notify";
export const timerNotify = () => { try { return localStorage.getItem(NKEY) !== "0"; } catch { return true; } };
export const setTimerNotify = (on) => { try { localStorage.setItem(NKEY, on ? "1" : "0"); } catch {} };

export const runningTimer = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const keep = (t) => { try { localStorage.setItem(KEY, JSON.stringify(t)); } catch {} };
const forget = () => { try { localStorage.removeItem(KEY); } catch {} };

// ---------- sound, vibration, screen ----------
let audio = null;
export function beep(freq = 880, ms = 180) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.3, audio.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000);
    o.connect(g).connect(audio.destination);
    o.start(); o.stop(audio.currentTime + ms / 1000 + 0.02);
  } catch {}
}
const buzz = (p) => vibrate(p);

let lock = null;
async function keepScreenOn(on) {
  if (await keepAwake(on)) return;   // the Android app: native, the WebView may lack Wake Lock
  try {
    if (on && !lock && navigator.wakeLock && document.visibilityState === "visible") {
      lock = await navigator.wakeLock.request("screen");
      lock.addEventListener("release", () => { lock = null; });
    } else if (!on && lock) { await lock.release(); lock = null; }
  } catch { lock = null; }
}

/**
 * Open the timer for one set.
 * opts: { name, setNo, targets: [seconds…], targetText, prev (seconds), resume: {start},
 *         key: {workout_id, set_id}, onSave(seconds) }
 */
export function openTimer({ name, setNo, targets = [], targetText, prev, resume, key, onSave }) {
  let phase = "ready";        // ready -> countdown -> running
  let start = null;           // ms timestamp when the hold started
  let tick = null;
  let reached = 0;            // how many targets already announced
  let saved = false;

  const clock = h("div", { class: "timer-clock num", role: "timer", "aria-live": "off" }, "0:00");
  const status = h("div", { class: "timer-status", "aria-live": "polite" }, targets.length ? `Objetivo ${targetText}` : "Sin objetivo");
  const actions = h("div", { class: "dlg-actions" });

  const elapsed = () => (start == null ? 0 : Math.max(0, (Date.now() - start) / 1000));

  const draw = () => {
    if (phase === "countdown") {
      const left = Math.ceil((start - Date.now()) / 1000);
      if (left <= 0) { phase = "running"; beep(1320, 350); buzz(200); drawActions(); }
      else { clock.textContent = String(left); clock.className = "timer-clock num countdown"; return; }
    }
    if (phase !== "running") return;
    const t = elapsed();
    clock.textContent = fmtDur(Math.floor(t));
    while (reached < targets.length && t >= targets[reached]) {
      reached++;
      const last = reached === targets.length;
      beep(last ? 1320 : 990, last ? 500 : 250);
      buzz(last ? [200, 100, 200, 100, 400] : [250]);
      status.textContent = last ? "¡Objetivo cumplido!" : `Mínimo cumplido · sigue hasta ${fmtDur(targets.at(-1))}`;
    }
    clock.className = `timer-clock num${reached ? " reached" : ""}`;
  };

  const run = () => {
    clearInterval(tick);
    tick = setInterval(draw, 200);
    keepScreenOn(true);
    draw();
  };

  const begin = (withCountdown) => {
    beep(660, 60);  // also unlocks audio on iOS: it must start from a tap
    start = Date.now() + (withCountdown ? COUNTDOWN * 1000 : 0);
    phase = withCountdown ? "countdown" : "running";
    keep({ ...key, start });
    if (withCountdown) {  // a short beep on each second of the countdown
      for (let i = 1; i < COUNTDOWN; i++) setTimeout(() => phase === "countdown" && beep(660, 80), i * 1000);
    }
    drawActions();
    run();
  };

  const finish = (save) => {
    const secs = Math.floor(elapsed());
    clearInterval(tick);
    keepScreenOn(false);
    cancelNotify(NOTIFY_IDS);
    forget();
    if (save && phase === "running" && secs > 0 && !saved) { saved = true; onSave(secs); }
    phase = "ready";
  };

  let close;
  const drawActions = () => {
    if (phase === "ready") {
      actions.replaceChildren(
        h("button", { onclick: () => begin(false) }, "Sin cuenta atrás"),
        h("button", { class: "primary", autofocus: true, onclick: () => begin(true) }, "Empezar"));
    } else {
      actions.replaceChildren(
        h("button", { onclick: () => { finish(false); close(); } }, "Descartar"),
        h("button", { class: "primary", onclick: () => { finish(true); close(); } }, "Parar y guardar"));
    }
  };

  if (resume?.start) {  // the app was closed mid-hold: carry on from the saved start
    start = resume.start;
    phase = Date.now() < start ? "countdown" : "running";
    reached = targets.filter((x) => x <= elapsed()).length;
  }
  drawActions();

  const onVisible = () => { if (document.visibilityState === "visible" && phase !== "ready") { keepScreenOn(true); draw(); } };
  document.addEventListener("visibilitychange", onVisible);

  // Android app: with the screen off or the app in the background JS stops, so the
  // targets still ahead become notifications; back in the app, the beep takes over.
  const stopBg = onBackground((away) => {
    if (!away) { cancelNotify(NOTIFY_IDS); return; }
    if (phase === "ready" || start == null || !timerNotify()) return;
    notifyAt(targets.slice(reached, reached + NOTIFY_IDS.length).map((secs, i) => {
      const last = reached + i === targets.length - 1;
      return { id: NOTIFY_IDS[i], at: start + secs * 1000,
               title: last ? "¡Objetivo cumplido!" : "Mínimo cumplido",
               body: `${name} · serie ${setNo} · ${fmtDur(secs)}` };
    }));
  });

  close = sheet(() => [
    h("div", {},
      h("h2", { style: "margin:0" }, name),
      h("div", { class: "muted small" }, `Serie ${setNo}`, prev ? ` · la última vez ${fmtDur(prev)}` : "")),
    clock, status, actions,
  ], { variant: "center", label: `Cronómetro: ${name}` });

  // A tap outside must not end a hold by accident; closing with "back" saves the
  // time so far (you most likely just finished and reached for the phone).
  document.getElementById("sheet").onclick = null;
  close.closed.then(() => {
    document.removeEventListener("visibilitychange", onVisible);
    stopBg();
    if (phase !== "ready") finish(true);
  });

  if (phase !== "ready") run();
  return close;
}
