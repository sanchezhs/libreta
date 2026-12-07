// "+ Varias": several identical sets in one go, written as "3×10 60" or picked with
// the count buttons. For the usual way of training: do the sets, type them at the end.
import { h } from "../../../core/dom.js";
import { fmtDur, fmtKg } from "../../../core/format.js";
import { sheet } from "../../../ui/overlays.js";
import { parseQuick } from "./logic.js";

const fmtQuick = (n, v, timed) => {
  const amount = timed ? (v.seconds != null ? fmtDur(v.seconds) : "") : v.reps ?? "";
  return `${n}×${amount}${v.weight_kg ? ` ${fmtKg(v.weight_kg)}` : ""}`;
};
const describe = (q, timed) => `${q.count} ${q.count === 1 ? "serie" : "series"} de ${timed ? fmtDur(q.seconds) : `${q.reps} reps`}`
  + (q.weight_kg ? ` × ${fmtKg(q.weight_kg)} kg` : "");

/** Ask for the sets; onAdd({ count, reps, seconds, weight_kg }) when confirmed. */
export function openQuickAdd({ name, timed, values, count = 3, onAdd }) {
  sheet((close) => {
    const input = h("input", { type: "text", value: fmtQuick(count, values, timed), autocomplete: "off",
      "aria-label": "Series", "aria-describedby": "quick-read", enterkeyhint: "done" });
    const read = h("div", { id: "quick-read", class: "small", "aria-live": "polite" });
    const add = h("button", { class: "primary block", type: "submit" }, "Añadir");
    const update = () => {
      const q = parseQuick(input.value, timed);
      read.textContent = q ? describe(q, timed) : `Escribe series × ${timed ? "tiempo" : "reps"} y kilos, p. ej. ${timed ? "3×45 10" : "3×10 60"}`;
      read.className = q ? "small" : "small muted";
      add.disabled = !q;
      return q;
    };
    input.addEventListener("input", update);
    const setCount = (n) => {
      const q = parseQuick(input.value, timed) || { ...values, count };
      input.value = fmtQuick(n, q, timed);
      update();
    };
    update();
    return [
      h("h2", {}, `Añadir varias series · ${name}`),
      h("form", { class: "stack", style: "gap:10px", onsubmit: async (e) => {
        e.preventDefault();
        const q = update();
        if (!q) return;
        await close();
        onAdd(q);
      } },
        h("div", { class: "seg quick-counts", role: "group", "aria-label": "Número de series" },
          [2, 3, 4, 5].map((n) => h("button", { type: "button", onclick: () => setCount(n) }, `${n}×`))),
        input, read, add),
    ];
  }, { label: "Añadir varias series" });
}
