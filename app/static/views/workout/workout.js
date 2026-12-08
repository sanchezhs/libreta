import * as nav from "../../core/nav.js";
import { h } from "../../core/dom.js";
import { confirmDialog, sheet, toast } from "../../ui/overlays.js";
import { fmtDate, fmtDay, isFilled, todayISO } from "../../core/format.js";
import { fold } from "../../core/search.js";
import { api, OfflineError, uuid } from "../../data/api.js";
import { flush, pendingOps, queueFinish, queuePut } from "../../data/queue.js";
import { dropDraft, getDraft, putDraft } from "../../data/drafts.js";
import { runningTimer } from "../../features/workout/stopwatch/stopwatch.js";
import { showRestIdle } from "../../features/workout/rest/rest.js";
import { reminderDone } from "../../features/reminder/reminder.js";
import { exerciseCard } from "./exercise-card.js";
import { workoutSummary } from "../../features/workout/session/summary.js";
import { pickExercises } from "../../features/workout/sets/logic.js";
import { doneSet, setDone } from "../../features/workout/session/done.js";
import { sessionBar } from "./session-bar.js";
import { summaryTiles } from "./summary.js";
import { showFinish } from "./finish.js";
import { icon } from "../../ui/icons.js";
import { skillExercise, takePractice } from "../../features/skills/practice.js";

export async function renderWorkout(wid) {
  let w = null;
  try { w = await api(`/api/workouts/${wid}`); } catch (e) { if (!getDraft(wid)) throw e; }
  if (w && !w._offline) {
    // Fresh from the server: it wins. Keep the phone's copy while it's open.
    mergePending(w);
    if (w.status === "open") putDraft(w); else dropDraft(wid);
  } else {
    // No connection: the phone's copy is the most up to date, if there is one.
    w = getDraft(wid) || w;
    mergePending(w);
  }
  const root = h("div", { class: "stack", style: "gap:16px" });
  if (w.date === todayISO()) reminderDone();   // already training today: no reminder

  const header = h("section", { class: "card" },
    h("div", { class: "row between" },
      h("div", {},
        h("h1", {}, w.name),
        h("div", { class: "muted small" }, fmtDate(w.date, { weekday: "long", day: "numeric", month: "long" }),
          w.status === "done" ? " · terminado" : "")),
      h("button", {
        class: `switch${w.is_deload ? " on" : ""}`, role: "switch", "aria-checked": String(w.is_deload),
        title: "Marca esta sesión como de descarga: verás menos series sugeridas y no cuenta para la progresión",
        onclick: async () => {
          await flush();
          try {
            await api(`/api/workouts/${wid}`, { method: "PATCH", body: { is_deload: !w.is_deload } });
          } catch (e) { toast(e.message); return; }
          rerender(wid);
        },
      }, h("span", { class: "switch-label" }, "Descarga"), h("span", { class: "switch-track", "aria-hidden": "true" }, h("span", { class: "switch-thumb" }))),
      h("button", { class: "icon ghost w-menu", "aria-label": "Opciones del entreno", onclick: () => workoutMenu(w) }, icon("more", 22))),
    w.status === "done" ? summary(w) : null);
  root.append(header);

  const settings = await api("/api/settings").catch(() => null);
  const weightStep = Number(settings?.weight_step) || 2.5;
  const timers = new Map();  // set id -> opens the stopwatch for that set
  const done = doneSet(wid);
  const card = (ex) => exerciseCard(w, ex, {
    timers, weightStep, done: done.has(ex.id),
    onDone: (on) => {
      setDone(wid, ex.id, on);
      on ? done.add(ex.id) : done.delete(ex.id);
      const old = root.querySelector(`[data-ex="${ex.id}"]`);
      const fresh = card(ex);
      old.replaceWith(fresh);
      bar?.update();
      if (on) fresh.scrollIntoView({ block: "nearest" });
    },
  });
  const bar = w.status === "open" ? sessionBar(w, done) : null;
  if (bar) { root.prepend(bar.el); root.addEventListener("sets", bar.update); }
  for (const ex of w.exercises) root.append(card(ex));
  // The app was closed while a hold was being timed: pick it up again.
  const t = runningTimer();
  if (t?.workout_id === wid && timers.has(t.set_id)) setTimeout(() => timers.get(t.set_id)({ start: t.start }));

  root.append(h("button", { class: "block", onclick: () => addExercise(w) }, "+ Añadir ejercicio"));
  showRestIdle(w.status === "open");   // the rest bar offers "Empezar" here (if turned on)

  if (w.status === "open") {
    root.append(h("button", {
      class: "primary block", onclick: async () => {
        const empty = !w.exercises.some((e) => e.sets.some(isFilled));
        queueFinish(wid);
        dropDraft(wid);
        const sent = await flush();
        if (empty) { toast("Entreno vacío descartado"); nav.replace("#/"); return; }
        showFinish(w, { sent });
      },
    }, "Terminar entreno"));
  }
  const practice = w.status === "open" ? takePractice() : null;
  if (practice) setTimeout(() => practise(w, practice));

  return root;
}

