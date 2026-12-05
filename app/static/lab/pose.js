// Posture lab: MediaPipe Pose on the phone's camera, to find out whether it tracks
// a handstand well enough to judge form. It shows the skeleton and the joint angles
// live, runs the detector on the normal image and on the image rotated 180° (it is
// trained mostly on people standing up) and records both, as numbers only, to the
// server for analysis.

import { FilesetResolver, PoseLandmarker } from "../vendor/mediapipe/vision_bundle.mjs";

const $ = (id) => document.getElementById(id);
const video = $("video"), canvas = $("canvas"), ctx = canvas.getContext("2d");

// BlazePose landmark indices for each side of the body.
const SIDES = {
  izq: { s: 11, e: 13, w: 15, h: 23, k: 25, a: 27 },
  der: { s: 12, e: 14, w: 16, h: 24, k: 26, a: 28 },
};
const BODY = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];  // joints that matter (no face, hands, feet)

// The "rotated" detector gets the frame turned 180° on a canvas, and its points are
// mapped back (x, y -> 1-x, 1-y) so both are drawn and compared in the same frame.
// Not MediaPipe's own rotationDegrees option: tested on a photo, upright and upside
// down, it returned nonsense (nose and ankles at the same height). The same test
// showed the normal detector handles an upside-down person well; this comparison
// checks whether that also holds for a real handstand.
const unrotate = (lm) => lm && lm.map((p) => ({ ...p, x: 1 - p.x, y: 1 - p.y }));
const turned = document.createElement("canvas");
const turnedCtx = turned.getContext("2d");
function turn180(src) {
  const w = src.videoWidth, h = src.videoHeight;
  if (turned.width !== w || turned.height !== h) { turned.width = w; turned.height = h; }
  turnedCtx.setTransform(-1, 0, 0, -1, w, h);  // rotate 180° about the centre
  turnedCtx.drawImage(src, 0, 0, w, h);
  return turned;
}

let fileset = null;
let det = { normal: null, rotated: null };
let stream = null, running = false, lastTs = 0;
let smooth = null;          // smoothed landmarks of the chosen detection
let smoothFrom = null;      // which detection they came from
let rec = null;             // current recording
let wake = null;
const fps = { n: 0, t0: performance.now(), value: 0 };

// ---------- setup ----------

async function loadModels() {
  status("Cargando modelo…");
  for (const d of Object.values(det)) d?.close();
  det = { normal: null, rotated: null };
  fileset ||= await FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
  const make = async (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: `/static/vendor/mediapipe/pose_landmarker_${$("model").value}.task`, delegate },
    runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  const mode = $("mode").value;
  let delegate = $("delegate").value;
  // Two instances: in VIDEO mode each one tracks the pose from frame to frame, and
  // the normal and rotated images must not share that tracking state.
  for (const which of ["normal", "rotated"]) {
    if (mode !== "both" && mode !== which) continue;
    try { det[which] = await make(delegate); }
    catch { delegate = "CPU"; det[which] = await make(delegate); }
  }
  smooth = null;
  status(`Modelo ${$("model").value} listo (${delegate}).`);
}

async function openCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: $("facing").value, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  await video.play();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  $("stage").style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
}

async function keepScreenOn() {
  try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request("screen"); wake.onrelease = () => { wake = null; }; } } catch {}
}

$("open").addEventListener("click", async () => {
  $("open").disabled = true;
  beep(660, 40);  // unlocks audio for the countdown beeps (needs a tap)
  try {
    await Promise.all([loadModels(), openCamera()]);
  } catch (e) {
    status(`No se pudo arrancar: ${e.message}`);
    $("open").disabled = false;
    return;
  }
  $("start").hidden = true;
  $("rec").disabled = false;
  keepScreenOn();
  running = true;
  loop();
});

for (const id of ["model", "mode", "delegate"]) $(id).addEventListener("change", () => { if (running) loadModels(); });
$("facing").addEventListener("change", () => { if (running) openCamera().catch((e) => status(e.message)); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && running) keepScreenOn(); });

// ---------- per frame ----------

function loop() {
  if (!running) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => { frame(); loop(); });
  else requestAnimationFrame(() => { frame(); loop(); });
}

