// The block editor (a sheet): a template fills the fields; then dates, weeks, the
// deload, rep ranges and the goals per exercise. Saving needs the server.
import { h } from "../../core/dom.js";
import { sheet, toast } from "../../ui/overlays.js";
import { api } from "../../data/api.js";
import { applyTemplate, deloadStart, endOf, fmtDayMonth, fmtRange, formFrom, mondays, toBody } from "./logic.js";
import { icon } from "../../ui/icons.js";

const WEEKDAY = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const mondayLabel = (iso) => `${WEEKDAY[1]} ${fmtDayMonth(iso)}${iso.slice(0, 4) !== String(new Date().getFullYear()) ? ` ${iso.slice(0, 4)}` : ""}`;

const field = (label, control, hint) => h("label", { class: "field" }, label, control, hint ? h("span", { class: "muted small" }, hint) : null);
const select = (options, value, onchange) => {
  const el = h("select", {}, options.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));
  el.addEventListener("change", () => onchange(el.value));
  return el;
};
const text = (value, onchange, attrs = {}) => {
  const el = h("input", { type: "text", value: value ?? "", ...attrs });
  el.addEventListener("input", () => onchange(el.value));
  return el;
};

/**
 * @param block     the block to edit, or null for a new one
 * @param templates block templates (GET /api/blocks)
 * @param exercises the exercises to pick goals from ({ id, name, kind })
 * @param start     a new block's default start (a Monday)
 * @param today     YYYY-MM-DD
 * @param onSaved   called after saving or deleting
 * @param template  a new block's template (default: the first)
 */
