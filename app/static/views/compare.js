// Compare two holds of one type side by side, on one clock, both from the moment the
// hold starts: how you held it then and how now. Which two: the address (?a=&b=, or
// ?tipo= for a type), else logic.js comparePair (the first hold and the latest record).
// Tap a hold's caption to pick another of the same type. The player is the skills
// feature's (features/skills/player/), the same as the hold review's.
import * as nav from "../core/nav.js";
import { h } from "../core/dom.js";
import { fmtDate } from "../core/format.js";
import { api } from "../data/api.js";
import { sheet } from "../ui/overlays.js";
import { fmt, skillOf, variantName } from "../features/skills/skills.js";
import { comparePair, records } from "../features/skills/logic.js";
import { createStage } from "../features/skills/player/stage.js";
import { createPlayer } from "../features/skills/player/player.js";

const enc = encodeURIComponent;
const pairHash = (slug, a, b) => `#/comparar/${enc(slug)}?a=${enc(a)}&b=${enc(b)}`;
const day = (d) => fmtDate(d, { day: "numeric", month: "short", year: "2-digit" });

/** Pick the hold for one side: the others of the same type, newest first; records marked. */
function chooser(slug, all, pair, side, recIds) {
  const keep = side === "a" ? pair.b : pair.a;
  const options = all.filter((x) => x.variant === pair.variant && x.has_pose && x.id !== keep).reverse();
  sheet((close) => [
    h("h2", {}, side === "a" ? "Antes" : "Después"),
    h("ul", { class: "hold-list" }, options.map((x) => h("li", {},
      h("a", { href: "#", "aria-current": x.id === pair[side] ? "true" : null, onclick: async (e) => {
        e.preventDefault();
        const next = comparePair(all, side === "a" ? { a: x.id, b: keep } : { a: keep, b: x.id });
        // in place: back leaves Comparar, it doesn't go through every pair you looked at
        await close();
        nav.replace(pairHash(slug, next.a, next.b));
      } },
        h("span", {}, day(x.date)),
        h("span", { class: "muted" }, recIds.has(x.id) ? "récord" : ""),
        h("strong", { class: "num" }, fmt.sec(x.seconds)),
        h("span", { class: "chev", "aria-hidden": "true" }, x.has_clip ? "▸" : "·"))))),
  ], { label: "Elegir aguante" });
}

export async function renderCompare(slug, query) {
  const q = new URLSearchParams(query || "");
  const { holds: all } = await api(`/api/holds?skill=${enc(slug)}`);
  const skill = skillOf(slug, all);
  const pair = skill.review && skill.detector
    ? comparePair(all, { a: q.get("a"), b: q.get("b"), variant: q.get("tipo"), main: skill.main }) : null;
  if (!pair) {
    return [h("h1", { style: "margin:0" }, skill.name),
      h("p", { class: "empty" }, "Para comparar hacen falta dos aguantes del mismo tipo analizados con su esqueleto.")];
  }

  const holds = await Promise.all([pair.a, pair.b].map((id) => api(`/api/holds/${enc(id)}`)));
  const { frameMetrics } = await skill.detector();
  const stages = holds.map((hd) => createStage(hd, { frameMetrics, spec: skill.review, labels: false }));
  const player = createPlayer(stages, { fps: holds[1].pose.fps });
  const recIds = new Set(records(all, pair.variant).map((x) => x.id));

  // the types with two holds to compare, when there's more than one
  const types = Object.keys(skill.variants).filter((v) => all.filter((x) => x.variant === v && x.has_pose).length >= 2);
  const chips = types.length > 1 ? h("div", { class: "rv-chips", role: "group", "aria-label": "Tipo" }, types.map((v) => h("button", {
    class: v === pair.variant ? "on" : "", "aria-pressed": String(v === pair.variant),
    onclick: () => { if (v !== pair.variant) nav.replace(`#/comparar/${enc(slug)}?tipo=${enc(v)}`); },
  }, skill.variants[v].label))) : null;

  const caption = (hd, side) => h("button", { class: "cmp-pick", "aria-label": `Cambiar el aguante de ${side === "a" ? "antes" : "después"}`,
    onclick: () => chooser(slug, all, pair, side, recIds) },
    h("span", { class: "muted small" }, `${day(hd.date)}${recIds.has(hd.id) ? " · récord" : ""}`),
    h("strong", { class: "num" }, fmt.sec(hd.seconds)),
    h("span", { class: "cmp-change small" }, "Cambiar ▾"));

  player.clock.seek(0);   // both at the start of their hold
  return [
    h("h1", { style: "margin:0" }, variantName(skill, pair.variant)),
    chips,
    player.modes,
    h("div", { class: "cmp-grid" }, stages.map((s, i) => h("div", { class: "cmp-col" }, s.el, caption(holds[i], i ? "b" : "a")))),
    player.controls,
  ].filter(Boolean);
}