function rerender() { nav.refresh(); }


/** Finished workout: what you did, at a glance. */
function summary(w) {
  const sum = workoutSummary(w);
  return h("div", { class: "stack", style: "margin-top:12px" },
    summaryTiles(sum, w),
    sum.improved.length ? h("div", { class: "muted small" }, "↑ mejor que la última vez en ", sum.improved.map((e) => e.name).join(", ")) : null);
}

// The workout's ⋯ menu: for now only deleting it (kept away from "Terminar entreno").
function workoutMenu(w) {
  sheet((close) => [
    h("h2", {}, w.name),
    h("button", { class: "block danger", onclick: async () => { await close(); deleteWorkout(w); } }, icon("trash"), "Eliminar entreno"),
    h("button", { class: "ghost block", onclick: () => close() }, "Cerrar"),
  ]);
}

async function deleteWorkout(w) {
  const wid = w.id;
  const n = w.exercises.reduce((a, e) => a + e.sets.filter(isFilled).length, 0);
  const ok = await confirmDialog({
    title: "¿Eliminar este entreno?",
    message: `Se borrará «${w.name}» del ${fmtDate(w.date, { day: "numeric", month: "long" })}${n ? ` con sus ${n} series` : ""}. No se puede deshacer.`,
    confirmText: "Eliminar", danger: true,
  });
  if (!ok) return;
  await flush();
  try {
    await api(`/api/workouts/${wid}`, { method: "DELETE" });
  } catch (e) {
    if (e instanceof OfflineError) { toast("Sin conexión: para eliminar necesitas internet."); return; }
    throw e;
  }
  dropDraft(wid);
  nav.back("#/");
}


// Apply changes still waiting in the save queue (e.g. the page was reloaded offline).
function mergePending(w) {
  for (const op of pendingOps()) {
    if (op.op === "del") {
      for (const ex of w.exercises) ex.sets = ex.sets.filter((s) => s.id !== op.id);
      continue;
    }
    if (op.data.workout_id !== w.id) continue;
    let ex = w.exercises.find((e) => e.id === op.data.exercise_id);
    if (!ex) continue;
    const s = ex.sets.find((x) => x.id === op.id);
    if (s) Object.assign(s, op.data);
    else ex.sets.push({ id: op.id, ...op.data });
    ex.sets.sort((a, b) => a.position - b.position);
  }
}


/**
 * Add exercise `ex` to workout `w` (the phone's copy and the server): it sticks with
 * one empty set. Returns the exercise as the workout holds it, with that set.
 */
