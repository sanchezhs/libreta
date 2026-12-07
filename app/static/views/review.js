// Review one hold: its skeleton frame by frame, over the hold's clip (cut by the phone
// when it was analysed, kept by the server), over the original video if you pick it from
// the gallery (holds analysed before there were clips), or on its own. Live angles, the main
// angle along the hold, and the hold against your typical one. What to show comes from
// the skill's `review` entry in ../skills.js and its detector's frameMetrics().
import * as nav from "../core/nav.js";
import { h } from "../core/dom.js";
import { toast } from "../ui/overlays.js";
import { fmtDate } from "../core/format.js";
import { api, mediaUrl, OfflineError } from "../data/api.js";
import { SKILLS, skillOf, variantName } from "../features/skills/skills.js";
import { median, trackFrames } from "../features/skills/analysis/pose.js";
import { BONES } from "../features/skills/analysis/draw.js";

const DAY = 86400000;
const PAD_BEFORE_REPLAY = 1.5;  // "ver de nuevo" starts this long before the hold
const MODE_KEY = "libreta.review.mode";

// Videos picked in this session, by the hold's video name: picking it once is enough
// to review all its holds (and to come back to them) until the app is closed.
const picked = new Map();
let onResize = null;   // the review on screen redraws on rotation / resize
addEventListener("resize", () => onResize?.());

const enc = (id) => encodeURIComponent(id);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const secs = (s) => `${(Math.round(s * 10) / 10).toLocaleString("es-ES")} s`;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const valueOf = (hd, key) => (key === "seconds" ? hd.seconds : hd.metrics?.[key] ?? null);

/** Your typical value: median of the same variant in the 4 weeks up to that day (other videos). */
function typical(all, hold, key) {
  const end = new Date(hold.date).getTime(), from = end - 27 * DAY;
  const vs = all.filter((x) => x.variant === hold.variant && x.video !== hold.video
    && new Date(x.date).getTime() >= from && new Date(x.date).getTime() <= end)
    .map((x) => valueOf(x, key)).filter((v) => v != null);
  return vs.length >= 3 ? median(vs) : null;
}

function summary(skill, spec, hold, all) {
  const anyRef = spec.summary.some((m) => m.better && typical(all, hold, m.key) != null);
  return h("section", { class: "card" },
    h("div", { class: "row between" },
      h("h2", { style: "margin:0" }, `Este aguante · ${secs(hold.seconds)}`),
      anyRef ? h("span", { class: "muted small" }, "vs. tu típico") : null),
    h("div", { class: "rv-sum" }, spec.summary.map((m) => {
      const v = valueOf(hold, m.key);
      const ref = m.better ? typical(all, hold, m.key) : null;
      const better = ref != null && v != null && (
        m.better === "higher" ? v > ref : m.better === "lower" ? v < ref : Math.abs(v) < Math.abs(ref));
      return h("div", { class: "rv-row" },
        h("span", {}, m.label),
        h("span", { class: "rv-v" }, v == null ? "—" : m.format(v)),
        h("span", { class: `rv-c${better ? " better" : ""}` },
          m.note || (ref == null ? "" : `${better ? "✓ " : ""}típico ${m.format(ref)}`)));
    })),
    anyRef ? h("p", { class: "muted small", style: "margin:0" },
      `Típico: la mediana de tus aguantes ${(skill.variants[hold.variant]?.label || hold.variant).toLowerCase()} de las 4 semanas hasta ese día.`) : null);
}

/** The hold's type, to correct it if the video analysis got it wrong. */
function typePicker(skill, hold) {
  const sel = h("select", {
    "aria-label": "Tipo de aguante",
    onchange: async () => {
      const prev = hold.variant;
      sel.disabled = true;
      try {
        await api(`/api/holds/${enc(hold.id)}`, { method: "PATCH", body: { variant: sel.value } });
      } catch (e) {
        sel.value = prev; sel.disabled = false;
        toast(e instanceof OfflineError ? "Sin conexión: cambiar el tipo necesita internet." : e.message);
        return;
      }
      toast(`Ahora es ${variantName(skill, sel.value)}`);
      nav.refresh();   // title, "tu típico" and the progress charts follow the new type
    },
  }, Object.entries(skill.variants).map(([v, V]) => h("option", { value: v, selected: v === hold.variant }, V.label)));
  return h("label", { class: "row small vid-type", style: "margin-top:8px" }, h("span", { class: "muted" }, "Tipo:"), sel);
}

