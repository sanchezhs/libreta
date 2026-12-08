// After "Terminar entreno": the session's summary as its own screen, the last thing you
// see of a workout. It's built from the phone's copy, so it shows with no connection;
// opened again later (#/hecho/<id> after a reload) it asks the server.
import * as nav from "../../core/nav.js";
import { h } from "../../core/dom.js";
import { fmtDate } from "../../core/format.js";
import { api } from "../../data/api.js";
import { workoutSummary } from "../../features/workout/session/summary.js";
import { haptic } from "../../platform/haptics.js";
import { icon } from "../../ui/icons.js";
import { summaryTiles } from "./summary.js";

let fresh = null;   // { w, sent }: the workout just finished on this phone

/** Show the finish screen for `w`, in place of the workout's (back goes to where you were before it). */
export function showFinish(w, { sent }) {
  fresh = { w: { ...w, status: "done", finished_at: new Date().toISOString() }, sent, celebrate: true };
  nav.replace(`#/hecho/${w.id}`);
}

export async function renderFinish(wid) {
  let w, sent = true, celebrate = false;
  if (fresh?.w.id === wid) ({ w, sent, celebrate } = fresh);
  else w = await api(`/api/workouts/${wid}`);
  if (fresh) fresh.celebrate = false;   // once: not again on a refresh
  const sum = workoutSummary(w);
  const records = sum.improved.filter((e) => e.best);
  if (celebrate) setTimeout(() => haptic(records.length ? "best" : "done"), 250);

  const improvements = w.is_deload
    ? h("p", { class: "muted small finish-note" }, "Sesión de descarga: no cuenta para la progresión.")
    : sum.improved.length
      ? h("section", { class: "card" },
          h("h2", {}, "Mejor que la última vez"),
          h("ul", { class: "finish-list" }, sum.improved.map((e) => h("li", {},
            h("span", { class: "finish-up", "aria-hidden": "true" }, icon("up", 18)),
            h("span", { class: "finish-name" }, e.name),
            e.best ? h("span", { class: "chip record" }, icon("trophy", 14), "Récord") : null))))
      : sum.worked
        ? h("p", { class: "muted small finish-note" }, "Al nivel de la última vez. La constancia también cuenta.")
        : null;

  return h("div", { class: "finish" },
    h("div", { class: `finish-head${celebrate ? " pop" : ""}` },
      h("div", { class: "finish-badge" }, icon("check", 36)),
      h("div", { class: "eyebrow" }, "Entreno terminado"),
      h("h1", {}, w.name),
      h("div", { class: "muted" }, fmtDate(w.date, { weekday: "long", day: "numeric", month: "long" }))),
    sum.sets ? summaryTiles(sum, w) : null,
    records.length ? h("p", { class: "finish-records" }, records.length === 1
      ? `Récord en ${records[0].name}: mejor que todas tus series de la última vez.`
      : `${records.length} récords: mejor que todas tus series de la última vez.`) : null,
    improvements,
    sent ? null : h("p", { class: "hint" }, "Sin conexión: se enviará cuando la haya."),
    h("div", { class: "finish-actions" },
      h("button", { class: "primary block", onclick: () => nav.replace("#/") }, "Listo"),
      h("a", { class: "btn ghost block", href: `#/w/${w.id}` }, "Ver entreno")));
}
