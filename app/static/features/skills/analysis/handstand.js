// Handstand detector: finds the holds in a video's pose frames and measures them.
//
// Calibrated on 101 videos (May-Dec 2026), filmed side-on with the phone on the floor.
// A hold is the time with the legs together above the hips and the body straight;
// the kick-up and the way down don't count. Frames are expected at ~10 per second.
import { L, angle, dist, median, mid, nearSide, pt, runs } from "./pose.js";

const FPS = 10;
const MIN_SEGMENT_S = 1.5;   // upside down for less than this: an attempt, not a hold
const MIN_HOLD_FRAMES = 15;  // ~1.5 s with the legs together
const SEGMENT_GAP = Math.round(0.6 * FPS);
const HOLD_GAP = 3;
/** Shortest hold that counts (s), for the live counter (analysis/live.js). */
export const MIN_HOLD_S = MIN_HOLD_FRAMES / FPS;
/** Frames of a hold that may fail in a row without ending it (live counter). */
export const LIVE_GAP = HOLD_GAP;
/** Upside down for at least this long (s) is a try, held or not. */
export const MIN_ATTEMPT_S = 0.5;

/** Upside down: hips clearly above the shoulders, ankles (if seen) above the hips. */
function inverted(f) {
  const sh = mid(f, L.shoulder), hp = mid(f, L.hip), an = mid(f, L.ankle);
  if (Math.min(sh[2], hp[2]) < 0.5) return false;
  return hp[1] < sh[1] - 0.06 && (an[2] < 0.2 || an[1] < hp[1]);
}

/** In the hold: legs together, ankles above the hips, body roughly straight. */
function holding(f) {
  const sh = mid(f, L.shoulder), hp = mid(f, L.hip), an = mid(f, L.ankle);
  const sep = dist(pt(f, 27), pt(f, 28)) / dist(sh, hp);
  return sep < 0.6 && an[1] < hp[1] && angle(sh, hp, an) > 140;
}

/**
 * Where one frame is, for the live counter: "hold" (upside down, legs together, body
 * straight), "position" (upside down, not yet straight: the kick-up, the way down),
 * "out", or null (no pose). The same rules detectHolds() uses.
 */
export function liveState(f) {
  if (!f.pts) return null;
  if (!inverted(f)) return "out";
  return holding(f) ? "hold" : "position";
}

/**
 * Which way the back faces in the image: +1 right, -1 left. In a handstand the fingers
 * point to the back side, so this is where the index fingers point from the wrists.
 */
function backSide(frames) {
  const d = frames.filter((f) => f.pts)
    .map((f) => (f.pts[19][0] + f.pts[20][0] - f.pts[15][0] - f.pts[16][0]) / 2);
  return d.length && d.filter((x) => x > 0).length / d.length > 0.5 ? 1 : -1;
}

/** Angles of one frame, on the side facing the camera. tilt_deg is the raw image sign. */
function measure(f) {
  const s = nearSide(f);
  const S = pt(f, s.shoulder), E = pt(f, s.elbow), H = pt(f, s.hip), A = pt(f, s.ankle);
  return {
    body_deg: angle(S, H, A), shoulder_deg: angle(E, S, H),
    tilt_deg: (Math.atan2(A[0] - S[0], S[1] - A[1]) * 180) / Math.PI,
    near: s,
  };
}

/**
 * For reviewing a hold frame by frame: the same angles as the hold's metrics (tilt with
 * the hold's side, + toward the back), and what to draw: the body line shoulder → ankle,
 * measured against the vertical, and the shoulder angle at the shoulder.
 */
export function frameMetrics(f, side) {
  if (!f.pts) return null;
  const m = measure(f);
  return {
    values: { tilt_deg: m.tilt_deg * side, shoulder_deg: m.shoulder_deg, body_deg: m.body_deg },
    line: [m.near.shoulder, m.near.ankle], vertical: m.near.shoulder,
    labels: { tilt_deg: m.near.ankle, shoulder_deg: m.near.shoulder },
  };
}

