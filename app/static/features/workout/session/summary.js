// A workout at a glance, for the screen after "Terminar entreno" and a finished
// workout's header: time, sets, volume, which exercises beat last time, the holds.
// Pure: a workout in, plain values out.
import { isFilled } from "../../../core/format.js";
import { beatsLastBest, comparable, compareSets, refSet } from "../records/logic.js";

/**
 * → { minutes, sets, volume, worked, improved: [{ id, name, best }], holds: { count, best } | null }
 * minutes: from started_at to finished_at (or `now`), null if unknown or over 6 h;
 * volume: reps × kg of the weighted rep sets (0 without any);
 * worked: exercises with at least one set; improved: those with a set better than
 * last time, best: one of them beats every set of last time (none in a deload);
 * holds: the sets logged from a video (ids "v:…"), with the longest one's seconds.
 */
export function workoutSummary(w, now = Date.now()) {
  const filled = w.exercises.flatMap((e) => e.sets.filter(isFilled).map((s) => ({ s, e })));
  const volume = filled.reduce((a, { s, e }) => a + (e.kind !== "time" && s.reps && s.weight_kg ? s.reps * s.weight_kg : 0), 0);
  const worked = w.exercises.filter((e) => e.sets.some(isFilled)).length;
  const improved = w.exercises
    .filter((e) => comparable(w, e) && e.sets.filter(isFilled).some((s) => compareSets(s, refSet(e, s), e.kind === "time") > 0))
    .map((e) => ({ id: e.id, name: e.name, best: e.sets.some((s) => beatsLastBest(w, e, s)) }));
  const start = w.started_at ? Date.parse(w.started_at) : NaN;
  const end = w.finished_at ? Date.parse(w.finished_at) : now;
  const m = Math.round((end - start) / 60000);
  const minutes = Number.isFinite(m) && m > 0 && m < 6 * 60 ? m : null;
  const holds = filled.filter(({ s }) => String(s.id).startsWith("v:"));
  return {
    minutes, sets: filled.length, volume: Math.round(volume), worked, improved,
    holds: holds.length ? { count: holds.length, best: Math.max(...holds.map(({ s }) => s.seconds || 0)) } : null,
  };
}
