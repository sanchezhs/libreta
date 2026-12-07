// "Analizar vídeo": log a static skill (handstand…) from a video of the session.
// The video is analysed on the phone (MediaPipe: natively in the app, WASM in the
// browser, see analysis/engine.js) and never uploaded. Each hold the
// detector finds becomes a set of the exercise (seconds) and a skill hold with its
// angles (Progress → skill card). Analysing the same video again updates, not duplicates.
// With "Recortar en la galería" ticked (app only, off by default), saving also cuts each
// hold and each failed try into Movies/Libreta/<skill>/<type> (clips.js).
import * as nav from "../../core/nav.js";
import { h } from "../../core/dom.js";
import { sheet, toast } from "../../ui/overlays.js";
import { api, OfflineError } from "../../data/api.js";
import { getDraft, putDraft } from "../../data/drafts.js";
import { SKILLS, fmt, variantName } from "./skills.js";
import { makeTrack } from "./analysis/pose.js";
import { saveHolds } from "./save-holds.js";
import { chooseVideos, nativePose, openVideo } from "./analysis/engine.js";
import { clipJobs } from "./logic.js";
import { clipSettings, setClipSettings } from "./settings.js";
import { clipsSummary, makeClips } from "./clips.js";

export const stemOf = (name) => name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 80);
/** "7 intentos, 2 aguantes" */
const tries = (n, held) => `${n === 1 ? "1 intento" : `${n} intentos`}, ${held === 1 ? "1 aguante" : `${held} aguantes`}`;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Skills that can be logged from video: each one with its type detected per hold
 * (variant null), or always the same type. */
const choices = () => Object.entries(SKILLS).filter(([, sk]) => sk.detector)
  .flatMap(([slug, sk]) => [{ skill: slug, variant: null, label: `${sk.name} (el tipo se detecta solo)` },
    ...Object.keys(sk.variants).map((v) => ({ skill: slug, variant: v, label: `Siempre ${variantName(sk, v)}` }))]);
const exerciseLabel = (sk, variant) => (variant ? variantName(sk, variant) : `${sk.name} · el tipo se detecta solo`);

/** Link an exercise to a skill (it becomes "logged from video"). */
async function linkExercise(w, ex, skill, variant) {
  await api(`/api/exercises/${ex.id}`, { method: "PATCH", body: { skill, skill_variant: variant } });
  Object.assign(ex, { skill, skill_variant: variant, kind: "time" });
  const draft = getDraft(w.id);
  const dex = draft?.exercises.find((e) => e.id === ex.id);
  if (dex) { Object.assign(dex, { skill, skill_variant: variant, kind: "time" }); putDraft(draft); }
}

/**
 * Keep the screen on while analysing: if it turns off, the browser pauses the page and
 * the analysis stops. The lock is dropped when the app goes to the background, so it
 * is asked for again on coming back. Returns { release }.
 */
function keepScreenOn() {
  let lock = null, done = false;
  const take = async () => {
    if (done || document.hidden || !navigator.wakeLock) return;
    try { lock = await navigator.wakeLock.request("screen"); } catch {}
  };
  const onVis = () => { if (!document.hidden) take(); };
  document.addEventListener("visibilitychange", onVis);
  take();
  return { release() { done = true; document.removeEventListener("visibilitychange", onVis); lock?.release().catch(() => {}); } };
}

/**
 * The sheet for exercise `ex` of workout `w`. With `prepared` (videos already analysed,
 * e.g. by the live camera: [{ file: { name }, stem, holds, error }]) it opens on their
 * results, to review and save them.
 */
