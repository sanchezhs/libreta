// A number pad docked at the bottom, for the thumb: − value + on top, big keys below,
// "Siguiente" to move on. It edits a normal <input> (inputmode="none", so the system
// keyboard stays away) and fires "input" on each key and "change" when you leave the
// field, so the input's own listeners work as with typing.
//
//   usePad(input, { label: () => "Serie 2 · reps", kind: "int" | "decimal" | "time",
//                   step: (dir) => newValue as text, next: () => nextInput or null })
//
// The first key replaces the value (it is shown selected); the next ones append.
import { h } from "../core/dom.js";
import { haptic } from "../platform/haptics.js";

let pad = null;         // the panel, built once
let bound = null;       // { input, opts, fresh, start }

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "sep", "0", "del"];

function build() {
  const value = h("output", { class: "pad-value num", "aria-live": "polite" });
  const label = h("div", { class: "pad-label muted small" });
  const keyBtn = (k) => h("button", { type: "button", class: `pad-key${k === "del" ? " pad-del" : ""}`, "data-key": k,
    "aria-label": k === "del" ? "Borrar" : k === "sep" ? "Separador" : k }, k === "del" ? "⌫" : k === "sep" ? "," : k);
  const minus = h("button", { type: "button", class: "pad-step", "data-key": "minus", "aria-label": "Menos" }, "−");
  const plus = h("button", { type: "button", class: "pad-step", "data-key": "plus", "aria-label": "Más" }, "+");
  const next = h("button", { type: "button", class: "pad-next primary", "data-key": "next" }, "Siguiente");
  const done = h("button", { type: "button", class: "pad-done", "data-key": "done" }, "Listo");
  const el = h("div", { class: "pad", role: "group", "aria-label": "Teclado numérico", hidden: true },
    h("div", { class: "pad-head" }, minus, h("div", { class: "pad-show" }, label, value), plus),
    h("div", { class: "pad-keys" }, KEYS.map(keyBtn)),
    h("div", { class: "pad-foot" }, done, next));
  // Keys must not take the focus from the input: it would close the pad.
  el.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-key]");
    if (b && bound) press(b.dataset.key);
  });
  document.body.append(el);
  return { el, value, label, next, sep: el.querySelector('[data-key="sep"]') };
}

function show() {
  const { input, opts } = bound;
  pad.label.textContent = opts.label?.() || "";
  pad.value.textContent = input.value || "–";
  pad.value.classList.toggle("fresh", bound.fresh);
  pad.sep.textContent = opts.kind === "time" ? ":" : ",";
  pad.sep.disabled = opts.kind === "int";
  pad.next.hidden = !opts.next?.();
}

function set(text) {
  bound.input.value = text;
  bound.input.dispatchEvent(new Event("input", { bubbles: true }));
  show();
}

function press(key) {
  const { input, opts } = bound;
  haptic("step");
  if (key === "done") { input.blur(); return; }
  if (key === "next") { const n = opts.next?.(); if (n) n.focus(); else input.blur(); return; }
  if (key === "minus" || key === "plus") { bound.fresh = false; set(opts.step(key === "plus" ? 1 : -1)); return; }
  let v = bound.fresh ? "" : input.value;
  bound.fresh = false;
  if (key === "del") v = v.slice(0, -1);
  else if (key === "sep") { if (!/[,:.]/.test(v)) v = (v || "0") + (opts.kind === "time" ? ":" : ","); }
  else if (v.replace(/\D/g, "").length < 6) v = v === "0" ? key : v + key;
  set(v);
}

// Android's back closes the pad first, like it closes the keyboard: the pad has a
// history entry while open (moving between fields keeps the same one).
window.addEventListener("popstate", () => {
  if (bound && !history.state?.pad) bound.input.blur();
});

function open(input, opts) {
  pad ||= build();
  bound = { input, opts, fresh: true, start: input.value };
  show();
  if (!history.state?.pad) history.pushState({ ...(history.state || {}), pad: true }, "");
  pad.el.hidden = false;
  document.body.classList.add("has-pad");
  document.body.style.setProperty("--pad-h", `${pad.el.offsetHeight}px`);
  // keep the field in sight above the pad
  requestAnimationFrame(() => input.scrollIntoView({ block: "center", behavior: "smooth" }));
}

function close(input) {
  if (bound?.input !== input) return;
  const changed = input.value !== bound.start;
  bound = null;
  // another field of the pad may take over in this same tick: hide only if none did
  setTimeout(() => {
    if (bound) return;
    pad.el.hidden = true;
    document.body.classList.remove("has-pad");
    if (history.state?.pad) history.back();   // closed by Listo or a tap elsewhere
  });
  if (changed) input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Edit `input` with the pad instead of the system keyboard. */
export function usePad(input, opts) {
  input.setAttribute("inputmode", "none");
  input.readOnly = false;
  input.addEventListener("focus", () => open(input, opts));
  input.addEventListener("blur", () => close(input));
  // a hardware keyboard still works; the pad just mirrors it
  input.addEventListener("input", () => { if (bound?.input === input) { bound.fresh = false; pad.value.textContent = input.value || "–"; pad.value.classList.remove("fresh"); } });
}

/** True while the pad is editing a field. */
export const padOpen = () => !!bound;
