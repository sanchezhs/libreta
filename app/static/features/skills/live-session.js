// "En directo": the phone on the floor films you and counts each hold as it happens.
// Laid out like the phone's own camera: the picture full screen, the recording time
// on top, the zoom above a round record button, pause beside it while recording.
// The camera (native, platform/pose.js) shows under the page with the skeleton drawn
// on top. Recording saves the video to the gallery and counts holds: a beep when a
// hold counts, two when it ends. Stopping finds the holds in everything it saw with
// the calibrated detector (analysis/live.js) and opens the same review and save as a
// video file. Leaving the app or going back while recording ends it the same way:
// holds are never thrown away. Camera, folder and quality: Ajustes (settings.js).
import { h } from "../../core/dom.js";
import { toast } from "../../ui/overlays.js";
import { beep } from "../../platform/sound.js";
import { keepAwake } from "../../platform/native.js";
import { startLive, videoThumb } from "../../platform/pose.js";
import { SKILLS, fmt } from "./skills.js";
import { liveTracker } from "./analysis/live.js";
import { makeTrack } from "./analysis/pose.js";
import { drawBones, fitRect } from "./analysis/draw.js";
import { openVideoAnalysis, stemOf } from "./video-analysis.js";
import { DEFAULT_FOLDER, bitrateOf, liveSettings, setLiveSettings } from "./settings.js";
import { holdNote, variantAt } from "./logic.js";
import { api } from "../../data/api.js";
import { icon } from "../../ui/icons.js";

