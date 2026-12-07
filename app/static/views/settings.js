// Ajustes (gear in the top bar, or the bottom of Rutina): theme, entering sets and the
// weight step, rest between sets, training blocks (which bring the deloads) and, in the
// Android app, notifications and the server's address.
// Rest, notifications and server are kept on this device; the rest, on the server.
import { h } from "../core/dom.js";
import { toast } from "../ui/overlays.js";
import { api } from "../data/api.js";
import { getPalette, getTheme, setPalette, setTheme } from "../ui/theme.js";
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

const intro = (title, text) => h("div", {}, h("h2", {}, title), h("p", { class: "muted small", style: "margin:4px 0 0" }, text));
const check = (label, on, onchange, hint) => {
  const box = h("input", { type: "checkbox", checked: on });
  box.addEventListener("change", () => onchange(box.checked, box));
  return h("div", { class: "stack", style: "gap:2px" },
    h("label", { class: "check" }, box, label),
    hint ? h("span", { class: "muted small", style: "padding-left:28px" }, hint) : null);
};

// Entering sets: the app's number pad, and vibration on taps. Both on by default and
// both can go: the system keyboard and a silent phone still do the job.
function entryCard() {
  return h("section", { class: "card" },
    intro("Apuntar series", "Se guarda en este dispositivo."),
    check("Teclado numérico de la app", setEntrySettings().pad, (on) => { setSetEntrySettings({ pad: on }); toast("Guardado"); },
      "Grande, con − y + (los kilos, de lo que digas en Pesos). Si no, el teclado del móvil."),
    check("Vibrar al tocar", hapticSettings().on, (on) => { setHapticSettings({ on }); toast("Guardado"); },
      "Al añadir, borrar o deshacer una serie, y al superar la última vez."));
}

// Optional rest countdown between sets (rest.js). Off by default.
function restCard() {
  const s = restSettings();
  const sel = h("select", {}, [[0, "Desactivado"], ...REST_CHOICES.map((x) => [x, fmtDur(x)])]
    .map(([v, t]) => h("option", { value: v, selected: v === s.secs }, t)));
  const more = h("div", { class: "stack", style: "gap:10px" },
    check("Empezar solo al apuntar una serie", s.auto, (on) => setRestSettings({ auto: on }),
      "Si no, se empieza a mano desde la barra del entreno."),
    isNative ? check("Avisar al terminar con el móvil bloqueado", s.notify, (on) => setRestSettings({ notify: on })) : null);
  more.hidden = !s.secs;
  sel.addEventListener("change", () => {
    setRestSettings({ secs: Number(sel.value) });
    more.hidden = !Number(sel.value);
    toast("Guardado");
  });
  return h("section", { class: "card" },
    intro("Descanso entre series", "Una cuenta atrás encima de las pestañas. Opcional: puedes alargarla, saltarla o ignorarla. Se guarda en este dispositivo."),
    h("label", { class: "field" }, "Duración", sel),
    more);
}

// Android app only: the camera of "En directo", where its videos go and their quality.
function liveVideoCard() {
  const s = liveSettings();
  const choice = (label, options, value, onchange) => {
    const sel = h("select", {}, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t)));
    sel.addEventListener("change", () => { onchange(sel.value); toast("Guardado"); });
    return h("label", { class: "field" }, label, sel);
  };
  const lens = choice("Cámara", LENSES, s.lens, (v) => setLiveSettings({ lens: v }));
  const quality = h("div", { class: "stack", style: "gap:2px" },
    choice("Calidad del vídeo", QUALITIES.map(([k, t]) => [k, t]), s.quality, (v) => setLiveSettings({ quality: v })),
    h("span", { class: "muted small" }, "Para revisar un pino basta la media. La cámara del móvil graba a unos 90 MB por minuto."));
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
    intro("Vídeos en directo", "La cámara de «En directo» y sus vídeos. Se guarda en este dispositivo."),
    lens,
    h("label", { class: "field" }, "Guardar en", sel),
    other,
    quality);
}

