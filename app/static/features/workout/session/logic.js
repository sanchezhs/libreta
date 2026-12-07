// The session at a glance: time since it started, sets logged, the exercise you're on.
// Pure: a workout in, plain values out.
import { isFilled } from "../../../core/format.js";

/** Whole minutes since the workout started, or null if unknown or implausible. */
export function elapsedMin(w, now = Date.now()) {
  const t = w.started_at ? Date.parse(w.started_at) : NaN;
  if (!Number.isFinite(t)) return null;
  const m = Math.floor((now - t) / 60000);
  return m >= 0 && m < 12 * 60 ? m : null;
}

/** "45 min", "1 h 05". */
export const fmtElapsed = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`);

export const setsLogged = (w) => w.exercises.reduce((a, e) => a + e.sets.filter(isFilled).length, 0);

/** The exercise you're on: the first one not marked done whose target isn't met yet
 *  (sets logged < target sets), else the first not marked done; null when all are. */
export function currentExercise(w, done = new Set()) {
  const open = w.exercises.filter((e) => !done.has(e.id));
  return open.find((e) => !e.target_sets || e.sets.filter(isFilled).length < e.target_sets) || open[0] || null;
}