export async function renderReview(id) {
  const hold = await api(`/api/holds/${enc(id)}`);
  const { holds: all } = await api(`/api/holds?skill=${enc(hold.skill)}`);
  const skill = skillOf(hold.skill, all);
  const spec = skill.review;
  const siblings = all.filter((x) => x.video && x.video === hold.video && x.date === hold.date)
    .sort((a, b) => a.start_s - b.start_s);

  const header = h("div", {},
    h("h1", { style: "margin:0" }, `${SKILLS[hold.skill] ? variantName(skill, hold.variant) : skill.name} · ${fmtDate(hold.date, { day: "numeric", month: "short" })}`),
    h("div", { class: "muted small" }, [hold.video, siblings.length > 1 ? `${siblings.length} aguantes en el vídeo` : null].filter(Boolean).join(" · ")),
    SKILLS[hold.skill] ? typePicker(skill, hold) : null);
  const chips = siblings.length > 1 ? h("div", { class: "rv-chips" }, siblings.map((x, i) => h("button", {
    class: x.id === hold.id ? "on" : "", "aria-pressed": String(x.id === hold.id),
    onclick: () => { if (x.id !== hold.id) nav.replace(`#/aguante/${enc(x.id)}`); },
  }, `${i + 1} · ${secs(x.seconds)}`))) : null;

  if (!hold.pose || !spec || !skill.detector) {
    return [header, chips, spec ? summary(skill, spec, hold, all) : null,
      h("p", { class: "muted small" }, "Este aguante se guardó sin el esqueleto, así que no se puede reproducir. Los que analices desde ahora sí.")]
      .filter(Boolean);
  }

  const { frameMetrics } = await skill.detector();
  const pose = hold.pose, frames = trackFrames(pose);
  const t0 = frames[0].t, t1 = frames.at(-1).t, side = pose.side;
  const start = hold.start_s ?? t0, end = hold.end_s ?? t1;
  const frameAt = (t) => frames[Math.max(0, Math.min(frames.length - 1, Math.round((t - t0) * pose.fps)))];
  const inHold = (t) => t >= start - 0.05 && t <= end + 0.05;
  const liveFmt = Object.fromEntries(spec.live.map((m) => [m.key, m.format]));

  // ---- the stage: video (if picked) under a canvas with the skeleton ----
  const video = h("video", { muted: true, playsinline: true, preload: "auto" });
  // Where the video comes from: the hold's clip on the server, whose second 0 is
  // clip.start_s of the original, or the original picked from the gallery (offset 0).
  const clipSrc = hold.clip ? mediaUrl(`/api/clips/${enc(hold.id)}/video`) : null;
  const videoSrc = () => clipSrc || picked.get(hold.video);
  let vOffset = 0;
  const canvas = h("canvas", {});
  const badge = h("div", { class: "rv-badge" });
  const replay = h("button", { class: "rv-replay", hidden: true, "aria-label": "Ver de nuevo", onclick: () => again() });
  replay.innerHTML = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';
  const replayLabel = h("div", { class: "rv-replay-label", hidden: true }, "Ver de nuevo");
  const stage = h("div", { class: "rv-stage skeleton", style: `aspect-ratio: ${pose.w} / ${pose.h}` },
    video, canvas, badge, replay, replayLabel);
  const ctx = canvas.getContext("2d");

  // ---- one clock for both modes: the video's, or a virtual one for the skeleton ----
  let mode = "skeleton", rate = 1, finished = false;
  const vclock = { t: start, playing: false, wall: 0 };
  const time = () => (mode === "video" ? video.currentTime + vOffset
    : vclock.playing ? Math.min(t1, vclock.t + ((performance.now() - vclock.wall) / 1000) * rate) : vclock.t);
  const playing = () => (mode === "video" ? !video.paused : vclock.playing);
  const play = () => {
    setFinished(false);
    if (time() >= t1 - 0.05) seek(t0);
    if (mode === "video") video.play().catch(() => {});
    else { vclock.wall = performance.now(); vclock.playing = true; }
    controls(); requestAnimationFrame(tick);
  };
  const pause = () => {
    if (mode === "video") video.pause(); else { vclock.t = time(); vclock.playing = false; }
    controls();
  };
  const seek = (t) => {
    t = Math.max(t0, Math.min(t1, t));
    if (finished && t < t1 - 0.05) setFinished(false);
    if (mode === "video") video.currentTime = Math.max(0, t - vOffset); else { vclock.t = t; vclock.wall = performance.now(); }
    draw();
  };
  const again = () => { seek(Math.max(t0, start - PAD_BEFORE_REPLAY)); play(); };
  const setFinished = (on) => { finished = on; replay.hidden = replayLabel.hidden = !on; controls(); };
  function tick() {
    if (!stage.isConnected) { video.pause(); return; }
    if (playing() && time() >= t1 - 0.01) { pause(); setFinished(true); }
    draw();
    if (playing()) requestAnimationFrame(tick);
  }
  video.addEventListener("seeked", () => draw());
  video.addEventListener("ended", () => setFinished(true));

  // ---- drawing ----
  function label(text, x, y, align, color) {
    ctx.font = "600 15px system-ui, sans-serif"; ctx.textAlign = align; ctx.textBaseline = "middle";
    const w = ctx.measureText(text).width + 12, x0 = align === "left" ? x - 6 : x - w + 6;
    ctx.fillStyle = "rgb(0 0 0 / .65)"; ctx.beginPath(); ctx.roundRect(x0, y - 12, w, 24, 6); ctx.fill();
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  }
  const live = Object.fromEntries(spec.live.map((m) => [m.key, h("strong", {}, "–")]));
  const timeText = h("div", { class: "rv-time" });

  function draw() {
    const r = stage.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!r.width) return;
    if (canvas.width !== Math.round(r.width * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
    const t = time(), f = frameAt(t), held = inHold(t);
    const s = Math.min(r.width / pose.w, r.height / pose.h), ox = (r.width - pose.w * s) / 2, oy = (r.height - pose.h * s) / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    badge.className = `rv-badge${held ? " hold" : ""}`;
    badge.textContent = held ? `En el aguante · ${secs(Math.max(0, t - start))} / ${secs(end - start)}` : "Entrada o salida";
    timeText.textContent = `${clock(t)} · ${rate === 1 ? "" : `${rate.toLocaleString("es-ES")}× · `}en el vídeo`;
    drawTimeline();
    const fm = f.pts ? frameMetrics(f, side) : null;
    for (const m of spec.live) live[m.key].textContent = held && fm ? m.format(fm.values[m.key]) : "–";
    if (!fm) return;
    const P = (j) => [ox + f.pts[j][0] * pose.w * s, oy + f.pts[j][1] * pose.h * s];
    ctx.lineCap = "round";
    for (const [a, z] of BONES) {
      if (Math.min(f.pts[a][2], f.pts[z][2]) < 0.3) continue;
      const [x1, y1] = P(a), [x2, y2] = P(z);
      ctx.strokeStyle = "rgb(0 0 0 / .45)"; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.strokeStyle = held ? "rgb(255 255 255 / .95)" : "rgb(255 255 255 / .55)"; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    const [a, b] = fm.line.map(P);
    if (held) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), v = P(fm.vertical);
      ctx.setLineDash([6, 6]); ctx.strokeStyle = "rgb(255 255 255 / .7)"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(v[0], v[1]); ctx.lineTo(v[0], v[1] - len * 1.05); ctx.stroke(); ctx.setLineDash([]);
      const off = Math.abs(fm.values[spec.line.key]);
      const lineColor = off < spec.line.good ? "#3ccf8e" : off < spec.line.warn ? "#f2b632" : "#ff7a45";
      ctx.strokeStyle = lineColor; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      const lean = b[0] >= a[0] ? 1 : -1;   // labels: the line's own on its lean side, the rest opposite
      for (const [key, j] of Object.entries(fm.labels)) {
        const p = P(j), own = j === fm.line[1], dir = own ? lean : -lean;
        label(liveFmt[key] ? liveFmt[key](fm.values[key]) : String(Math.round(fm.values[key])),
          p[0] + dir * 12, p[1] + (own ? -6 : 4), dir > 0 ? "left" : "right", own ? lineColor : "#fff");
      }
    }
    for (const p of [a, b, ...Object.values(fm.labels).map(P)]) { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); }
  }

  // ---- the main angle along the hold; tap or drag to move ----
  const tl = h("canvas", { class: "rv-timeline", role: "slider", "aria-label": spec.chart.label,
    "aria-valuemin": String(t0), "aria-valuemax": String(t1) });
  const tctx = tl.getContext("2d");
  const series = frames.filter((f) => f.pts && inHold(f.t)).map((f) => ({ t: f.t, v: frameMetrics(f, side).values[spec.chart.key] }));
  function drawTimeline() {
    const r = tl.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!r.width) return;
    if (tl.width !== Math.round(r.width * dpr)) { tl.width = Math.round(r.width * dpr); tl.height = Math.round(r.height * dpr); }
    tctx.setTransform(dpr, 0, 0, dpr, 0, 0); tctx.clearRect(0, 0, r.width, r.height);
    const W = r.width, H = r.height, M = spec.chart.range;
    const X = (t) => ((t - t0) / (t1 - t0)) * W, Y = (d) => H / 2 - (Math.max(-M, Math.min(M, d)) / M) * (H / 2 - 4);
    tctx.fillStyle = css("--surface-2"); tctx.fillRect(X(start), 0, X(end) - X(start), H);
    tctx.strokeStyle = css("--border"); tctx.lineWidth = 1; tctx.beginPath(); tctx.moveTo(0, Y(0)); tctx.lineTo(W, Y(0)); tctx.stroke();
    tctx.fillStyle = css("--muted"); tctx.font = "11px system-ui, sans-serif"; tctx.textBaseline = "top"; tctx.fillText("0°", 2, Y(0) + 2);
    tctx.strokeStyle = skill.variants[hold.variant]?.color?.startsWith("var(") ? css(skill.variants[hold.variant].color.slice(4, -1)) : css("--s1");
    tctx.lineWidth = 2; tctx.lineJoin = "round"; tctx.beginPath();
    let last = null;   // gaps (frames without a pose) are left open
    for (const p of series) {
      if (last == null || p.t - last > 0.35) tctx.moveTo(X(p.t), Y(p.v)); else tctx.lineTo(X(p.t), Y(p.v));
      last = p.t;
    }
    tctx.stroke();
    const t = time();
    tctx.strokeStyle = css("--text"); tctx.lineWidth = 1.5; tctx.beginPath(); tctx.moveTo(X(t), 0); tctx.lineTo(X(t), H); tctx.stroke();
    tl.setAttribute("aria-valuenow", t.toFixed(1));
  }
  const fromPointer = (e) => { const r = tl.getBoundingClientRect(); seek(t0 + ((e.clientX - r.left) / r.width) * (t1 - t0)); };
  tl.addEventListener("pointerdown", (e) => { pause(); tl.setPointerCapture(e.pointerId); fromPointer(e); });
  tl.addEventListener("pointermove", (e) => { if (tl.hasPointerCapture(e.pointerId)) fromPointer(e); });

  // ---- controls ----
  const playBtn = h("button", { "aria-label": "Reproducir", onclick: () => (finished ? again() : playing() ? pause() : play()) });
  const speeds = [1, 0.5, 0.25];
  const speedBtn = h("button", { "aria-label": "Velocidad", onclick: () => {
    const t = time();
    rate = speeds[(speeds.indexOf(rate) + 1) % speeds.length];
    video.playbackRate = rate;
    if (mode !== "video") { vclock.t = t; vclock.wall = performance.now(); }
    controls(); draw();
  } });
  const step = (d) => { pause(); seek(time() + d / pose.fps); };
  function controls() {
    playBtn.textContent = finished ? "↻" : playing() ? "❚❚" : "▶︎";
    playBtn.setAttribute("aria-label", finished ? "Ver de nuevo" : playing() ? "Pausa" : "Reproducir");
    speedBtn.textContent = `${rate.toLocaleString("es-ES")}×`;
  }

  // ---- mode: over the video (pick it from the gallery) or skeleton only ----
  const fileInput = h("input", { type: "file", accept: "video/*", hidden: true, onchange: () => fileInput.files[0] && useFile(fileInput.files[0]) });
  const modeBtns = { video: h("button", { onclick: () => setMode("video") }, "Sobre el vídeo"),
    skeleton: h("button", { onclick: () => setMode("skeleton") }, "Solo esqueleto") };
  const changeVideo = h("button", { class: "ghost small", hidden: true, onclick: () => fileInput.click() }, "Cambiar vídeo");
  const modeHint = h("p", { class: "muted small", style: "margin:0" });

  async function useFile(file) {
    const url = URL.createObjectURL(file);
    const probe = h("video", { muted: true, preload: "metadata", src: url });
    try {
      await new Promise((ok, ko) => { probe.onloadeddata = ok; probe.onerror = () => ko(new Error("no se puede abrir")); });
    } catch { URL.revokeObjectURL(url); toast("Este vídeo no se puede abrir en el navegador."); return; }
    if (!probe.videoWidth) { URL.revokeObjectURL(url); toast("Este navegador no puede leer la imagen de este vídeo (HEVC)."); return; }
    if (pose.duration && Math.abs(probe.duration - pose.duration) > 1) {
      toast(`Ojo: este vídeo dura ${clock(probe.duration)} y el analizado ${clock(pose.duration)}. ¿Es el mismo?`);
    }
    const old = picked.get(hold.video);
    if (old) URL.revokeObjectURL(old);
    picked.set(hold.video, url);
    await setMode("video", true);
  }

  async function setMode(m, fresh = false) {
    if (m === "video" && !videoSrc()) { fileInput.click(); return; }
    const t = time();
    pause();
    mode = m;
    sessionStorage.setItem(MODE_KEY, m);
    if (m === "video" && (fresh || video.getAttribute("src") !== videoSrc())) {
      video.src = videoSrc();
      vOffset = clipSrc ? hold.clip.start_s : 0;
      await new Promise((ok) => { video.onloadeddata = ok; video.onerror = ok; });
      video.playbackRate = rate;
      if (video.error) {
        toast(clipSrc ? "No se pudo cargar el clip de este aguante" : "No se pudo abrir el vídeo");
        mode = "skeleton";
        m = "skeleton";
      }
    }
    stage.classList.toggle("skeleton", m !== "video");
    for (const [k, b] of Object.entries(modeBtns)) { b.classList.toggle("on", k === m); b.setAttribute("aria-pressed", String(k === m)); }
    changeVideo.hidden = m !== "video" || !!clipSrc;
    modeHint.textContent = m === "video" || videoSrc() ? ""
      : "Para verlo sobre el vídeo, elige el vídeo de tu galería: no se sube, se queda en el móvil.";
    modeHint.hidden = !modeHint.textContent;
    seek(t);
  }

  const view = [
    header, chips,
    h("div", { class: "seg rv-mode", role: "group", "aria-label": "Qué ver" }, modeBtns.video, modeBtns.skeleton),
    modeHint, fileInput,
    stage,
    h("div", { class: "rv-controls" },
      h("button", { "aria-label": "Fotograma anterior", onclick: () => step(-1) }, "◀︎"),
      playBtn, timeText, speedBtn,
      h("button", { "aria-label": "Fotograma siguiente", onclick: () => step(1) }, "▶︎|")),
    h("div", { class: "row", style: "justify-content:flex-end; margin-top:-6px" }, changeVideo),
    h("div", { class: "rv-live" }, spec.live.map((m) => h("div", {}, h("span", {}, m.label), live[m.key]))),
    h("section", { class: "card" },
      h("div", { class: "row between" }, h("h2", { style: "margin:0" }, spec.chart.label), h("span", { class: "muted small" }, "toca para saltar")),
      tl,
      h("p", { class: "muted small", style: "margin:0" }, spec.chart.help)),
    summary(skill, spec, hold, all),
  ].filter(Boolean);

  controls();
  // first paint once the screen is in the page
  requestAnimationFrame(() => {
    const pref = sessionStorage.getItem(MODE_KEY);
    // with a clip, over the video unless you chose the skeleton
    const want = clipSrc ? (pref === "skeleton" ? "skeleton" : "video") : pref === "video" && videoSrc() ? "video" : "skeleton";
    setMode(want);
  });
  onResize = () => stage.isConnected && draw();
  return view;
}
