// Which pose engine analyses a video: in the Android app, the native one
// (platform/pose.js: GPU, hardware decoder, reads HEVC); in the browser, MediaPipe's
// WASM build (video.js, loaded only then). Both give the same shape:
//   openVideo(source) → { duration, width, height, poses({ fps, onProgress, signal }), thumb(t, size), close() }
//   poses() → frames [{ t, w, h, pts: [[x, y, visibility] × 33] | null }]
// source: a File (browser) or { uri, name, lastModified } from pickVideos() (app).
import { analyzeVideo, pickVideos, poseAvailable, videoThumb } from "../../../platform/pose.js";

export const nativePose = poseAvailable;

/** Videos chosen by the user: native picker in the app; null means use an <input type=file>. */
export const chooseVideos = () => (poseAvailable() ? pickVideos() : null);

export async function openVideo(source) {
  if (!poseAvailable()) return (await import("./video.js")).openVideo(source);
  const uri = source.uri;
  let meta = null;   // width, height, duration: known after the analysis
  return {
    get duration() { return meta?.duration ?? null; },
    get width() { return meta?.width ?? null; },
    get height() { return meta?.height ?? null; },
    async poses({ fps = 10, onProgress, signal } = {}) {
      const r = await analyzeVideo(uri, { fps, onProgress, signal });
      meta = r;
      return r.frames.map((f) => ({ t: f.t, w: r.width, h: r.height, pts: f.pts }));
    },
    thumb: (t, size = 160) => videoThumb(uri, t, size),
    close() {},
  };
}
