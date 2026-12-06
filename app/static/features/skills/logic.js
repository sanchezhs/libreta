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
