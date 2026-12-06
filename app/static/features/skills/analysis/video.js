// Pose landmarks for a whole video file, on the phone: the video never leaves it.
// Loaded on demand: it pulls MediaPipe (~20 MB with the model, in vendor/mediapipe),
// which stays outside the app shell the service worker keeps offline.
import { FilesetResolver, PoseLandmarker } from "../../../vendor/mediapipe/vision_bundle.mjs";

const MAX_SIDE = 640;  // frames are scaled down to this before detection (as in the calibration)

let fileset = null;

async function landmarker() {
  fileset ||= await FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
  const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: "/static/vendor/mediapipe/pose_landmarker_full.task", delegate },
    runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  // localStorage "libreta.pose.cpu" = "1" forces the CPU (if a phone's GPU misbehaves).
  if (localStorage.getItem("libreta.pose.cpu") === "1") return make("CPU");
  try { return await make("GPU"); } catch { return make("CPU"); }
}

const seek = (video, t) => new Promise((resolve, reject) => {
  const done = () => { video.removeEventListener("seeked", done); video.removeEventListener("error", fail); resolve(); };
  const fail = () => { video.removeEventListener("seeked", done); reject(new Error("No se pudo leer el vídeo")); };
  video.addEventListener("seeked", done);
  video.addEventListener("error", fail);
  video.currentTime = t;
});

/**
 * Open a video file for analysis.
 * Returns { duration, width, height, poses({ fps, onProgress, signal }), thumb(t, size), close() }.
 * poses() resolves to frames [{ t, w, h, pts: [[x, y, visibility] × 33] | null }].
 */
export async function openVideo(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true; video.playsInline = true; video.preload = "auto"; video.src = url;
  try {
    await new Promise((resolve, reject) => {
      video.addEventListener("loadeddata", resolve, { once: true });
      video.addEventListener("error", () => reject(new Error("Este vídeo no se puede abrir en el navegador")), { once: true });
    });
  } catch (e) { URL.revokeObjectURL(url); throw e; }
  const W = video.videoWidth, H = video.videoHeight;   // already upright: the browser applies the rotation
  if (!W || !H) {
    // It opened but no picture can be decoded: typically HEVC (H.265) on a browser or
    // device without an HEVC decoder.
    URL.revokeObjectURL(url);
    throw new Error("este navegador no puede leer la imagen del vídeo (suele pasar con HEVC/H.265). "
      + "En la cámara del móvil, desactiva «Vídeos de alta eficiencia» (HEVC) para grabar en H.264.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(W, H));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: false });

  return {
    duration: video.duration, width: W, height: H,

    async poses({ fps = 10, onProgress, signal } = {}) {
      let lm = await landmarker();
      const frames = [];
      let failures = 0;
      try {
        const n = Math.floor(video.duration * fps);
        for (let k = 0; k <= n; k++) {
          if (signal?.aborted) throw new DOMException("Cancelado", "AbortError");
          const t = k / fps;
          await seek(video, Math.min(t, video.duration - 0.001));
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          let p = null;
          try {
            p = lm.detectForVideo(canvas, Math.round(t * 1000) + 1).landmarks?.[0];
          } catch (e) {
            // MediaPipe tracks the body from frame to frame; a degenerate region from the
            // previous frame (e.g. the body cut by the edge) can break its graph. Start a
            // fresh detector and count this frame as "no pose".
            if (++failures > 20) throw e;
            try { lm.close(); } catch {}
            lm = await landmarker();
          }
          frames.push({ t: Math.round(t * 1000) / 1000, w: W, h: H,
            pts: p ? p.map((q) => [q.x, q.y, q.visibility ?? 0]) : null });
          onProgress?.(k / n);
        }
      } finally { try { lm.close(); } catch {} }
      return frames;
    },

    /** A small JPEG of the frame at t seconds (for the list of holds). */
    async thumb(t, size = 160) {
      await seek(video, Math.min(t, video.duration - 0.001));
      const s = size / Math.max(W, H), c = document.createElement("canvas");
      c.width = Math.round(W * s); c.height = Math.round(H * s);
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.7);
    },

    close() { video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); },
  };
}
