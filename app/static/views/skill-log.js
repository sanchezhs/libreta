// A skill's log: every hold and failed try, filtered and sorted, as a list or as a table
// of the holds' metrics. Works for any skill: types, metrics and sorts come from its
// registry entry (features/skills/skills.js). Reached from its Progreso card.
//
// The filters live in the address (#/skill/<slug>?view=table&kind=fail&type=free&sort=…)
// and change it in place, so back leaves the screen, and coming back from a hold's
// review finds them as they were.
import { h } from "../core/dom.js";
import { api } from "../data/api.js";
import { skillOf } from "../features/skills/skills.js";
import { logEntries, logSorts, records, selectLog } from "../features/skills/logic.js";
import { logList, logTable } from "../features/skills/log-list.js";

const enc = encodeURIComponent;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const KINDS = [["all", "Todos"], ["hold", "Aguantes"], ["fail", "Fallidos"]];
const VIEWS = [["list", "Lista"], ["table", "Tabla"]];

function chips(label, options, current, pick) {
  return h("div", { class: "rv-chips", role: "group", "aria-label": label }, options.map(([k, text]) => h("button", {
    class: k === current ? "on" : "", "aria-pressed": String(k === current), onclick: () => pick(k),
  }, text)));
}

export async function renderSkillLog(slug, query) {
  const q = new URLSearchParams(query || "");
  const [{ holds }, fails] = await Promise.all([
    api(`/api/holds?skill=${enc(slug)}`),
    api(`/api/clips?skill=${enc(slug)}&kind=fail`).then((r) => r.clips, () => null),   // offline: holds only
  ]);
  const skill = skillOf(slug, holds);
  const sorts = logSorts(skill);
  const entries = logEntries(holds, fails || []);
  const recIds = new Set(Object.keys(skill.variants).flatMap((v) => records(holds, v).map((x) => x.id)));
  const types = Object.keys(skill.variants).filter((v) => holds.some((x) => x.variant === v));
  const hasFails = !!fails?.length;

  const valid = (v, ok, dflt) => (ok.includes(v) ? v : dflt);
  const state = {
    view: valid(q.get("view"), ["list", "table"], "list"),
    kind: valid(q.get("kind"), hasFails ? ["all", "hold", "fail"] : ["all"], "all"),
    type: valid(q.get("type"), types, null),
    sort: valid(q.get("sort"), sorts.map((s) => s.key), "recent"),
  };

  const body = h("div", { class: "log" });
  function set(change) {
    Object.assign(state, change);
    const p = new URLSearchParams();
    if (state.view !== "list") p.set("view", state.view);
    if (state.kind !== "all") p.set("kind", state.kind);
    if (state.type) p.set("type", state.type);
    if (state.sort !== "recent") p.set("sort", state.sort);
    // in place, without a render: back still leaves the screen
    history.replaceState(history.state, "", `#/skill/${enc(slug)}${p.size ? `?${p}` : ""}`);
    draw();
  }

  function draw() {
    const table = state.view === "table";
    const shown = selectLog(entries, { kind: table ? "hold" : state.kind, variant: state.type, sort: state.sort }, sorts);
    const nHolds = shown.filter((e) => e.kind === "hold").length, nFails = shown.length - nHolds;
    const sortSel = h("select", { "aria-label": "Ordenar", onchange: () => set({ sort: sortSel.value }) },
      sorts.map((s) => h("option", { value: s.key, selected: s.key === state.sort ? "" : null }, s.label)));
    body.replaceChildren(...[
      h("div", { class: "seg small", role: "group", "aria-label": "Cómo ver" }, VIEWS.map(([k, text]) => h("button", {
        class: k === state.view ? "on" : "", "aria-pressed": String(k === state.view), onclick: () => set({ view: k }),
      }, text))),
      !table && hasFails ? chips("Qué ver", KINDS, state.kind, (k) => set({ kind: k })) : null,
      types.length > 1 ? chips("Tipo", [[null, "Todos los tipos"], ...types.map((v) => [v, skill.variants[v].label])],
        state.type, (v) => set({ type: v })) : null,
      h("div", { class: "row between" },
        h("span", { class: "muted small" }, [nHolds || !nFails ? plural(nHolds, "aguante", "aguantes") : null,
          nFails ? plural(nFails, "fallo", "fallos") : null].filter(Boolean).join(" · ")),
        h("label", { class: "row log-sort" }, h("span", { class: "muted small" }, "Ordenar"), sortSel)),
      fails === null && !table ? h("p", { class: "muted small", style: "margin:0" }, "Sin conexión: faltan los fallos.") : null,
      !shown.length ? h("p", { class: "empty" }, entries.length ? "Nada con estos filtros." : "Aún no hay aguantes.")
        : table ? logTable(skill, shown)
        : logList(skill, shown, { recIds, byDay: state.sort === "recent" }),
    ].filter(Boolean));
  }
  draw();

  return [h("h1", { style: "margin:0" }, skill.name), body];
}