export function openBlockEditor({ block, templates, exercises, start, today, onSaved, template = null }) {
  const first = template || templates[0] || null;
  let f = formFrom(block, { template: block ? null : first, start });
  let shownTemplate = block ? templates.find((t) => t.id === block.template_id) || null : first;

  sheet((close) => {
    const name = text(f.name, (v) => { f.name = v; }, { maxlength: 60, "aria-label": "Nombre" });
    const weeks = select(Array.from({ length: 12 }, (_, i) => [i + 1, `${i + 1} ${i ? "semanas" : "semana"}`]), f.weeks,
      (v) => { f.weeks = Number(v); summary(); });
    const startSel = select(mondays(today, { keep: f.start_date }).map((m) => [m, mondayLabel(m)]), f.start_date,
      (v) => { f.start_date = v; summary(); });
    const deload = h("input", { type: "checkbox", checked: !!f.deload_last });
    deload.addEventListener("change", () => { f.deload_last = deload.checked; summary(); });
    const repsMain = text(f.reps_main, (v) => { f.reps_main = v; }, { maxlength: 12, placeholder: "p. ej. 4-6", inputmode: "text" });
    const repsAcc = text(f.reps_acc, (v) => { f.reps_acc = v; }, { maxlength: 12, placeholder: "p. ej. 10-15" });
    const rir = text(f.rir, (v) => { f.rir = v; }, { maxlength: 12, placeholder: "p. ej. 1-2" });
    const dlSets = select([[0.5, "La mitad (recomendado)"], [0.6, "60 %"], [0.7, "70 %"], [1, "Todas"]], f.sets_factor,
      (v) => { f.sets_factor = Number(v); });
    const dlLoad = select([[1, "El mismo (recomendado)"], [0.95, "−5 %"], [0.9, "−10 %"], [0.8, "−20 %"]], f.load_factor,
      (v) => { f.load_factor = Number(v); });
    const goalText = h("textarea", { rows: 2, maxlength: 500, placeholder: "Qué buscas con este bloque" }, f.goal || "");
    goalText.addEventListener("input", () => { f.goal = goalText.value; });
    const dates = h("p", { class: "muted small" });
    const summary = () => {
      const end = endOf(f.start_date, f.weeks);
      dates.textContent = `${fmtRange(f.start_date, end)}` +
        (f.deload_last ? ` · descarga ${fmtRange(deloadStart(f.start_date, f.weeks), end)}` : " · sin descarga");
    };
    summary();

    // Template chips: choosing one fills every field it has.
    const chips = h("div", { class: "chips", role: "group", "aria-label": "Plantilla" });
    const drawChips = () => chips.replaceChildren(...templates.map((t) => h("button", {
      type: "button", class: `chip toggle${shownTemplate?.id === t.id ? " on" : ""}`, "aria-pressed": String(shownTemplate?.id === t.id),
      onclick: () => {
        f = applyTemplate(f, t, shownTemplate);
        shownTemplate = t;
        name.value = f.name; weeks.value = String(f.weeks); deload.checked = f.deload_last;
        repsMain.value = f.reps_main ?? ""; repsAcc.value = f.reps_acc ?? ""; rir.value = f.rir ?? "";
        dlSets.value = String(f.sets_factor); dlLoad.value = String(f.load_factor);
        drawChips(); summary();
      },
    }, t.name)));
    drawChips();

    // Goals per exercise: these are the block's main lifts.
    const goals = h("div", { class: "stack block-goal-edit" });
    const exOptions = [["", "Ejercicio…"], ...exercises.map((e) => [e.id, e.name])];
    const head = () => h("div", { class: "goal-head muted", "aria-hidden": "true" },
      h("span", {}, "Ejercicio"), h("span", {}, "kg"), h("span", {}, "reps / s"));
    const drawGoals = () => goals.replaceChildren(f.goals.length ? head() : null, ...f.goals.map((g, i) => {
      const kind = exercises.find((e) => e.id === Number(g.exercise_id))?.kind;
      return h("div", { class: "row nowrap goal-row" },
        select(exOptions, g.exercise_id ?? "", (v) => { g.exercise_id = v ? Number(v) : null; drawGoals(); }),
        text(g.weight_kg ?? "", (v) => { g.weight_kg = v; }, { inputmode: "decimal", placeholder: "kg", "aria-label": "Peso (kg)", class: "goal-num" }),
        text(g.reps ?? "", (v) => { g.reps = v; }, { inputmode: "numeric", placeholder: kind === "time" ? "seg" : "reps",
          "aria-label": kind === "time" ? "Segundos" : "Repeticiones", class: "goal-num" }),
        h("button", { type: "button", class: "ghost icon", "aria-label": "Quitar objetivo",
          onclick: () => { f.goals.splice(i, 1); drawGoals(); } }, icon("close", 18)));
    }));
    drawGoals();
    const addGoal = h("button", { type: "button", class: "ghost small", style: "justify-self:start",
      onclick: () => { f.goals.push({ exercise_id: null, weight_kg: "", reps: "" }); drawGoals(); goals.querySelector(".goal-row:last-child select")?.focus(); } },
    "+ Añadir objetivo");

    const save = h("button", { class: "primary block", onclick: async () => {
      const { body, error } = toBody(f);
      if (error) { toast(error); return; }
      save.disabled = true;
      try {
        await api(block ? `/api/blocks/${block.id}` : "/api/blocks", { method: block ? "PUT" : "POST", body, today: true });
        await close();
        toast(block ? "Bloque guardado" : "Bloque creado");
        onSaved?.();
      } catch (e) { toast(e.message); save.disabled = false; }
    } }, block ? "Guardar" : "Crear bloque");

    let armed = false;
    const del = block ? h("button", { class: "ghost block danger", onclick: async () => {
      if (!armed) { armed = true; del.textContent = "Toca otra vez para borrarlo (los entrenos no se borran)"; return; }
      try {
        await api(`/api/blocks/${block.id}`, { method: "DELETE", today: true });
        await close();
        toast("Bloque borrado");
        onSaved?.();
      } catch (e) { toast(e.message); }
    } }, "Borrar bloque") : null;

    return [
      h("h2", {}, block ? "Editar bloque" : "Nuevo bloque"),
      h("div", { class: "field" }, "Plantilla", chips),
      field("Nombre", name),
      h("div", { class: "two" }, field("Empieza", startSel), field("Duración", weeks)),
      h("label", { class: "check" }, deload, "La última semana es de descarga"),
      dates,
      h("div", { class: "two" }, field("Reps principales", repsMain), field("Accesorios", repsAcc)),
      field("RIR", rir, "Repeticiones en reserva al acabar cada serie."),
      field("Objetivo", goalText),
      h("div", { class: "field" }, "Objetivos por ejercicio", goals, addGoal,
        h("span", { class: "muted small" }, "Peso como lo apuntas (en fondos y dominadas, el lastre). Son los ejercicios principales del bloque.")),
      h("details", { class: "block-deload" },
        h("summary", {}, "Cómo es la descarga"),
        h("div", { class: "stack" }, field("Series", dlSets), field("Peso", dlLoad))),
      save,
      del,
      h("button", { class: "ghost block", onclick: () => close() }, "Cancelar"),
    ];
  }, { label: block ? "Editar bloque" : "Nuevo bloque" });
}
