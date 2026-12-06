// Synthetic pose frames for the skill tests (unit and UI): a side-on body as 33
// MediaPipe landmarks, standing or in a handstand, at 10 frames per second.
// A side-on body as 33 landmarks. y grows downward; x is the same for every joint
// except where noted, so the body is a vertical line.
export function frame(t, pose, { lean = 0, split = 0, fingers = 0.01 } = {}) {
  const pts = Array.from({ length: 33 }, () => [0.5, 0.5, 0.9]);
  const set = (js, y, dx = 0) => js.forEach((j) => { pts[j] = [0.5 + dx, y, 0.9]; });
  if (pose === "up") {           // standing
    set([11, 12], 0.3); set([13, 14], 0.4); set([15, 16], 0.5); set([23, 24], 0.55); set([27, 28], 0.9);
  } else {                       // handstand: hands down, feet up
    set([15, 16], 0.85); set([19, 20], 0.86, fingers); set([13, 14], 0.75); set([11, 12], 0.65);
    set([23, 24], 0.42, lean / 2); set([25, 26], 0.3, lean * 0.75); set([27, 28], 0.15, lean);
    if (split) { pts[27] = [0.5 + split, 0.3, 0.9]; pts[28] = [0.5 - split, 0.3, 0.9]; }
  }
  return { t, w: 1080, h: 1920, pts };
}
/** [[seconds, "up" | "hand", opts], …] → frames at `fps` (10, like the analysis). */
export const video = (parts, fps = 10) => {
  const frames = []; let t = 0;
  for (const [seconds, pose, opts] of parts) for (let k = 0; k < seconds * fps; k++) frames.push(frame(Math.round((t++ / fps) * 1000) / 1000, pose, opts));
  return frames;
};
