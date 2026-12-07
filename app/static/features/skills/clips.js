// Clips: each hold and each failed try of an analysed video, cut by the phone into the
// app's own folder (never the gallery: it is only read) and uploaded to the server,
// which keeps them and compresses them (app/clips.py). Once the server has a clip, the
// phone's copy goes. Which clips: clipJobs() in logic.js.
//
// A clip cut but not yet uploaded (no signal, the app closed) stays on the phone and in
// the pending list, kept on the device; uploadPending() sends them later (each analysis,
// and when the app starts).
import { storedValue } from "../../core/store.js";
import { OfflineError, upload } from "../../data/api.js";
import { fileUrl } from "../../platform/native.js";
import { clipVideo, deleteClip, poseAvailable } from "../../platform/pose.js";

const store = storedValue("libreta.clips.pending.v1");   // id → { file, path, meta }
const pending = {
  get: () => store.get() || {},
  add: (id, c) => store.set({ ...pending.get(), [id]: c }),
  remove: (id) => { const all = pending.get(); delete all[id]; store.set(all); },
};

const query = (meta) => new URLSearchParams(Object.entries(meta).map(([k, v]) => [k, String(v)])).toString();

/**
 * Cut `jobs` one after another, then upload what is pending. onProgress(phase, done,
 * total) with phase "cut" or "upload"; aborting `signal` stops before the next clip
 * (what was cut stays pending). → { cut, failed: [{ id, error }], uploaded, waiting, stopped }
 */
export async function cutAndUpload(jobs, { onProgress, signal } = {}) {
  const out = { cut: 0, failed: [], uploaded: 0, waiting: 0, stopped: false };
  for (const [i, job] of jobs.entries()) {
    if (signal?.aborted) { out.stopped = true; break; }
    onProgress?.("cut", i, jobs.length);
    try {
      const r = await clipVideo({ uri: job.uri, start: job.start, end: job.end, name: job.file });
      pending.add(job.id, { file: job.file, path: r.path, meta: job.meta });
      out.cut++;
    } catch (e) {
      out.failed.push({ id: job.id, error: e?.message || String(e) });
    }
  }
  if (!out.stopped) Object.assign(out, await uploadPending({ onProgress, signal }));
  return out;
}

let running = null;
/**
 * Upload the clips waiting on the phone; each one the server takes (or refuses for
 * good, e.g. its hold was deleted) leaves the phone. → { uploaded, waiting, stopped }
 */
export function uploadPending(opts = {}) {
  running ||= doUpload(opts).finally(() => { running = null; });
  return running;
}

async function doUpload({ onProgress, signal } = {}) {
  const items = Object.entries(pending.get());
  let uploaded = 0, stopped = false;
  for (const [i, [id, c]] of items.entries()) {
    if (signal?.aborted) { stopped = true; break; }
    onProgress?.("upload", i, items.length);
    let blob = null;
    try {
      const res = await fetch(fileUrl(c.path));
      if (res.ok) blob = await res.blob();
    } catch {}
    if (!blob?.size) { pending.remove(id); continue; }   // its file is gone: nothing to send
    try {
      await upload(`/api/clips/${encodeURIComponent(id)}?${query(c.meta)}`, blob, "video/mp4");
      uploaded++;
    } catch (e) {
      if (e instanceof OfflineError) break;            // no signal: all of them later
      // refused for good: its hold is gone (409), too big (413), not valid (422). Anything
      // else (a server without /api/clips yet, a hiccup) may work later: keep it.
      if (![409, 413, 422].includes(e.status)) continue;
    }
    await deleteClip(c.file).catch(() => {});
    pending.remove(id);
  }
  onProgress?.("upload", items.length, items.length);
  return { uploaded, waiting: Object.keys(pending.get()).length, stopped };
}

/** At start-up in the app: send what an earlier session left (quietly). */
export function initClips() {
  if (poseAvailable() && Object.keys(pending.get()).length) uploadPending().catch(() => {});
}

/** "8 clips guardados", "… · 3 por subir (sin conexión)", "· 1 falló" */
export function clipsSummary({ uploaded, waiting, failed, stopped }) {
  const parts = [uploaded === 1 ? "1 clip guardado" : `${uploaded} clips guardados`];
  if (waiting) parts.push(`${waiting} por subir`);
  if (failed.length) parts.push(`${failed.length} ${failed.length === 1 ? "falló" : "fallaron"} (${failed[0].error})`);
  return parts.join(" · ") + (stopped ? " (parado)" : "");
}
