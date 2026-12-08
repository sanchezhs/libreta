import { h } from "../core/dom.js";
import { fmtDate, fmtDur, fmtKg, fmtSet, fmtSets, todayISO, unitOf } from "../core/format.js";
import { api } from "../data/api.js";
import { lineChart, toT } from "../ui/charts.js";
import { icon } from "../ui/icons.js";

export async function renderHistory() {
  const [workouts, routine] = await Promise.all([api("/api/workouts?limit=100"), api("/api/routine")]);
  const out = [h("h1", {}, "Historial")];

  const exs = routine.exercises;
  if (exs.length) out.push(h("section", { class: "card" }, h("h3", {}, "Por ejercicio"), exerciseSearch(exs)));

  if (!workouts.length) {
    out.push(h("p", { class: "empty" }, "Aún no hay entrenos."));
    return out;
  }
  // Grouped by week (Monday first); a deload week says so once, in its header.
  const weeks = new Map();
  for (const w of workouts) {
    const ws = mondayOf(w.date);
    if (!weeks.has(ws)) weeks.set(ws, []);
    weeks.get(ws).push(w);
  }
  const thisWeek = mondayOf(todayISO());
  const lastWeek = mondayOf(isoAdd(thisWeek, -7));
  for (const [ws, list] of weeks) {
    const title = ws === thisWeek ? "Esta semana" : ws === lastWeek ? "Semana pasada"
      : `Semana del ${fmtDate(ws, { day: "numeric", month: "short" })}`;
    const sets = list.reduce((a, w) => a + w.n_sets, 0);
    out.push(h("section", { class: "card week-group" },
      h("div", { class: "row between" },
        h("h3", {}, title, list.some((w) => w.is_deload) ? h("span", { class: "chip deload", style: "margin-left:8px" }, "Descarga") : null),
        h("span", { class: "muted small" }, `${plural(list.length, "entreno", "entrenos")} · ${plural(sets, "serie", "series")}`)),
      h("div", { class: "list" }, list.map((w) => h("a", { href: `#/w/${w.id}` },
        h("div", {},
          h("div", {}, w.name),
          h("div", { class: "muted small" }, `${plural(w.n_exercises, "ejercicio", "ejercicios")} · ${plural(w.n_sets, "serie", "series")}`,
            w.status === "open" ? h("span", { class: "open-tag" }, " · en curso") : null)),
        h("span", { class: "muted small", style: "white-space:nowrap" }, fmtDate(w.date, { weekday: "short", day: "numeric" })))))));
  }
  return out;
}

/** Type to find an exercise; "Ver todos" lists them all. No wall of buttons up front. */
function exerciseSearch(exs) {
  const norm = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const results = h("div", { class: "ex-results" });
  const link = (e) => h("a", { href: `#/ejercicio/${e.id}` }, h("span", {}, e.name), h("span", { class: "muted chev" }, icon("chevron", 18)));
  const input = h("input", { type: "search", placeholder: "Buscar ejercicio…", "aria-label": "Buscar ejercicio", enterkeyhint: "search",
    oninput: () => {
      const q = norm(input.value.trim());
      results.replaceChildren(...(q ? exs.filter((e) => norm(e.name).includes(q)).slice(0, 8).map(link) : []));
      if (q && !results.children.length) results.append(h("p", { class: "muted small" }, "Ningún ejercicio con ese nombre."));
      all.hidden = !!q;
    } });
  const all = h("details", { class: "viz-table" }, h("summary", {}, `Ver todos (${exs.length})`),
    h("div", { class: "ex-results" }, [...exs].sort((a, b) => a.name.localeCompare(b.name, "es")).map(link)));
  return h("div", { class: "ex-search" }, input, results, all);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const isoAdd = (iso, days) => { const d = new Date(toT(iso)); d.setDate(d.getDate() + days); return localISO(d); };  // calendar days: safe across DST
const localISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function mondayOf(iso) { const d = new Date(toT(iso)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localISO(d); }

export async function renderExercise(id) {
  const data = await api(`/api/exercises/${id}/history`);
  const { series, sessions } = data;
  const isReps = series.metric === "reps";
  const isTime = series.metric === "seconds";
  const out = [h("h1", {}, data.exercise.name)];

  if (series.points.length) {
    const best = series.points.reduce((a, b) => (b.value > a.value ? b : a));
    const last = series.points.at(-1);
    out.push(h("section", { class: "card" },
      h("div", { class: "row", style: "gap:24px" },
        stat("Última mejor serie", `${fmtSet(last.best)}${unitOf([last.best])}`),
        stat(isTime ? "Récord de tiempo" : isReps ? "Récord de reps" : "Mejor 1RM est.",
          isTime ? fmtDur(best.value) : isReps ? `${best.value}` : `${fmtKg(best.value)} kg`)),
      series.points.length >= 2 ? chart(Object.assign(series.points, { exId: id }), series.metric) : null));
  }

  if (!sessions.length) {
    out.push(h("p", { class: "empty" }, "Todavía no has apuntado series de este ejercicio."));
    return out;
  }
  out.push(h("section", { class: "card" },
    h("h3", {}, "Sesiones"),
    h("div", {}, sessions.map((s) => h("a", { class: "session", href: `#/w/${s.workout_id}`, style: "display:block;color:inherit" },
      h("div", { class: "row between" },
        h("span", { class: "small muted" }, `${fmtDate(s.date)} · ${s.name}`),
        s.is_deload ? h("span", { class: "chip deload" }, "Descarga") : null),
      h("div", { class: "num" }, fmtSets(s.sets), unitOf(s.sets)))))));
  return out;
}

function stat(label, value) {
  return h("div", {}, h("div", { class: "muted small" }, label), h("div", { class: "num", style: "font-size:1.4rem;font-weight:600" }, value));
}

function chart(points, metric) {
  const M = {
    reps: { name: "Reps máximas", y: (v) => fmtKg(v), v: (v) => `${Math.round(v)} reps` },
    e1rm: { name: "1RM estimado", y: (v) => fmtKg(v), v: (v) => `${fmtKg(Math.round(v * 10) / 10)} kg` },
    seconds: { name: "Tiempo máximo", y: (v) => fmtDur(v), v: (v) => fmtDur(v) },
  }[metric];
  return h("div", { class: "stack" },
    lineChart([{ name: M.name, color: "var(--accent)",
      points: points.map((p) => ({ t: toT(p.date), v: p.value, note: `mejor serie ${fmtSet(p.best)}${unitOf([p.best])}` })) }],
      { yFormat: M.y, valueFormat: M.v, label: `${M.name} por sesión` }),
    h("a", { class: "small", href: `#/progreso/${points.exId ?? ""}` }, "Más gráficas en Progreso →"));
}
