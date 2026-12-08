// A skill's log on screen: its holds and failed tries as a list (by day when newest
// first), or its holds as a table of their metrics. Which entries and in what order is
// logic.js selectLog; the screen around it is views/skill-log.js. A hold opens its
// review; a failed try plays its clip in a sheet.
import { h } from "../../core/dom.js";
import { fmtDate } from "../../core/format.js";
import { mediaUrl } from "../../data/api.js";
import { sheet } from "../../ui/overlays.js";
import { fmt } from "./skills.js";

const day = (d) => fmtDate(d, { weekday: "short", day: "numeric", month: "short" });
const short = (d) => fmtDate(d, { day: "numeric", month: "short" });
const typeOf = (skill, v) => skill.variants[v]?.short || skill.variants[v]?.label || v;
const reviewHref = (id) => `#/aguante/${encodeURIComponent(id)}`;

/** A failed try's clip, in a sheet: the video with its controls, looping. */
export function playFail(clip) {
  const v = h("video", { src: mediaUrl(`/api/clips/${encodeURIComponent(clip.id)}/video`), controls: true, autoplay: true,
    muted: true, loop: true, playsinline: true, class: "clip-player" });
  const at = clip.try_start ?? clip.start_s;
  const close = sheet(() => [
    h("h2", {}, `Fallo · ${short(clip.date)}`),
    v,
    h("p", { class: "muted small", style: "margin:0" }, `${clip.video}, en el vídeo ${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, "0")}`),
  ], { label: "Fallo" });
  close.closed.then(() => { v.pause(); v.removeAttribute("src"); v.load(); });
}

function row(skill, e, { recIds, withDate }) {
  const when = withDate ? h("span", { class: "log-date" }, short(e.date)) : null;
  if (e.kind === "fail") {
    return h("li", { class: "log-fail" }, h("a", { href: "#", onclick: (ev) => { ev.preventDefault(); playFail(e.clip); } },
      when, h("span", { class: "log-kind" }, "Fallo"), h("span", {}),
      h("strong", { class: "num" }, e.seconds != null ? fmt.sec(e.seconds) : ""),
      h("span", { class: "chev", "aria-hidden": "true" }, "▸")));
  }
  return h("li", {}, h("a", { href: reviewHref(e.id) },
    when, h("span", { class: "log-kind" }, typeOf(skill, e.variant)),
    h("span", { class: "muted small" }, recIds.has(e.id) ? "récord" : ""),
    h("strong", { class: "num" }, fmt.sec(e.seconds)),
    h("span", { class: "chev", "aria-hidden": "true" }, e.hold.has_pose ? "▸" : "·")));
}

/**
 * entries: from selectLog; recIds: ids of the holds that were records; byDay: one
 * heading per day (newest first), else the date on each row.
 */
export function logList(skill, entries, { recIds = new Set(), byDay = true } = {}) {
  if (!byDay) return h("ul", { class: "hold-list log-list dated" }, entries.map((e) => row(skill, e, { recIds, withDate: true })));
  const days = [];
  for (const e of entries) {
    if (days.at(-1)?.date !== e.date) days.push({ date: e.date, entries: [] });
    days.at(-1).entries.push(e);
  }
  return h("div", { class: "log-days" }, days.map((d) => h("section", { class: "log-day" },
    h("h3", {}, day(d.date)),
    h("ul", { class: "hold-list log-list" }, d.entries.map((e) => row(skill, e, { recIds, withDate: false }))))));
}

/** The holds (entries of kind "hold") as a table: date, type, seconds and each metric with a column. */
export function logTable(skill, entries) {
  const cols = skill.metrics.filter((m) => m.column && m.key !== "seconds");
  return h("div", { class: "viz-table log-table" }, h("div", { class: "viz-table-scroll" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Fecha", "Tipo", "Aguante", ...cols.map((m) => m.column)].map((c) => h("th", {}, c)))),
    h("tbody", {}, entries.map((e) => h("tr", {},
      h("td", {}, h("a", { href: reviewHref(e.id) }, fmtDate(e.date, { day: "numeric", month: "short", year: "2-digit" }))),
      h("td", {}, typeOf(skill, e.variant)),
      h("td", {}, fmt.sec(e.seconds)),
      ...cols.map((m) => { const v = e.hold.metrics?.[m.key]; return h("td", {}, v == null ? "—" : m.format(v)); })))))));
}
