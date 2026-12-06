// Dates, numbers, durations and sets as text (Spanish formats), and back.

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, "0");
export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const parseISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const fmtDate = (s, opts = { weekday: "short", day: "numeric", month: "short" }) =>
  parseISO(s).toLocaleDateString("es-ES", opts);
export const fmtDay = (s) => fmtDate(s, { day: "numeric", month: "short" });

// ---------- numbers ----------
export const fmtKg = (w) => (w == null ? "" : Number.isInteger(w) ? String(w) : String(w).replace(".", ","));
// Timed sets (static holds) store seconds instead of reps.
export const isTimed = (s) => s.seconds != null && s.reps == null;
export const isFilled = (s) => s.reps != null || s.seconds != null;
/** 45 -> "0:45", 90 -> "1:30". */
export const fmtDur = (sec) => {
  if (sec == null) return "";
  const t = Math.round(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
/** Typed time to seconds: "45" = 45 s; "1:30", "1.30", "1,30" or "1'30" = 90 s. */
export const parseDur = (v) => {
  const str = String(v).trim().replace(/s$/i, "").trim();
  if (!str) return null;
  const m = str.match(/^(\d+)\s*[:.,']\s*(\d{0,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2] || 0);
  return /^\d+$/.test(str) ? Number(str) : null;
};
/** Seconds named in a target such as "30-45s", "45" or "1:00": [30, 45]. */
export const parseTargets = (t) => (t ? String(t).split(/[-–\/]/).map(parseDur).filter((x) => x > 0).sort((a, b) => a - b) : []);
export const fmtSet = (s) => {
  const main = isTimed(s) ? fmtDur(s.seconds) : `${s.reps}`;
  return s.weight_kg ? `${main}×${fmtKg(s.weight_kg)}` : main;
};
export const fmtSets = (sets) => sets.map(fmtSet).join(" · ");
/** Unit to write after fmtSets: kg if any weight, nothing for plain times, else reps. */
export const unitOf = (sets) => (sets.some((s) => s.weight_kg) ? " kg" : sets.length && sets.every(isTimed) ? "" : " reps");
export const parseNum = (v) => {
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
