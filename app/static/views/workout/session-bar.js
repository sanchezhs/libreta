// The open workout at a glance, stuck under the top bar: time since it started, sets
// logged, and the exercise you're on (tap: scroll to it). Updates on every change of
// sets (the workout screen calls update() on the cards' "sets" events) and each 30 s.
import { h } from "../../core/dom.js";
import { currentExercise, elapsedMin, fmtElapsed, setsLogged } from "../../features/workout/session/logic.js";

export function sessionBar(w, done) {
  const time = h("span", { class: "num" });
  const count = h("span", { class: "num" });
  const now = h("button", { class: "session-now", type: "button" });
  const el = h("div", { class: "session-bar", role: "status" }, time, count, now);
  const update = () => {
    const m = elapsedMin(w);
    time.hidden = m == null;
    time.textContent = m == null ? "" : `⏱ ${fmtElapsed(m)}`;
    const n = setsLogged(w);
    count.textContent = `${n} ${n === 1 ? "serie" : "series"}`;
    const ex = currentExercise(w, done);
    now.hidden = !ex;
    now.textContent = ex ? `Ahora: ${ex.name} ›` : "";
    now.onclick = () => document.querySelector(`[data-ex="${ex?.id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  update();
  const tick = setInterval(() => { if (!el.isConnected) clearInterval(tick); else update(); }, 30000);
  return { el, update };
}
