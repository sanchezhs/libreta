import { h } from "../core/dom.js";
import { withHelp } from "../ui/overlays.js";
import { fmtDate, fmtDur, fmtKg, fmtSet, todayISO, unitOf } from "../core/format.js";
import { api } from "../data/api.js";
import { columnChart, dataTable, lineChart, toT } from "../ui/charts.js";
import { drawSkill } from "../features/skills/skill-card.js";
import { SKILLS, skillOf } from "../features/skills/skills.js";
import { blockBands } from "../features/blocks/logic.js";
import { icon } from "../ui/icons.js";

const RANGES = [["1m", "1 mes", 31], ["3m", "3 meses", 92], ["6m", "6 meses", 183], ["1a", "1 año", 366], ["todo", "Todo", null]];
const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];

// What each metric is, and the chart form that fits it:
// levels that move over time -> line; amounts per session -> columns.
const METRICS = {
  e1rm: { label: "1RM estimado", form: "line", unit: "kg", help: "Lo que podrías levantar a 1 repetición según tu mejor serie (fórmula de Epley). Resume peso y reps en un solo número." },
  top_weight: { label: "Peso máximo", form: "line", unit: "kg", help: "El mayor peso que moviste en la sesión, sin importar las reps." },
  volume: { label: "Volumen", form: "column", unit: "kg", help: "Suma de reps × kg de todas las series. Mide cuánto trabajo hiciste." },
  max_reps: { label: "Reps máximas", form: "line", unit: "reps", help: "Las reps de tu mejor serie." },
  reps: { label: "Reps totales", form: "column", unit: "reps", help: "Suma de reps de todas las series." },
  max_seconds: { label: "Tiempo máximo", form: "line", unit: "s", help: "Tu serie más larga de la sesión." },
  total_seconds: { label: "Tiempo total", form: "column", unit: "s", help: "Suma del tiempo de todas las series." },
};
const metricsFor = (ex) => (ex.kind === "time" ? ["max_seconds", "total_seconds"]
  : ex.bodyweight ? ["max_reps", "reps"] : ["e1rm", "top_weight", "volume"]);
