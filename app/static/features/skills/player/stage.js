// One hold on screen: its clip (kept by the server) under a canvas with the skeleton,
// the body line against the vertical and the angles of the skill's review spec, at
// hold time τ (logic.js holdSpan). A player (player.js) moves it; the view decides what
// else goes around it. Without its clip (an upload still pending on the phone) it shows
// the skeleton alone.
import { h } from "../../../core/dom.js";
import { mediaUrl } from "../../../data/api.js";
import { drawBones, fitRect } from "../analysis/draw.js";
import { trackFrames } from "../analysis/pose.js";
import { clipTime, holdSpan } from "../logic.js";

const DRIFT = 0.15;   // a following clip further than this from the clock is put back

const secs = (s) => `${(Math.round(s * 10) / 10).toLocaleString("es-ES")} s`;
const lineColor = (off, line) => (off < line.good ? "#3ccf8e" : off < line.warn ? "#f2b632" : "#ff7a45");

/**
 * hold: from /api/holds/{id} (with pose, and clip when uploaded); frameMetrics: the
 * skill detector's; spec: the skill's `review` entry (skills.js); onFrame(values, held):
 * the frame's values (null when no pose) after each draw; labels: the angles written
 * by the joints (off where the stage is small: two side by side).
 * → { el, span, hasClip, mode(), setMode(m), sync(τ, playing, rate), source, waiting(),
 *     draw(τ), setLabels(on), showReplay(on), showLoading(on), stop(), and two hooks the player sets:
 *     onReplay (what the big ↻ does), onSeeked (a seek finished: the clock may have
 *     moved on meanwhile, so sync again) }
 */