const zoomLabel = (z) => `${(Math.round(z * 10) / 10).toLocaleString("es-ES")}×`;
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const STATUS = {
  null: "No te veo: que se vea todo el cuerpo",
  out: "Ponte en posición",
  position: "Arriba…",
  hold: "Aguantando",
};
const COLOR = { hold: "#4ade80", position: "#facc15", out: "#fff", null: "#fff" };
const STEADY = { more: "más estable", same: "estable como siempre", less: "menos estable" };
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export async function openLive(w, ex) {
  const skill = SKILLS[ex.skill];
  const detector = await skill.detector();
  const prefs = liveSettings();
  const lens = prefs.lens;
  // preview → recording ⇄ paused → stopping → closed
  let session = null, tracker = null, phase = "preview", videoT = 0;
  const holds = [];   // counted live: [{ seconds, note }]
  // The type of the holds (optional): null = detect it. Chosen before or while
  // recording; each hold takes the one chosen when it started.
  let variant = ex.skill_variant || null;
  const choices = [];   // [{ t (video s), variant }]
  // your past holds, to say how steady each new one was (optional: offline, nothing)
  let past = [];
  api(`/api/holds?skill=${encodeURIComponent(ex.skill)}`).then((r) => { past = r.holds; }).catch(() => {});

  // ---- the screen ----
  const canvas = h("canvas", { class: "live-canvas" });
  const closeBtn = h("button", { class: "live-close", "aria-label": "Cerrar", onclick: () => history.back() }, icon("close", 22));
  const recTime = h("div", { class: "live-rec", hidden: true }, h("span", { class: "live-dot" }), h("span", { class: "num" }, "00:00"));
  const status = h("div", { class: "live-status" }, "Abriendo la cámara…");
  const timer = h("div", { class: "live-timer num", hidden: true });
  const chips = h("div", { class: "live-holds" });
  const tally = h("div", { class: "live-tally num", hidden: true });
  const modes = h("div", { class: "live-modes", role: "group", "aria-label": "Tipo" },
    [[null, "Auto"], ...Object.entries(skill.variants).map(([v, V]) => [v, V.short || V.label])].map(([v, label]) =>
      h("button", { class: `live-mode${v === variant ? " on" : ""}`, "data-v": v ?? "", "aria-pressed": String(v === variant),
        onclick: () => setVariant(v) }, label)));
  const zoomBox = h("div", { class: "live-zoom", role: "group", "aria-label": "Zoom", hidden: true });
  const shutter = h("button", { class: "live-shutter", "aria-label": "Empezar vídeo", disabled: true,
    onclick: () => (phase === "preview" ? begin() : finish()) }, h("span"));
  const pauseBtn = h("button", { class: "live-pause", "aria-label": "Pausar", hidden: true, onclick: () => togglePause() });
  const root = h("div", { class: "live", role: "dialog", "aria-label": `En directo: ${ex.name}` },
    canvas,
    h("div", { class: "live-top" }, closeBtn, recTime, h("span", { class: "live-spacer" })),
    h("div", { class: "live-mid" }, status, timer, tally, chips),
    h("div", { class: "live-bottom" }, zoomBox, modes,
      h("div", { class: "live-controls" }, h("div", { class: "live-slot" }, pauseBtn), shutter, h("div", { class: "live-slot" }))));
  document.body.append(root);
  document.documentElement.classList.add("live-on");
  keepAwake(true);

  // Back: before recording it just closes; while recording it finishes (and saves).
  history.pushState({ ...(history.state || {}), live: true }, "");
  const recording = () => phase === "recording" || phase === "paused";
  const onPop = () => { if (!history.state?.live) (recording() ? finish({ fromBack: true }) : quit()); };
  addEventListener("popstate", onPop);

  const ctx = canvas.getContext("2d");
  const resize = () => {
    canvas.width = innerWidth * devicePixelRatio; canvas.height = innerHeight * devicePixelRatio;
    canvas.style.width = `${innerWidth}px`; canvas.style.height = `${innerHeight}px`;
  };
  resize();
  addEventListener("resize", resize);

  // ---- frames ----
  let state = null, lastState = null;
  const showTally = () => {
    const n = tracker.attempts();
    tally.hidden = !n;
    if (n) tally.textContent = `${count(n, "intento", "intentos")} · ${count(holds.length, "aguante", "aguantes")}`;
  };
  const onPose = (f) => {
    if (phase === "stopping" || phase === "closed") return;
    if (phase === "recording" && f.rec) {
      videoT = Math.max(videoT, f.t);
      recTime.lastChild.textContent = clock(videoT);
      const r = tracker.push({ t: f.t, w: f.w, h: f.h, pts: f.pts });
      if (r) update(r);
      if (r && r.state !== lastState) { lastState = r.state; showTally(); }
    } else if (phase !== "recording") state = f.pts ? "out" : null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (f.pts) {
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      drawBones(ctx, f.pts, fitRect(f.w, f.h, innerWidth, innerHeight), { color: COLOR[state], mirrored: f.mirrored });
    }
  };
  const update = (r) => {
    state = r.state;
    status.textContent = STATUS[r.state];
    const inHold = r.state === "hold" || (r.hold > 0 && r.counts);
    timer.hidden = !inHold && !holds.length;
    timer.textContent = inHold ? fmt.sec(r.hold) : holds.length ? `Último: ${fmt.sec(holds.at(-1).seconds)}` : "";
    timer.classList.toggle("counts", r.counts);
    if (r.event === "start") beep(880, 150);
    if (r.event === "end") {
      // how it went: its lean, and its steadiness against your usual one of that type
      const hd = r.last;
      let note = "";
      if (hd) {
        const v = variantAt(choices, hd.start) || detector.classify?.([hd])[0] || skill.main;
        const n = holdNote({ ...hd, variant: v }, past, w.date);
        note = [n.tilt != null ? fmt.signed(n.tilt) : null, STEADY[n.steady]].filter(Boolean).join(" · ");
      }
      holds.push({ seconds: r.ended, note });
      showTally();
      chips.replaceChildren(...holds.map((x) => h("span", { class: "live-chip num" },
        fmt.sec(x.seconds), x.note ? h("span", { class: "live-note" }, ` · ${x.note}`) : null)));
      beep(660, 120); setTimeout(() => beep(660, 120), 220);
    }
  };

  // Zoom choices: the widest the camera has (the ultra-wide lens, if it lets apps use
  // it) and 1×, as in the camera app. Remembered per camera.
  const setVariant = (v) => {
    variant = v;
    if (recording()) choices.push({ t: videoT, variant: v });
    for (const b of modes.children) {
      const on = (b.dataset.v || null) === v;
      b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
    }
  };
  const showZoom = ({ min, zoom }) => {
    const options = min < 0.95 ? [min, 1] : [];
    const pick = (z) => {
      session?.setZoom(z);
      setLiveSettings({ zoom: { ...liveSettings().zoom, [lens]: z } });
      [...zoomBox.children].forEach((b) => b.classList.toggle("on", Number(b.dataset.z) === z));
    };
    zoomBox.replaceChildren(...options.map((z) => h("button", { class: `live-zoom-btn${Math.abs(z - zoom) < 0.05 ? " on" : ""}`,
      "data-z": z, onclick: () => pick(z) }, zoomLabel(z))));
    zoomBox.hidden = !options.length;
  };

  const open = async () => {
    try {
      session = await startLive({ lens, zoom: prefs.zoom[lens] ?? 1, bitrate: bitrateOf(prefs.quality) },
        { onPose, onStopped: (res) => { session = null; finish({ stopped: res }); } });
      showZoom(session.zoom);
      status.textContent = "Colócate donde se te vea entero, de las manos a los pies";
      shutter.disabled = false;
    } catch (e) {
      toast(e?.code === "PERMISSION" ? "Sin permiso para usar la cámara." : `No se pudo abrir la cámara: ${e.message}`);
      quit();
    }
  };

  // ---- record, pause, stop ----
  const begin = async () => {
    shutter.disabled = true;
    beep(880, 60);   // from the tap: audio may only start from one
    try { await session.record(liveSettings().folder || DEFAULT_FOLDER); }
    catch (e) { toast(`No se pudo grabar: ${e.message}`); shutter.disabled = false; return; }
    tracker = liveTracker(detector);
    choices.push({ t: 0, variant });
    phase = "recording";
    root.classList.add("recording");
    zoomBox.hidden = true; recTime.hidden = false; pauseBtn.hidden = false;
    status.textContent = STATUS.out;
    shutter.setAttribute("aria-label", "Terminar vídeo");
    shutter.disabled = false;
  };

  const togglePause = async () => {
    const pausing = phase === "recording";
    pauseBtn.disabled = true;
    try { await (pausing ? session.pause() : session.resume()); }
    catch (e) { toast(e.message); pauseBtn.disabled = false; return; }
    phase = pausing ? "paused" : "recording";
    root.classList.toggle("paused", pausing);
    pauseBtn.setAttribute("aria-label", pausing ? "Seguir" : "Pausar");
    if (pausing) { status.textContent = "En pausa"; timer.hidden = !holds.length; }
    pauseBtn.disabled = false;
  };

  async function finish({ stopped = null, fromBack = false } = {}) {
    if (!recording()) { if (stopped) quit(); return; }
    phase = "stopping";
    status.textContent = "Guardando el vídeo…";
    timer.hidden = true; shutter.disabled = true; pauseBtn.disabled = true;
    const res = stopped || (await session?.stop().catch(() => ({}))) || {};
    session = null;
    const video = res.video || null;
    const found = tracker.finish(), tries = tracker.attempts();
    await cleanup(fromBack);
    if (!found.length && !tries) {
      toast(video ? "Ningún intento en el vídeo: ¿se te veía entero?" : "Ningún intento.");
      return;
    }
    // the same steps as a video file (video-analysis.js): type, skeleton, thumbnail.
    // The type: the one chosen when the hold started, or detected ("Auto").
    const auto = detector.classify?.(found);
    const stem = video ? stemOf(video.name) : `directo_${w.date}_${Date.now().toString(36)}`;
    for (const [k, hd] of found.entries()) {
      const chosen = variantAt(choices, hd.start);
      hd.variant = chosen || auto?.[k] || skill.main;
      hd.auto = !chosen && !!auto;
      hd.pose = makeTrack(tracker.frames, hd.start, hd.end, { side: hd.side, duration: video?.duration ?? tracker.frames.at(-1)?.t });
      hd.thumb = video ? await videoThumb(video.uri, (hd.start + hd.end) / 2).catch(() => null) : null;
    }
    openVideoAnalysis(w, ex, { prepared: [{ file: { name: video?.name || "En directo (sin vídeo)" }, stem, holds: found, attempts: tries, error: null }] });
  }

  function quit() {
    if (phase === "closed") return;
    const s = session; session = null;
    s?.stop().catch(() => {});
    cleanup(false);
  }

  /** Closes the screen; resolves once its history entry is gone (a sheet opened
   *  after it must not catch that "back"). */
  function cleanup(fromBack) {
    phase = "closed";
    removeEventListener("popstate", onPop);
    removeEventListener("resize", resize);
    root.remove();
    document.documentElement.classList.remove("live-on");
    keepAwake(false);
    if (fromBack || !history.state?.live) return Promise.resolve();
    return new Promise((done) => { addEventListener("popstate", done, { once: true }); history.back(); });
  }

  open();
}
