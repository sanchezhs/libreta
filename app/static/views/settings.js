// Ajustes (gear in the top bar, or the bottom of Rutina): theme, entering sets and the
// weight step, rest between sets, training blocks (which bring the deloads) and, in the
// Android app, notifications and the server's address.
// Rest, notifications and server are kept on this device; the rest, on the server.
import { h } from "../core/dom.js";
import { toast } from "../ui/overlays.js";
import { api } from "../data/api.js";
import { PALETTES, getPalette, getTheme, isDark, setPalette, setTheme } from "../ui/theme.js";
import { icon } from "../ui/icons.js";
import { DEFAULT_SERVER, appVersion, isNative, openExternal, serverUrl, setServerUrl } from "../platform/native.js";
import { newerApp } from "../features/update/update.js";
import { REST_CHOICES, restSettings, setRestSettings } from "../features/workout/rest/rest.js";
import { reminderSettings, setReminderSettings } from "../features/reminder/reminder.js";
import { setTimerNotify, timerNotify } from "../features/workout/stopwatch/stopwatch.js";
import { fmtDur, todayISO } from "../core/format.js";
import { trainingNow } from "../features/blocks/logic.js";
import { setEntrySettings, setSetEntrySettings } from "../features/workout/sets/settings.js";
import { hapticSettings, setHapticSettings } from "../platform/haptics.js";
import { FOLDERS, LENSES, QUALITIES, liveSettings, setLiveSettings, videoFolder } from "../features/skills/settings.js";

