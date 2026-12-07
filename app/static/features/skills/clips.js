// Clips on the phone: each hold and each failed try of an analysed video, cut out as
// a video of its own into the gallery (Movies/Libreta/<skill>/<type> and .../Fallos),
// so the long originals can go later. Which clips: clipJobs() in logic.js. Nothing is
// uploaded and no original is touched; a clip made before (same name) is skipped.
import { clipVideo } from "../../platform/pose.js";

/**
 * Cut `jobs` one after another. onProgress(done, total); aborting `signal` stops
 * before the next clip. → { made, existed, failed: [{ name, error }], stopped }
 */
export async function makeClips(jobs, { onProgress, signal } = {}) {
  const out = { made: 0, existed: 0, failed: [], stopped: false };
  for (const [i, job] of jobs.entries()) {
    if (signal?.aborted) { out.stopped = true; break; }
    onProgress?.(i, jobs.length);
    try {
      const r = await clipVideo(job);
      if (r.existed) out.existed++; else out.made++;
    } catch (e) {
      out.failed.push({ name: job.name, error: e?.message || String(e) });
    }
  }
  onProgress?.(jobs.length, jobs.length);
  return out;
}

/** "12 recortes nuevos, 3 ya estaban, 1 falló" */
export function clipsSummary({ made, existed, failed, stopped }) {
  const parts = [`${made === 1 ? "1 recorte nuevo" : `${made} recortes nuevos`}`];
  if (existed) parts.push(`${existed} ya ${existed === 1 ? "estaba" : "estaban"}`);
  if (failed.length) parts.push(`${failed.length} ${failed.length === 1 ? "falló" : "fallaron"}`);
  return parts.join(", ") + (stopped ? " (parado)" : "");
}
