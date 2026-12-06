// "En directo": the phone on the floor films you and counts each hold as it happens.
// The camera (native, platform/pose.js) shows under the page with the skeleton drawn
// on top. "Empezar" records the video to the gallery and starts counting: a beep when
// a hold counts, two when it ends. "Terminar" stops, finds the holds in everything it
// saw with the calibrated detector (analysis/live.js), and opens the same review and
// save as a video file. Leaving the app or going back while recording ends it the
// same way: holds are never thrown away.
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
import { DEFAULT_FOLDER, liveSettings, setLiveSettings } from "./settings.js";

// the camera and zoom last used (0.6× = the ultra-wide lens, as in the camera app), the folder
const prefs = { get: liveSettings, set: setLiveSettings };
const zoomLabel = (z) => `${(Math.round(z * 10) / 10).toLocaleString("es-ES")}×`;

const STATUS = {
  null: "No te veo: que se vea todo el cuerpo",
  out: "Ponte en posición",
  position: "Arriba…",
  hold: "Aguantando",
};
const COLOR = { hold: "#4ade80", position: "#facc15", out: "#fff", null: "#fff" };

export async function openLive(w, ex) {
  const skill = SKILLS[ex.skill];
  const detector = await skill.detector();
  let session = null, tracker = null, phase = "preview", lens = prefs.get().lens;
  const holds = [];   // counted live: [seconds]

  // ---- the screen ----
  const canvas = h("canvas", { class: "live-canvas" });
  const status = h("div", { class: "live-status" }, "Abriendo la cámara…");
  const timer = h("div", { class: "live-timer num", hidden: true });
  const chips = h("div", { class: "live-holds" });
  const rec = h("div", { class: "live-rec", hidden: true }, "● REC");
  const closeBtn = h("button", { class: "live-close", "aria-label": "Cerrar", onclick: () => history.back() }, "✕");
  const lensBtn = h("button", { class: "live-btn", onclick: () => switchLens() }, "Cambiar cámara");
  const zoomBox = h("div", { class: "live-zoom", role: "group", "aria-label": "Zoom", hidden: true });
  const mainBtn = h("button", { class: "live-btn primary", disabled: true, onclick: () => (phase === "preview" ? begin() : finish()) }, "Empezar");
  const help = h("p", { class: "live-help" }, `${skill.filming} Cuando estés listo, pulsa Empezar: se graba el vídeo y se cuenta cada aguante.`);
  const root = h("div", { class: "live", role: "dialog", "aria-label": `En directo: ${ex.name}` },
    canvas,
    h("div", { class: "live-top" }, closeBtn, zoomBox, rec),
    h("div", { class: "live-mid" }, status, timer, chips),
    h("div", { class: "live-bottom" }, help, h("div", { class: "live-actions" }, lensBtn, mainBtn)));
  document.body.append(root);
  document.documentElement.classList.add("live-on");
  keepAwake(true);

  // Back: before recording it just closes; while recording it finishes (and saves).
  history.pushState({ ...(history.state || {}), live: true }, "");
  const onPop = () => { if (!history.state?.live) (phase === "recording" ? finish({ fromBack: true }) : quit()); };
  addEventListener("popstate", onPop);

  const ctx = canvas.getContext("2d");
  const resize = () => {
    canvas.width = innerWidth * devicePixelRatio; canvas.height = innerHeight * devicePixelRatio;
    canvas.style.width = `${innerWidth}px`; canvas.style.height = `${innerHeight}px`;
  };
  resize();
  addEventListener("resize", resize);

  // ---- frames ----
  let state = null;
  const onPose = (f) => {
    if (phase === "stopping" || phase === "closed") return;
    if (phase === "recording" && f.rec) {
      const r = tracker.push({ t: f.t, w: f.w, h: f.h, pts: f.pts });
      if (r) update(r);
    } else state = f.pts ? "out" : null;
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
    timer.textContent = inHold ? fmt.sec(r.hold) : `Último: ${fmt.sec(holds.at(-1))}`;
    timer.classList.toggle("counts", r.counts);
    if (r.event === "start") beep(880, 150);
    if (r.event === "end") {
      holds.push(r.ended);
      chips.replaceChildren(...holds.map((s) => h("span", { class: "live-chip num" }, fmt.sec(s))));
      beep(660, 120); setTimeout(() => beep(660, 120), 220);
    }
  };

  const open = async () => {
    mainBtn.disabled = true;
    try {
      session = await startLive({ lens, zoom: prefs.get().zoom[lens] ?? 1 },
        { onPose, onStopped: (res) => { session = null; finish({ stopped: res }); } });
      showZoom(session.zoom);
      status.textContent = "Colócate donde se te vea entero";
      mainBtn.disabled = false;
    } catch (e) {
      toast(e?.code === "PERMISSION" ? "Sin permiso para usar la cámara." : `No se pudo abrir la cámara: ${e.message}`);
      quit();
    }
  };
  // Zoom choices: the widest the camera has (the ultra-wide lens, if it lets apps use
  // it) and 1×. Chosen before starting, and remembered per camera.
  const showZoom = ({ min, zoom }) => {
    const options = min < 0.95 ? [min, 1] : [];
    const pick = (z) => {
      session?.setZoom(z);
      prefs.set({ zoom: { ...prefs.get().zoom, [lens]: z } });
      [...zoomBox.children].forEach((b) => b.classList.toggle("on", Number(b.dataset.z) === z));
    };
    zoomBox.replaceChildren(...options.map((z) => h("button", { class: `live-zoom-btn${Math.abs(z - zoom) < 0.05 ? " on" : ""}`,
      "data-z": z, onclick: () => pick(z) }, zoomLabel(z))));
    zoomBox.hidden = !options.length;
  };
  const switchLens = async () => {
    lens = lens === "back" ? "front" : "back";
    prefs.set({ lens });
    const s = session; session = null;
    await s?.stop();
    open();
  };

  // ---- start, finish ----
  const begin = async () => {
    mainBtn.disabled = true;
    beep(880, 60);   // from the tap: audio may only start from one
    try { await session.record(prefs.get().folder || DEFAULT_FOLDER); }
    catch (e) { toast(`No se pudo grabar: ${e.message}`); mainBtn.disabled = false; return; }
    tracker = liveTracker(detector);
    phase = "recording";
    help.hidden = true; lensBtn.hidden = true; zoomBox.hidden = true; rec.hidden = false;
    status.textContent = STATUS.out;
    mainBtn.textContent = "Terminar"; mainBtn.disabled = false;
  };

  async function finish({ stopped = null, fromBack = false } = {}) {
    if (phase !== "recording") { if (stopped) quit(); return; }
    phase = "stopping";
    status.textContent = "Guardando el vídeo…";
    timer.hidden = true; mainBtn.disabled = true;
    const res = stopped || (await session?.stop().catch(() => ({}))) || {};
    session = null;
    const video = res.video || null;
    const found = tracker.finish();
    await cleanup(fromBack);
    if (!found.length) {
      toast(video ? "Ningún aguante en el vídeo (cuenta desde ~1,5 s con las piernas juntas arriba)." : "Ningún aguante.");
      return;
    }
    // the same steps as a video file (video-analysis.js): type, skeleton, thumbnail
    const auto = ex.skill_variant ? null : detector.classify?.(found);
    const stem = video ? stemOf(video.name) : `directo_${w.date}_${Date.now().toString(36)}`;
    for (const [k, hd] of found.entries()) {
      hd.variant = ex.skill_variant || auto?.[k] || skill.main;
      hd.auto = !!auto;
      hd.pose = makeTrack(tracker.frames, hd.start, hd.end, { side: hd.side, duration: video?.duration ?? tracker.frames.at(-1)?.t });
      hd.thumb = video ? await videoThumb(video.uri, (hd.start + hd.end) / 2).catch(() => null) : null;
    }
    openVideoAnalysis(w, ex, { prepared: [{ file: { name: video?.name || "En directo (sin vídeo)" }, stem, holds: found, error: null }] });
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
