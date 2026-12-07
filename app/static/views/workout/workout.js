import * as nav from "../../core/nav.js";
import { h } from "../../core/dom.js";
import { confirmDialog, sheet, toast } from "../../ui/overlays.js";
import { fmtDate, fmtDur, isFilled, todayISO } from "../../core/format.js";
import { api, OfflineError, uuid } from "../../data/api.js";
import { flush, pendingOps, queueFinish, queuePut } from "../../data/queue.js";
import { dropDraft, getDraft, putDraft } from "../../data/drafts.js";
import { runningTimer } from "../../features/workout/stopwatch/stopwatch.js";
import { showRestIdle } from "../../features/workout/rest/rest.js";
import { reminderDone } from "../../features/reminder/reminder.js";
import { exerciseCard } from "./exercise-card.js";
import { comparable, compareSets, refSet } from "../../features/workout/records/logic.js";
import { doneSet, setDone } from "../../features/workout/session/done.js";
import { sessionBar } from "./session-bar.js";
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
      }, h("span", { class: "switch-label" }, "Descarga"), h("span", { class: "switch-track", "aria-hidden": "true" }, h("span", { class: "switch-thumb" })))),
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
        toast(empty ? "Entreno vacío descartado"
          : sent ? "Entreno terminado 💪" : "Entreno terminado 💪 Se enviará cuando haya conexión.");
        nav.replace("#/");
      },
    }, "Terminar entreno"));
  }
  const practice = w.status === "open" ? takePractice() : null;
  if (practice) setTimeout(() => practise(w, practice));

  root.append(h("button", {
    class: "ghost danger block", onclick: async () => {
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
    },
  }, "Eliminar entreno"));
  return root;
}

function rerender() { nav.refresh(); }


/** Finished workout: what you did, at a glance. */
function summary(w) {
  const filled = w.exercises.flatMap((e) => e.sets.filter(isFilled).map((s) => ({ s, e })));
  const volume = filled.reduce((a, { s, e }) => a + (e.kind !== "time" && s.reps && s.weight_kg ? s.reps * s.weight_kg : 0), 0);
  const better = w.exercises.filter((e) => comparable(w, e) && e.sets.filter(isFilled).some((s) => compareSets(s, refSet(e, s), e.kind === "time") > 0));
  const mins = w.started_at && w.finished_at ? Math.round((new Date(w.finished_at) - new Date(w.started_at)) / 60000) : null;
  const holds = filled.filter(({ s }) => s.id.startsWith("v:"));
  const tile = (label, value) => h("div", { class: "sum-tile" }, h("span", {}, label), h("strong", {}, value));
  const tiles = [
    mins != null && mins > 0 && mins < 6 * 60 ? tile("Duración", mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, "0")}`) : null,
    tile("Series", String(filled.length)),
    volume ? tile("Volumen", `${Math.round(volume).toLocaleString("es-ES")} kg`) : null,
    !w.is_deload ? tile("Mejoras", `${better.length} de ${w.exercises.filter((e) => e.sets.some(isFilled)).length} ejercicios`) : null,
    holds.length ? tile("Aguantes", `${holds.length} · mejor ${fmtDur(Math.max(...holds.map(({ s }) => s.seconds || 0)))}`) : null,
  ].filter(Boolean);
  return h("div", { class: "stack", style: "gap:8px; margin-top:12px" },
    h("div", { class: "sum-tiles" }, tiles),
    better.length ? h("div", { class: "muted small" }, "↑ mejor que la última vez en ", better.map((e) => e.name).join(", ")) : null);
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
  sheet((close) => {
    const input = h("input", { placeholder: "Nombre del ejercicio", "aria-label": "Nombre del ejercicio" });
    return [
      h("h2", {}, "Añadir ejercicio"),
      h("form", {
        class: "row", onsubmit: (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          const known = exercises.find((x) => x.name.toLowerCase() === name.toLowerCase());
          add(known || { name }, close);
        },
      }, input, h("button", { class: "primary", type: "submit" }, "Añadir")),
      h("label", { class: "check" }, timedBox, "Nuevo ejercicio de tiempo (plancha, isométricos…)"),
      ...exercises.filter((e) => !inWorkout.has(e.id)).map((e) =>
        h("button", { class: "block", onclick: () => add(e, close) }, e.name)),
    ];
  });
}
