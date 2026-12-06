// Save status in the top bar, as an icon: "saved" shows a check that fades after 3 s;
// "saving" a small spinner; offline a crossed cloud that stays (it matters), with the
// number of changes still on the phone. Tapping it says it in words; screen readers
// get the words too. The state itself comes from the save queue (data/offline.js).
import { h } from "../core/dom.js";
import { toast } from "../ui/overlays.js";
import { queueEvents, saveStatus } from "../data/offline.js";

const ICONS = {
  saved: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  saving: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  offline: '<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 7 18z"/><path d="M4 4l16 16"/>',
};

/** [icon, class, words, badge] for a save status. */
export function describe({ pending, failed, showingSaved }) {
  return failed ? ["offline", "error", `Sin conexión · ${pending} sin enviar (a salvo en el móvil; se enviarán solos)`, String(pending)]
    : pending ? ["saving", "pending", "Guardando…", ""]
    : showingSaved ? ["offline", "offline", "Sin conexión · estás viendo los datos guardados en el móvil", ""]
    : ["saved", "", "Guardado", ""];
}

let lastKey = null, fadeTimer = null;
function draw() {
  const el = document.getElementById("sync");
  if (!el) return;
  const [key, cls, text, badge] = describe(saveStatus());
  if (key === lastKey && el.dataset.text === text) return;
  const first = lastKey == null;
  lastKey = key;
  el.dataset.text = text;
  el.className = `sync ${cls}`.trim();
  el.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[key]}</svg>`
    + (badge ? `<span class="sync-badge" aria-hidden="true">${badge}</span>` : "");
  el.append(h("span", { class: "sr-only" }, text));
  el.title = text;
  clearTimeout(fadeTimer);
  // nothing to tell when the app opens with everything saved; after saving, a check for 3 s
  if (key === "saved") { if (first) el.classList.add("hide"); else fadeTimer = setTimeout(() => el.classList.add("hide"), 3000); }
}

export function initSaveStatus() {
  queueEvents.addEventListener("status", draw);   // also after every GET: live or saved data
  document.addEventListener("click", (e) => {
    const el = e.target.closest?.("#sync");
    if (el && !el.classList.contains("hide")) toast(el.dataset.text);
  });
}
