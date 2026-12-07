// Bloques (Ajustes › Bloques, or "Ver bloques" on Inicio): the training blocks, the
// current one first, and the editor. Optional: with no block the app plans deloads by
// the setting in Ajustes, or not at all.
import { h } from "../core/dom.js";
import * as nav from "../core/nav.js";
import { api } from "../data/api.js";
import { todayISO } from "../core/format.js";
import { openBlockEditor } from "../features/blocks/editor.js";
import { templatesCard } from "../features/blocks/templates.js";
import { fmtGoal, fmtRange, groupBlocks, nextStart, repsHint } from "../features/blocks/logic.js";

export async function renderBlocks() {
  const [{ blocks, templates }, routine] = await Promise.all([api("/api/blocks"), api("/api/routine")]);
  const today = todayISO();
  const edit = (block) => openBlockEditor({
    block, templates, exercises: routine.exercises, today,
    start: nextStart(blocks, today), onSaved: () => nav.refresh(),
  });
  const g = groupBlocks(blocks, today);

  const row = (b, label) => h("a", { class: "block-row", href: `#/bloques/${b.id}` },
    h("div", { class: "row between" },
      h("strong", {}, b.name),
      label ? h("span", { class: "chip" }, label) : null),
    h("span", { class: "muted small num" },
      `${fmtRange(b.start_date, b.end_date)} · ${b.weeks} ${b.weeks === 1 ? "semana" : "semanas"}${b.deload_last ? " con descarga" : ""}`),
    repsHint(b) ? h("span", { class: "muted small" }, repsHint(b)) : null,
    b.goals.length ? h("span", { class: "small" }, b.goals.map((x) => (x.achieved ? "✓ " : "") + fmtGoal(x)).join(" · ")) : null,
    b.review ? h("span", { class: "small block-review" }, b.review) : null);

  const section = (title, items, label) => items.length
    ? h("section", { class: "card" }, h("h3", {}, title), h("div", { class: "stack" }, items.map((b) => row(b, label))))
    : null;

  return [
    h("section", { class: "card" },
      h("div", {},
        h("h2", {}, "Bloques de entrenamiento"),
        h("p", { class: "muted small", style: "margin:4px 0 0" },
          "Unas semanas con un objetivo, normalmente terminadas en una semana de descarga. Son opcionales: la rutina no cambia, y sin bloque las descargas siguen lo que digas en Ajustes.")),
      h("button", { class: "primary block", onclick: () => edit(null) }, "Nuevo bloque")),
    section("Ahora", g.current ? [g.current] : [], "en curso"),
    section("Próximos", g.upcoming),
    section("Anteriores", g.past),
    !blocks.length ? h("p", { class: "empty" }, "Aún no hay bloques.") : null,
    templatesCard(templates, () => nav.refresh()),
  ];
}
