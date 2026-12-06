// Saving holds found by the pose analysis (a video file or the live camera): each
// hold goes to the server with its angles and skeleton (Progress → the skill card)
// and becomes one set of the exercise (seconds). Ids come from the video and the
// second the hold starts, so analysing the same video again updates, not duplicates.
//
//   await saveHolds(w, ex, holds, tries)
//     holds: [{ stem, start, end, seconds, variant, metrics, pose }]
//     tries: [{ stem, attempts }] per video (optional): its tries, held or not; the
//            holds count of each is how many of `holds` come from it
// Throws (OfflineError without connection) before touching the sets if the server
// didn't take the holds.
import { isFilled } from "../../core/format.js";
import { api } from "../../data/api.js";
import { flush, queueDel, queuePut } from "../../data/offline.js";

export const holdId = (hd) => `${hd.stem}#${hd.start.toFixed(1)}`;

export async function saveHolds(w, ex, holds, tries = []) {
  const attempts = tries.filter((v) => v.attempts != null).map((v) => ({
    skill: ex.skill, video: v.stem, date: w.date, attempts: v.attempts, workout_id: w.id,
    holds: holds.filter((hd) => hd.stem === v.stem).length,
  }));
  // in batches: each hold carries its skeleton (~45 KB); the tries go with the first
  for (let i = 0; i < Math.max(holds.length, attempts.length ? 1 : 0); i += 10) {
    await api("/api/holds", { method: "POST", body: { attempts: i ? [] : attempts, holds: holds.slice(i, i + 10).map((hd) => ({
      id: holdId(hd), date: w.date, skill: ex.skill, variant: hd.variant,
      seconds: hd.seconds, video: hd.stem, start_s: hd.start, end_s: hd.end, metrics: hd.metrics, pose: hd.pose,
    })) } });
  }
  if (!holds.length) return;
  // One set per hold; empty rows of this exercise go away.
  for (const s of ex.sets.filter((s) => !isFilled(s))) queueDel(s.id);
  const filled = ex.sets.filter(isFilled);
  let pos = Math.max(-1, ...filled.map((s) => s.position));
  for (const hd of holds) {
    const id = `v:${w.id.slice(0, 8)}:${holdId(hd)}`;
    const prev = filled.find((s) => s.id === id);
    queuePut(id, { workout_id: w.id, exercise_id: ex.id, position: prev ? prev.position : ++pos,
      reps: null, seconds: Math.round(hd.seconds), weight_kg: prev?.weight_kg ?? null });
  }
  await flush();
}
