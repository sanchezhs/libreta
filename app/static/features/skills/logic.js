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

// ---------- clips (a hold or a failed try as a video of its own) ----------
// The phone cuts them into the app's own folder (never the gallery), uploads them, and
// the server keeps and compresses them (app/clips.py). A hold's clip has the hold's id.

export const CLIP_PAD = 1.5;          // seconds before and after, as the pose track keeps

/** A hold's id: its video and the second it starts (analysing again updates it). */
export const holdId = (hd) => `${hd.stem}#${hd.start.toFixed(1)}`;
/** A failed try's id, apart from the holds': "<video>#f<second>". */
export const failId = (stem, start) => `${stem}#f${start.toFixed(1)}`;
/** The clip's file name on the phone: its id with only safe characters. */
export const clipFile = (id) => `${id.replace(/[^\w.-]/g, "_")}.mp4`;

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

/**
 * The clips to cut from analysed videos: every hold kept, and every failed try. Only
 * videos the phone can read again (with a uri).
 * videos: [{ file: { uri }, stem, duration, holds, tries: [{ start, end }] }]
 * → [{ id, file, uri, start, end, meta }], meta: what the server stores with it
 *   ({ kind, skill, video, date, start, end, try_start?, try_end?, workout_id? }).
 */
export function clipJobs(videos, { skill, date, workoutId = null }) {
  const job = (v, id, item, kind) => {
    const [start, end] = clipWindow(item, v.duration);
    const meta = { kind, skill, video: v.stem, date, start: round3(start), end: round3(end),
      ...(kind === "fail" ? { try_start: round3(item.start), try_end: round3(item.end), ...(workoutId ? { workout_id: workoutId } : {}) } : {}) };
    return { id, file: clipFile(id), uri: v.file.uri, start, end, meta };
  };
  return videos.filter((v) => v.file?.uri && !v.error).flatMap((v) => [
    ...v.holds.filter((hd) => hd.keep !== false).map((hd) => job(v, holdId({ ...hd, stem: v.stem }), hd, "hold")),
    ...failedTries(v.tries || [], v.holds).map((t) => job(v, failId(v.stem, t.start), t, "fail")),
  ]);
}
const round3 = (x) => Math.round(x * 1000) / 1000;

// ---------- playing a hold back (features/skills/player/) ----------
// Players work in "hold time" τ: seconds from the moment the hold starts. Two holds
// played together then enter the position at the same moment, whatever their videos.

/**
 * A hold's span in hold time, from its pose track (t0, fps, frames) and its start/end
 * in the video: { start, end } in video seconds, { from, to } the track's first and last
 * frame in τ (from < 0: the entry), length the hold itself.
 */
export function holdSpan(hold) {
  const tr = hold.pose, last = tr.t0 + (tr.f.length - 1) / tr.fps;
  const start = hold.start_s ?? tr.t0, end = hold.end_s ?? last;
  return { start, end, from: tr.t0 - start, to: last - start, length: end - start };
}

/** Where τ falls in the hold's clip, whose second 0 is clip.start_s of the video. */
export const clipTime = (hold, tau) => tau + (hold.start_s ?? hold.pose.t0) - hold.clip.start_s;

// ---------- comparing two holds (views/compare.js) ----------
// Only holds of one variant are compared: 20 s against the wall and 20 s free aren't
// the same thing.

const byDate = (x, y) => x.date.localeCompare(y.date) || String(x.video).localeCompare(String(y.video)) || (x.start_s ?? 0) - (y.start_s ?? 0);

/** The holds of `variant` that beat every earlier one (longer), in date order. */
export function records(holds, variant) {
  const out = [];
  let best = -Infinity;
  for (const hd of holds.filter((x) => x.variant === variant).sort(byDate)) {
    if (hd.seconds > best) { best = hd.seconds; out.push(hd); }
  }
  return out;
}

/**
 * The two holds to compare: { variant, a, b } (ids, a the earlier), or null when the
 * variant hasn't two. holds: from /api/holds, only those with a skeleton count.
 * Asked for both (same variant): those. Asked for a: a and the latest record of its
 * variant (the record before, if a is the latest). Asked for a variant, or nothing (the
 * main variant, else the one with most holds): its first hold and its latest record,
 * or its latest hold when the first is still the record.
 */
