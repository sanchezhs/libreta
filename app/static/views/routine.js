import { h } from "../core/dom.js";
import { confirmDialog, sheet, toast } from "../ui/overlays.js";
import { fmtDur, parseTargets } from "../core/format.js";
import { api } from "../data/api.js";
import * as nav from "../core/nav.js";
import { suggest } from "../ui/suggest.js";
import { icon } from "../ui/icons.js";

const WEEKDAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

// The routine is read far more than it is edited: every day is shown as a compact,
// read-only card, and only one day at a time turns into a form.
let active = null;  // the day being edited: { isDirty(), close() }
let exercisesByName = new Map();  // to know the type of an existing exercise added by name

export async function renderRoutine() {
  const { days, exercises } = await api("/api/routine");
  active = null;
  exercisesByName = new Map(exercises.map((e) => [e.name.toLowerCase(), e]));
  const list = h("div", { class: "stack", style: "gap:12px" });
  for (const d of days) list.append(dayCard(d));

  const addBtn = h("button", {
    class: "block", onclick: async () => {
      if (!(await releaseActive())) return;
      const card = dayCard({ id: null, name: "", weekday: null, exercises: [] }, true);
      list.append(card);
      card.querySelector("input").focus();
    },
  }, "+ Añadir día");

  return [
    h("h1", {}, "Rutina"),
    days.length ? null : h("p", { class: "muted" },
      "Crea un día por cada entreno de tu semana (p. ej. «Torso A» el miércoles) con sus ejercicios principales."),
    list,
    addBtn,
  ];
}

// Only one day is edited at a time. Asks before throwing away unsaved changes.
async function releaseActive() {
  if (!active) return true;
  if (active.isDirty()) {
    const ok = await confirmDialog({
      title: "¿Descartar los cambios?",
      message: "Estás editando otro día y no lo has guardado.",
      confirmText: "Descartar", cancelText: "Seguir editando", danger: true,
    });
    if (!ok) return false;
  }
  active.close();
  return true;
}

function dayCard(day, startEditing = false) {
  const card = h("section", { class: "card day-card" });
  const show = () => { card.classList.remove("editing"); card.replaceChildren(...dayView(day, async () => {
    if (!(await releaseActive())) return;
    edit();
  })); };
  const edit = () => {
    const ctl = dayEditor(day, card, {
      cancel: () => { active = null; if (day.id == null) card.remove(); else show(); },
    });
    active = ctl;
  };
  if (startEditing) edit(); else show();
  return card;
}

function fmtTarget(e) {
  const timed = e.kind === "time";
  const goal = timed ? (parseTargets(e.target_reps).map(fmtDur).join("-") || e.target_reps) : e.target_reps;
  if (e.target_sets && goal) return `${e.target_sets} × ${goal}`;
  if (e.target_sets) return `${e.target_sets} series${timed ? " de tiempo" : ""}`;
  if (goal) return timed ? goal : `${goal} reps`;
  return timed ? "tiempo" : "";
}

function dayView(day, onEdit) {
  return [
    h("div", { class: "row between", style: "flex-wrap:nowrap" },
      h("div", { style: "min-width:0" },
        h("h2", {}, day.name),
        h("div", { class: "muted small" }, day.weekday == null ? "Sin día fijo" : WEEKDAYS[day.weekday])),
      h("button", { class: "ghost", "aria-label": `Editar ${day.name}`, onclick: onEdit }, "Editar")),
    day.exercises.length
      ? h("ul", { class: "rt-list" }, day.exercises.map((e) =>
          h("li", {}, h("span", { class: "rt-name" }, e.name), h("span", { class: "rt-target" }, fmtTarget(e)))))
      : h("p", { class: "muted small" }, "Sin ejercicios todavía."),
  ];
}

