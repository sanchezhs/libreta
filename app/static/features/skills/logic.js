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
