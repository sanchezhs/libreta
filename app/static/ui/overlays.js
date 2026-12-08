// Small shared UI pieces: toast, help behind ⓘ, bottom sheet, confirmation dialog.
import { h } from "../core/dom.js";
import { icon } from "./icons.js";

/**
 * A short message at the bottom. With { action, onAction } it carries a button (e.g.
 * "Deshacer") and stays a bit longer; onTimeout runs if it goes away untouched.
 */
export function toast(msg, { action, onAction, onTimeout, duration } = {}) {
  document.querySelectorAll(".toast.has-action").forEach((t) => t._finish?.());   // one undo at a time
  const t = h("div", { class: `toast${action ? " has-action" : ""}`, role: "status" }, h("span", {}, msg));
  let done = false;
  const finish = (acted) => {
    if (done) return;
    done = true; clearTimeout(timer); t.remove();
    if (acted) onAction?.(); else onTimeout?.();
  };
  t._finish = () => finish(false);
  if (action) t.append(h("button", { class: "toast-action", onclick: () => finish(true) }, action));
  document.body.append(t);
  const timer = setTimeout(() => finish(false), duration ?? (action ? 5000 : 2200));
  return { dismiss: () => finish(false) };
}

/**
 * Help text behind an ⓘ button: [title …… ⓘ] and the text below, shown on demand.
 * The choice is remembered per text key, so once read it stays out of the way.
 */
export function withHelp(title, text, key) {
  const k = `libreta.help.${key}`;
  let open = false;
  try { open = localStorage.getItem(k) === "1"; } catch {}
  const p = h("p", { class: "muted small help-text" }, text);
  p.hidden = !open;
  const btn = h("button", { class: "info", "aria-label": `Qué es: ${typeof title === "string" ? title : key}`, "aria-expanded": String(open),
    onclick: () => {
      open = !open; p.hidden = !open; btn.setAttribute("aria-expanded", String(open));
      try { localStorage.setItem(k, open ? "1" : "0"); } catch {}
    } }, icon("info", 16));
  return [h("div", { class: "row between nowrap" }, typeof title === "string" ? h("h2", {}, title) : title, btn), p];
}

// Bottom sheet. It gets its own history entry, so the phone's back button/gesture
// closes it instead of leaving the screen. close(hash?) resolves once it is gone
// and then navigates to `hash` if given.
let sheetDone = null;
window.addEventListener("popstate", () => {
  if (sheetDone && !history.state?.sheet) { const f = sheetDone; sheetDone = null; f(); }
});

export function sheet(build, { variant = "bottom", label } = {}) {
  const root = document.getElementById("sheet");
  root.classList.toggle("center", variant === "center");
  const opener = document.activeElement;
  let target = null;
  const hide = () => {
    root.hidden = true; root.replaceChildren();
    document.removeEventListener("keydown", onKey);
    if (target) location.hash = target;
    else if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const closed = new Promise((resolve) => { sheetDone = () => { hide(); resolve(); }; });
  const close = (hash) => {
    if (typeof hash === "string") target = hash;
    if (history.state?.sheet) history.back();
    else if (sheetDone) { const f = sheetDone; sheetDone = null; f(); }
    return closed;
  };
  const panel = h("div", { class: "panel", role: "dialog", "aria-modal": "true", "aria-label": label,
    onclick: (e) => e.stopPropagation() });
  panel.append(...[build(close)].flat());
  // Keep Tab inside the dialog; Escape closes it.
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key !== "Tab") return;
    const f = [...panel.querySelectorAll("button, a[href], input, select, textarea")].filter((el) => !el.disabled);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  };
  document.addEventListener("keydown", onKey);
  root.replaceChildren(panel);
  root.onclick = () => close();
  root.hidden = false;
  history.pushState({ ...(history.state || {}), sheet: true }, "");
  (panel.querySelector("[autofocus]") || panel.querySelector("button, input"))?.focus({ preventScroll: true });
  close.closed = closed;  // lets callers wait for it without closing it
  return close;
}

/** In-app confirmation dialog. Resolves true only if the user confirms. */
export function confirmDialog({ title, message, confirmText = "Aceptar", cancelText = "Cancelar", danger = false }) {
  return new Promise((resolve) => {
    let ok = false;
    const close = sheet((close) => [
      h("h2", { id: "dlg-title" }, title),
      message ? h("p", { class: "dlg-msg" }, message) : null,
      h("div", { class: "dlg-actions" },
        h("button", { autofocus: true, onclick: () => close() }, cancelText),
        h("button", { class: danger ? "danger-solid" : "primary", onclick: () => { ok = true; close(); } }, confirmText)),
    ], { variant: "center", label: title });
    close.closed.then(() => resolve(ok));
  });
}