function dayEditor(day, card, { cancel }) {
  const state = { ...day, exercises: day.exercises.map((e) => ({ ...e })) };
  let dirty = day.id == null;

  const name = h("input", { value: state.name, placeholder: "Nombre (p. ej. Torso A)", "aria-label": "Nombre del día" });
  const weekday = h("select", { "aria-label": "Día de la semana" },
    h("option", { value: "" }, "Sin día fijo"),
    WEEKDAYS.map((w, i) => h("option", { value: i, selected: state.weekday === i }, w)));
  const exList = h("div", { class: "stack" });
  const saveBtn = h("button", { class: "primary", disabled: !dirty }, "Guardar");
  const markDirty = () => { dirty = true; saveBtn.disabled = false; };
  name.addEventListener("input", markDirty);
  weekday.addEventListener("change", markDirty);

  const drawExercises = () => {
    exList.replaceChildren(...state.exercises.map((e, i) => {
      const n = h("input", { value: e.name, "aria-label": "Ejercicio" });
      const sets = h("input", { value: e.target_sets ?? "", inputmode: "numeric", placeholder: "–" });
      const timed = e.kind === "time";
      const reps = h("input", { value: e.target_reps ?? "", placeholder: timed ? "30-45s" : "8-10" });
      // Reps, or time for static holds (plank, L-sit…): logged in seconds, with a stopwatch.
      const kind = h("select", { class: "kind", "aria-label": "Se mide en" },
        h("option", { value: "reps", selected: !timed }, "reps"),
        h("option", { value: "time", selected: timed }, "tiempo"));
      kind.addEventListener("change", () => { e.kind = kind.value; markDirty(); drawExercises(); });
      n.addEventListener("input", () => { e.name = n.value; markDirty(); });
      sets.addEventListener("input", () => { e.target_sets = parseInt(sets.value) || null; markDirty(); });
      reps.addEventListener("input", () => { e.target_reps = reps.value.trim() || null; markDirty(); });
      const move = (dir) => {
        const j = i + dir;
        if (j < 0 || j >= state.exercises.length) return;
        [state.exercises[i], state.exercises[j]] = [state.exercises[j], state.exercises[i]];
        markDirty(); drawExercises();
      };
      // Two rows so the name gets the full width on a phone:
      // [ name ............ [reps▾] ✕ ]
      //   Series     Reps
      // [  3  ]  ×  [ 8-10      ]   ↑ ↓      (reads like the target: 3 × 8-10)
      return h("div", { class: "ex-edit" },
        h("div", { class: "ex-name" }, n, kind,
          h("button", { class: "ghost danger icon", "aria-label": `Quitar ${e.name}`, onclick: () => { state.exercises.splice(i, 1); markDirty(); drawExercises(); } }, icon("close"))),
        h("div", { class: "ex-meta" },
          h("label", {}, h("span", {}, "Series"), sets),
          h("span", { class: "x", "aria-hidden": "true" }, "×"),
          h("label", {}, h("span", {}, timed ? "Tiempo objetivo" : "Reps objetivo"), reps),
          h("div", { class: "moves" },
            h("button", { class: "ghost", "aria-label": `Subir ${e.name}`, disabled: i === 0, onclick: () => move(-1) }, icon("up", 18)),
            h("button", { class: "ghost", "aria-label": `Bajar ${e.name}`, disabled: i === state.exercises.length - 1, onclick: () => move(1) }, icon("down", 18)))),
        suggest(n, { names: () => otherNames(e) }));
    }));
  };
  drawExercises();

  // known exercises not already in this day (the one being renamed doesn't count)
  const otherNames = (except) => [...exercisesByName.values()].map((x) => x.name)
    .filter((nm) => !state.exercises.some((x) => x !== except && x.name.trim().toLowerCase() === nm.toLowerCase()));
  const newEx = h("input", { placeholder: "Añadir ejercicio…", "aria-label": "Nuevo ejercicio" });
  const addForm = h("form", {
    class: "row nowrap", onsubmit: (ev) => {
      ev.preventDefault();
      const v = newEx.value.trim();
      if (!v) return;
      const known = exercisesByName.get(v.toLowerCase());
      state.exercises.push({ id: null, name: v, kind: known?.kind || "reps", target_sets: null, target_reps: null });
      newEx.value = "";
      markDirty(); drawExercises(); newEx.focus();
    },
  }, newEx, h("button", { type: "submit" }, "Añadir"));
  // picking a known exercise adds it at once
  const newSuggest = suggest(newEx, { names: () => otherNames(null), onPick: () => addForm.requestSubmit() });

  saveBtn.addEventListener("click", async () => {
    const body = {
      name: name.value.trim(),
      weekday: weekday.value === "" ? null : Number(weekday.value),
      exercises: state.exercises.filter((e) => e.name.trim()).map((e) => ({
        id: e.id ?? null, name: e.name.trim(), kind: e.kind || "reps", target_sets: e.target_sets ?? null, target_reps: e.target_reps ?? null,
      })),
    };
    if (!body.name) { toast("Ponle un nombre al día"); name.focus(); return; }
    try {
      if (state.id == null) await api("/api/routine/days", { method: "POST", body });
      else await api(`/api/routine/days/${state.id}`, { method: "PUT", body });
      toast("Rutina guardada");
      active = null;
      nav.refresh();
    } catch (e) { toast(e.message); }
  });

  const cancelBtn = h("button", {
    onclick: async () => {
      if (dirty && day.id != null) {
        const ok = await confirmDialog({ title: "¿Descartar los cambios?", confirmText: "Descartar", cancelText: "Seguir editando", danger: true });
        if (!ok) return;
      }
      cancel();
    },
  }, "Cancelar");

  const del = state.id == null ? null : h("button", {
    class: "ghost danger", style: "padding:0", onclick: async () => {
      const choice = await askRemoveDay(state.name, day.n_workouts || 0);
      if (!choice) return;
      try { await api(`/api/routine/days/${state.id}${choice === "all" ? "?workouts=true" : ""}`, { method: "DELETE" }); }
      catch (e) { toast(e.message); return; }
      active = null;
      nav.refresh();
    },
  }, "Eliminar día");

  card.replaceChildren(
    h("div", { class: "eyebrow" }, day.id == null ? "Nuevo día" : "Editando"),
    name, weekday,
    exList, addForm, newSuggest,
    h("div", { class: "edit-actions" }, cancelBtn, saveBtn),
    del);
  card.classList.add("editing");
  return {
    isDirty: () => dirty,
    close: () => cancel(),
  };
}