// Android app only: every notification can be turned off.
function notificationsCard() {
  const r = reminderSettings();
  const time = h("input", { type: "time", value: r.time, "aria-label": "Hora del recordatorio", style: "max-width:140px" });
  const timeRow = h("label", { class: "field", style: "padding-left:28px" }, "Hora", time);
  timeRow.hidden = !r.on;
  const denied = () => toast("Libreta no puede avisar: permite sus notificaciones en los ajustes del móvil");
  time.addEventListener("change", async () => {
    if (!time.value) return;
    if (await setReminderSettings({ time: time.value })) toast(`Te lo recordaré a las ${time.value}`); else denied();
  });
  return h("section", { class: "card" },
    intro("Notificaciones", "Avisos de la app aunque esté cerrada o el móvil bloqueado."),
    check("Recordatorio del entreno del día", r.on, async (on, box) => {
      timeRow.hidden = !on;
      const ok = await setReminderSettings({ on });
      if (on && !ok) { denied(); box.checked = false; timeRow.hidden = true; await setReminderSettings({ on: false }); return; }
      toast(on ? `Te lo recordaré a las ${time.value}, los días que toque entrenar` : "Recordatorio desactivado");
    }, "Los días con entreno en la rutina; no si ya has entrenado o lo marcaste como descanso."),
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
    h("div", {},
      h("h2", {}, "Servidor"),
      h("p", { class: "muted small", style: "margin:4px 0 0" }, "Dónde se guardan los entrenos. Con Tailscale activo en el móvil.")),
    h("label", { class: "field" }, "Dirección", input),
    h("button", { onclick: save }, "Guardar"),
    versionRow());
}

// The installed version, and whether the server has a newer one (npm run publish).
function versionRow() {
  const label = h("span", { class: "muted small" }, "Versión …");
  appVersion().then((v) => { label.textContent = v ? `Versión ${v.name}` : ""; });
  const row = h("div", { class: "row between", style: "border-top:1px solid var(--border);padding-top:10px" }, label);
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
  // a row of buttons, one pressed: [value, label] pairs, the current value, what to call
  const seg = (label, options, current, set) => {
    const el = h("div", { class: "seg", role: "group", "aria-label": label }, options.map(([v, t]) => h("button", {
      class: current === v ? "on" : "", "aria-pressed": String(current === v),
      onclick: (e) => {
        set(v);
        for (const b of el.children) { const on = b === e.currentTarget; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
      },
    }, t)));
    return el;
  };
  const themeSeg = seg("Tema", [["auto", "Automático"], ["light", "Claro"], ["dark", "Oscuro"]], getTheme(), setTheme);
  const paletteSeg = seg("Colores", [["classic", "Clásico"], ["steel", "Acero naranja"], ["steel-blue", "Acero azul"]],
    getPalette(), setPalette);
  return [
    // the title is in the top bar, next to the arrow back
    h("section", { class: "card" },
      h("div", {},
        h("h2", {}, "Tema"),
        h("p", { class: "muted small", style: "margin:4px 0 0" }, "Automático sigue el modo claro u oscuro del móvil. Se guarda en este dispositivo.")),
      themeSeg,
      h("div", { class: "muted small", style: "margin-top:4px" }, "Colores"),
      paletteSeg),
    // Deloads come with the blocks: a block ends in its deload week; with no block, none
    // is planned (a single workout can still be marked a deload with its switch).
    blocks && blocksCard(blocks),
    entryCard(),
    s && h("section", { class: "card" },
      intro("Pesos", "Lo que suman − y + al apuntar, y a lo que se redondean los pesos que sugiere la app (subir peso, descargas)."),
      sel("Saltos de peso", "weight_step",
        [[1, "1 kg"], [1.25, "1,25 kg"], [2.5, "2,5 kg"], [5, "5 kg"]], s.weight_step)),
    restCard(),
    isNative ? notificationsCard() : null,
    isNative ? liveVideoCard() : null,
    isNative ? serverCard() : null,
  ];
}

function blocksCard(blocks) {
  const now = trainingNow(blocks, todayISO());
  return h("section", { class: "card" },
    intro("Bloques y descargas", "Unas semanas con un objetivo que terminan en su semana de descarga: la app la planifica por ti. Sin bloque no hay descargas programadas; aun así, puedes marcar un entreno como descarga desde el propio entreno."),
    h("div", { class: "block-now" }, h("strong", {}, now.title), h("span", { class: "muted small" }, now.detail)),
    h("a", { class: "btn block", href: "#/bloques" }, "Bloques ›"));
}
