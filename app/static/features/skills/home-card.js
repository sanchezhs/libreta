// Inicio: one small card per skill with data (handstand…): this week's best, your
// typical hold and where it's going, the success rate, the weekly bests as a
// sparkline, and "Practicar" (the live camera) in the app. Filled when the holds
// arrive; without them (offline) it stays empty and takes no room.
import { h } from "../../core/dom.js";
import { api } from "../../data/api.js";
import { SKILLS, fmt, skillOf } from "./skills.js";
import { skillSummary } from "./logic.js";
import { sparkline } from "../../ui/charts.js";

const stat = (label, value, sub) => h("div", { class: "skill-stat" },
  h("div", { class: "muted small" }, label), h("div", { class: "skill-stat-value num" }, value),
  sub ? h("div", { class: "muted small" }, sub) : null);

/**
 * The cards, in a box filled later. today: YYYY-MM-DD; practise(slug) when given
 * (the app, with the native camera) adds the "Practicar" button.
 */
export function skillsHome(today, { practise = null } = {}) {
  const box = h("div", { class: "stack", style: "gap:12px" });
  api("/api/holds").then(({ holds, attempts = [] }) => {
    const slugs = [...new Set([...holds.map((x) => x.skill), ...attempts.map((x) => x.skill)])]
      .sort((a, b) => (a in SKILLS ? Object.keys(SKILLS).indexOf(a) : 99) - (b in SKILLS ? Object.keys(SKILLS).indexOf(b) : 99));
    box.replaceChildren(...slugs.map((slug) => {
      const mine = holds.filter((x) => x.skill === slug);
      const skill = skillOf(slug, mine);
      const s = skillSummary(skill, mine, attempts.filter((x) => x.skill === slug), today);
      const mainLabel = skill.variants[skill.main]?.label?.toLowerCase() || "";
      const trend = s.typical?.before != null
        ? (s.typical.now > s.typical.before * 1.05 ? "↑" : s.typical.now < s.typical.before * 0.95 ? "↓" : "=") : null;
      return h("section", { class: "card skill-home" },
        h("div", { class: "row between" },
          h("h2", {}, skill.name),
          practise && SKILLS[slug]?.detector ? h("button", { class: "primary small", onclick: () => practise(slug) }, "Practicar") : null),
        h("div", { class: "skill-stats" },
          stat("Esta semana", s.week != null ? fmt.sec(s.week) : "—", `mejor ${mainLabel}`),
          stat("Típico", s.typical ? fmt.sec(s.typical.now) : "—",
            s.typical?.before != null ? `${trend} antes ${fmt.sec(s.typical.before)}` : "4 semanas"),
          s.success ? stat("Éxito", `${Math.round((100 * s.success.held) / s.success.tries)} %`, `${s.success.held} de ${s.success.tries}`) : null),
        s.bests.some((v) => v != null) ? h("div", { class: "row between", style: "align-items:end" },
          h("span", { class: "muted small" }, "Mejor por semana (8 semanas)"),
          sparkline(s.bests.filter((v) => v != null).map((value) => ({ value })), 120, 32)) : null,
        h("a", { class: "muted small", href: "#/progreso" }, "Ver en Progreso ›"));
    }));
  }).catch(() => {});
  return box;
}
