// Training blocks: pure rules (dates, texts, the editor's form). No DOM, no network.
// A block starts on a Monday and lasts `weeks` weeks; with deload_last its last week
// is a deload. The server decides deloads (app/logic.py); this only shows and edits.

const DAY = 86400000;
const toUTC = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);   // UTC on both sides: no timezone shift

export const addDays = (iso, n) => fromUTC(toUTC(iso) + n * DAY);
export const isMonday = (iso) => new Date(toUTC(iso)).getUTCDay() === 1;
export const mondayOf = (iso) => addDays(iso, -((new Date(toUTC(iso)).getUTCDay() + 6) % 7));
export const endOf = (start, weeks) => addDays(start, weeks * 7 - 1);
export const deloadStart = (start, weeks) => addDays(start, (weeks - 1) * 7);

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const dm = (iso) => { const [, m, d] = iso.split("-").map(Number); return { d, m: MONTHS[m - 1] }; };
/** "21–27 dic", "28 dic – 3 ene" */
export function fmtRange(a, b) {
  const x = dm(a), y = dm(b);
  return x.m === y.m ? `${x.d}–${y.d} ${y.m}` : `${x.d} ${x.m} – ${y.d} ${y.m}`;
}
export const fmtDayMonth = (iso) => { const x = dm(iso); return `${x.d} ${x.m}`; };

const num = (x) => (Number.isInteger(x) ? String(x) : String(x).replace(".", ","));
/** "Fondos +60 kg × 11", "Dominadas × 15", "Pino 30 s". Weight as logged (added weight for dips). */
export function fmtGoal(g) {
  if (g.kind === "time") return `${g.name} ${g.reps} s${g.weight_kg ? ` con ${num(g.weight_kg)} kg` : ""}`;
  return `${g.name} ${g.weight_kg ? `${num(g.weight_kg)} kg ` : ""}× ${g.reps}`;
}
/** The best set towards a goal: "50 kg × 10", "× 14", "42 s". */
export function fmtBest(best, kind) {
  if (!best) return "sin series aún";
  if (kind === "time") return `${best.reps} s`;
  return `${best.weight_kg ? `${num(best.weight_kg)} kg ` : ""}× ${best.reps}`;
}

/** For Inicio: "Semana 3 de 5", or "Semana de descarga" in the deload. */
export function weekLabel(cur) {
  if (cur.deload_start && cur.week === cur.weeks) return `Semana ${cur.week} de ${cur.weeks} · descarga`;
  return `Semana ${cur.week} de ${cur.weeks}`;
}
/** One flag per week of the block: done, now, todo; the deload week marked. */
export function weekSegments(cur) {
  return Array.from({ length: cur.weeks }, (_, i) => ({
    state: i + 1 < cur.week ? "done" : i + 1 === cur.week ? "now" : "todo",
    deload: !!cur.deload_start && i === cur.weeks - 1,
  }));
}
/** "Fuerza · 4-6 reps · RIR 1-2" style hints, only the parts the block has. */
export function repsHint(b) {
  return [b.reps_main && `${b.reps_main} reps`, b.reps_acc && `accesorios ${b.reps_acc}`, b.rir && `RIR ${b.rir}`]
    .filter(Boolean).join(" · ");
}

/** Where a new block starts by default: right after the last block, if it ends this
 *  week or later; else this week's Monday. */
export function nextStart(blocks, today) {
  const thisMonday = mondayOf(today);
  const last = [...blocks].sort((a, b) => a.start_date.localeCompare(b.start_date)).at(-1);
  if (!last) return thisMonday;
  const after = addDays(endOf(last.start_date, last.weeks), 1);
  return after > thisMonday ? after : thisMonday;
}

/** Mondays to choose from: `back` weeks before this one to `ahead` after, plus `keep`. */
export function mondays(today, { back = 8, ahead = 26, keep = null } = {}) {
  const m = mondayOf(today);
  const out = Array.from({ length: back + ahead + 1 }, (_, i) => addDays(m, (i - back) * 7));
  if (keep && !out.includes(keep)) out.push(keep);
  return out.sort();
}

const FORM_FIELDS = ["template_id", "name", "goal", "start_date", "weeks", "deload_last", "reps_main", "reps_acc",
  "rir", "sets_factor", "load_factor", "deload_rir"];

