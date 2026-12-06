// A newer Android app published on the server (mobile/publish.mjs): Inicio shows a
// banner to download it. The phone's browser downloads the APK and Android installs
// it over this one (same signing key: data and settings stay). Nothing outside the
// app, nothing if this one is current or the user said "Ahora no" to that version.
import { h } from "../../core/dom.js";
import { api } from "../../data/api.js";
import { appVersion, openExternal, serverUrl } from "../../platform/native.js";

const SKIP_KEY = "libreta.update.skip";
const skipped = () => { try { return Number(localStorage.getItem(SKIP_KEY)) || 0; } catch { return 0; } };

/** The newer version on the server, or null: { version_code, version_name, size }. */
export async function newerApp() {
  const mine = await appVersion();
  if (!mine) return null;
  const latest = await api("/api/app/latest").catch(() => null);
  return latest && latest.version_code > mine.code ? latest : null;
}

/** The banner, filled once the server answers (empty otherwise). */
export function updateBanner() {
  const box = h("div", { class: "update-box" });
  newerApp().then((latest) => {
    if (!latest || latest.version_code === skipped()) return;
    box.replaceChildren(h("section", { class: "card update-card" },
      h("div", { class: "eyebrow" }, "Nueva versión de la app"),
      h("p", { style: "margin:0" }, `${latest.version_name} · ${(latest.size / 1e6).toFixed(0)} MB. `,
        h("span", { class: "muted small" }, "Se descarga con el navegador; abre el archivo para instalarla. Tus datos se conservan.")),
      h("div", { class: "row", style: "gap:8px" },
        h("button", { class: "primary small", onclick: () => openExternal(`${serverUrl()}/download/libreta.apk`) }, "Descargar"),
        h("button", { class: "ghost small", onclick: () => {
          try { localStorage.setItem(SKIP_KEY, String(latest.version_code)); } catch {}
          box.replaceChildren();
        } }, "Ahora no"))));
  });
  return box;
}