export function createStage(hold, { frameMetrics, spec, onFrame = null, labels: withLabels = true }) {
  let labels = withLabels;
  const pose = hold.pose, frames = trackFrames(pose), span = holdSpan(hold), side = pose.side;
  const frameAt = (tau) => frames[Math.max(0, Math.min(frames.length - 1, Math.round((tau - span.from) * pose.fps)))];
  const inHold = (tau) => tau >= -0.05 && tau <= span.length + 0.05;
  const liveFmt = Object.fromEntries(spec.live.map((m) => [m.key, m.format]));

  const video = h("video", { playsinline: true, preload: "auto" });
  // muted as a property (the attribute alone doesn't mute it): the clock starts the clip
  // from a frame, not from the tap, and only a muted video may play without one
  video.muted = video.defaultMuted = true;
  const canvas = h("canvas", {});
  const badge = h("div", { class: "rv-badge" });
  const replay = h("button", { class: "rv-replay", hidden: true, "aria-label": "Ver de nuevo", onclick: () => stage.onReplay?.() });
  replay.innerHTML = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
  const replayLabel = h("div", { class: "rv-replay-label", hidden: true }, "Ver de nuevo");
  const el = h("div", { class: "rv-stage skeleton", style: `aspect-ratio: ${pose.w} / ${pose.h}` },
    video, canvas, badge, replay, replayLabel);
  const ctx = canvas.getContext("2d");
  // sync() skips a clip still seeking; when it lands, the player syncs it again (paused,
  // nothing else would: a drag let go mid-seek would leave it on an older frame)
  video.addEventListener("seeked", () => stage.onSeeked?.());

  let mode = "skeleton";
  const clipSrc = hold.clip ? mediaUrl(`/api/clips/${encodeURIComponent(hold.id)}/video`) : null;

  /** "video" or "skeleton"; resolves with the mode it got (no clip, or it failed: skeleton). */
  async function setMode(m) {
    if (m === "video" && !clipSrc) m = "skeleton";
    if (m === "video" && video.getAttribute("src") !== clipSrc) {
      video.src = clipSrc;
      await new Promise((ok) => { video.onloadeddata = ok; video.onerror = ok; });
      if (video.error) m = "skeleton";
    }
    if (m !== "video") video.pause();
    mode = m;
    el.classList.toggle("skeleton", m !== "video");
    return m;
  }

  // the clip follows the clock: playing at its speed (put back when it drifts), or
  // still at the frame; outside the clip it waits at its first or last frame. A new
  // position only once it has shown the last one (dragging asks every frame)
  function sync(tau, playing, rate) {
    if (mode !== "video" || video.readyState < 1 || video.seeking) return;
    const target = clipTime(hold, tau), end = video.duration || Infinity;
    const outside = target < 0 || target >= end - 0.05;
    if (playing && !outside) {
      if (video.playbackRate !== rate) video.playbackRate = rate;
      if (Math.abs(video.currentTime - target) > DRIFT) video.currentTime = target;
      if (video.paused) video.play().catch(() => {});
    } else {
      if (!video.paused) video.pause();
      const at = Math.max(0, Math.min(end - 0.05, target));
      if (Math.abs(video.currentTime - at) > 0.02) video.currentTime = at;
    }
  }
  /** τ from the clip while it plays (to lead the clock), else null. */
  const source = () => (mode === "video" && !video.paused && !video.seeking
    ? video.currentTime - clipTime(hold, 0) : null);
  /** Playing but without the frames to go on. */
  const waiting = () => mode === "video" && !video.paused && video.readyState < 3;

  function label(text, x, y, align, color) {
    ctx.font = "600 15px system-ui, sans-serif"; ctx.textAlign = align; ctx.textBaseline = "middle";
    const w = ctx.measureText(text).width + 12, x0 = align === "left" ? x - 6 : x - w + 6;
    ctx.fillStyle = "rgb(0 0 0 / .65)"; ctx.beginPath(); ctx.roundRect(x0, y - 12, w, 24, 6); ctx.fill();
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  }

  function draw(tau) {
    const b = el.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!b.width) return;
    if (canvas.width !== Math.round(b.width * dpr)) { canvas.width = Math.round(b.width * dpr); canvas.height = Math.round(b.height * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, b.width, b.height);
    const f = frameAt(tau), held = inHold(tau);
    // where the picture is in the box (letterboxed when the box isn't its shape: full screen)
    const r = fitRect(pose.w, pose.h, b.width, b.height);
    badge.className = `rv-badge${held ? " hold" : ""}`;
    badge.textContent = held ? `En el aguante · ${secs(Math.max(0, tau))} / ${secs(span.length)}` : "Entrada o salida";
    badge.style.translate = `${Math.round(r.x)}px ${Math.round(r.y)}px`;   // on the picture's corner
    const fm = f.pts ? frameMetrics(f, side) : null;
    onFrame?.(fm?.values ?? null, held);
    if (!fm) return;
    const P = (j) => [r.x + f.pts[j][0] * r.w * r.s, r.y + f.pts[j][1] * r.h * r.s];
    drawBones(ctx, f.pts, r, { color: held ? "rgb(255 255 255 / .95)" : "rgb(255 255 255 / .55)", width: 2.5 });
    const [a, z] = fm.line.map(P);
    if (held) {
      // the vertical through the shoulder, the body line coloured by how far it is from it
      const len = Math.hypot(z[0] - a[0], z[1] - a[1]), v = P(fm.vertical);
      ctx.setLineDash([6, 6]); ctx.strokeStyle = "rgb(255 255 255 / .7)"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(v[0], v[1]); ctx.lineTo(v[0], v[1] - len * 1.05); ctx.stroke(); ctx.setLineDash([]);
      const color = lineColor(Math.abs(fm.values[spec.line.key]), spec.line);
      ctx.strokeStyle = color; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(z[0], z[1]); ctx.stroke();
      const lean = z[0] >= a[0] ? 1 : -1;   // labels: the line's own on its lean side, the rest opposite
      if (labels) for (const [key, j] of Object.entries(fm.labels)) {
        const p = P(j), own = j === fm.line[1], dir = own ? lean : -lean;
        label(liveFmt[key] ? liveFmt[key](fm.values[key]) : String(Math.round(fm.values[key])),
          p[0] + dir * 12, p[1] + (own ? -6 : 4), dir > 0 ? "left" : "right", own ? color : "#fff");
      }
    }
    for (const p of [a, z, ...Object.values(fm.labels).map(P)]) { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); }
  }

  const stage = {
    el, span, hasClip: !!clipSrc, mode: () => mode, setMode, sync, source, waiting, draw,
    /** The angles by the joints on or off (the stage grew or shrank); drawn on the next frame. */
    setLabels: (on) => { labels = on; },
    showReplay: (on) => { replay.hidden = replayLabel.hidden = !on; },
    showLoading: (on) => { if (on) el.dataset.loading = ""; else delete el.dataset.loading; },
    onReplay: null,
    onSeeked: null,
    /** Off screen: stop the clip. */
    stop: () => video.pause(),
  };
  return stage;
}
