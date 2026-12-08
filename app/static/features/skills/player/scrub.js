// The player's time bar: where you are between the clock's ends, the span of each hold
// shaded under it, and a thumb to drag with the time above it while you drag. Dragging
// pauses the clips and moves them with your finger (stage.js gives each clip its next
// position once it has shown the last one, so a slow decoder isn't flooded); letting go
// plays on if it was playing. For screen readers and keys it's a slider: ← → move a
// frame, PgUp / PgDn a second.
import { h } from "../../../core/dom.js";

/**
 * clock: the player's; lengths: each hold's length in seconds (its span from τ = 0);
 * fps: of the pose tracks (a key step); fmt(τ): the time as text.
 * → { el, update(τ) }
 */
export function createScrub(clock, { lengths, fps, fmt }) {
  const range = clock.to - clock.from;
  const pct = (t) => ((t - clock.from) / range) * 100;
  const fill = h("div", { class: "rv-scrub-fill" });
  const bands = lengths.map((len) => h("div", { class: "rv-scrub-band", style: `left: ${pct(0)}%; width: ${pct(len) - pct(0)}%` }));
  const track = h("div", { class: "rv-scrub-track" }, fill, h("div", { class: "rv-scrub-bands" }, bands));
  const thumb = h("div", { class: "rv-scrub-thumb" });
  const tip = h("div", { class: "rv-scrub-tip", "aria-hidden": "true" });
  const el = h("div", { class: "rv-scrub", role: "slider", tabindex: "0", "aria-label": "Tiempo del aguante",
    "aria-valuemin": clock.from.toFixed(1), "aria-valuemax": clock.to.toFixed(1) }, track, thumb, tip);

  const at = (e) => {
    const r = track.getBoundingClientRect();
    return clock.from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * range;
  };
  let resume = false;
  el.addEventListener("pointerdown", (e) => {
    resume = clock.playing();
    clock.pause();
    el.setPointerCapture(e.pointerId);
    el.dataset.dragging = "";
    clock.seek(at(e));
  });
  el.addEventListener("pointermove", (e) => { if (el.hasPointerCapture(e.pointerId)) clock.seek(at(e)); });
  const release = () => {
    if (!("dragging" in el.dataset)) return;
    delete el.dataset.dragging;
    if (resume) clock.play();
  };
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
  el.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: -1 / fps, ArrowRight: 1 / fps, PageDown: -1, PageUp: 1 }[e.key];
    if (d == null) return;
    e.preventDefault();
    clock.pause();
    clock.seek(clock.time() + d);
  });

  return {
    el,
    update(t) {
      const p = `${pct(t)}%`;
      fill.style.width = p;
      thumb.style.left = p;
      tip.style.left = p;
      tip.textContent = fmt(t);
      el.setAttribute("aria-valuenow", t.toFixed(1));
      el.setAttribute("aria-valuetext", `${fmt(t)} del aguante`);
    },
  };
}