const intro = (title, text) => h("div", {}, h("h2", {}, title), text ? h("p", { class: "muted small sub" }, text) : null);
// A group of cards under a small heading (Apariencia, Entreno…).
const group = (title) => h("div", { class: "eyebrow settings-group", role: "heading", "aria-level": "2" }, title);
// An on/off setting: its name and what it does on the left, a switch on the right; the
// whole row toggles it.
const check = (label, on, onchange, hint) => {
  const box = h("input", { type: "checkbox", role: "switch", class: "sw", checked: on });
  box.addEventListener("change", () => onchange(box.checked, box));
  return h("label", { class: "set-row" },
    h("span", { class: "set-text" }, h("span", {}, label), hint ? h("span", { class: "muted small" }, hint) : null), box);
};
// A choice among a few: a row of buttons, one pressed. [value, label] pairs.
const seg = (label, options, current, set) => {
  const el = h("div", { class: "seg", role: "group", "aria-label": label }, options.map(([v, t]) => h("button", {
    type: "button", class: current === v ? "on" : "", "aria-pressed": String(current === v),
    onclick: (e) => {
      set(v);
      for (const b of el.children) { const on = b === e.currentTarget; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    },
  }, t)));
  return el;
};
// A setting with its control on the same line: [label ........ control].
const inline = (label, control, hint) => h("label", { class: "set-row" },
  h("span", { class: "set-text" }, h("span", {}, label), hint ? h("span", { class: "muted small" }, hint) : null), control);

// Entering sets: the app's number pad, and vibration on taps. Both on by default and
// both can go: the system keyboard and a silent phone still do the job.
function entryCard() {
  return h("section", { class: "card" },
    intro("Apuntar series"),
    check("Teclado numérico de la app", setEntrySettings().pad, (on) => { setSetEntrySettings({ pad: on }); toast("Guardado"); },
      "Grande, con − y +. Si no, el del móvil."),
    check("Vibrar al tocar", hapticSettings().on, (on) => { setHapticSettings({ on }); toast("Guardado"); },
      "Al añadir o borrar una serie y al superar la última vez."));
}

// Optional rest countdown between sets (rest.js). Off by default.
function restCard() {
  const s = restSettings();
  const sel = h("select", {}, [[0, "Desactivado"], ...REST_CHOICES.map((x) => [x, fmtDur(x)])]
    .map(([v, t]) => h("option", { value: v, selected: v === s.secs }, t)));
  const more = h("div", { class: "stack" },
    check("Empezar sola al apuntar una serie", s.auto, (on) => setRestSettings({ auto: on }),
      "Si no, se empieza a mano desde la barra del entreno."),
    isNative ? check("Avisar con el móvil bloqueado", s.notify, (on) => setRestSettings({ notify: on })) : null);
  more.hidden = !s.secs;
  sel.addEventListener("change", () => {
    setRestSettings({ secs: Number(sel.value) });
    more.hidden = !Number(sel.value);
    toast("Guardado");
  });
  return h("section", { class: "card" },
    intro("Descanso entre series", "Una cuenta atrás opcional encima de las pestañas."),
    inline("Duración", sel),
    more);
}

// Android app only: the camera of "En directo", where its videos go and their quality.
function liveVideoCard() {
  const s = liveSettings();
  const lens = h("div", { class: "field" }, "Cámara", seg("Cámara", LENSES, s.lens, (v) => { setLiveSettings({ lens: v }); toast("Guardado"); }));
  // "Alta (~150 MB por minuto)": the word on the button, the size under it
  const size = h("span", { class: "muted small" });
  const showSize = (q) => { size.textContent = `${QUALITIES.find(([k]) => k === q)?.[1].replace(/^\S+ \((.*)\)$/, "$1")}. Para revisar un pino basta la media.`; };
  showSize(s.quality);
  const quality = h("div", { class: "field" }, "Calidad del vídeo",
    seg("Calidad del vídeo", QUALITIES.map(([k, t]) => [k, t.split(" ")[0]]), s.quality, (v) => { setLiveSettings({ quality: v }); showSize(v); toast("Guardado"); }),
    size);
  const current = liveSettings().folder;
  const known = FOLDERS.some(([f]) => f === current);
  const sel = h("select", {}, [...FOLDERS.map(([f, t]) => [f, `${t} (${f})`]), ["", "Otra carpeta…"]]
    .map(([v, t]) => h("option", { value: v, selected: known ? v === current : v === "" }, t)));
  const input = h("input", { type: "text", value: known ? "" : current, placeholder: "Movies/Pino", autocapitalize: "off" });
  const other = h("label", { class: "field", hidden: known }, "Carpeta", input,
    h("span", { class: "muted small" }, "Dentro de Movies o DCIM. Se crea al grabar el primer vídeo."));
  const save = (folder) => { setLiveSettings({ folder }); toast(`Los vídeos irán a ${folder}`); };
  sel.addEventListener("change", () => {
    other.hidden = sel.value !== "";
    if (sel.value) save(sel.value); else input.focus();
  });
  input.addEventListener("change", () => {
    const folder = videoFolder(input.value);
    if (!folder) return;
    input.value = folder;
    save(folder);
  });
  return h("section", { class: "card" },
    intro("Vídeos en directo", "La cámara de «En directo» y dónde van sus vídeos."),
    lens,
    h("label", { class: "field" }, "Guardar en", sel),
    other,
    quality);
}

// Android app only: every notification can be turned off.
function notificationsCard() {
  const r = reminderSettings();
  const time = h("input", { type: "time", value: r.time, "aria-label": "Hora del recordatorio", class: "time-input" });
  const timeRow = inline("Hora", time);
  timeRow.hidden = !r.on;
  const denied = () => toast("Libreta no puede avisar: permite sus notificaciones en los ajustes del móvil");
  time.addEventListener("change", async () => {
    if (!time.value) return;
    if (await setReminderSettings({ time: time.value })) toast(`Te lo recordaré a las ${time.value}`); else denied();
  });
  return h("section", { class: "card" },
    intro("Notificaciones", "Avisos aunque la app esté cerrada."),
    check("Recordatorio del entreno del día", r.on, async (on, box) => {
      timeRow.hidden = !on;
      const ok = await setReminderSettings({ on });
      if (on && !ok) { denied(); box.checked = false; timeRow.hidden = true; await setReminderSettings({ on: false }); return; }
      toast(on ? `Te lo recordaré a las ${time.value}, los días que toque entrenar` : "Recordatorio desactivado");
    }, "Los días que toca, salvo si ya entrenaste o es descanso."),
    timeRow,
    check("Objetivo del cronómetro cumplido", timerNotify(), (on) => setTimerNotify(on),
      "En los ejercicios de tiempo, si el móvil está bloqueado."));
}

// The Android app only: the server it talks to. Shown even when the server can't be
// reached, since a wrong address is the likely reason.
function serverCard() {
  const input = h("input", { type: "url", inputmode: "url", autocomplete: "off", spellcheck: "false",
    value: serverUrl(), placeholder: DEFAULT_SERVER || "https://servidor:8090" });
  const save = async () => {
    const url = input.value.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\/[^/]+$/.test(url)) { toast("Escribe solo el servidor, p. ej. https://servidor:8090"); return; }
    setServerUrl(url === DEFAULT_SERVER ? "" : url);   // "" = back to the build's default
    input.value = serverUrl();
    try { await api("/api/settings"); toast("Servidor guardado ✓ conectado"); }
    catch { toast("Servidor guardado, pero ahora no responde"); }
  };
  return h("section", { class: "card" },
    intro("Servidor", "Dónde se guardan los entrenos. Con Tailscale activo en el móvil."),
    h("label", { class: "field" }, "Dirección", input),
    h("button", { onclick: save }, "Guardar"),
    versionRow());
}

