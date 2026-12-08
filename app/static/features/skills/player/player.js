// Holds played together: one clock (clock.js) in hold time moving one or more stages
// (stage.js), and the controls under them: frame back, play / pause / again, the time
// and speed, frame forward, full screen; and the choice to see them over their clips or
// the skeletons alone. The hold review plays one; the comparison, two.
import * as nav from "../../../core/nav.js";
import { h } from "../../../core/dom.js";
import { setSystemBarsHidden } from "../../../platform/native.js";
import { toast } from "../../../ui/overlays.js";
import { createClock } from "./clock.js";

const SPEEDS = [1, 0.5, 0.25];
const AGAIN_FROM = -1.5;   // "ver de nuevo" starts this long before the holds
const MODE_KEY = "libreta.review.mode";   // over the clips or the skeletons, for this session
const ICON = {
  full: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  exit: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>',
};

const fmtTau = (t) => `${t < -0.05 ? "−" : ""}${(Math.round(Math.abs(t) * 10) / 10).toLocaleString("es-ES")} s`;

/**
 * stages: from createStage; fps: of their pose tracks (frame by frame steps).
 * The clock runs from the earliest stage's first frame to the latest one's last.
 * Starts over the clips (once on screen) unless you chose the skeletons this session.
 * → { clock, frame(...content), modes, again(), onTick(fn) }: frame() is what the view
 *   shows of the player, the stages it laid out with the controls under them, the part
 *   that goes full screen.
 */
export function createPlayer(stages, { fps = 10 } = {}) {
  const clock = createClock({ from: Math.min(...stages.map((s) => s.span.from)), to: Math.max(...stages.map((s) => s.span.to)) });
  const again = () => { clock.seek(Math.max(clock.from, AGAIN_FROM)); clock.play(); };
  for (const s of stages) s.onReplay = again;

  // the clip that leads: the one that covers the most, of those shown over their video
  let leader = null;
  const lead = () => {
    const next = stages.filter((s) => s.mode() === "video").sort((a, b) => b.span.to - a.span.to)[0] || null;
    if (next !== leader) { leader = next; clock.follow(next ? next.source : null); }
  };

  clock.onTick((tau) => {
    if (!stages[0].el.isConnected) { stages.forEach((s) => s.stop()); clock.pause(); if (closeFull) leaveFull(); return; }
    lead();
    const playing = clock.playing();
    for (const s of stages) { s.sync(tau, playing, clock.rate()); s.draw(tau); s.showReplay(clock.ended()); }
    clock.stall(playing && stages.some((s) => s.waiting()));
    controls();
  });

  const playBtn = h("button", { "aria-label": "Reproducir", onclick: () => (clock.ended() ? again() : clock.playing() ? clock.pause() : clock.play()) });
  const speedBtn = h("button", { "aria-label": "Velocidad", onclick: () => clock.setRate(SPEEDS[(SPEEDS.indexOf(clock.rate()) + 1) % SPEEDS.length]) });
  const timeText = h("div", { class: "rv-time" });
  const step = (d) => { clock.pause(); clock.seek(clock.time() + d / fps); };
  function controls() {
    const ended = clock.ended(), playing = clock.playing();
    playBtn.textContent = ended ? "↻" : playing ? "❚❚" : "▶︎";
    playBtn.setAttribute("aria-label", ended ? "Ver de nuevo" : playing ? "Pausa" : "Reproducir");
    speedBtn.textContent = `${clock.rate().toLocaleString("es-ES")}×`;
    timeText.textContent = `${fmtTau(clock.time())} del aguante`;
  }
  const fullBtn = h("button", { class: "rv-full-btn", onclick: () => (closeFull ? closeFull() : enterFull()) });
  const bar = h("div", { class: "rv-controls" },
    h("button", { "aria-label": "Fotograma anterior", onclick: () => step(-1) }, "◀︎"),
    playBtn, timeText, speedBtn,
    h("button", { "aria-label": "Fotograma siguiente", onclick: () => step(1) }, "▶︎|"),
    fullBtn);

  // full screen: the frame over everything, the phone's bars hidden; back leaves it
  const box = h("div", { class: "rv-player" });
  let closeFull = null;
  const showFull = (on) => {
    if (box.classList.contains("full") !== on) setSystemBarsHidden(on);
    box.classList.toggle("full", on);
    fullBtn.innerHTML = on ? ICON.exit : ICON.full;
    fullBtn.setAttribute("aria-label", on ? "Salir de pantalla completa" : "Pantalla completa");
    clock.redraw();
  };
  const leaveFull = () => { closeFull = null; showFull(false); };
  const enterFull = () => {
    const close = nav.layer("playerFull", leaveFull);
    closeFull = () => { close(); leaveFull(); };
    showFull(true);
  };
  showFull(false);
  controls();

  // over the clips or the skeletons alone; a stage without its clip shows its skeleton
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

  const frame = (...content) => { box.replaceChildren(...content, bar); return box; };
  return { clock, frame, modes, again, onTick: clock.onTick };
}
