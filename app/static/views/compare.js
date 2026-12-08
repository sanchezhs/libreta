// Compare two holds of one type on one clock, both from the moment the hold starts: how
// you held it then and how now. Which two: the address (?a=&b=, or ?tipo= for a type),
// else logic.js comparePair (the first hold and the latest record). Tap a hold's
// caption to pick another of the same type. The player is the skills feature's
// (features/skills/player/), the same as the hold review's.
//
// Antes | Después | Juntos: one hold at a time, as big as the screen allows (a swipe
// sideways shows the other, at the same instant), or both. Tall clips (a phone held
// upright: most holds) start with one, as two side by side are too small to read; wide
// ones start with both, one above the other. A choice made here lasts the session.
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
const LAYOUT_KEY = "libreta.compare.layout";   // "one" or "both", for this session
const ONE_MIN = 300;   // px: one at a time, never shorter than this (the page scrolls)
const SWIPE = { px: 50, ratio: 1.5 };          // sideways at least this far, and mostly sideways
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

  // ---- one at a time or both ----
  const wide = holds.every((hd) => hd.pose.w > hd.pose.h);
  let layout = sessionStorage.getItem(LAYOUT_KEY) || (wide ? "both" : "one");
  let shown = 1;   // one at a time: the later hold first
  const cols = stages.map((s, i) => h("div", { class: "cmp-col" }, s.el, caption(holds[i], i ? "b" : "a")));
  const grid = h("div", { class: "cmp-grid", "data-dir": wide ? "rows" : "cols" }, cols);
  const tabs = { 0: h("button", { onclick: () => show("one", 0) }, "Antes"),
    1: h("button", { onclick: () => show("one", 1) }, "Después"),
    both: h("button", { onclick: () => show("both") }, "Juntos") };
  function show(want, which = shown) {
    if (want !== layout) sessionStorage.setItem(LAYOUT_KEY, want);
    layout = want; shown = which;
    grid.dataset.layout = layout;
    const on = layout === "both" ? "both" : String(shown);
    for (const [k, b] of Object.entries(tabs)) { b.classList.toggle("on", k === on); b.setAttribute("aria-pressed", String(k === on)); }
    cols.forEach((c, i) => { c.hidden = layout === "one" && i !== shown; });
    stages.forEach((s) => s.setLabels(layout === "one"));   // big enough for the angles
    fitOne();
    player.clock.redraw();
  }
  // one at a time: as tall as fits with the caption and the controls above the tab bar
  // (what's above it varies: the type chips, the header), at least ONE_MIN
  function fitOne() {
    const box = grid.closest(".rv-player");
    if (!box || layout !== "one" || "full" in box.dataset) return;
    const st = stages[shown].el.getBoundingClientRect(), below = box.getBoundingClientRect().bottom - st.bottom;
    const floor = document.querySelector("nav.tabs")?.getBoundingClientRect().top || innerHeight;
    grid.style.setProperty("--one-max", `${Math.max(ONE_MIN, Math.floor(floor - st.top - scrollY - below - 8))}px`);
  }
  const ro = new ResizeObserver(() => (grid.isConnected ? fitOne() : ro.disconnect()));   // shown, rotated, left
  ro.observe(grid);
  show(layout);

  // a swipe sideways over the picture: the other hold (a tap still plays / pauses)
  let down = null;
  grid.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  grid.addEventListener("pointerup", (e) => {
    if (!down || layout !== "one") return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    down = null;
    if (Math.abs(dx) >= SWIPE.px && Math.abs(dx) >= SWIPE.ratio * Math.abs(dy)) show("one", 1 - shown);
  });
  grid.addEventListener("pointercancel", () => { down = null; });

  player.clock.seek(0);   // both at the start of their hold
  return [
    h("h1", { style: "margin:0" }, variantName(skill, pair.variant)),
    chips,
    player.modes,
    player.frame(h("div", { class: "cmp" },
      h("div", { class: "seg small cmp-layout", role: "group", "aria-label": "Cuál ver" }, tabs[0], tabs[1], tabs.both),
      grid)),
  ].filter(Boolean);
}
