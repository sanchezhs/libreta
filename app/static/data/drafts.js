// The local copy of open workouts: each one mirrored on the phone and kept up to date
// with every set, so without a connection it is shown exactly as you left it (and one
// started offline exists here before the server knows about it).
const DKEY = "libreta.drafts.v1";
export const loadDrafts = () => { try { return JSON.parse(localStorage.getItem(DKEY) || "{}"); } catch { return {}; } };
const saveDrafts = (d) => { try { localStorage.setItem(DKEY, JSON.stringify(d)); } catch {} };
export const getDraft = (id) => loadDrafts()[id] || null;
export function putDraft(w) {
  const d = loadDrafts();
  const { _offline, ...clean } = w;
  d[w.id] = clean;
  saveDrafts(d);
}
export function dropDraft(id) { const d = loadDrafts(); delete d[id]; saveDrafts(d); }

/** Apply a queued set change (data, or null for a delete) to the draft holding it. */
export function mirrorSet(setId, data) {
  const drafts = loadDrafts();
  let changed = false;
  for (const w of Object.values(drafts)) {
    for (const ex of w.exercises) {
      const i = ex.sets.findIndex((s) => s.id === setId);
      if (i >= 0) { if (data) Object.assign(ex.sets[i], data); else ex.sets.splice(i, 1); changed = true; }
    }
    if (data && w.id === data.workout_id && !w.exercises.some((ex) => ex.sets.some((s) => s.id === setId))) {
      const ex = w.exercises.find((e) => e.id === data.exercise_id);
      if (ex) { ex.sets.push({ id: setId, ...data }); ex.sets.sort((a, b) => a.position - b.position); changed = true; }
    }
  }
  if (changed) saveDrafts(drafts);
}
