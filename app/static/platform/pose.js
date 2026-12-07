// Pose detection on the phone, natively (the Pose plugin in
// mobile/android/.../pose/): MediaPipe with the GPU and the hardware video decoder.
// No skill knowledge here: frames in, landmarks out. Outside the app, poseAvailable
// is false and features/skills uses the browser (WASM) version instead.
import { nativePlugin } from "./native.js";

const pose = () => nativePlugin("Pose");
export const poseAvailable = () => !!pose();

/** The system's file picker: [{ uri, name, lastModified, size }] ([] if cancelled). */
export async function pickVideos() {
  const { videos } = await pose().pickVideos();
  return videos || [];
}

/**
 * Landmarks of a whole video at `fps`: { width, height, duration, delegate,
 * frames: [{ t, pts: [[x, y, visibility] × 33] | null }] }.
 * onProgress(fraction); aborting `signal` cancels it (rejects with an AbortError).
 */
export async function analyzeVideo(uri, { fps = 10, onProgress, signal } = {}) {
  const p = pose();
  const sub = onProgress && await p.addListener("progress", (e) => { if (e.uri === uri) onProgress(e.fraction); });
  const stop = () => p.cancel().catch(() => {});
  signal?.addEventListener("abort", stop);
  try {
    if (signal?.aborted) throw new DOMException("Cancelado", "AbortError");
    return await p.analyzeVideo({ uri, fps });
  } catch (e) {
    if (e?.code === "CANCELLED" || signal?.aborted) throw new DOMException("Cancelado", "AbortError");
    throw e;
  } finally {
    signal?.removeEventListener("abort", stop);
    sub?.remove();
  }
}

/** A small JPEG (data URL) of the frame at t seconds. */
export async function videoThumb(uri, t, size = 160) {
  const { url } = await pose().thumb({ uri, t, size });
  return url;
}

/**
 * Seconds [start, end] of a video as a clip of the app's own (its private folder, not
 * the gallery): short side scaled to `shortSide`, re-encoded at `bitrate`, no audio.
 * name: a file name ("[\\w.-]+.mp4"). → { name, path, bytes, existed } (existed: it was there).
 */
export async function clipVideo({ uri, start, end, name, shortSide = 720, bitrate = 2_500_000 }) {
  return pose().clip({ uri, start, end, name, shortSide, bitrate });
}
/** The clips kept by the app: [{ name, path, bytes }]. */
export async function listClips() {
  return (await pose().clips()).clips || [];
}
export async function deleteClip(name) {
  await pose().deleteClip({ name });
}

/**
 * The camera, live, under the page (which must let it show through: see
 * html.live-on in app.css). onPose({ t, w, h, pts, rec, mirrored }) for each frame;
 * onStopped({ video? }) if the app goes to the background (the video is finished).
 * zoom: a ratio to start with (below 1 is the ultra-wide lens, where there is one);
 * bitrate: the video's bits per second (0: the camera's default).
 * Resolves when the preview runs: { zoom: { min, max, zoom }, setZoom(ratio), record(),
 * stop() → { video?: { uri, name, duration } } }.
 * Rejects with code "PERMISSION" without the camera permission.
 */
export async function startLive({ lens = "back", zoom = null, bitrate = 0 } = {}, { onPose, onStopped } = {}) {
  const p = pose();
  const subs = await Promise.all([p.addListener("pose", (f) => onPose?.(f)), p.addListener("stopped", (r) => { off(); onStopped?.(r); })]);
  const off = () => subs.splice(0).forEach((s) => s.remove());
  let range;
  const opts = { lens, ...(zoom == null ? {} : { zoom }), ...(bitrate ? { bitrate } : {}) };
  try { range = await p.startLive(opts); } catch (e) { off(); throw e; }
  return {
    zoom: { min: range?.min ?? 1, max: range?.max ?? 1, zoom: range?.zoom ?? 1 },
    setZoom: (ratio) => p.setZoom({ zoom: ratio }),
    /** folder: where the video goes, e.g. "Movies/Libreta" or "DCIM/Camera". */
    record: (folder) => p.record(folder ? { folder } : {}),
    /** The video skips the time paused; frames keep coming, with rec: false. */
    pause: () => p.pauseRecording(),
    resume: () => p.resumeRecording(),
    async stop() { try { return await p.stopLive(); } finally { off(); } },
  };
}
