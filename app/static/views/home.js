import * as nav from "../core/nav.js";
import { toT } from "../ui/charts.js";
import { h } from "../core/dom.js";
import { sheet, toast, withHelp } from "../ui/overlays.js";
import { fmtDate, fmtKg, fmtSet, isFilled, parseISO, todayISO, unitOf } from "../core/format.js";
import { api, savedJSON, uuid } from "../data/api.js";
import { flush, isQueued, openDrafts, queueFinish, queueStart } from "../data/queue.js";
import { dropDraft, putDraft } from "../data/drafts.js";
import { getPlan, savedPlan } from "../data/plan.js";
import { sparkline } from "../ui/charts.js";
import { updateReminders } from "../features/reminder/reminder.js";
import { skillsHome } from "../features/skills/home-card.js";
import { updateBanner } from "../features/update/update.js";
import { requestPractice } from "../features/skills/practice.js";
import { nativePose } from "../features/skills/analysis/engine.js";
import { blockCards } from "../features/blocks/home-card.js";
import { icon } from "../ui/icons.js";

const LETTERS = ["L", "M", "X", "J", "V", "S", "D"];
const STATUS_TEXT = {
  done: "Hecho", moved: "Hecho otro día", missed: "No hecho", today: "Toca hoy",
  planned: "Programado", rest: "Descanso", free: "Libre",
};

// The workout is created on the phone first (id, exercises, last time, deload
// suggestion from the saved plan) and sent to the server through the save queue,
// so starting one works with no signal.
export async function start(dayId) {
  const plan = await getPlan();
  const day = plan?.days.find((d) => d.id === dayId);
  const wid = uuid();
  const date = todayISO();
  putDraft({
    id: wid, date, routine_day_id: dayId ?? null, name: day?.name || "Entreno libre",
    is_deload: !!plan?.is_deload, status: "open", draft: true, started_at: new Date().toISOString(),
    exercises: (day?.exercises || []).map((e) => ({ ...e, sets: [] })),
  });
  queueStart(wid, { date, routine_day_id: dayId ?? null });
  location.hash = `#/w/${wid}`;
}