// The installed version, and whether the server has a newer one (npm run publish).
function versionRow() {
  const label = h("span", { class: "muted small" }, "Versión …");
  appVersion().then((v) => { label.textContent = v?.name ? `Versión ${v.name}` : ""; });
  const row = h("div", { class: "row between version-row" }, label);
  const check = h("button", { class: "ghost small", onclick: async () => {
    check.disabled = true;
    const latest = await newerApp();
    check.disabled = false;
    if (!latest) { toast("Tienes la última versión"); return; }
    check.replaceWith(h("button", { class: "primary small", onclick: () => openExternal(`${serverUrl()}/download/libreta.apk`) },
      `Descargar ${latest.version_name}`));
  } }, "Buscar actualización");
  row.append(check);
  return row;
}

export async function renderSettings() {
  // Settings need the server; in the app a failure still shows the server's address.
  const [s, blocks] = await Promise.all([
    api("/api/settings", { today: true }).catch((e) => { if (isNative) return null; throw e; }),
    api("/api/blocks").then((r) => r.blocks, () => null)]);
  const weightSeg = s && seg("Saltos de peso", [[1, "1 kg"], [1.25, "1,25 kg"], [2.5, "2,5 kg"], [5, "5 kg"]], Number(s.weight_step), async (v) => {
    try { await api("/api/settings", { method: "PUT", body: { weight_step: v } }); toast("Guardado"); }
    catch (e) { toast(e.message); }
  });
  const palettes = paletteGrid();
  const themeSeg = seg("Tema", [["auto", "Automático"], ["light", "Claro"], ["dark", "Oscuro"]], getTheme(), (t) => { setTheme(t); palettes.redraw(); });
  return [
    // the title is in the top bar, next to the arrow back
    group("Apariencia"),
    h("section", { class: "card" },
      intro("Tema", "Automático sigue el modo claro u oscuro del móvil."),
      themeSeg,
      h("div", { class: "field" }, "Colores", palettes)),
    group("Entreno"),
    entryCard(),
    s && h("section", { class: "card" },
      intro("Pesos", "Lo que suman − y + al apuntar, y a lo que se redondean los pesos que sugiere la app."),
      h("div", { class: "field" }, "Saltos de peso", weightSeg)),
    restCard(),
    // Deloads come with the blocks: a block ends in its deload week; with no block, none
    // is planned (a single workout can still be marked a deload with its switch).
    blocks && blocksCard(blocks),
    isNative ? group("Este móvil") : null,
    isNative ? notificationsCard() : null,
    isNative ? liveVideoCard() : null,
    isNative ? serverCard() : null,
    h("p", { class: "muted small settings-foot" }, "Los saltos de peso se guardan en el servidor; lo demás, solo en este dispositivo."),
  ];
}

// The palettes as swatches: each one's background, a card and its accent, in the mode
// on screen (redraw() after changing light / dark).
function paletteGrid() {
  const el = h("div", { class: "swatches", role: "group", "aria-label": "Colores" });
  const draw = () => {
    const mode = isDark() ? "dark" : "light", current = getPalette();
    el.replaceChildren(...PALETTES.map((p) => {
      const c = p[mode], on = p.id === current;
      return h("button", { type: "button", class: `swatch${on ? " on" : ""}`, "aria-pressed": String(on),
        onclick: () => { setPalette(p.id); draw(); } },
        h("span", { class: "swatch-art", "aria-hidden": "true", style: `--sw-bg:${c.bg};--sw-surface:${c.surface};--sw-accent:${c.accent}` },
          h("i"), h("b")),
        p.name);
    }));
  };
  draw();
  el.redraw = draw;
  return el;
}

function blocksCard(blocks) {
  const now = trainingNow(blocks, todayISO());
  return h("section", { class: "card" },
    intro("Bloques y descargas", "Unas semanas con un objetivo que acaban en su semana de descarga, que la app planifica por ti."),
    h("a", { class: "nav-row", href: "#/bloques", "aria-label": `Bloques: ${now.title}` },
      h("span", { class: "set-text" }, h("strong", {}, now.title), h("span", { class: "muted small" }, now.detail)),
      icon("chevron")));
}
