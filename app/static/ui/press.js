// Touch feedback as in an Android app, in place of the browser's grey box on a tap
// (-webkit-tap-highlight-color, turned off in app.css): a ripple, a circle in the
// element's text colour at low opacity, grows from the finger and stays while it is
// held, then fades. Like Android it waits a moment first, so that starting to scroll a
// list doesn't light up the row under the finger.
const TAPPABLE = "button, .btn, [role=button], [role=switch], [role=tab], summary, a";
// where the ripple goes when the element has one: the pill of a bottom tab, as on Android
const RIPPLE_IN = ":scope > .tab-icon";
const DELAY_MS = 70;        // a press, not the start of a scroll
const MOVE_PX = 10;         // further than this: a scroll or a drag, no ripple

function target(e) {
  const el = e.target.closest?.(TAPPABLE);
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest("[data-no-ripple]")) return null;
  // a link inside running text stays a link; rows and cards that are links get it
  if (el.tagName === "A" && getComputedStyle(el).display === "inline") return null;
  return el;
}

function ripple(pressed, x, y) {
  const el = pressed.querySelector(RIPPLE_IN) || pressed;
  const r = el.getBoundingClientRect();
  x = Math.min(Math.max(x, r.left), r.right);     // a finger beside the pill: from its edge
  y = Math.min(Math.max(y, r.top), r.bottom);
  const size = 2 * Math.hypot(Math.max(x - r.left, r.right - x), Math.max(y - r.top, r.bottom - y));
  const s = document.createElement("span");
  s.className = "ripple";
  s.setAttribute("aria-hidden", "true");
  s.style.cssText = `width:${size}px;height:${size}px;left:${x - r.left - size / 2}px;top:${y - r.top - size / 2}px`;
  // its box clips the circle; one placed by the page (absolute, sticky…) stays where it is
  el.classList.add("ripple-host");
  if (getComputedStyle(el).position === "static") el.classList.add("ripple-pos");
  el.append(s);
  return s;
}

function fade(s) {
  if (!s || s.classList.contains("out")) return;
  s.classList.add("out");
  const host = s.parentElement;
  setTimeout(() => {
    s.remove();
    if (host && !host.querySelector(":scope > .ripple")) host.classList.remove("ripple-host", "ripple-pos");
  }, 450);
}

export function initPress() {
  let press = null;   // { el, x, y, timer, s }
  const start = () => {
    if (!press || press.s) return;
    clearTimeout(press.timer);
    press.s = ripple(press.el, press.x, press.y);
  };
  const end = (show) => {
    if (!press) return;
    if (show) start();
    clearTimeout(press.timer);
    fade(press.s);
    press = null;
  };
  document.addEventListener("pointerdown", (e) => {
    end(false);
    if (!e.isPrimary || e.button > 0) return;
    const el = target(e);
    if (!el) return;
    press = { el, x: e.clientX, y: e.clientY, s: null };
    // a mouse or pen means no scrolling to tell apart: at once
    press.timer = setTimeout(start, e.pointerType === "touch" ? DELAY_MS : 0);
  }, { passive: true });
  document.addEventListener("pointermove", (e) => {
    if (press && !press.s && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_PX) end(false);
  }, { passive: true });
  document.addEventListener("pointerup", () => end(true), { passive: true });   // a quick tap still shows it
  document.addEventListener("pointercancel", () => end(false), { passive: true });   // the page scrolled
}
