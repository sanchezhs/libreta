// Comparing a set with last time: the ↑/↓ next to each set, the workout summary's
// "mejor que la última vez" and the new-best moment. Pure: plain sets in, numbers out.
import { isFilled } from "../../core/format.js";

// A set "scores" by what matters for its kind: seconds for timed sets, estimated 1RM
// (Epley) when both have weight, reps when neither does. Mixed (weight now, none
// before) isn't comparable: no arrow rather than a misleading one.
export function compareSets(s, ref, timed) {
  if (!ref || !isFilled(s)) return 0;
  if (timed) return s.seconds == null || ref.seconds == null ? 0 : Math.sign(s.seconds - ref.seconds);
  if (s.reps == null || ref.reps == null) return 0;
  const kg = s.weight_kg || 0, rkg = ref.weight_kg || 0;
  if (kg > 0 && rkg > 0) {
    const a = kg * (1 + s.reps / 30), b = rkg * (1 + ref.reps / 30);
    return Math.abs(a - b) < 0.05 ? 0 : Math.sign(a - b);
  }
  return kg === 0 && rkg === 0 ? Math.sign(s.reps - ref.reps) : 0;
}
// The set to compare with: the same position last time, counting only sets of the
// same type (a free handstand isn't compared with one against the wall).
const sameType = (a, b) => (a.variant ?? null) === (b.variant ?? null);
export const refSet = (ex, s) => {
  const i = ex.sets.filter((x) => sameType(x, s)).indexOf(s);
  return i < 0 ? undefined : ex.last?.sets?.filter((x) => sameType(x, s))[i];
};
export const comparable = (w, ex) => !w.is_deload && ex.last?.sets?.length;