function frame() {
  if (!det.normal && !det.rotated) return;
  if (video.readyState < 2) return;
  const ts = Math.max(lastTs + 1, Math.round(performance.now()));
  lastTs = ts;
  const t0 = performance.now();
  const rN = det.normal?.detectForVideo(video, ts);
  const rR = det.rotated?.detectForVideo(turn180(video), ts);
  const ms = performance.now() - t0;

  const n = rN?.landmarks?.[0] || null;
  const r = unrotate(rR?.landmarks?.[0] || null);
  const sN = score(n), sR = score(r);
  const pick = sR > sN ? "r" : "n";
  const best = pick === "r" ? r : n;

  // Light smoothing for display only (recordings keep the raw points).
  if (best && smoothFrom === pick && smooth) {
    smooth = best.map((p, i) => ({ ...p, x: smooth[i].x * 0.5 + p.x * 0.5, y: smooth[i].y * 0.5 + p.y * 0.5 }));
  } else smooth = best;
  smoothFrom = best ? pick : null;

  draw(smooth);
  const m = smooth ? metrics(smooth) : null;
  showMetrics(m);
  tickFps();
  overlay([
    `${fps.value} fps`, `${Math.round(ms)} ms`,
    det.normal ? `N ${sN.toFixed(2)}` : null, det.rotated ? `G ${sR.toFixed(2)}` : null,
    best ? `usa ${pick === "r" ? "girada" : "normal"}` : "sin persona",
    m ? `lado ${m.side}` : null, m?.inverted ? "invertido" : null,
  ]);

  if (rec?.phase === "rec") {
    rec.frames.push({
      t: Math.round(performance.now() - rec.t0), ms: Math.round(ms * 10) / 10, pick: best ? pick : null,
      n: pack(n), r: pack(r),
      nw: pack(rN?.worldLandmarks?.[0]), rw: pack(rR?.worldLandmarks?.[0]),  // 3D in metres (rotated frame for rw)
    });
  }
}

// Mean visibility of the body joints: how sure the model is about this person.
function score(lm) {
  if (!lm) return 0;
  return BODY.reduce((a, i) => a + (lm[i].visibility ?? 0), 0) / BODY.length;
}

const pack = (lm) => lm ? lm.map((p) => [r4(p.x), r4(p.y), r4(p.z), r4(p.visibility ?? 0)]) : null;
const r4 = (v) => Math.round(v * 1e4) / 1e4;

// ---------- angles ----------

function metrics(lm) {
  const W = canvas.width, H = canvas.height;
  // The side facing the camera is the one the model is surer about.
  const vis = (s) => Object.values(SIDES[s]).reduce((a, i) => a + (lm[i].visibility ?? 0), 0);
  const side = vis("izq") >= vis("der") ? "izq" : "der";
  const S = SIDES[side];
  const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });  // pixels, so the aspect ratio doesn't skew angles
  const s = P(S.s), e = P(S.e), w = P(S.w), h = P(S.h), k = P(S.k), a = P(S.a);
  const len = Math.hypot(a.x - w.x, a.y - w.y) || 1;
  return {
    side,
    inverted: w.y > s.y && a.y < h.y,  // hands below shoulders and feet above hips (y grows downwards)
    body: angle(s, h, a),
    shoulder: angle(w, s, h),
    elbow: angle(w, e, s),
    knee: angle(h, k, a),
    hip: ((h.x - w.x) / len) * 100,
    ankle: ((a.x - w.x) / len) * 100,
  };
}

function angle(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
  const cos = (v1.x * v2.x + v1.y * v2.y) / ((Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y)) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

// Provisional thresholds, to be tuned with the recordings.
const grade = (deg) => (deg >= 170 ? "good" : deg >= 160 ? "warn" : "bad");
const gradeOffset = (pct) => (Math.abs(pct) <= 5 ? "good" : Math.abs(pct) <= 10 ? "warn" : "bad");

function showMetrics(m) {
  const set = (id, text, cls = "") => { const el = $(id); el.textContent = text; el.className = `v ${cls}`; };
  if (!m) { for (const id of ["m-body", "m-shoulder", "m-elbow", "m-knee", "m-hip", "m-ankle"]) set(id, "–"); return; }
  set("m-body", `${Math.round(m.body)}°`, grade(m.body));
  set("m-shoulder", `${Math.round(m.shoulder)}°`, grade(m.shoulder));
  set("m-elbow", `${Math.round(m.elbow)}°`, grade(m.elbow));
  set("m-knee", `${Math.round(m.knee)}°`, grade(m.knee));
  set("m-hip", `${m.hip > 0 ? "+" : ""}${Math.round(m.hip)} %`, m.inverted ? gradeOffset(m.hip) : "");
  set("m-ankle", `${m.ankle > 0 ? "+" : ""}${Math.round(m.ankle)} %`, m.inverted ? gradeOffset(m.ankle) : "");
}

// ---------- drawing ----------

function draw(lm) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!lm) return;
  const W = canvas.width, H = canvas.height;
  const r = Math.max(4, W / 160);
  ctx.lineWidth = Math.max(2, W / 320);
  ctx.strokeStyle = "rgb(255 255 255 / .8)";
  for (const { start, end } of PoseLandmarker.POSE_CONNECTIONS) {
    if (start < 11 || end < 11) continue;  // skip the face
    ctx.beginPath();
    ctx.moveTo(lm[start].x * W, lm[start].y * H);
    ctx.lineTo(lm[end].x * W, lm[end].y * H);
    ctx.stroke();
  }
  for (const i of BODY) {
    const v = lm[i].visibility ?? 0;
    ctx.fillStyle = v > 0.8 ? "#4cc38a" : v > 0.5 ? "#e5b94e" : "#ff7a6b";
    ctx.beginPath(); ctx.arc(lm[i].x * W, lm[i].y * H, r, 0, Math.PI * 2); ctx.fill();
  }
}

