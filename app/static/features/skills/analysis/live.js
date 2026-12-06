// The live counter: pose frames from the camera, as they come, for one skill's
// detector. It keeps one frame per 1/fps slot (the camera gives 15-30 a second;
// the detector was calibrated at 10), says where you are and how long the current
// hold lasts, and at the end finds the holds with the same detectHolds() as a video
// file: the live count is a guide, the saved holds are the calibrated ones.
//
//   const tr = liveTracker(detector);   // a module with liveState, MIN_HOLD_S, LIVE_GAP, detectHolds
//   tr.push(frame) → null (frame skipped) or
//     { t, state: "out" | "position" | "hold" | null, hold: seconds of the current hold or 0,
//       counts: hold ≥ MIN_HOLD_S, event: "start" | "end" | null, ended: seconds of the hold just ended }
//   tr.finish() → holds, as detectHolds(frames)
//   tr.attempts() → tries so far (if the detector counts them: attempts(frames))
//   tr.frames   → the kept frames
// On "end", `last` is that hold as detectHolds() measures it (angles, steadiness).
// "start" comes when a hold has lasted long enough to count; "end", when a counted
// hold is over (more than LIVE_GAP frames out of it in a row).

export function liveTracker(detector, { fps = 10 } = {}) {
  const frames = [];
  let lastSlot = -Infinity;
  let start = null, lastIn = null, gap = 0, counted = false;
  const minHold = detector.MIN_HOLD_S ?? 1.5, maxGap = detector.LIVE_GAP ?? 3;

  function push(f) {
    const slot = Math.floor(f.t * fps + 1e-6);   // the first frame at or after k / fps, as the files are sampled
    if (slot <= lastSlot) return null;
    lastSlot = slot;
    frames.push(f);
    const state = detector.liveState(f);
    let event = null, ended = 0;
    if (state === "hold") {
      if (start == null) start = f.t;
      lastIn = f.t; gap = 0;
      if (!counted && f.t - start >= minHold - 1e-6) { counted = true; event = "start"; }
    } else if (start != null && ++gap > maxGap) {
      if (counted) {
        event = "end"; ended = round(lastIn - start);
        last = detector.detectHolds(frames).at(-1) || null;
      }
      start = null; lastIn = null; gap = 0; counted = false;
    }
    const hold = start == null ? 0 : round(lastIn - start);
    return { t: f.t, state, hold, counts: counted, event, ended, ...(event === "end" ? { last } : {}) };
  }

  let last = null;
  return {
    push, frames,
    finish: () => detector.detectHolds(frames),
    attempts: () => detector.attempts?.(frames).length ?? null,
  };
}

const round = (v) => Math.round(v * 10) / 10;