export function openVideoAnalysis(w, ex, { prepared = null } = {}) {
  const body = h("div", { class: "stack", style: "gap:12px" });
  let ctl = null, vid = null, clipBox = null;
  const close = sheet(() => [h("h2", {}, ex.name), body], { label: `Analizar vídeo: ${ex.name}` });
  close.closed.then(() => { ctl?.abort(); vid?.close(); });
  // A tap outside must not throw away an analysis in progress or its results.
  document.getElementById("sheet").onclick = null;

  const show = (...nodes) => body.replaceChildren(...nodes.filter(Boolean));

  // ---- step 0: which skill is this exercise (once) ----
  const askLink = () => show(
    h("p", { class: "muted small", style: "margin:0" }, "¿Qué estás grabando en este ejercicio? Se recordará para la próxima vez."),
    ...choices().map((c) => h("button", {
      class: `block${c.skill === ex.skill && c.variant === (ex.skill_variant ?? null) ? " primary" : ""}`,
      onclick: async () => {
        try { await linkExercise(w, ex, c.skill, c.variant); }
        catch (e) { toast(e instanceof OfflineError ? "Sin conexión: esto necesita internet." : e.message); return; }
        pick();
      },
    }, c.label)));

  // ---- step 1: choose the videos (one or several: all the clips of the session) ----
  const pick = () => {
    const sk = SKILLS[ex.skill];
    const input = h("input", { type: "file", accept: "video/*", multiple: true, hidden: true,
      onchange: () => input.files.length && analyse([...input.files]) });
    // the app's own picker gives files the native engine can read; the browser, an <input>
    const choose = async () => {
      const native = chooseVideos();
      if (!native) { input.click(); return; }
      try { const files = await native; if (files.length) analyse(files); }
      catch (e) { toast(e.message); }
    };
    show(
      h("div", { class: "row between" },
        h("span", {}, h("strong", {}, exerciseLabel(sk, ex.skill_variant))),
        h("button", { class: "ghost small", onclick: askLink }, "Cambiar")),
      h("p", { class: "muted small", style: "margin:0" }, sk.filming),
      h("p", { class: "muted small", style: "margin:0" }, "Puedes elegir varios vídeos a la vez. Se analizan en el móvil y no se suben: solo se guardan los tiempos, los ángulos y el esqueleto."),
      input,
      h("button", { class: "primary block", autofocus: true, onclick: choose }, "Elegir vídeos"));
  };

  // ---- step 2: analyse them, one after another ----
  const analyse = async (files) => {
    files.sort((a, b) => a.lastModified - b.lastModified);   // in the order they were filmed
    const n = files.length;
    const bar = h("progress", { max: 1, value: 0, class: "vid-progress" });
    const which = h("strong", {});
    const label = h("div", { class: "muted small" }, "Cargando el modelo (la primera vez tarda un poco)…");
    ctl = new AbortController();
    show(which, bar, label,
      nativePose() ? null
        : h("p", { class: "muted small", style: "margin:0" }, "La pantalla se queda encendida mientras analiza. No cambies de app: se pararía."),
      h("button", { class: "block", onclick: () => close() }, "Cancelar"));
    const videos = [];   // [{ file, stem, holds, error }]
    const awake = keepScreenOn();
    const t0 = Date.now();
    try {
      const detector = await SKILLS[ex.skill].detector();
      for (const [i, file] of files.entries()) {
        which.textContent = n > 1 ? `Vídeo ${i + 1} de ${n} · ${file.name}` : file.name;
        const v = { file, stem: stemOf(file.name), holds: [], attempts: null, error: null };
        videos.push(v);
        try {
          vid = await openVideo(file);
          const frames = await vid.poses({
            signal: ctl.signal,
            onProgress: (p) => {
              const all = (i + p) / n;   // assumes similar lengths: good enough for a rough time left
              bar.value = all;
              const left = all > 0.05 ? Math.round(((Date.now() - t0) / all) * (1 - all) / 1000) : null;
              label.textContent = `Analizando… ${Math.round(all * 100)} %${left != null ? ` · quedan ~${left < 60 ? `${left} s` : `${Math.round(left / 60)} min`}` : ""}`;
            },
          });
          v.holds = detector.detectHolds(frames);
          v.tries = detector.attempts?.(frames) ?? null;   // tries, held or not: [{ start, end }]
          v.attempts = v.tries?.length ?? null;
          v.duration = vid.duration;
          // the type of each hold: the exercise's if it has one, else what the hold looks like
          const auto = ex.skill_variant ? null : detector.classify?.(v.holds);
          v.holds.forEach((hd, k) => { hd.variant = ex.skill_variant || auto?.[k] || SKILLS[ex.skill].main; hd.auto = !!auto; });
          // the skeleton of each hold, to review it later (Progreso → the hold)
          for (const hd of v.holds) hd.pose = makeTrack(frames, hd.start, hd.end, { side: hd.side, duration: vid.duration });
          for (const hd of v.holds) hd.thumb = await vid.thumb((hd.start + hd.end) / 2);
        } catch (e) {
          if (e.name === "AbortError") throw e;
          v.error = e.message;   // one bad video (e.g. HEVC) doesn't stop the others
        } finally { vid?.close(); vid = null; }
      }
    } catch (e) {
      if (e.name === "AbortError") return;
      show(h("p", {}, `No se pudo analizar: ${e.message}`), h("button", { class: "block", onclick: pick }, "Probar otra vez"));
      return;
    } finally { awake.release(); }
    results(videos);
  };

  // ---- the clips: each hold and failed try as a video of its own in the gallery ----
  // Only in the app (it reads the video again by its uri); remembered for next time.
  const clipOption = (videos) => {
    clipBox = null;
    if (!nativePose() || !videos.some((v) => v.file?.uri && !v.error)) return null;
    const sw = clipBox = h("button", { type: "button", class: "switch", role: "switch",
      onclick: () => { setClipSettings({ on: !sw.checked }); paint(); } },
    h("span", { class: "switch-label" }, "Recortar en la galería"),
    h("span", { class: "switch-track", "aria-hidden": "true" }, h("span", { class: "switch-thumb" })));
    const paint = () => {
      sw.checked = clipSettings().on;
      sw.classList.toggle("on", sw.checked);
      sw.setAttribute("aria-checked", String(sw.checked));
    };
    paint();
    return h("div", { class: "vid-clips" }, sw,
      h("p", { class: "muted small", style: "margin:0" },
        `Cada aguante y cada fallo como un vídeo corto, en el álbum de ${SKILLS[ex.skill].name}. El original no se toca.`));
  };
  /** Cut the clips after saving, with a progress bar; resolves with the summary text or null. */
  const cutClips = async (videos) => {
    if (!clipBox?.checked) return null;
    const jobs = clipJobs(videos, SKILLS[ex.skill], w.date);
    if (!jobs.length) return null;
    const bar = h("progress", { max: 1, value: 0, class: "vid-progress" });
    const label = h("div", { class: "muted small" }, "");
    ctl = new AbortController();
    show(h("strong", {}, "Recortando en la galería"), bar, label,
      h("button", { class: "block", onclick: () => ctl.abort() }, "Parar"));
    const awake = keepScreenOn();
    try {
      const r = await makeClips(jobs, { signal: ctl.signal, onProgress: (i, n) => { bar.value = i / n; label.textContent = `${i} de ${n}`; } });
      if (r.failed.length) console.warn("clips that failed", r.failed);
      return clipsSummary(r) + (r.failed.length ? ` (${r.failed[0].error})` : "");
    } finally { awake.release(); }
  };

  // ---- step 3: review and save ----
  const results = (videos) => {
    const sk = SKILLS[ex.skill];
    const holds = videos.flatMap((v) => v.holds.map((hd) => Object.assign(hd, { stem: v.stem, keep: true })));
    const variantSelect = (value, label, onchange) => h("select", { "aria-label": label, onchange: (e) => onchange(e.target.value) },
      Object.entries(sk.variants).map(([v, V]) => h("option", { value: v, selected: v === value }, V.label)));
    const saveBtn = h("button", { class: "primary", onclick: () => save(holds, saveBtn, videos) });
    const update = () => {
      const k = holds.filter((hd) => hd.keep).length;
      saveBtn.textContent = k ? `Guardar ${k === 1 ? "1 serie" : `${k} series`}` : "Nada que guardar";
      saveBtn.disabled = !k;
    };
    const row = (hd) => {
      const box = h("input", { type: "checkbox", checked: true, "aria-label": `Guardar el aguante de ${fmt.sec(hd.seconds)}`,
        onchange: () => { hd.keep = box.checked; update(); } });
      const sel = hd.sel = variantSelect(hd.variant, "Tipo", (v) => { hd.variant = v; });
      return h("label", { class: "vid-hold" },
        box,
        hd.thumb ? h("img", { src: hd.thumb, alt: "", class: "vid-thumb" }) : h("span", { class: "vid-thumb" }),
        h("div", { class: "stack", style: "gap:2px" },
          h("strong", { class: "num" }, fmt.sec(hd.seconds)),
          h("span", { class: "muted small" }, `en el vídeo ${clock(hd.start)}–${clock(hd.end)}`),
          sel));
    };
    const many = videos.length > 1;
    // most videos are one type: change it once for all its holds
    const videoType = (v) => {
      const sel = variantSelect(v.holds[0].variant, `Tipo de todos los aguantes de ${v.file.name}`, (val) => {
        for (const hd of v.holds) { hd.variant = val; hd.sel.value = val; }
      });
      const same = v.holds.every((hd) => hd.variant === v.holds[0].variant);
      if (!same) sel.prepend(h("option", { value: "", selected: true, disabled: true }, "Varios"));
      return h("label", { class: "row small vid-type" }, h("span", { class: "muted" }, "Todo el vídeo:"), sel);
    };
    const sections = videos.flatMap((v) => [
      many || v.error || !v.holds.length ? h("div", { class: "vid-file" },
        h("strong", {}, v.file.name),
        h("span", { class: "muted small" }, v.error ? "No se pudo analizar"
          : v.holds.length ? (v.holds.length === 1 ? "1 aguante" : `${v.holds.length} aguantes`) : "Ningún aguante")) : null,
      v.error ? h("p", { class: "muted small", style: "margin:0" }, v.error.charAt(0).toUpperCase() + v.error.slice(1)) : null,
      many && v.attempts ? h("span", { class: "muted small" }, tries(v.attempts, v.holds.length)) : null,
      v.holds.length > 1 ? videoType(v) : null,
      ...v.holds.map(row),
    ]);
    const totalTries = videos.reduce((n, v) => n + (v.attempts || 0), 0);
    if (!holds.length) {
      // no hold, but tries: worth keeping for the success rate
      const keepTries = totalTries ? h("button", { class: "primary block", onclick: async (e) => {
        e.target.disabled = true;
        try { await saveHolds(w, ex, [], videos); }
        catch (err) { e.target.disabled = false; toast(err instanceof OfflineError ? "Sin conexión: guardar necesita internet." : err.message); return; }
        const clips = await cutClips(videos);
        toast(`${tries(totalTries, 0)} guardados${clips ? ` · ${clips}` : ""}`);
        await close();
      } }, `Guardar ${totalTries === 1 ? "el intento" : `los ${totalTries} intentos`}`) : null;
      show(...sections,
        totalTries ? h("p", { style: "margin:0" }, tries(totalTries, 0)) : null,
        totalTries ? clipOption(videos) : null,
        keepTries,
        h("p", { class: "muted small", style: "margin:0" }, `Un aguante cuenta desde ~1,5 s con las piernas juntas arriba. ${sk.filming}`),
        h("button", { class: "block", onclick: pick }, "Probar con otros vídeos"));
      return;
    }
    update();
    show(h("p", { style: "margin:0" }, `${holds.length === 1 ? "1 aguante" : `${holds.length} aguantes`}${many ? ` en ${videos.length} vídeos` : " en el vídeo"}${totalTries ? ` (${totalTries === 1 ? "1 intento" : `${totalTries} intentos`})` : ""}.`),
      h("p", { class: "muted small", style: "margin:0" }, "Desmarca los que no quieras guardar (por ejemplo, un intento que no cuenta).",
        holds.some((hd) => hd.auto) ? " El tipo (libre, pared…) se ha detectado solo: revísalo." : ""),
      ...sections,
      clipOption(videos),
      h("div", { class: "dlg-actions" }, h("button", { onclick: () => close() }, "Cancelar"), saveBtn));
  };

  const save = async (holds, btn, videos) => {
    const keep = holds.filter((hd) => hd.keep);
    btn.disabled = true;
    try { await saveHolds(w, ex, keep, videos); }
    catch (e) {
      btn.disabled = false;
      toast(e instanceof OfflineError ? "Sin conexión: guardar el análisis necesita internet." : e.message);
      return;
    }
    const clips = await cutClips(videos);
    toast(`${keep.length === 1 ? "1 serie guardada" : `${keep.length} series guardadas`} desde ${new Set(keep.map((hd) => hd.stem)).size > 1 ? "los vídeos" : "el vídeo"}${clips ? ` · ${clips}` : ""}`);
    await close();
    nav.refresh();
  };

  if (prepared) results(prepared);
  else if (ex.skill && SKILLS[ex.skill]?.detector) pick(); else askLink();
}