/** The editor's starting values: an existing block, or a new one from a template. */
export function formFrom(block, { template = null, start }) {
  if (block) {
    const f = Object.fromEntries(FORM_FIELDS.map((k) => [k, block[k] ?? null]));
    return { ...f, goal: f.goal || "", goals: (block.goals || []).map((g) => ({ exercise_id: g.exercise_id, weight_kg: g.weight_kg, reps: g.reps })) };
  }
  return applyTemplate({ name: "", goal: "", start_date: start, goals: [] }, template);
}

/** Choosing a template fills its fields; a name still equal to the old template's follows it. */
export function applyTemplate(form, t, previous = null) {
  if (!t) return { template_id: null, weeks: 4, deload_last: true, reps_main: null, reps_acc: null, rir: null,
    sets_factor: 0.5, load_factor: 1, deload_rir: "3-4", ...form };
  const name = !form.name || (previous && form.name === previous.name) ? t.name : form.name;
  return { ...form, template_id: t.id, name, weeks: t.weeks, deload_last: !!t.deload_last, reps_main: t.reps_main,
    reps_acc: t.reps_acc, rir: t.rir, sets_factor: t.sets_factor, load_factor: t.load_factor, deload_rir: t.deload_rir };
}

const parseNum = (v) => { const x = Number(String(v ?? "").replace(",", ".").trim()); return Number.isFinite(x) ? x : NaN; };

/** Checks the form; returns { body } for the API or { error } in Spanish. */
export function toBody(form) {
  const name = (form.name || "").trim();
  if (!name) return { error: "Ponle nombre al bloque" };
  if (!form.start_date || !isMonday(form.start_date)) return { error: "Un bloque empieza en lunes" };
  const weeks = Number(form.weeks);
  if (!(weeks >= 1 && weeks <= 26)) return { error: "Entre 1 y 26 semanas" };
  const goals = [];
  for (const g of form.goals || []) {
    if (!g.exercise_id) continue;
    const reps = parseNum(g.reps);
    if (!(reps >= 1) || !Number.isInteger(reps)) return { error: "Cada objetivo necesita repeticiones (o segundos)" };
    const w = g.weight_kg === "" || g.weight_kg == null ? null : parseNum(g.weight_kg);
    if (Number.isNaN(w) || w < 0) return { error: "Peso no válido en un objetivo" };
    if (goals.some((x) => x.exercise_id === g.exercise_id)) return { error: "Un ejercicio aparece dos veces en los objetivos" };
    goals.push({ exercise_id: Number(g.exercise_id), weight_kg: w || null, reps });
  }
  const text = (v) => (v == null ? null : String(v).trim() || null);
  return { body: {
    template_id: form.template_id ?? null, name, goal: text(form.goal), start_date: form.start_date, weeks,
    deload_last: !!form.deload_last, reps_main: text(form.reps_main), reps_acc: text(form.reps_acc), rir: text(form.rir),
    sets_factor: Number(form.sets_factor) || 0.5, load_factor: Number(form.load_factor) || 1,
    deload_rir: text(form.deload_rir) || "3-4", goals,
  } };
}

/** Blocks grouped for the list: the current one, those to come, past ones. */
export function groupBlocks(blocks, today) {
  const out = { current: null, upcoming: [], past: [] };
  for (const b of blocks) {
    const end = b.end_date || endOf(b.start_date, b.weeks);
    if (b.start_date <= today && today <= end) out.current = b;
    else if (b.start_date > today) out.upcoming.push(b);
    else out.past.push(b);
  }
  out.upcoming.sort((a, b) => a.start_date.localeCompare(b.start_date));
  out.past.sort((a, b) => b.start_date.localeCompare(a.start_date));
  return out;
}

/** A session's sets, short: "10/10/10 a 50 kg", "15×110 · 8×100 kg", "12/8 reps", "42/30 s". */
export function fmtSessionSets(sets, kind) {
  if (!sets?.length) return "—";
  if (kind === "time") return `${sets.map((s) => s.seconds).join("/")} s`;
  const weights = [...new Set(sets.map((s) => s.weight_kg || 0))];
  if (weights.length === 1) return weights[0] ? `${sets.map((s) => s.reps).join("/")} a ${num(weights[0])} kg` : `${sets.map((s) => s.reps).join("/")} reps`;
  return `${sets.map((s) => `${s.reps}×${num(s.weight_kg || 0)}`).join(" · ")} kg`;
}

