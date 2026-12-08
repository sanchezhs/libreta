// Entering sets fast: what "+ Serie" copies, which value it offers to change, the
// quick "3×10 40" syntax, steppers. Pure: plain sets in, plain sets out.
import { parseDur, parseNum } from "../../../core/format.js";
import { fold, matchNames } from "../../../core/search.js";

/** Values for a new set of `ex`: a copy of the last set of this workout or, for the
 *  first ones, the deload suggestion or last time's set at that position. When it's
 *  time to add weight (ex.progress, "up"), the first set (the top set) gets the new
 *  weight; the rest follow last time. */
export function nextValues(ex) {
  const timed = ex.kind === "time";
  const i = ex.sets.length;
  const ref = ex.sets.at(-1)
    || ex.suggestion?.sets?.[i] || ex.suggestion?.sets?.at(-1)
    || ex.last?.sets?.[i] || ex.last?.sets?.at(-1);
  const up = i === 0 && !ex.suggestion && ex.progress?.action === "up";
  return {
    reps: timed ? null : ref?.reps ?? null,
    seconds: timed ? ref?.seconds ?? null : null,
    weight_kg: up ? ex.progress.weight_kg : ref?.weight_kg ?? null,
  };
}

/** The field a new set will most likely need changed: "reps" (or the time) unless
 *  the sets so far, or last time's, changed weight more often than reps. Empty → the first. */
export function changingField(ex) {
  const amount = ex.kind === "time" ? "seconds" : "reps";
  const sets = ex.sets.length > 1 ? ex.sets : ex.last?.sets || [];
  let a = 0, kg = 0;
  for (let i = 1; i < sets.length; i++) {
    if (sets[i][amount] !== sets[i - 1][amount]) a++;
    if ((sets[i].weight_kg ?? null) !== (sets[i - 1].weight_kg ?? null)) kg++;
  }
  return kg > a ? "weight_kg" : amount;
}

/** "3×10 40", "3x10x40", "3 x 10 @ 40", "4×45s", "2×1:30 10", "10 40" (one set).
 *  → { count, reps|seconds, weight_kg } or null if it doesn't read as sets. */
export function parseQuick(text, timed) {
  const t = String(text).toLowerCase().replace(/kg/g, "").replace(/,/g, ".").trim();
  const m = t.match(/^(?:(\d{1,2})\s*[x×*]\s*)?([\d:.]+s?)(?:\s*(?:[x×*@]\s*|\s)\s*([\d.]+))?$/);
  if (!m) return null;
  const count = m[1] ? Number(m[1]) : 1;
  if (count < 1 || count > 20) return null;
  const kg = m[3] != null ? parseNum(m[3]) : null;
  if (m[3] != null && (kg == null || kg < 0 || kg > 2000)) return null;
  if (timed) {
    const seconds = parseDur(m[2].replace(/s$/, ""));
    return seconds ? { count, seconds, reps: null, weight_kg: kg } : null;
  }
  if (!/^\d{1,3}$/.test(m[2]) || Number(m[2]) === 0) return null;
  return { count, reps: Number(m[2]), seconds: null, weight_kg: kg };
}

/** One step of a stepper: reps by 1, seconds by 5, kilos by the weight step. Never
 *  below 0; kilos land on the step's grid (61.3 + 2.5 → 62.5), so they stay round. */
export function step(value, dir, field, weightStep = 2.5) {
  const size = field === "weight_kg" ? weightStep : field === "seconds" ? 5 : 1;
  const v = value ?? 0;
  const onGrid = Math.abs(v / size - Math.round(v / size)) < 1e-9;
  const next = onGrid ? v + dir * size : (dir > 0 ? Math.ceil(v / size) : Math.floor(v / size)) * size;
  return Math.max(0, Math.round(next * 1000) / 1000);
}

/**
 * "Añadir ejercicio": what the list shows for what's typed. exercises: [{ name, last_done }].
 * Nothing typed: the recently done first (latest first, up to `recent`), then the rest
 * by name. Typed: the exact name, then the matches best first; `create` is the name to
 * offer as a new exercise when none has exactly that name.
 * → { recent: [ex], others: [ex], create: string | null }
 */
export function pickExercises(query, exercises, recent = 5) {
  const q = fold(query);
  if (!q) {
    const done = exercises.filter((e) => e.last_done).sort((a, b) => b.last_done.localeCompare(a.last_done)).slice(0, recent);
    return { recent: done, others: exercises.filter((e) => !done.includes(e)), create: null };
  }
  const exact = exercises.filter((e) => fold(e.name) === q);
  const byName = new Map(exercises.map((e) => [e.name, e]));
  const matches = matchNames(query, exercises.map((e) => e.name), exercises.length).map((n) => byName.get(n));
  return { recent: [], others: [...exact, ...matches], create: exact.length ? null : query.trim() };
}
