// Block templates: the list in Bloques and their editor (a sheet). A block keeps its
// own copy of the values, so editing or deleting a template never changes a block.
import { h } from "../../core/dom.js";
import { sheet, toast } from "../../ui/overlays.js";
import { api } from "../../data/api.js";
import { repsHint } from "./logic.js";

const field = (label, control) => h("label", { class: "field" }, label, control);
const input = (value, attrs = {}) => h("input", { type: "text", value: value ?? "", ...attrs });
const select = (options, value) => h("select", {}, options.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));

export function templatesCard(templates, onChanged) {
  return h("section", { class: "card" },
    h("div", {}, h("h3", {}, "Plantillas"),
      h("p", { class: "muted small", style: "margin:4px 0 0" }, "Rellenan un bloque nuevo. Cambiarlas no cambia los bloques ya creados.")),
    h("div", { class: "stack" }, templates.map((t) => h("button", { class: "block-row", onclick: () => openTemplateEditor(t, onChanged) },
      h("strong", {}, t.name),
      h("span", { class: "muted small" }, [`${t.weeks} ${t.weeks === 1 ? "semana" : "semanas"}${t.deload_last ? " con descarga" : ""}`, repsHint(t)].filter(Boolean).join(" · "))))),
    h("button", { class: "ghost small", style: "justify-self:start", onclick: () => openTemplateEditor(null, onChanged) }, "+ Nueva plantilla"));
}

export function openTemplateEditor(t, onChanged) {
  sheet((close) => {
    const name = input(t?.name, { maxlength: 40, "aria-label": "Nombre" });
    const weeks = select(Array.from({ length: 12 }, (_, i) => [i + 1, `${i + 1} ${i ? "semanas" : "semana"}`]), t?.weeks ?? 4);
    const deload = h("input", { type: "checkbox", checked: t ? !!t.deload_last : true });
    const repsMain = input(t?.reps_main, { maxlength: 12, placeholder: "p. ej. 4-6" });
    const repsAcc = input(t?.reps_acc, { maxlength: 12, placeholder: "p. ej. 10-15" });
    const rir = input(t?.rir, { maxlength: 12, placeholder: "p. ej. 1-2" });
    const sets = select([[0.5, "La mitad (recomendado)"], [0.6, "60 %"], [0.7, "70 %"], [1, "Todas"]], t?.sets_factor ?? 0.5);
    const load = select([[1, "El mismo (recomendado)"], [0.95, "−5 %"], [0.9, "−10 %"], [0.8, "−20 %"]], t?.load_factor ?? 1);
    const save = h("button", { class: "primary block", onclick: async () => {
      if (!name.value.trim()) { toast("Ponle nombre a la plantilla"); return; }
      const body = { name: name.value.trim(), weeks: Number(weeks.value), deload_last: deload.checked,
        reps_main: repsMain.value.trim() || null, reps_acc: repsAcc.value.trim() || null, rir: rir.value.trim() || null,
        sets_factor: Number(sets.value), load_factor: Number(load.value), deload_rir: t?.deload_rir || "3-4" };
      save.disabled = true;
      try {
        await api(t ? `/api/block-templates/${t.id}` : "/api/block-templates", { method: t ? "PUT" : "POST", body });
        await close(); toast("Plantilla guardada"); onChanged?.();
      } catch (e) { toast(e.message); save.disabled = false; }
    } }, t ? "Guardar" : "Crear plantilla");
    let armed = false;
    const del = t ? h("button", { class: "ghost block danger", onclick: async () => {
      if (!armed) { armed = true; del.textContent = "Toca otra vez para borrarla (los bloques no cambian)"; return; }
      try { await api(`/api/block-templates/${t.id}`, { method: "DELETE" }); await close(); toast("Plantilla borrada"); onChanged?.(); }
      catch (e) { toast(e.message); }
    } }, "Borrar plantilla") : null;
    return [
      h("h2", {}, t ? "Editar plantilla" : "Nueva plantilla"),
      field("Nombre", name),
      field("Duración", weeks),
      h("label", { class: "check" }, deload, "La última semana es de descarga"),
      h("div", { class: "two" }, field("Reps principales", repsMain), field("Accesorios", repsAcc)),
      field("RIR", rir),
      h("div", { class: "two" }, field("Series en descarga", sets), field("Peso en descarga", load)),
      save, del,
      h("button", { class: "ghost block", onclick: () => close() }, "Cancelar"),
    ];
  }, { label: t ? "Editar plantilla" : "Nueva plantilla" });
}
