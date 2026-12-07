// Inicio: the current training block at a glance (week n of N, its deload, the goals
// with the best set so far). Nothing when there is no block: blocks are optional.
import { h } from "../../core/dom.js";
import { fmtBest, fmtDayMonth, fmtGoal, fmtRange, repsHint, weekLabel, weekSegments } from "./logic.js";

// A block that ended and wasn't reviewed: offered once; "Ahora no" skips it for good.
function reviewCard(due, onSkip) {
  return h("section", { class: "card block-review-due" },
    h("div", {}, h("div", { class: "eyebrow" }, "Bloque terminado"), h("h3", { class: "block-name" }, due.name)),
    h("p", { class: "muted small", style: "margin:0" }, `${fmtRange(due.start_date, due.end_date)}. Mira cómo ha ido cada ejercicio y, si quieres, apunta qué cambiarías.`),
    h("div", { class: "row" },
      h("a", { class: "btn primary", href: `#/bloques/${due.id}` }, "Ver resumen"),
      h("button", { class: "ghost", onclick: onSkip }, "Ahora no")));
}

/** Inicio's block cards: the review of the last block if due, and the current block. */
export function blockCards(status, { onSkipReview } = {}) {
  return [status?.review_due ? reviewCard(status.review_due, () => onSkipReview?.(status.review_due.id)) : null, blockCard(status)];
}

export function blockCard(status) {
  const cur = status?.current;
  if (!cur) {
    const next = status?.next;
    if (!next) return null;
    return h("a", { class: "card block-next", href: "#/bloques" },
      h("span", {}, h("span", { class: "muted small" }, "Próximo bloque: "), h("strong", {}, next.name)),
      h("span", { class: "muted small num" }, `desde el ${fmtDayMonth(next.start_date)} ›`));
  }
  const inDeload = cur.deload_start && cur.week === cur.weeks;
  const hint = repsHint(cur);
  return h("section", { class: "card block-card" },
    h("div", { class: "row between" },
      h("div", {}, h("div", { class: "eyebrow" }, "Bloque"), h("h3", { class: "block-name" }, cur.name)),
      h("span", { class: "muted small num" }, weekLabel(cur))),
    h("div", { class: "block-weeks", role: "img", "aria-label": weekLabel(cur) },
      weekSegments(cur).map((s) => h("i", { class: `${s.state}${s.deload ? " deload" : ""}` }))),
    h("div", { class: "chips" },
      hint ? h("span", { class: "chip" }, hint) : null,
      cur.deload_start ? h("span", { class: "chip deload" },
        inDeload ? "Descarga esta semana" : `Descarga ${fmtRange(cur.deload_start, cur.end_date)}`) : null),
    cur.goal ? h("p", { class: "small block-goal" }, cur.goal) : null,
    cur.goals.length ? h("div", { class: "block-goals" }, cur.goals.map((g) => h("div", { class: "block-goal-row" },
      h("span", {}, fmtGoal(g)),
      g.achieved ? h("span", { class: "block-ok small" }, "✓ conseguido")
        : h("span", { class: "muted small num" }, `mejor: ${fmtBest(g.best, g.kind)}`)))) : null,
    h("a", { class: "block-more small", href: "#/bloques" }, "Ver bloques ›"));
}
