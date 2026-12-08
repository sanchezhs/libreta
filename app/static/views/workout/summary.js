// A workout's summary as tiles (Duración, Series, Volumen, Mejoras, Aguantes), for the
// screen after "Terminar entreno" and the header of a finished workout.
import { h } from "../../core/dom.js";
import { fmtDur } from "../../core/format.js";
import { fmtElapsed } from "../../features/workout/session/logic.js";

/** sum: from workoutSummary(); w: the workout (a deload doesn't count improvements). */
export function summaryTiles(sum, w) {
  const tile = (label, value) => h("div", { class: "sum-tile" }, h("strong", { class: "num" }, value), h("span", {}, label));
  return h("div", { class: "sum-tiles" },
    sum.minutes != null ? tile("Duración", fmtElapsed(sum.minutes)) : null,
    tile("Series", String(sum.sets)),
    sum.volume ? tile("Volumen", `${sum.volume.toLocaleString("es-ES")} kg`) : null,
    !w.is_deload && sum.worked ? tile("Mejoras", `${sum.improved.length} de ${sum.worked}`) : null,
    sum.holds ? tile("Aguantes", `${sum.holds.count} · ${fmtDur(sum.holds.best)}`) : null);
}