export function comparePair(holds, { a = null, b = null, variant = null, main = null } = {}) {
  const ok = holds.filter((x) => x.has_pose !== false);
  const byId = new Map(ok.map((x) => [x.id, x]));
  const pair = (x, y) => (x && y && x.id !== y.id
    ? { variant: x.variant, ...(byDate(x, y) <= 0 ? { a: x.id, b: y.id } : { a: y.id, b: x.id }) } : null);
  const A = byId.get(a), B = byId.get(b);
  if (A && B && A.variant === B.variant) return pair(A, B);
  if (A) {
    const recs = records(ok, A.variant), latest = recs.at(-1);
    if (latest.id !== A.id) return pair(A, latest);
    const others = ok.filter((x) => x.variant === A.variant && x.id !== A.id).sort(byDate);
    return pair(A, recs.at(-2) || others.at(-1));
  }
  const count = (v) => ok.filter((x) => x.variant === v).length;
  const v = variant && count(variant) >= 2 ? variant
    : main && count(main) >= 2 ? main
    : [...new Set(ok.map((x) => x.variant))].sort((x, y) => count(y) - count(x))[0];
  if (!v || count(v) < 2) return null;
  const all = ok.filter((x) => x.variant === v).sort(byDate), recs = records(ok, v);
  return pair(all[0], recs.length > 1 ? recs.at(-1) : all.at(-1));
}

// ---------- a skill's log: its holds and failed tries (views/skill-log.js) ----------
// One list, filtered by kind and by type and sorted. A failed try has no type (the
// analysis types only holds), so a type filter narrows the holds and keeps the tries.

const later = (x, y) => y.date.localeCompare(x.date) || String(y.video).localeCompare(String(x.video)) || y.at - x.at;

/** holds: from /api/holds; fails: clips from /api/clips?kind=fail → one list of entries. */
export function logEntries(holds, fails = []) {
  return [
    ...holds.map((hd) => ({ kind: "hold", id: hd.id, date: hd.date, video: hd.video, at: hd.start_s ?? 0,
      seconds: hd.seconds, variant: hd.variant, hold: hd })),
    ...fails.map((c) => ({ kind: "fail", id: c.id, date: c.date, video: c.video, at: c.try_start ?? c.start_s ?? 0,
      seconds: c.try_end != null && c.try_start != null ? c.try_end - c.try_start : null, variant: null, clip: c })),
  ];
}

/**
 * The ways to sort a skill's log: newest first, longest first, then one per metric of
 * its review summary that has a better direction (higher, lower, nearer zero).
 */
export function logSorts(skill) {
  return [
    { key: "recent", label: "Recientes" },
    { key: "seconds", label: "Más largos" },
    ...(skill.review?.summary || []).filter((m) => m.better && m.key !== "seconds")
      .map((m) => ({ key: m.key, label: `Mejor ${m.label.toLowerCase()}`, better: m.better })),
  ];
}

/**
 * The entries to show: kind "all" | "hold" | "fail", variant (holds of that type, or
 * null for all), sort a key of logSorts(skill). Entries without the value sorted by go
 * last; ties, newest first.
 */
export function selectLog(entries, { kind = "all", variant = null, sort = "recent" }, sorts) {
  const shown = entries.filter((e) => (kind === "all" || e.kind === kind) && !(variant && e.kind === "hold" && e.variant !== variant));
  const by = sorts.find((s) => s.key === sort);
  if (!by || by.key === "recent") return shown.sort(later);
  const value = by.key === "seconds" ? (e) => e.seconds : (e) => e.hold?.metrics?.[by.key] ?? null;
  const score = by.better === "lower" ? (v) => v : by.better === "zero" ? (v) => Math.abs(v) : (v) => -v;
  return shown.sort((x, y) => {
    const a = value(x), b = value(y);
    if (a == null || b == null) return (a == null) - (b == null) || later(x, y);
    return score(a) - score(b) || later(x, y);
  });
}
