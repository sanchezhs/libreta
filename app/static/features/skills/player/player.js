// Holds played together: one clock (clock.js) in hold time moving one or more stages
// (stage.js), and the controls under them: frame back, play / pause / again, the time
// and speed, frame forward. The hold review plays one; the comparison, two.
import { h } from "../../../core/dom.js";
import { createClock } from "./clock.js";

const SPEEDS = [1, 0.5, 0.25];
const AGAIN_FROM = -1.5;   // "ver de nuevo" starts this long before the holds

const fmtTau = (t) => `${t < -0.05 ? "−" : ""}${(Math.round(Math.abs(t) * 10) / 10).toLocaleString("es-ES")} s`;

/**
 * stages: from createStage; fps: of their pose tracks (frame by frame steps).
 * The clock runs from the earliest stage's first frame to the latest one's last.
 * → { clock, controls, again(), onTick(fn) }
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
    if (!stages[0].el.isConnected) { stages.forEach((s) => s.stop()); clock.pause(); return; }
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
  const bar = h("div", { class: "rv-controls" },
    h("button", { "aria-label": "Fotograma anterior", onclick: () => step(-1) }, "◀︎"),
    playBtn, timeText, speedBtn,
    h("button", { "aria-label": "Fotograma siguiente", onclick: () => step(1) }, "▶︎|"));
  controls();

  // redraw on rotation / resize while on screen
  const ro = new ResizeObserver(() => { if (stages[0].el.isConnected) clock.redraw(); else ro.disconnect(); });
  for (const s of stages) ro.observe(s.el);

  return { clock, controls: bar, again, onTick: clock.onTick };
}