const round = (v, n = 1) => (v == null ? null : Math.round(v * 10 ** n) / 10 ** n);

/**
 * frames: [{ t, w, h, pts }] for the whole video, in time order.
 * Returns the holds: [{ start, end, seconds, metrics: { body_deg, shoulder_deg, tilt_deg, jitter } }]
 * where tilt_deg is + with the legs toward the back, − toward the chest.
 */
export function detectHolds(frames) {
  const segments = runs(frames, inverted, SEGMENT_GAP)
    .filter(([a, b]) => frames[b].t - frames[a].t >= MIN_SEGMENT_S);
  if (!segments.length) return [];

  // The direction is read once per video, on its longest time upside down.
  const longest = segments.reduce((x, y) => (frames[y[1]].t - frames[y[0]].t > frames[x[1]].t - frames[x[0]].t ? y : x));
  const side = backSide(frames.slice(longest[0], longest[1] + 1));

  const holds = [];
  for (const [a, b] of segments) {
    const seg = frames.slice(a, b + 1);
    // the longest stretch with the legs together inside this time upside down
    let best = null;
    for (const [i, j] of runs(seg, holding, HOLD_GAP)) {
      const kept = seg.slice(i, j + 1).filter((f) => f.pts && holding(f));
      if (!best || kept.length > best.length) best = kept;
    }
    if (!best || best.length < MIN_HOLD_FRAMES) continue;

    const body = [], shoulder = [], tilt = [];
    for (const f of best) {
      const m = measure(f);
      body.push(m.body_deg); shoulder.push(m.shoulder_deg); tilt.push(m.tilt_deg);
    }
    const jitter = tilt.slice(1).reduce((acc, v, i) => acc + Math.abs(v - tilt[i]), 0) / (tilt.length - 1);
    const start = best[0].t, end = best.at(-1).t;
    holds.push({
      start: round(start), end: round(end), seconds: round(end - start), side,
      metrics: {
        body_deg: round(median(body)), shoulder_deg: round(median(shoulder)),
        tilt_deg: round(median(tilt) * side), jitter: round(jitter, 2),
      },
    });
  }
  return holds;
}

/**
 * The tries in the frames: every time upside down for MIN_ATTEMPT_S or more (a kick-up
 * that comes straight down doesn't count). [{ start, end }]. Each hold is inside one.
 */
export function attempts(frames) {
  return runs(frames, inverted, SEGMENT_GAP)
    .filter(([a, b]) => frames[b].t - frames[a].t >= MIN_ATTEMPT_S - 1e-6)
    .map(([a, b]) => ({ start: frames[a].t, end: frames[b].t }));
}

/**
 * Which variant each hold looks like: "free", "wall_chest" or "wall_back".
 *   back to the wall: the legs lean toward the back and the body arches (a banana);
 *   chest to the wall: the wall holds you, so almost no corrections, for a while,
 *     with the legs resting toward the chest (a steady hold straight up is free) or
 *     for longer than a free hold lasts (so far);
 *   anything else: free.
 * A video is nearly always one variant, so when most of its holds agree, all take
 * that answer: it rescues a long, steady free hold that alone would look like a wall.
 * Calibrated on 171 labelled holds: 169 right (and the 8 videos of
 * 2026-12-05). Free holds will get longer: then the 15 s needs raising.
 */
export function classify(holds) {
  const one = ({ seconds, metrics: m }) =>
    m.tilt_deg > 4 && m.body_deg < 170 ? "wall_back"
      : m.jitter < 0.6 && seconds > 5 && (m.tilt_deg < -2 || seconds > 15) ? "wall_chest"
        : "free";
  const guess = holds.map(one);
  const counts = {};
  for (const g of guess) counts[g] = (counts[g] || 0) + 1;
  const [top, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] || [];
  return n > holds.length / 2 ? guess.map(() => top) : guess;
}