function overlay(items) {
  $("overlay").replaceChildren(...items.filter(Boolean).map((t) => {
    const s = document.createElement("span"); s.className = "pill"; s.textContent = t; return s;
  }));
}

function tickFps() {
  fps.n++;
  const now = performance.now();
  if (now - fps.t0 >= 1000) { fps.value = Math.round((fps.n * 1000) / (now - fps.t0)); fps.n = 0; fps.t0 = now; }
}

// ---------- recording ----------
// Countdown (time to get into position), then a fixed duration so you don't have to
// walk back to the phone. Beeps mark start and end.

$("rec").addEventListener("click", () => {
  if (rec) { stopRecording(true); return; }
  const countdown = Number($("countdown").value), duration = Number($("duration").value);
  rec = { phase: "countdown", frames: [], timers: [] };
  $("rec").textContent = "■ Cancelar";
  for (let i = countdown; i > 0; i--) {
    rec.timers.push(setTimeout(() => { big(i); if (i <= 3) beep(660, 120); }, (countdown - i) * 1000));
  }
  rec.timers.push(setTimeout(() => {
    big("");
    beep(1320, 400);
    rec.phase = "rec";
    rec.t0 = performance.now();
    rec.started = new Date().toISOString();
    status(`Grabando ${duration} s…`);
    rec.timers.push(setTimeout(() => stopRecording(false), duration * 1000));
  }, countdown * 1000));
  status("Ponte en posición…");
});

async function stopRecording(cancelled) {
  const r = rec;
  rec = null;
  r.timers.forEach(clearTimeout);
  big("");
  $("rec").textContent = "● Grabar";
  if (cancelled || !r.frames.length) { status(cancelled ? "Cancelado." : "No se grabó nada."); return; }
  beep(990, 150); setTimeout(() => beep(990, 150), 250);
  const payload = {
    meta: {
      label: $("label").value, model: $("model").value, mode: $("mode").value, facing: $("facing").value,
      started: r.started, duration_s: Number($("duration").value),
      video: { w: canvas.width, h: canvas.height }, ua: navigator.userAgent,
      rotated_landmarks: "r = frame turned 180° on a canvas, points mapped back to the normal frame; rw = world landmarks as returned (turned frame)",
    },
    frames: r.frames,
  };
  const detected = r.frames.filter((f) => f.pick).length;
  const summary = `${r.frames.length} fotogramas, persona en ${Math.round((detected / r.frames.length) * 100)} %`;
  status(`Enviando (${summary})…`);
  const body = JSON.stringify(payload);
  try {
    const res = await fetch("/api/pose-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (!res.ok) throw new Error(`error ${res.status}`);
    const j = await res.json();
    status(`Guardado ✓ ${summary}. (${j.file})`);
  } catch (e) {
    // Keep it: offer it as a file so the attempt isn't lost.
    const url = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `pose-${payload.meta.label}-${Date.now()}.json`; a.textContent = "descargar la grabación";
    $("status").replaceChildren(`No se pudo enviar (${e.message}). Puedes `, a, ".");
  }
}

// ---------- small helpers ----------

function status(text) { $("status").textContent = text; }
function big(text) { $("big").textContent = text; }

let audio = null;
function beep(freq, ms) {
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
