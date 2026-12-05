// Ajustes (gear in the top bar, or the bottom of Rutina): theme and deload weeks.
import { h } from "../dom.js";
import { toast } from "../ui.js";
import { api } from "../api.js";
import { getTheme, setTheme } from "../theme.js";

export async function renderSettings() {
  const s = await api("/api/settings", { today: true });
  const sel = (label, key, options, value, hint) => {
    const el = h("select", {}, options.map(([v, t]) => h("option", { value: v, selected: String(v) === String(value) }, t)));
    el.addEventListener("change", async () => {
      try {
        await api("/api/settings", { method: "PUT", body: { [key]: Number(el.value) } });
        toast("Guardado");
      } catch (e) { toast(e.message); }
    });
    return h("label", { class: "field" }, label, el, hint ? h("span", { class: "muted small" }, hint) : null);
  };
  const themes = [["auto", "Automático"], ["light", "Claro"], ["dark", "Oscuro"]];
  const themeSeg = h("div", { class: "seg", role: "group", "aria-label": "Tema" }, themes.map(([v, t]) => h("button", {
    class: getTheme() === v ? "on" : "", "aria-pressed": String(getTheme() === v),
    onclick: (e) => {
      setTheme(v);
      for (const b of themeSeg.children) { const on = b === e.currentTarget; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    },
  }, t)));
  return [
    h("h1", {}, "Ajustes"),
    h("section", { class: "card" },
      h("div", {},
        h("h2", {}, "Tema"),
        h("p", { class: "muted small", style: "margin:4px 0 0" }, "Automático sigue el modo claro u oscuro del móvil. Se guarda en este dispositivo.")),
      themeSeg),
    h("section", { class: "card" },
      h("div", {},
        h("h2", {}, "Descargas"),
        h("p", { class: "muted small", style: "margin:4px 0 0" },
          "Una semana de descarga reduce el volumen para recuperar. Lo habitual: menos series con el mismo peso, lejos del fallo. Puedes adelantarla o posponerla desde Inicio.")),
      sel("Frecuencia", "deload_every_weeks",
        [[0, "Sin descargas programadas"], ...[4, 5, 6, 7, 8, 10, 12].map((n) => [n, `Cada ${n} semanas (1 de descarga)`])],
        s.deload_every_weeks),
      sel("Series en descarga", "deload_sets_factor",
        [[0.5, "La mitad (recomendado)"], [0.6, "60 %"], [0.7, "70 %"]], s.deload_sets_factor),
      sel("Peso en descarga", "deload_load_factor",
        [[1, "El mismo (recomendado)"], [0.95, "−5 %"], [0.9, "−10 %"], [0.8, "−20 %"]], s.deload_load_factor),
      sel("Redondeo de pesos sugeridos", "weight_step",
        [[1, "1 kg"], [1.25, "1,25 kg"], [2.5, "2,5 kg"], [5, "5 kg"]], s.weight_step)),
  ];
}