/**
 * Removing a day: its past workouts stay by default (history); with some, the
 * user can take them too (e.g. a day made to try something). → "day" | "all" | null
 */
function askRemoveDay(name, n) {
  return new Promise((resolve) => {
    let pick = null;
    const choose = (v, close) => () => { pick = v; close(); };
    const done = sheet((close) => [
      h("h2", {}, `¿Quitar «${name}» de la rutina?`),
      h("p", { class: "dlg-msg" }, n
        ? `Tienes ${n === 1 ? "1 entreno" : `${n} entrenos`} de este día. Si los conservas, siguen en tu historial con sus series y gráficas.`
        : "No tienes entrenos de este día."),
      h("div", { class: "stack", style: "gap:8px" },
        h("button", { class: n ? "block" : "danger-solid block", onclick: choose("day", close) }, n ? "Quitar el día y conservar sus entrenos" : "Quitar"),
        n ? h("button", { class: "danger-solid block", onclick: choose("all", close) }, `Quitar el día y borrar ${n === 1 ? "su entreno" : `sus ${n} entrenos`}`) : null,
        h("button", { class: "ghost block", autofocus: true, onclick: () => close() }, "Cancelar")),
    ], { variant: "center", label: `Quitar ${name}` });
    done.closed.then(() => resolve(pick));
  });
}