async function putInWorkout(w, ex) {
  const set = { id: uuid(), workout_id: w.id, exercise_id: ex.id, position: 0, reps: null, seconds: null, weight_kg: null };
  const entry = { id: ex.id, name: ex.name, kind: ex.kind || "reps", skill: ex.skill ?? null, skill_variant: ex.skill_variant ?? null,
    target_sets: null, target_reps: null, sets: [], last: null, suggestion: null };
  const draft = getDraft(w.id);
  if (draft && !draft.exercises.some((e) => e.id === ex.id)) {
    draft.exercises.push({ ...entry });
    putDraft(draft);
  }
  queuePut(set.id, { workout_id: w.id, exercise_id: ex.id, position: 0, reps: null, seconds: null, weight_kg: null });
  await flush();
  return { ...entry, sets: [set] };
}

// "Practicar" from Inicio: the skill's exercise in this workout (added if missing),
// then the live camera.
async function practise(w, slug) {
  let ex = w.exercises.find((e) => e.skill === slug);
  if (!ex) {
    try { ex = await putInWorkout(w, await skillExercise(slug)); }
    catch (e) { toast(e instanceof OfflineError ? "Sin conexión: añadir el ejercicio necesita internet." : e.message); return; }
    w.exercises.push(ex);
    rerender();
  }
  (await import("../../features/skills/live-session.js")).openLive(w, ex);
}

async function addExercise(w) {
  const { exercises } = await api("/api/routine");
  const inWorkout = new Set(w.exercises.map((e) => e.id));
  // Existing exercises can be added offline; a brand-new name needs the server.
  const add = async (picked, close) => {
    let ex = picked;
    if (!ex.id) {
      try { ex = await api("/api/exercises", { method: "POST", body: { name: picked.name, kind: timedBox.checked ? "time" : "reps" } }); }
      catch (e) { toast(e instanceof OfflineError ? "Sin conexión: elige uno de la lista; los nuevos necesitan internet." : e.message); return; }
    }
    await putInWorkout(w, ex);
    await close();
    rerender();
  };
  const timedBox = h("input", { type: "checkbox" });
  const candidates = exercises.filter((e) => !inWorkout.has(e.id));
  const already = (name) => w.exercises.some((e) => fold(e.name) === fold(name));
  // Nothing typed: the ones done lately first. Typing filters the list; a name that
  // isn't there yet can be created.
  sheet((close) => {
    const input = h("input", { type: "search", placeholder: "Buscar o crear ejercicio", "aria-label": "Buscar o crear ejercicio",
      enterkeyhint: "go", autocomplete: "off" });
    const results = h("div", { class: "pick" });
    let first = null;
    const item = (e) => h("button", { type: "button", class: "pick-item", onclick: () => add(e, close) },
      h("span", { class: "pick-name" }, e.name), e.last_done ? h("span", { class: "muted small num" }, fmtDay(e.last_done)) : null);
    const draw = () => {
      const { recent, others } = pickExercises(input.value, candidates);
      let { create } = pickExercises(input.value, exercises);   // a name no exercise has yet
      if (create && already(create)) create = null;
      first = recent[0] || others[0] || (create ? { name: create } : null);
      results.replaceChildren(
        create ? h("div", { class: "pick-create" },
          h("button", { type: "button", class: "block", onclick: () => add({ name: create }, close) }, `+ Crear «${create}»`),
          h("label", { class: "check" }, timedBox, "Es de tiempo (plancha, isométricos…)")) : null,
        recent.length ? [h("div", { class: "eyebrow" }, "Recientes"), ...recent.map(item)] : null,
        others.length ? [recent.length ? h("div", { class: "eyebrow" }, "Todos") : null, ...others.map(item)] : null,
        !create && !recent.length && !others.length
          ? h("p", { class: "muted small" }, input.value.trim() ? "Ya está en este entreno." : "Ya están todos en este entreno.") : null);
    };
    input.addEventListener("input", draw);
    draw();
    return [
      h("h2", {}, "Añadir ejercicio"),
      h("form", { onsubmit: (e) => { e.preventDefault(); if (first) add(first, close); } }, input),
      results,
    ];
  });
}
