// Holds played together: one clock (clock.js) in hold time moving one or more stages
// (stage.js), with the time and the time bar (scrub.js) under them, then the controls:
// speed, frame back, play / pause / again, frame forward, full screen; and the choice
// to see them over their clips or the skeletons alone. The hold review plays one; the
// comparison, two.
//
// The player's state is on its frame as attributes, and the CSS shows what follows from
// it (which icon, whether the controls are on screen):
//   data-state="paused|playing|ended", data-full (full screen),
//   data-controls="shown|hidden" (full screen, playing, untouched for IDLE_MS).
// A tap on a picture plays or pauses; the first tap when the controls are hidden only
// brings them back. A clip that waits more than LOADING_MS gets a spinner.
import * as nav from "../../../core/nav.js";
import { h } from "../../../core/dom.js";
import { setSystemBarsHidden } from "../../../platform/native.js";
import { toast } from "../../../ui/overlays.js";
import { createClock } from "./clock.js";
import { createScrub } from "./scrub.js";

const SPEEDS = [1, 0.5, 0.25];
const AGAIN_FROM = -1.5;   // "ver de nuevo" starts this long before the holds
const MODE_KEY = "libreta.review.mode";   // over the clips or the skeletons, for this session
const IDLE_MS = 2000;      // full screen, playing: the controls go after this long untouched
const LOADING_MS = 500;    // a clip waiting this long gets a spinner (shorter waits would flash it)
const TAP = { px: 10, ms: 500 };   // a touch that moved less and lasted less is a tap
const LABEL = { paused: "Reproducir", playing: "Pausa", ended: "Ver de nuevo" };
// every icon the same size, drawn (text glyphs like ▶ and ❚❚ come out at each font's size)
const svg = (body) => `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const solid = (d) => `<path d="${d}" fill="currentColor"/>`;
const line = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
const ICON = {
  play: svg(solid("M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z")),
  pause: svg(solid("M7 5h3.5v14H7zM13.5 5H17v14h-3.5z")),
  again: svg(line("M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5")),
  back: svg(`${line("M6 5v14")}${solid("M18 6.2v11.6a.8.8 0 0 1-1.25.66L9 12.66a.8.8 0 0 1 0-1.32l7.75-5.8A.8.8 0 0 1 18 6.2z")}`),
  forward: svg(`${line("M18 5v14")}${solid("M6 6.2v11.6a.8.8 0 0 0 1.25.66L15 12.66a.8.8 0 0 0 0-1.32L7.25 5.54A.8.8 0 0 0 6 6.2z")}`),
  full: svg(line("M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5")),
  exit: svg(line("M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5")),
};
const icon = (html) => { const b = document.createElement("span"); b.innerHTML = html; return b.firstChild; };

const fmtTau = (t) => `${t < -0.05 ? "−" : ""}${(Math.round(Math.abs(t) * 10) / 10).toLocaleString("es-ES")} s`;

/**
 * stages: from createStage; fps: of their pose tracks (frame by frame steps).
 * The clock runs from the earliest stage's first frame to the latest one's last.
 * Starts over the clips (once on screen) unless you chose the skeletons this session.
 * → { clock, frame(...content), modes, again(), onTick(fn) }: frame() is what the view
 *   shows of the player, the stages it laid out with the bar and controls under them,
 *   the part that goes full screen.
 */
export function createPlayer(stages, { fps = 10 } = {}) {
  const clock = createClock({ from: Math.min(...stages.map((s) => s.span.from)), to: Math.max(...stages.map((s) => s.span.to)) });
  const again = () => { clock.seek(Math.max(clock.from, AGAIN_FROM)); clock.play(); };
  const toggle = () => (clock.ended() ? again() : clock.playing() ? clock.pause() : clock.play());
  for (const s of stages) { s.onReplay = again; s.onSeeked = clock.redraw; }
  const box = h("div", { class: "rv-player" });

  // ---- controls ----
  const playBtn = h("button", { class: "rv-btn rv-play", onclick: toggle },
    h("span", { class: "i-play" }, icon(ICON.play)), h("span", { class: "i-pause" }, icon(ICON.pause)), h("span", { class: "i-again" }, icon(ICON.again)));
  const speedBtn = h("button", { class: "rv-btn rv-speed", "aria-label": "Velocidad", onclick: () => clock.setRate(SPEEDS[(SPEEDS.indexOf(clock.rate()) + 1) % SPEEDS.length]) });
  const step = (d) => { clock.pause(); clock.seek(clock.time() + d / fps); };
  const fullBtn = h("button", { class: "rv-btn rv-full-btn", onclick: () => (closeFull ? closeFull() : enterFull()) },
    h("span", { class: "i-full" }, icon(ICON.full)), h("span", { class: "i-exit" }, icon(ICON.exit)));
  const bar = h("div", { class: "rv-controls" },
    speedBtn,
    h("button", { class: "rv-btn", "aria-label": "Fotograma anterior", onclick: () => step(-1) }, icon(ICON.back)),
    playBtn,
    h("button", { class: "rv-btn", "aria-label": "Fotograma siguiente", onclick: () => step(1) }, icon(ICON.forward)),
    fullBtn);
  // the time on the left of the bar
  const timeText = h("div", { class: "rv-time" });
  const scrub = createScrub(clock, { fps, fmt: fmtTau });
  const seek = h("div", { class: "rv-seek" }, timeText, scrub.el);

  // ---- state → attributes (the CSS does the rest) ----
  let lastTouch = performance.now(), full = false;
  const waitingSince = new Map();
  function update() {
    const state = clock.ended() ? "ended" : clock.playing() ? "playing" : "paused";
    if (box.dataset.state !== state) { box.dataset.state = state; playBtn.setAttribute("aria-label", LABEL[state]); }
    const controls = full && state === "playing" && performance.now() - lastTouch > IDLE_MS ? "hidden" : "shown";
    if (box.dataset.controls !== controls) box.dataset.controls = controls;
    speedBtn.textContent = `${clock.rate().toLocaleString("es-ES")}×`;
    timeText.textContent = fmtTau(clock.time());
    scrub.update(clock.time());
  }
  // any touch in the player keeps (or brings back) the controls
  let hiddenAtTouch = false;
  box.addEventListener("pointerdown", () => {
    hiddenAtTouch = box.dataset.controls === "hidden";
    lastTouch = performance.now();
    update();
  }, { capture: true });

  // ---- the clock moves the stages ----
  // the clip that leads: the one that covers the most, of those shown over their video
  let leader = null;
  const lead = () => {
    const next = stages.filter((s) => s.mode() === "video").sort((a, b) => b.span.to - a.span.to)[0] || null;
    if (next !== leader) { leader = next; clock.follow(next ? next.source : null); }
  };
  clock.onTick((tau) => {
    if (!stages[0].el.isConnected) { stages.forEach((s) => s.stop()); clock.pause(); if (closeFull) leaveFull(); return; }
    lead();
    const playing = clock.playing(), now = performance.now();
    for (const s of stages) {
      s.sync(tau, playing, clock.rate());
      s.draw(tau);
      s.showReplay(clock.ended());
      if (!(playing && s.waiting())) waitingSince.delete(s);
      else if (!waitingSince.has(s)) waitingSince.set(s, now);
      s.showLoading(waitingSince.has(s) && now - waitingSince.get(s) > LOADING_MS);
    }
    clock.stall(waitingSince.size > 0);
    update();
  });

  // ---- a tap on a picture: play / pause, or only the controls back ----
  for (const s of stages) {
    let down = null;
    s.el.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    s.el.addEventListener("pointerup", (e) => {
      const tap = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < TAP.px && performance.now() - down.t < TAP.ms;
      down = null;
      if (!tap || e.target.closest("button")) return;   // the big ↻ is a button of its own
      if (!hiddenAtTouch) toggle();
    });
  }

  // ---- full screen: the frame over everything, the phone's bars hidden; back leaves it ----
  let closeFull = null;
  const showFull = (on) => {
    if (full !== on) setSystemBarsHidden(on);
    full = on;
    if (on) box.dataset.full = ""; else delete box.dataset.full;
    fullBtn.setAttribute("aria-label", on ? "Salir de pantalla completa" : "Pantalla completa");
    lastTouch = performance.now();
    clock.redraw();
  };
  const leaveFull = () => { closeFull = null; showFull(false); };
  const enterFull = () => {
    const close = nav.layer("playerFull", leaveFull);
    closeFull = () => { close(); leaveFull(); };
    showFull(true);
  };
  fullBtn.setAttribute("aria-label", "Pantalla completa");
  update();

  // ---- over the clips or the skeletons alone; a stage without its clip shows its skeleton ----
  const anyClip = stages.some((s) => s.hasClip);
  const modeBtns = { video: h("button", { disabled: !anyClip, onclick: () => setMode("video", true) }, "Sobre el vídeo"),
    skeleton: h("button", { onclick: () => setMode("skeleton", true) }, "Solo esqueleto") };
  async function setMode(want, chosen = false) {
    if (chosen) sessionStorage.setItem(MODE_KEY, want);
    clock.pause();
    const got = await Promise.all(stages.map((s) => s.setMode(want)));
    if (want === "video" && stages.some((s, i) => s.hasClip && got[i] !== "video")) {
      toast(stages.length > 1 ? "No se pudo cargar algún clip" : "No se pudo cargar el clip de este aguante");
    }
    const shown = got.includes("video") ? "video" : "skeleton";
    for (const [k, b] of Object.entries(modeBtns)) { b.classList.toggle("on", k === shown); b.setAttribute("aria-pressed", String(k === shown)); }
    clock.redraw();
  }
  const modes = h("div", { class: "seg rv-mode", role: "group", "aria-label": "Qué ver" }, modeBtns.video, modeBtns.skeleton);
  requestAnimationFrame(() => setMode(anyClip && sessionStorage.getItem(MODE_KEY) !== "skeleton" ? "video" : "skeleton"));

  // redraw on rotation / resize while on screen
  const ro = new ResizeObserver(() => { if (stages[0].el.isConnected) clock.redraw(); else ro.disconnect(); });
  for (const s of stages) ro.observe(s.el);

  const frame = (...content) => { box.replaceChildren(...content, seek, bar); return box; };
  return { clock, frame, modes, again, onTick: clock.onTick };
}
