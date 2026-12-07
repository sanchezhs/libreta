// Progress card for one static skill (handstand, front lever...): weekly charts of the
// holds measured from video. Everything skill-specific comes from the registry in
// ../skills.js; this file only knows "holds with seconds and some metrics".
import { h } from "../../core/dom.js";
import { sheet, withHelp } from "../../ui/overlays.js";
import { fmtDate } from "../../core/format.js";
import { api, mediaUrl } from "../../data/api.js";
import { dataTable, lineChart, toT } from "../../ui/charts.js";
import { fmt } from "./skills.js";

const DAY = 86400000;
const GAP = 22 * DAY;  // weeks further apart than this are not joined by a line

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const weekOf = (date) => { const d = new Date(toT(date)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const valueOf = (hd, key) => (key === "seconds" ? hd.seconds : hd.metrics?.[key] ?? null);

/** Group holds by week (Monday) and reduce one value per week. */
function weekly(holds, key, reduce = median) {
  const by = new Map();
  for (const hd of holds) {
    const v = valueOf(hd, key);
    if (v == null) continue;
    const w = weekOf(hd.date);
    if (!by.has(w)) by.set(w, []);
    by.get(w).push(v);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0])
    .map(([t, vs]) => ({ t, v: reduce(vs), note: plural(vs.length, "aguante", "aguantes") }));
}

function chart(skill, M, holds) {
  const main = holds.filter((hd) => hd.variant === skill.main);
  const opts = { yFormat: M.axis || M.format, valueFormat: M.format, gap: GAP, baseline: M.baseline,
    label: `${M.label} de ${skill.name} por semana` };
  let series;
  if (M.bestAndTypical) {
    series = [
      { name: "Mejor", color: "var(--s1)", points: weekly(main, M.key, (vs) => Math.max(...vs)) },
      { name: "Típico", color: "var(--s4)", points: weekly(main, M.key) },
    ];
  } else if (M.variants === "all") {
    series = Object.entries(skill.variants).map(([slug, V]) => ({
      name: V.label, short: V.label.length > 11 ? V.label.slice(0, 10) + "…" : V.label, color: V.color,
      points: weekly(holds.filter((hd) => hd.variant === slug), M.key),
    })).filter((s) => s.points.length);
  } else {
    series = [{ name: M.label, color: skill.variants[skill.main].color, points: weekly(main, M.key) }];
  }
  return series.some((s) => s.points.length) ? lineChart(series, opts)
    : h("p", { class: "empty" }, "Sin datos de esto en este periodo.");
}

function tile(label, value, sub) {
  return h("div", { class: "tile" },
    h("div", { class: "muted small" }, label),
    h("div", { class: "tile-value" }, value),
    sub ? h("div", { class: "muted small" }, sub) : null);
}

/**
 * Summary of the main variant: the best hold in the period, and the typical hold (and
 * steadiness, if the skill has it) of the last 4 weeks with data vs the 4 before them.
 * Each week counts once (its median), as in the charts.
 */
function tiles(skill, holds, tries) {
  const main = holds.filter((hd) => hd.variant === skill.main);
  if (!main.length && !tries.length) return [];
  const secs = skill.metrics.find((m) => m.key === "seconds");
  const best = main.length ? main.reduce((a, b) => (b.seconds > a.seconds ? b : a)) : null;
  const recentVsBefore = (key) => {
    const weeks = weekly(main, key).map((w) => w.v);
    if (!weeks.length) return null;
    const before = weeks.slice(-8, -4);
    return { now: median(weeks.slice(-4)), before: before.length ? median(before) : null };
  };
  const out = [];
  const add = (label, key, format) => {
    const r = recentVsBefore(key);
    if (r) out.push(tile(label, format(r.now), r.before != null ? `antes ${format(r.before)}` : null));
  };
  const mainLabel = skill.variants[skill.main].label.toLowerCase();
  if (main.length) {
    out.push(tile(`Mejor ${mainLabel}`, secs.format(best.seconds), fmtDate(best.date, { day: "numeric", month: "short" })));
    add("Típico", "seconds", secs.format);
  }
  // Success: of the tries in the videos that counted them, how many became holds.
  const nTries = tries.reduce((n, a) => n + a.attempts, 0), nHeld = tries.reduce((n, a) => n + a.holds, 0);
  if (nTries) out.push(tile("Éxito", `${Math.round((100 * nHeld) / nTries)} %`, `${nHeld} de ${plural(nTries, "intento", "intentos")}`));
  const st = main.length && skill.tiles?.steadiness && skill.metrics.find((m) => m.key === skill.tiles.steadiness);
  if (st) add(st.column || st.label, st.key, st.format);
  return [
    h("div", { class: "tiles" }, out),
    h("p", { class: "muted small", style: "margin:0" },
      `Típico${st ? ` ${/^h?i/i.test(st.column || st.label) ? "e" : "y"} ${(st.column || st.label).toLowerCase()}` : ""}: últimas 4 semanas con datos (${mainLabel}), frente a las 4 anteriores.`),
  ];
}

/** Every hold of the period, newest first: tap one to review it (skeleton / video). */
function holdList(skill, holds) {
  if (!holds.length) return null;
  const label = (hd) => skill.variants[hd.variant]?.label || hd.variant;
  return h("details", { class: "viz-table" },
    h("summary", {}, "Revisar aguantes"),
    h("ul", { class: "hold-list" }, [...holds].reverse().map((hd) => h("li", {},
      h("a", { href: `#/aguante/${encodeURIComponent(hd.id)}` },
        h("span", {}, fmtDate(hd.date, { day: "numeric", month: "short" })),
        h("span", { class: "muted" }, label(hd)),
        h("strong", { class: "num" }, fmt.sec(hd.seconds)),
        h("span", { class: "chev", "aria-hidden": "true" }, hd.has_pose ? "▸" : "·"))))));
}

/**
 * The failed tries of the period, as clips kept by the server (cut when their video
 * was analysed in the app): loaded when opened; tap one to watch it.
 */
function failList(slug, from) {
  const list = h("ul", { class: "hold-list" }, h("li", { class: "muted small" }, "Cargando…"));
  let loaded = false;
  const box = h("details", { class: "viz-table", ontoggle: async () => {
    if (!box.open || loaded) return;
    loaded = true;
    let fails = [];
    try { fails = (await api(`/api/clips?skill=${encodeURIComponent(slug)}&kind=fail`)).clips.filter((c) => c.date >= from); }
    catch { loaded = false; list.replaceChildren(h("li", { class: "muted small" }, "Sin conexión")); return; }
    list.replaceChildren(...(fails.length ? [...fails].reverse().map((c) => h("li", {},
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); playClip(c); } },
        h("span", {}, fmtDate(c.date, { day: "numeric", month: "short" })),
        h("span", { class: "muted" }, c.video),
        h("strong", { class: "num" }, c.try_end != null ? fmt.sec(c.try_end - c.try_start) : ""),
        h("span", { class: "chev", "aria-hidden": "true" }, "▸"))))
      : [h("li", { class: "muted small" }, "Ningún fallo guardado en este periodo. Se guardan al analizar vídeos en la app.")]));
  } }, h("summary", {}, "Ver fallos"), list);
  return box;
}