const bestSet = (b) => `${fmtSet(b)}${unitOf([b])}`;

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`libreta.progress.${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`libreta.progress.${k}`, JSON.stringify(v)); } catch {} },
};

const fmtNum = (v, unit) => {
  if (unit === "s") return fmtDur(v);
  const n = unit === "reps" ? Math.round(v) : v >= 1000 ? Math.round(v).toLocaleString("es-ES") : fmtKg(Math.round(v * 10) / 10);
  return `${n} ${unit}`;
};

export async function renderProgress(focusId) {
  // Skill holds are optional: if they fail to load, the rest of the screen still works.
  const [data, { holds, attempts }] = await Promise.all([
    api("/api/progress", { today: true }),
    api("/api/holds").then((r) => ({ holds: r.holds, attempts: r.attempts || [] })).catch(() => ({ holds: [], attempts: [] })),
  ]);
  const root = h("div", { class: "stack", style: "gap:16px" });
  const withData = data.exercises.filter((e) => e.sessions.length);
  if (focusId != null) store.set("ex", focusId);

  const state = {
    range: store.get("range", "3m"),
    ex: store.get("ex", withData[0]?.id ?? data.exercises[0]?.id),
    metric: store.get("metric", {}),
    deloads: store.get("deloads", false),
    compare: store.get("compare", null),
  };
  if (!data.exercises.some((e) => e.id === state.ex)) state.ex = withData[0]?.id ?? data.exercises[0]?.id;
  if (!state.compare) state.compare = withData.slice(0, 3).map((e) => e.id);

  const fromISO = () => {
    const days = RANGES.find((r) => r[0] === state.range)[2];
    if (!days) return "0000-00-00";
    const d = new Date(); d.setDate(d.getDate() - days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const rangeRow = h("div", { class: "seg small", role: "group", "aria-label": "Periodo" });
  const exCard = h("section", { class: "card" });
  const cmpCard = h("section", { class: "card" });
  const weekCard = h("section", { class: "card" });
  // One card per static skill with holds (handstand, front lever...), registry order first.
  const bySkill = new Map();
  for (const hd of holds) { if (!bySkill.has(hd.skill)) bySkill.set(hd.skill, []); bySkill.get(hd.skill).push(hd); }
  const skillCards = [...bySkill.keys()]
    .sort((a, b) => (a in SKILLS ? Object.keys(SKILLS).indexOf(a) : 99) - (b in SKILLS ? Object.keys(SKILLS).indexOf(b) : 99))
    .map((slug) => ({ slug, skill: skillOf(slug, bySkill.get(slug)), holds: bySkill.get(slug), card: h("section", { class: "card" }) }));

  const draw = () => {
    rangeRow.replaceChildren(...RANGES.map(([k, label]) => h("button", {
      class: state.range === k ? "on" : "", "aria-pressed": String(state.range === k),
      onclick: () => { state.range = k; store.set("range", k); draw(); },
    }, label)));
    const from = fromISO();
    if (withData.length) {
      drawExercise(exCard, data, state, from);
      drawCompare(cmpCard, data, state, from);
      drawWeeks(weekCard, data, from);
    }
    for (const c of skillCards) drawSkill(c.card, c.slug, c.skill, c.holds, from, store, attempts.filter((a) => a.skill === c.slug));
  };

  // Sections, so you go straight to what you came for instead of scrolling it all.
  const sections = [
    withData.length ? ["fuerza", "Fuerza", [exCard, cmpCard]] : null,
    skillCards.length ? ["skills", skillCards.length === 1 ? skillCards[0].skill.name : "Habilidades", skillCards.map((c) => c.card)] : null,
    withData.length ? ["constancia", "Constancia", [weekCard]] : null,
  ].filter(Boolean);
  let section = store.get("section", sections[0]?.[0]);
  if (!sections.some(([k]) => k === section)) section = sections[0]?.[0];
  const body = h("div", { class: "stack", style: "gap:16px" });
  const tabs = h("div", { class: "seg", role: "tablist", "aria-label": "Sección" });
  const showSection = () => {
    tabs.replaceChildren(...sections.map(([k, label]) => h("button", {
      class: k === section ? "on" : "", role: "tab", "aria-selected": String(k === section),
      onclick: () => { section = k; store.set("section", k); showSection(); },
    }, label)));
    body.replaceChildren(...sections.find(([k]) => k === section)[2]);
  };

  root.append(h("h1", {}, "Progreso"));
  if (!sections.length) {
    root.append(h("p", { class: "empty" }, "Cuando apuntes tus primeros entrenos verás aquí tus gráficas."));
    return root;
  }
  if (sections.length > 1) root.append(tabs);
  root.append(rangeRow, body);
  draw();
  showSection();
  return root;
}

function drawExercise(card, data, state, from) {
  const ex = data.exercises.find((e) => e.id === state.ex);
  const metrics = metricsFor(ex);
  let metric = state.metric[ex.id] || metrics[0];
  if (!metrics.includes(metric)) metric = metrics[0];
  const M = METRICS[metric];
  const sessions = ex.sessions.filter((s) => s.date >= from && (state.deloads || !s.is_deload));
  const normal = sessions.filter((s) => !s.is_deload);

  const select = h("select", { "aria-label": "Ejercicio", onchange: (e) => { state.ex = Number(e.target.value); store.set("ex", state.ex); redraw(); } },
    data.exercises.map((e) => h("option", { value: e.id, selected: e.id === ex.id }, e.name + (e.sessions.length ? "" : " (sin datos)"))));
  const redraw = () => drawExercise(card, data, state, from);

  const seg = h("div", { class: "seg small", role: "group", "aria-label": "Métrica" }, metrics.map((m) => h("button", {
    class: m === metric ? "on" : "", "aria-pressed": String(m === metric),
    onclick: () => { state.metric[ex.id] = m; store.set("metric", state.metric); redraw(); },
  }, METRICS[m].label)));

  const deloadToggle = h("label", { class: "check" },
    h("input", { type: "checkbox", checked: state.deloads, onchange: (e) => { state.deloads = e.target.checked; store.set("deloads", state.deloads); redraw(); } }),
    "Incluir semanas de descarga");

  // stat tiles: current, best in range, change in range (on non-deload sessions)
  const vals = normal.map((s) => s[metric]);
  const tiles = h("div", { class: "tiles" });
  if (vals.length) {
    const cur = vals.at(-1), best = Math.max(...vals), first = vals[0];
    const delta = cur - first;
    tiles.append(
      tile("Última", fmtNum(cur, M.unit), normal.at(-1).best ? `mejor serie ${bestSet(normal.at(-1).best)}` : null),
      tile("Mejor del periodo", fmtNum(best, M.unit)),
      tile("Cambio", `${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${fmtNum(Math.abs(delta), M.unit)}`,
        first ? `${delta >= 0 ? "+" : "−"}${Math.abs(Math.round((delta / first) * 100))} % desde ${fmtDate(normal[0].date, { day: "numeric", month: "short" })}` : null,
        delta > 0 ? "up" : delta < 0 ? "down" : ""));
  }

  const note = (s) => [s.best ? `mejor serie ${bestSet(s.best)}` : null, `${s.sets} series`, s.is_deload ? "descarga" : null].filter(Boolean).join(" · ");
  const fmtV = (v) => fmtNum(v, M.unit);
  let chart;
  if (M.form === "line") {
    chart = lineChart([{ name: ex.name, color: "var(--accent)",
      points: sessions.map((s) => ({ t: toT(s.date), v: s[metric], hollow: s.is_deload, note: note(s) })) }],
      { yFormat: M.unit === "s" ? fmtDur : (v) => fmtKg(v), valueFormat: fmtV, label: `${M.label} de ${ex.name}`,
        // training blocks behind the line, their deload week apart (blocks are optional)
        bands: blockBands(data.blocks, from, "9999-12-31").map((b) => ({
          t0: toT(b.start), t1: toT(b.end) + 864e5, label: b.label, d0: b.deload ? toT(b.deload) : null })) });
  } else {
    chart = columnChart(sessions.map((s) => ({ t: toT(s.date), v: s[metric], cls: s.is_deload ? "deload" : "", note: note(s) })),
      { yFormat: M.unit === "s" ? fmtDur : (v) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v))), valueFormat: fmtV,
        label: `${M.label} por sesión de ${ex.name}`,
        legend: state.deloads && sessions.some((s) => s.is_deload)
          ? [{ name: "Normal", color: "var(--accent)" }, { name: "Descarga", color: "var(--deload)" }] : null });
  }
  const hollowNote = M.form === "line" && state.deloads && sessions.some((s) => s.is_deload)
    ? h("div", { class: "viz-legend" }, h("span", {}, h("i", { class: "ring" }), "sesión de descarga (no cuenta para la línea)")) : null;

  card.replaceChildren(
    ...withHelp("Por ejercicio", M.help, `metric.${metric}`),
    select, seg,
    tiles, chart, hollowNote, deloadToggle,
    dataTable(["Fecha", M.label, "Series", "Mejor serie"],
      [...sessions].reverse().map((s) => [fmtDate(s.date), fmtV(s[metric]) + (s.is_deload ? " (descarga)" : ""), s.sets, s.best ? bestSet(s.best) : "—"])));
}

function tile(label, value, sub, cls = "") {
  return h("div", { class: "tile" },
    h("div", { class: "muted small" }, label),
    h("div", { class: `tile-value ${cls}` }, value),
    sub ? h("div", { class: "muted small" }, sub) : null);
}

function drawCompare(card, data, state, from) {
  const candidates = data.exercises.filter((e) => e.sessions.length);
  const chosen = state.compare.filter((id) => candidates.some((e) => e.id === id)).slice(0, 4);
  const toggle = (id) => {
    const i = chosen.indexOf(id);
    if (i >= 0) chosen.splice(i, 1);
    else if (chosen.length < 4) chosen.push(id);
    state.compare = [...chosen];
    store.set("compare", state.compare);
    drawCompare(card, data, state, from);
  };
  // the chosen ones (tap × to drop) and a list to add more: no wall of buttons
  const chips = h("div", { class: "chips" }, chosen.map((id, i) => {
    const e = candidates.find((x) => x.id === id);
    return h("span", { class: "chip toggle on removable" },
      h("i", { class: "key", style: `background:${SERIES[i]}` }), e.name,
      h("button", { "aria-label": `Quitar ${e.name}`, onclick: () => toggle(id) }, icon("close", 16)));
  }));
  const add = chosen.length < 4 ? h("select", { "aria-label": "Añadir ejercicio a la comparación",
    onchange: (ev) => { if (ev.target.value) toggle(Number(ev.target.value)); } },
    h("option", { value: "" }, `+ Añadir ejercicio (${4 - chosen.length} más)`),
    candidates.filter((e) => !chosen.includes(e.id)).map((e) => h("option", { value: e.id }, e.name))) : null;

  // Index each exercise to its first non-deload session in the range = 0 %.
  const series = chosen.map((id, i) => {
    const e = candidates.find((x) => x.id === id);
    const key = e.kind === "time" ? "max_seconds" : e.bodyweight ? "max_reps" : "e1rm";
    const ss = e.sessions.filter((s) => s.date >= from && !s.is_deload && s[key] > 0);
    const base = ss[0]?.[key];
    return {
      name: e.name, short: e.name.length > 11 ? e.name.slice(0, 10) + "…" : e.name, color: SERIES[i],
      points: base ? ss.map((s) => ({ t: toT(s.date), v: ((s[key] - base) / base) * 100,
        note: e.kind === "time" ? `máx. ${fmtDur(s.max_seconds)}`
          : e.bodyweight ? `${s.max_reps} reps` : `1RM est. ${fmtKg(s.e1rm)} kg` })) : [],
    };
  });
  const pct = (v) => `${v > 0 ? "+" : ""}${Math.round(v)} %`;
  card.replaceChildren(
    ...withHelp("Comparar ejercicios",
      "Mejora en % desde la primera sesión del periodo (1RM estimado; reps en ejercicios sin lastre; tiempo en los de tiempo). Así puedes comparar ejercicios con pesos muy distintos. Elige hasta 4.", "compare"),
    chips, add,
    chosen.length ? lineChart(series, { yFormat: pct, valueFormat: pct, baseline: 0, label: "Mejora relativa por ejercicio" })
      : h("p", { class: "empty" }, "Elige algún ejercicio."),
    chosen.length ? dataTable(["Ejercicio", "Sesiones", "Cambio"], series.map((s) => [s.name, s.points.length, s.points.length ? pct(s.points.at(-1).v) : "—"])) : null);
}

function drawWeeks(card, data, from) {
  // Fill empty weeks with 0 so gaps in training show as gaps.
  const weeks = [];
  const have = new Map(data.weeks.map((w) => [w.week_start, w]));
  const firstISO = data.weeks.find((w) => w.week_start >= from)?.week_start;
  if (firstISO) {
    const d = new Date(toT(firstISO));
    const end = toT(todayISO());
    while (d.getTime() <= end) {
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      weeks.push(have.get(iso) || { week_start: iso, sets: 0, workouts: 0, deload: false });
      d.setDate(d.getDate() + 7);
    }
  }
  const avg = weeks.filter((w) => !w.deload && w.sets).reduce((a, w, _, arr) => a + w.sets / arr.length, 0);
  card.replaceChildren(
    h("h2", {}, "Constancia"),
    h("p", { class: "muted small" },
      `Series apuntadas por semana${avg ? ` · media ${Math.round(avg)} en semanas normales` : ""}.`),
    columnChart(weeks.map((w) => ({ t: toT(w.week_start), v: w.sets, cls: w.deload ? "deload" : "",
      note: `${w.workouts} entrenos${w.deload ? " · descarga" : ""}` })),
    { valueFormat: (v) => `${v} series`, periodLabel: (t) => `Semana del ${new Date(t).toLocaleDateString("es-ES", { day: "numeric", month: "short" })}`,
      label: "Series por semana",
      legend: weeks.some((w) => w.deload) ? [{ name: "Normal", color: "var(--accent)" }, { name: "Descarga", color: "var(--deload)" }] : null }),
    dataTable(["Semana", "Series", "Entrenos"], [...weeks].reverse().map((w) => [fmtDate(w.week_start, { day: "numeric", month: "short" }) + (w.deload ? " (descarga)" : ""), w.sets, w.workouts])));
}
