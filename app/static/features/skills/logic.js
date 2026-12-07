// Rules of the skills feature that need no DOM: what to say about a hold just done,
// and which type applies at a moment of a live recording.

const DAY = 86400000;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * A short note on one hold, against your history of the same type:
 *   { tilt: degrees (+ toward the back) or null,
 *     steady: "more" | "same" | "less" | null  (jitter vs your typical: median of the
 *             same variant in the 4 weeks up to `today`; needs 3 holds) }
 * history: holds from /api/holds ({ date, variant, metrics }).
 */
export function holdNote(hold, history, today) {
  const end = new Date(today).getTime(), from = end - 27 * DAY;
  const jit = history.filter((x) => x.variant === hold.variant && x.metrics?.jitter != null
    && new Date(x.date).getTime() >= from && new Date(x.date).getTime() <= end).map((x) => x.metrics.jitter);
  const typical = jit.length >= 3 ? median(jit) : null;
  const j = hold.metrics?.jitter;
  let steady = null;
  if (typical != null && j != null) steady = j < typical * 0.85 ? "more" : j > typical * 1.15 ? "less" : "same";
  return { tilt: hold.metrics?.tilt_deg ?? null, steady };
}

/**
 * The type chosen at second t of a live video: choices [{ t, variant }] in time order
 * (variant null = detect it). Before the first choice, null.
 */
export function variantAt(choices, t) {
  let v = null;
  for (const c of choices) { if (c.t <= t + 1e-6) v = c.variant; else break; }
  return v;
}

const mondayOf = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/**
 * A skill at a glance (Inicio), for its main variant:
 *   week:    best hold of this week (s) or null
 *   typical: median of the weekly medians of the last 4 weeks with holds, and of the
 *            4 before them ({ now, before }; before null without them) or null
 *   success: { held, tries } over the last 4 weeks of videos that counted tries, or null
 *   bests:   weekly best of the last 8 weeks (Mondays), null for a week without holds
 * holds, attempts: rows from /api/holds; today: YYYY-MM-DD.
 */
export function skillSummary(skill, holds, attempts, today) {
  const main = holds.filter((hd) => hd.variant === skill.main);
  const thisWeek = mondayOf(today);
  const byWeek = new Map();
  for (const hd of main) {
    const w = mondayOf(hd.date);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w).push(hd.seconds);
  }
  const weeks = [...byWeek.keys()].sort();
  const meds = weeks.map((w) => median(byWeek.get(w)));
  const now = meds.slice(-4), before = meds.slice(-8, -4);
  const mondays = Array.from({ length: 8 }, (_, i) => {
    const d = new Date(`${thisWeek}T12:00:00`); d.setDate(d.getDate() - 7 * (7 - i));
    return d.toISOString().slice(0, 10);
  });
  const from = mondays[4];   // the last 4 weeks, this one included
  const recent = attempts.filter((a) => a.date >= from);
  const tries = recent.reduce((n, a) => n + a.attempts, 0);
  return {
    week: byWeek.has(thisWeek) ? Math.max(...byWeek.get(thisWeek)) : null,
    typical: now.length ? { now: median(now), before: before.length ? median(before) : null } : null,
    success: tries ? { held: recent.reduce((n, a) => n + a.holds, 0), tries } : null,
    bests: mondays.map((m) => (byWeek.has(m) ? Math.max(...byWeek.get(m)) : null)),
  };
}

// ---------- clips (a hold or a failed try as a video of its own, on the phone) ----------

export const CLIP_PAD = 1.5;          // seconds before and after, as the pose track keeps
export const CLIPS_FOLDER = "Movies/Libreta";
export const FAILS_FOLDER = "Fallos";

/** The tries [{ start, end }] that became no hold: none of `holds` overlaps them. */
export function failedTries(tries, holds) {
  return tries.filter((t) => !holds.some((hd) => hd.start < t.end && hd.end > t.start));
}

/**
 * The part of the video to cut, [start, end] seconds. A hold with a pose track gets
 * exactly the track's frames, so the clip's second 0 is the track's t0 and the
 * skeleton lines up with it; anything else, its own span ± CLIP_PAD, inside the video.
 */
export function clipWindow(item, duration = null) {
  const tr = item.pose;
  if (tr?.f?.length) return [tr.t0, tr.t0 + tr.f.length / tr.fps];
  const end = item.end + CLIP_PAD;
  return [Math.max(0, item.start - CLIP_PAD), duration ? Math.min(duration, end) : end];
}

/** Where a clip goes: "Movies/Libreta/Pino/Libre", or ".../Pino/Fallos" for a failed try. */
export const clipFolder = (skillName, variantShort = null) => `${CLIPS_FOLDER}/${skillName}/${variantShort || FAILS_FOLDER}`;

const tenths = (s) => (Math.round(s * 10) / 10).toFixed(1).replace(".", ",");
/**
 * The clip's file name: the date, the hold's seconds (or "fallo"), then the video and
 * the second it starts in it, so cutting the same video again finds the clip made before.
 * "2026-12-05 32,0 s - VID_1 0m05s.mp4", "2026-12-05 fallo - VID_1 1m12s.mp4"
 */
export function clipName(date, stem, start, seconds = null) {
  const at = `${Math.floor(start / 60)}m${String(Math.floor(start % 60)).padStart(2, "0")}s`;
  return `${date} ${seconds == null ? "fallo" : `${tenths(seconds)} s`} - ${stem} ${at}.mp4`;
}

/**
 * When the clip was filmed (ms), for the gallery's order: the video's file is
 * written when it ends, so its start is lastModified − duration. null if unknown.
 */
export function clipTakenMs(lastModified, duration, start) {
  if (!lastModified || !duration) return null;
  return Math.round(lastModified - (duration - start) * 1000);
}

/**
 * The clips to cut from analysed videos: every hold kept (in its variant's folder) and
 * every failed try (in Fallos). Only videos the phone can read again (with a uri).
 * videos: [{ file: { uri, lastModified }, stem, duration, holds, tries: [{ start, end }] }]
 * sk: the skill ({ name, variants }); date: the workout's YYYY-MM-DD.
 * → [{ uri, start, end, folder, name, takenMs }]
 */
export function clipJobs(videos, sk, date) {
  const job = (v, item, folder, seconds) => {
    const [start, end] = clipWindow(item, v.duration);
    return { uri: v.file.uri, start, end, folder, name: clipName(date, v.stem, item.start, seconds),
      takenMs: clipTakenMs(v.file.lastModified, v.duration, start) };
  };
  return videos.filter((v) => v.file?.uri && !v.error).flatMap((v) => [
    ...v.holds.filter((hd) => hd.keep !== false)
      .map((hd) => job(v, hd, clipFolder(sk.name, sk.variants[hd.variant]?.short), hd.seconds)),
    ...failedTries(v.tries || [], v.holds).map((t) => job(v, t, clipFolder(sk.name), null)),
  ]);
}
