// One training block (#/bloques/<id>): dates and state, goals, what each exercise did
// from its first to its last session in the block (deload left out), and the review.
// At the end of a block Inicio links here; writing or skipping the review is optional.
import { h } from "../core/dom.js";
import * as nav from "../core/nav.js";
import { api } from "../data/api.js";
import { todayISO } from "../core/format.js";
import { toast } from "../ui/overlays.js";
import { openBlockEditor } from "../features/blocks/editor.js";
import {
  blockState, fmtBest, fmtGoal, fmtRange, fmtSessionSets, nextStart, nextTemplate, repsHint, verdict,
} from "../features/blocks/logic.js";

export async function renderBlock(id) {
  const [b, { blocks, templates }, routine] = await Promise.all([
    api(`/api/blocks/${id}`, { today: true }), api("/api/blocks"), api("/api/routine")]);
  const today = todayISO();
  const editor = (block, template) => openBlockEditor({
    block, templates, exercises: routine.exercises, today, template,
    start: nextStart(blocks, today), onSaved: () => nav.refresh(),
  });
  const later = blocks.filter((x) => x.start_date > b.start_date).sort((x, y) => x.start_date.localeCompare(y.start_date))[0];

  const head = h("section", { class: "card block-card" },
    h("div", { class: "row between" },
      h("div", {}, h("div", { class: "eyebrow" }, blockState(b, today)), h("h2", {}, b.name)),
      h("button", { class: "ghost small", onclick: () => editor(blocks.find((x) => x.id === b.id) || b) }, "Editar")),
    h("p", { class: "muted small num", style: "margin:0" },
      `${fmtRange(b.start_date, b.end_date)} · ${b.weeks} ${b.weeks === 1 ? "semana" : "semanas"}` +
      (b.deload_start ? ` · descarga ${fmtRange(b.deload_start, b.end_date)}` : "")),
    repsHint(b) ? h("div", { class: "chips" }, h("span", { class: "chip" }, repsHint(b))) : null,
    b.goal ? h("p", { class: "small block-goal" }, b.goal) : null,
    b.goals.length ? h("div", { class: "block-goals" }, b.goals.map((g) => h("div", { class: "block-goal-row" },
      h("span", {}, fmtGoal(g)),
      g.achieved ? h("span", { class: "block-ok small" }, "✓ conseguido")
        : h("span", { class: "muted small num" }, `mejor: ${fmtBest(g.best, g.kind)}`)))) : null);

  const summary = h("section", { class: "card" },
    h("div", {}, h("h3", {}, b.ended ? "Cómo ha ido" : "Cómo va"),
      h("p", { class: "muted small", style: "margin:4px 0 0" }, "Primera y última sesión de cada ejercicio en el bloque, sin la descarga. «Estancado»: 3 sesiones seguidas sin superar lo anterior.")),
    b.summary.length
      ? h("div", { class: "block-sum" }, b.summary.map((r) => {
        const v = verdict(r);
        return h("div", { class: "block-sum-row" },
          h("div", { class: "row between nowrap" },
            h("strong", {}, r.name, r.goal ? h("span", { class: "muted small" }, " · objetivo") : null),
            h("span", { class: `verdict ${v.cls}` }, v.text)),
          h("span", { class: "muted small num" }, r.sessions === 1
            ? `1 sesión: ${fmtSessionSets(r.first.sets, r.kind)}`
            : `${fmtSessionSets(r.first.sets, r.kind)} → ${fmtSessionSets(r.last.sets, r.kind)} · ${r.sessions} sesiones`));
      }))
      : h("p", { class: "empty" }, b.started ? "Aún no hay series en este bloque." : "El bloque aún no ha empezado."));

  const text = h("textarea", { rows: 4, maxlength: 2000, placeholder: "Qué ha funcionado, qué cambiarías, cómo te has sentido…", "aria-label": "Reseña" }, b.review || "");
  const saveReview = async (value) => {
    try {
      await api(`/api/blocks/${b.id}/review`, { method: "PUT", body: { review: value } });
      toast(value ? "Reseña guardada" : "Hecho, no te lo volveré a pedir");
      nav.refresh();
    } catch (e) { toast(e.message); }
  };
  const review = b.started ? h("section", { class: "card" },
    h("div", {}, h("h3", {}, "Reseña"),
      h("p", { class: "muted small", style: "margin:4px 0 0" }, b.ended ? "Opcional. Te ayudará a planear el siguiente." : "Opcional. Puedes escribirla al terminar.")),
    text,
    h("div", { class: "row" },
      h("button", { class: "primary", onclick: () => saveReview(text.value.trim()) }, "Guardar reseña"),
      b.ended && !b.reviewed_at ? h("button", { class: "ghost", onclick: () => saveReview("") }, "Saltar") : null)) : null;

  const next = b.ended
    ? (later
      ? h("a", { class: "btn block", href: `#/bloques/${later.id}` }, `Siguiente: ${later.name} ›`)
      : h("button", { class: "primary block", onclick: () => editor(null, nextTemplate(templates, b.template_id)) }, "Empezar siguiente bloque"))
    : null;

  return [head, summary, review, next];
}