/** The verdict of an exercise over a block: stalled wins over the trend. */
export function verdict(row) {
  if (row.stalled) return { cls: "stalled", text: "estancado" };
  return { up: { cls: "up", text: "↑ mejora" }, same: { cls: "same", text: "= igual" }, down: { cls: "down", text: "↓ baja" } }[row.trend];
}

/** The template that usually comes next (by the templates' order), after `id`. */
export function nextTemplate(templates, id) {
  if (!templates.length) return null;
  const i = templates.findIndex((t) => t.id === id);
  return i < 0 ? templates[0] : templates[(i + 1) % templates.length];
}

/** Where a block stands on `today`: "Semana 3 de 5", "Empieza el 28 dic", "Terminado". */
export function blockState(b, today) {
  const end = b.end_date || endOf(b.start_date, b.weeks);
  if (today > end) return "Terminado";
  if (today < b.start_date) return `Empieza el ${fmtDayMonth(b.start_date)}`;
  const week = Math.floor((toUTC(today) - toUTC(b.start_date)) / (7 * DAY)) + 1;
  return `Semana ${week} de ${b.weeks}`;
}

/** Chart bands for the blocks overlapping [from, to]: { t0, t1, label, deload: [t0, t1] | null }, times in ms (UTC midnight → local by the caller). */
export function blockBands(blocks, from, to) {
  return (blocks || []).filter((b) => b.end_date >= from && b.start_date <= to)
    .map((b) => ({ start: b.start_date, end: b.end_date, label: b.name, deload: b.deload_start }));
}

/** The workout's line for an exercise's range: "Principal · 8-12 reps · RIR 0-2". Only a
 *  block's range: the routine's own target already shows as "Objetivo". */
export function fmtRepsRange(r) {
  if (!r || r.source !== "block") return null;
  return [r.main ? "Principal" : "Accesorio", `${r.text} reps`, r.rir && `RIR ${r.rir}`].filter(Boolean).join(" · ");
}

/** The next weight (server: progress_suggestion), in words: { up, text, detail }. */
export function fmtProgress(p) {
  if (!p) return null;
  const kg = (w) => `${num(w)} kg`;
  const range = `${p.range[0]}${p.range[1] !== p.range[0] ? `-${p.range[1]}` : ""}`;
  const was = `La última vez, ${p.from.reps} reps con ${kg(p.from.weight_kg)}`;
  if (p.action === "up") {
    return { up: true, text: `Sube a ${kg(p.weight_kg)}`, detail: `${was}: llegaste al tope de ${range}. Con el nuevo peso, desde ${p.reps} reps.` };
  }
  if (p.why === "below") {
    return { up: false, text: `Mantén ${kg(p.weight_kg)}`, detail: `${was}: aún por debajo de ${range}. Sube cuando llegues a ${p.range[1]}.` };
  }
  return { up: false, text: `Mantén ${kg(p.weight_kg)} y busca ${p.reps} reps`, detail: `${was} (rango ${range}). Al llegar a ${p.range[1]}, sube.` };
}

/** Where training stands, for Ajustes: the current block and its deload, the next one,
 *  or none (then no deload is planned). { title, detail } */
export function trainingNow(blocks, today) {
  const g = groupBlocks(blocks || [], today);
  const deload = (b) => (b.deload_last ? `descarga ${fmtRange(deloadStart(b.start_date, b.weeks), endOf(b.start_date, b.weeks))}` : "sin descarga");
  if (g.current) {
    return { title: `${g.current.name} · ${blockState(g.current, today).toLowerCase()}`, detail: deload(g.current) };
  }
  if (g.upcoming.length) {
    const b = g.upcoming[0];
    return { title: `Sin bloque ahora · ${b.name} empieza el ${fmtDayMonth(b.start_date)}`, detail: "Hasta entonces, sin descargas programadas" };
  }
  return { title: "Sin bloque", detail: "Sin descargas programadas" };
}