/** A failure's clip, in a sheet: the video with its controls, looping. */
function playClip(c) {
  const v = h("video", { src: mediaUrl(`/api/clips/${encodeURIComponent(c.id)}/video`), controls: true, autoplay: true,
    muted: true, loop: true, playsinline: true, class: "clip-player" });
  const close = sheet(() => [
    h("h2", {}, `Fallo · ${fmtDate(c.date, { day: "numeric", month: "short" })}`),
    v,
    h("p", { class: "muted small", style: "margin:0" }, `${c.video}, en el vídeo ${Math.floor(c.try_start / 60)}:${String(Math.floor(c.try_start % 60)).padStart(2, "0")}`),
  ], { label: "Fallo" });
  close.closed.then(() => { v.pause(); v.removeAttribute("src"); v.load(); });
}

/**
 * Draw one skill's card into `card`.
 * slug: the skill's id; skill: its registry entry; holds: its rows from /api/holds;
 * from: ISO date where the chosen period starts; store: the Progress screen's
 * localStorage helper (remembers the chosen metric per skill); attempts: its rows of
 * tries per video (the success rate).
 */
export function drawSkill(card, slug, skill, holds, from, store, attempts = []) {
  const inRange = holds.filter((hd) => hd.date >= from);
  const triesInRange = attempts.filter((a) => a.date >= from);
  const key = `skill.${slug}.metric`;
  const M = skill.metrics.find((m) => m.key === store.get(key, null)) || skill.metrics[0];
  const redraw = () => drawSkill(card, slug, skill, holds, from, store);

  const seg = skill.metrics.length > 1 ? h("div", { class: "seg small", role: "group", "aria-label": `Métrica de ${skill.name}` },
    skill.metrics.map((m) => h("button", {
      class: m === M ? "on" : "", "aria-pressed": String(m === M),
      onclick: () => { store.set(key, m.key); redraw(); },
    }, m.label))) : null;

  const cols = skill.metrics.filter((m) => m.column && m.key !== "seconds");
  const label = (hd) => skill.variants[hd.variant]?.label || hd.variant;
  card.replaceChildren(...[
    ...withHelp(skill.name, M.help, `skill.${slug}.${M.key}`),
    ...(seg ? [seg] : []),
    ...tiles(skill, inRange, triesInRange),
    inRange.length ? chart(skill, M, inRange) : h("p", { class: "empty" }, "Sin aguantes en este periodo."),
    skill.review ? holdList(skill, inRange) : null,
    // two holds of one type, side by side (views/compare.js); over all time, not the period
    skill.review && Object.keys(skill.variants).some((v) => holds.filter((hd) => hd.variant === v && hd.has_pose).length >= 2)
      ? h("a", { class: "btn block", href: `#/comparar/${encodeURIComponent(slug)}` }, "Comparar aguantes") : null,
    skill.detector ? failList(slug, from) : null,
    dataTable(["Fecha", "Tipo", "Aguante", ...cols.map((m) => m.column)],
      [...inRange].reverse().map((hd) => [
        fmtDate(hd.date, { day: "numeric", month: "short", year: "2-digit" }), label(hd), fmt.sec(hd.seconds),
        ...cols.map((m) => { const v = valueOf(hd, m.key); return v == null ? "—" : m.format(v); })])),
  ].filter(Boolean));
}