// "Practicar" a skill: in today's open workout, or today's routine day, or else a
// free workout; the workout screen then opens the camera (features/skills/practice.js).
function practise(data, slug) {
  requestPractice(slug);
  if (data.due.kind === "open") location.hash = `#/w/${data.due.workout.id}`;
  else start(data.due.kind === "today" ? data.due.day.id : null);
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

export async function renderHome() {
  // The plan is also the copy kept on the phone for starting workouts offline.
  const [data, plan] = await Promise.all([api("/api/home", { today: true }), getPlan()]);
  return buildHome(data, plan);
}

/** Inicio at once from the copy saved on the phone (the Android app), or null. The
 *  router shows it while renderHome() asks the server, then swaps in the fresh one. */
export function savedHome() {
  const data = savedJSON("/api/home");
  return data ? buildHome(data, savedPlan(), { quiet: true }) : null;
}

function buildHome(data, plan, { quiet = false } = {}) {
  const today = todayISO();
  data.stale = data.stale || [];
  // Offline, the service worker may answer with a home saved on an earlier day.
  // Its "today" card would offer that day's workout: work today's out from the plan.
  if (data._offline && data.today !== today) offlineToday(data, plan, today);
  // Local state the server (or its saved copy) doesn't know yet.
  for (const d of openDrafts()) {
    const known = (data.due.kind === "open" && data.due.workout.id === d.id) || data.stale.some((s) => s.id === d.id);
    if (known) continue;
    if (!data._offline && !isQueued(d.id)) { dropDraft(d.id); continue; }  // the server says it's no longer open
    const brief = { id: d.id, name: d.name, date: d.date };
    if (d.date === today) data.due = { kind: "open", workout: brief };
    else data.stale.push({ ...brief, n_sets: d.exercises.reduce((a, e) => a + e.sets.filter(isFilled).length, 0) });
  }
  if (data.due.kind === "open" && isQueued(`finish:${data.due.workout.id}`)) {
    data.due = { kind: "done", next: null };
  }
  data.stale = data.stale.filter((s) => !isQueued(`finish:${s.id}`));
  if (!quiet) updateReminders(data, plan);   // the Android app's daily reminder, if turned on
  const out = [];

  out.push(h("div", { class: "row between" },
    h("h1", {}, cap(fmtDate(data.today, { weekday: "long", day: "numeric", month: "long" }))),
    data.deload.this_week ? h("span", { class: "chip deload" }, "Descarga") : null));

  if (!data.has_routine) {
    out.push(h("section", { class: "card hero" },
      h("h2", {}, "Empieza creando tu rutina"),
      h("p", { class: "muted" }, "Define tus días (p. ej. Torso el miércoles) y los ejercicios principales de cada uno."),
      h("a", { class: "btn primary", href: "#/rutina" }, "Crear rutina")));
    return out;
  }

  out.push(updateBanner());   // the Android app, when a newer one is published
  // Three blocks, in the order they're used: today, the week, progress.
  const due = dueCard(data);
  due.append(...[deloadNote(data), staleRows(data)].filter(Boolean));
  out.push(due);
  // only with training blocks (they're optional); "Ahora no" on a review skips it for good
  out.push(...blockCards(data.block, { onSkipReview: async (id) => {
    try { await api(`/api/blocks/${id}/review`, { method: "PUT", body: { review: "" } }); renderHomeAgain(); }
    catch (e) { toast(e.message); }
  } }));
  out.push(weekCard(data));
  out.push(progressCard(data, skillsHome(today, { practise: nativePose() ? (slug) => practise(data, slug) : null })));
  return out;
}

function dueCard(data) {
  const due = data.due;
  const card = h("section", { class: "card hero" });
  const otherBtn = h("button", { class: "ghost", onclick: () => pickDay() }, "Entrenar otro día de la rutina");

  if (due.kind === "open") {
    card.append(
      h("div", { class: "eyebrow" }, "Entreno en curso"),
      h("h2", { class: "hero-title" }, due.workout.name),
      h("a", { class: "btn primary", href: `#/w/${due.workout.id}` }, "Continuar entreno"));
    return card;
  }
  if (due.kind === "today") {
    const d = due.day;
    card.append(
      h("div", { class: "eyebrow" }, "Hoy toca"),
      h("h2", { class: "hero-title" }, d.name),
      d.exercises.length ? h("p", { class: "muted" }, d.exercises.join(" · ")) : null,
      h("button", { class: "primary block", onclick: () => start(d.id) }, "Empezar entreno"),
      h("div", {}, otherBtn));
    return card;
  }
  const next = due.next;
  card.append(
    h("div", { class: "eyebrow" }, (due.kind === "done" ? "Entreno de hoy hecho ✓" : "Hoy descanso") + (next ? " · próximo entreno" : "")),
    next ? h("h2", { class: "hero-title" }, next.name) : h("h2", {}, "Nada programado"),
    next ? h("p", { class: "muted" }, next.in_days === 1 ? "Mañana" : `El ${next.weekday}`) : null,
    next?.exercises?.length ? h("p", { class: "muted small" }, next.exercises.join(" · ")) : null,
    h("div", {}, otherBtn));
  return card;
}

// Days scheduled earlier this week that weren't done: a small notice, not the main card.
function pendingRows(data) {
  if (!data.pending?.length || data.due.kind === "open") return null;
  return h("div", { class: "week-pending" },
    data.pending.map((p) => h("div", { class: "row between" },
      h("span", {}, h("span", { class: "muted small" }, "Pendiente: "), h("strong", {}, p.name), h("span", { class: "muted small" }, ` · era el ${p.was}`)),
      h("div", { class: "row", style: "gap:0" },
        h("button", {
          class: "ghost small", onclick: async () => {
            await api(`/api/days/${p.date}`, { method: "PUT", body: { kind: "rest" } });
            toast("Marcado como descanso");
            renderHomeAgain();
          },
        }, "No lo haré"),
        h("button", { class: "ghost small", onclick: () => start(p.id) }, "Hacer ahora")))));
}

function renderHomeAgain() { nav.refresh(); }

// Workouts left open on an earlier day. They used to take over today's card; now
// they wait here until you finish them (an empty one is discarded on finishing).
// Starting today's workout also closes them.
function staleRows(data) {
  if (!data.stale.length) return null;
  return h("div", { class: "due-extra" },
    data.stale.map((w) => h("div", { class: "row between" },
      h("span", {}, h("span", { class: "warn small warn-tag" }, icon("alert", 16), "Sin terminar: "), h("strong", {}, w.name),
        h("span", { class: "muted small" }, ` · ${fmtDate(w.date, { weekday: "long", day: "numeric" })}`,
          w.n_sets ? "" : " · vacío")),
      h("div", { class: "row", style: "gap:0" },
        h("button", { class: "ghost small", onclick: () => nav.go(`#/w/${w.id}`) }, "Ver"),
        h("button", {
          class: "ghost small", onclick: async () => {
            queueFinish(w.id);
            dropDraft(w.id);
            await flush();
            toast(w.n_sets ? "Entreno terminado" : "Entreno vacío descartado");
            renderHomeAgain();
          },
        }, w.n_sets ? "Terminar" : "Descartar")))));
}

// Today's card from the plan kept on the phone, for when the saved home is from another day.
function offlineToday(data, plan, today) {
  const wd = (parseISO(today).getDay() + 6) % 7;  // Monday = 0
  const day = plan?.days.find((d) => d.weekday === wd);
  data.today = today;
  data.pending = [];
  if (data.due.kind === "open") data.stale.push({ ...data.due.workout, n_sets: 1 });
  data.due = day
    ? { kind: "today", day: { id: day.id, name: day.name, exercises: day.exercises.map((e) => e.name) } }
    : { kind: "rest", next: null };
}

async function pickDay() {
  // From the plan kept on the phone, so it works without a connection.
  const plan = await getPlan();
  const days = plan?.days || [];
  sheet((close) => [
    h("h2", {}, "¿Qué día vas a hacer?"),
    ...days.map((d) => h("button", { class: "block", onclick: async () => { await close(); start(d.id); } },
      d.name, d.exercises.length ? h("span", { class: "muted small" }, `· ${d.exercises.length} ejercicios`) : null)),
    h("button", { class: "ghost block", onclick: async () => { await close(); start(null); } }, "Entreno libre (sin rutina)"),
  ]);
}

// Deloads are planned by the training blocks (a home saved by an older version has no
// "planned": then it had a cycle, "every").
const deloadsPlanned = (dl) => dl.planned ?? dl.every >= 2;

function deloadNote(data) {
  const dl = data.deload;
  if (!deloadsPlanned(dl)) return null;
  const toggle = async (on) => {
    await api(`/api/deload/${data.week_start}`, { method: "PUT", body: { on }, today: true });
    renderHomeAgain();
  };
  if (dl.this_week) {
    return h("div", { class: "due-extra deload-note" },
      h("div", {},
        h("strong", { class: "deload-text" }, "Semana de descarga"),
        h("p", { class: "small sub text-2" },
          "Haz la mitad de series con el peso de siempre y quédate lejos del fallo. Cada ejercicio te sugiere qué hacer.")),
      h("div", {}, h("button", { class: "ghost small", style: "padding:0", onclick: () => toggle(false) }, "Posponer a la semana que viene")));
  }
  return null;  // not a deload week: the next one is shown at the foot of "Esta semana"
}

function nextDeloadRow(data) {
  const dl = data.deload;
  if (!deloadsPlanned(dl) || dl.this_week || dl.weeks_until == null) return null;
  const ws = new Date(toT(data.week_start));
  ws.setDate(ws.getDate() + dl.weeks_until * 7);  // calendar days: safe across DST
  const when = dl.weeks_until === 1 ? "la semana que viene"
    : ws.toLocaleDateString("es-ES", { day: "numeric", month: "short" });
  return h("div", { class: "week-foot" },
    h("span", {}, "Próxima descarga: ", h("strong", {}, when)),
    h("button", {
      class: "ghost small", onclick: async () => {
        await api(`/api/deload/${data.week_start}`, { method: "PUT", body: { on: true }, today: true });
        renderHomeAgain();
      },
    }, "Adelantar"));
}

function weekCard(data) {
  const cells = data.strip.map((d, i) => {
    const isToday = d.date === data.today;
    const names = d.workouts.length ? d.workouts.map((w) => w.name) : d.scheduled.map((s) => s.name);
    const label = `${d.label}: ${STATUS_TEXT[d.status]}${names.length ? " · " + names.join(", ") : ""}`;
    const actionable = d.workouts.length || d.status === "rest" || (d.scheduled.length && d.status !== "moved");
    const content = [h("span", {}, LETTERS[i]), h("span", { class: "dot" })];
    return actionable
      ? h("button", { class: `day ${d.status}${isToday ? " is-today" : ""}`, "aria-label": label, onclick: () => dayMenu(d, data) }, ...content)
      : h("div", { class: `day ${d.status}${isToday ? " is-today" : ""}`, role: "img", "aria-label": label }, ...content);
  });
  return h("section", { class: "card" },
    h("h3", {}, "Esta semana"),
    h("div", { class: "week" }, cells),   // tap a day to see what it is
    pendingRows(data),
    nextDeloadRow(data));
}

function dayMenu(d, data) {
  sheet((close) => {
    const items = [h("h2", {}, `${d.label.charAt(0).toUpperCase() + d.label.slice(1)} · ${STATUS_TEXT[d.status]}`)];
    for (const w of d.workouts) items.push(h("button", { class: "block", onclick: () => close(`#/w/${w.id}`) }, `Ver ${w.name}`));
    if (d.scheduled.length) items.push(h("p", { class: "muted" }, "Programado: " + d.scheduled.map((s) => s.name).join(", ")));
    const set = async (kind) => {
      await api(`/api/days/${d.date}`, { method: "PUT", body: { kind } });
      await close(); renderHomeAgain();
    };
    if (!d.workouts.length) {
      if (d.status === "rest") items.push(h("button", { class: "block", onclick: () => set(null) }, "Quitar descanso"));
      else if (d.scheduled.length && d.status !== "moved") items.push(h("button", { class: "block", onclick: () => set("rest") }, "Marcar como descanso"));
    }
    items.push(h("button", { class: "ghost block", onclick: () => close() }, "Cerrar"));
    return items;
  });
}

function progressCard(data, skills) {
  const rows = data.progression.map((p) => {
    const last = p.last;
    let delta = h("span", { class: "delta flat" }, "—");
    if (p.change) {
      // by the top set (heavier, or more reps at the same weight), as the block summary
      const cls = p.change.dir > 0 ? "up" : p.change.dir < 0 ? "down" : "flat";
      const arrow = p.change.dir > 0 ? "↑" : p.change.dir < 0 ? "↓" : "=";
      delta = h("span", { class: `delta ${cls}`, title: `vs. ${p.delta_since}` }, `${arrow} ${p.change.text}`);
    } else if (p.delta != null) {   // a home saved by an older version
      const cls = p.delta > 0 ? "up" : p.delta < 0 ? "down" : "flat";
      const arrow = p.delta > 0 ? "↑" : p.delta < 0 ? "↓" : "=";
      const amount = p.metric === "seconds" ? `${Math.abs(p.delta)} s`
        : `${fmtKg(Math.abs(p.delta))}${p.metric === "reps" ? " reps" : " kg"}`;
      delta = h("span", { class: `delta ${cls}`, title: `vs. ${p.delta_since}` }, `${arrow} ${amount}`);
    }
    // [ name ..................... ↑ 12,5 kg ]
    // [ 8×52,5 kg            ~~~sparkline~~~ ]
    // the value first: the name is its label
    return h("a", { class: "prog", href: `#/progreso/${p.exercise_id}` },
      h("span", { class: "name" }, p.name),
      delta,
      last ? h("span", { class: "prog-value num" }, `${fmtSet(last.best)}${unitOf([last.best])}`)
        : h("span", { class: "muted small" }, "Sin datos aún"),
      sparkline(p.points, 96, 24));
  });
  return h("section", { class: "card" },
    h("div", {}, withHelp(h("h3", {}, "Progresión"),
      "Mejor serie de la última sesión y cambio de la serie principal en ~4 semanas (más peso, o más reps con el mismo), sin descargas.",
      "home-progress")),
    rows.length ? h("div", {}, rows)
      : h("div", { class: "empty" }, h("p", {}, "Aún no hay ejercicios en tu rutina."), h("a", { class: "btn", href: "#/rutina" }, "Editar rutina")),
    skills);
}
