// Geometry on MediaPipe Pose landmarks, shared by every skill detector.
//
// A frame is { t (s), w, h (video size in px), pts: [[x, y, visibility] × 33] | null },
// with x, y normalized to the image (0-1, y grows downward). Angles are measured in
// pixels, so x is scaled by the aspect ratio first.

export const L = {
  nose: 0, shoulder: [11, 12], elbow: [13, 14], wrist: [15, 16], index: [19, 20],
  hip: [23, 24], knee: [25, 26], ankle: [27, 28],
};

/** Point j of a frame in aspect-corrected units: [x · w/h, y]. */
export const pt = (f, j) => [f.pts[j][0] * (f.w / f.h), f.pts[j][1]];
export const vis = (f, j) => f.pts[j][2];
/** Midpoint of a left/right pair, with the lower of the two visibilities. */
export const mid = (f, [a, b]) => {
  const p = pt(f, a), q = pt(f, b);
  return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, Math.min(vis(f, a), vis(f, b))];
};
export const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** Angle at b (degrees) between a-b-c. */
export function angle(a, b, c) {
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** The body side facing the camera: the one whose shoulder, hip and ankle are more visible. */
export function nearSide(f) {
  const left = vis(f, 11) + vis(f, 23) + vis(f, 27), right = vis(f, 12) + vis(f, 24) + vis(f, 28);
  return left >= right
    ? { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 }
    : { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 };
}

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Runs of consecutive frames where test(frame) holds, tolerating short gaps (frames
 * that fail, or have no pose). Returns [[firstIndex, lastIndex], …] of passing frames.
 */
export function runs(frames, test, maxGap) {
  const out = [];
  let cur = null, gap = 0;
  frames.forEach((f, i) => {
    if (f.pts && test(f)) {
      if (cur) cur[1] = i; else cur = [i, i];
      gap = 0;
    } else if (cur && ++gap > maxGap) {
      out.push(cur); cur = null; gap = 0;
    }
  });
  if (cur) out.push(cur);
  return out;
}

// ---- pose tracks: the skeleton of one hold, stored to review it later ----

/** Joints kept in a track: arms, hands, torso and legs (enough to draw and measure). */
export const TRACK_JOINTS = [11, 12, 13, 14, 15, 16, 19, 20, 23, 24, 25, 26, 27, 28];
const r4 = (v) => Math.round(v * 1e4) / 1e4;

/**
 * The frames of [start - pad, end + pad] as a compact track:
 * { fps, t0, w, h, duration, side, joints, f: [[x, y, v, …] | null] }.
 */
export function makeTrack(frames, start, end, { pad = 1.5, side = 1, duration = null, fps = 10 } = {}) {
  const sel = frames.filter((f) => f.t >= start - pad - 1e-6 && f.t <= end + pad + 1e-6);
  if (!sel.length) return null;
  return {
    fps, t0: sel[0].t, w: sel[0].w, h: sel[0].h, duration: duration == null ? null : r4(duration), side,
    joints: TRACK_JOINTS,
    f: sel.map((f) => (f.pts ? TRACK_JOINTS.flatMap((j) => [r4(f.pts[j][0]), r4(f.pts[j][1]), Math.round(f.pts[j][2] * 100) / 100]) : null)),
  };
}

/** Back to frames { t, w, h, pts } (joints not in the track are invisible). */
export function trackFrames(track) {
  return track.f.map((row, i) => {
    const t = Math.round((track.t0 + i / track.fps) * 1000) / 1000;
    if (!row) return { t, w: track.w, h: track.h, pts: null };
    const pts = Array.from({ length: 33 }, () => [0, 0, 0]);
    track.joints.forEach((j, k) => { pts[j] = [row[3 * k], row[3 * k + 1], row[3 * k + 2]]; });
    return { t, w: track.w, h: track.h, pts };
  });
}
