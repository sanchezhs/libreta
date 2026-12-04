// "Analizar vídeo": log a static skill (handstand…) from a video of the session.
// The video is analysed on the phone (MediaPipe) and never uploaded. Each hold the
// detector finds becomes a set of the exercise (seconds) and a skill hold with its
// angles (Progress → skill card). Analysing the same video again updates, not duplicates.
import * as nav from "../nav.js";
import { api, flush, getDraft, h, isFilled, OfflineError, putDraft, queueDel, queuePut, sheet, toast } from "../lib.js";
import { SKILLS, fmt, variantName } from "../skills.js";
import { makeTrack } from "../analysis/pose.js";

const stemOf = (name) => name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 80);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Skills that can be logged from video, as "skill/variant" choices. */
const choices = () => Object.entries(SKILLS).filter(([, sk]) => sk.detector)
  .flatMap(([slug, sk]) => Object.keys(sk.variants).map((v) => ({ skill: slug, variant: v, label: variantName(sk, v) })));

/** Link an exercise to a skill (it becomes "logged from video"). */
async function linkExercise(w, ex, skill, variant) {
  await api(`/api/exercises/${ex.id}`, { method: "PATCH", body: { skill, skill_variant: variant } });
  Object.assign(ex, { skill, skill_variant: variant, kind: "time" });
  const draft = getDraft(w.id);
  const dex = draft?.exercises.find((e) => e.id === ex.id);
  if (dex) { Object.assign(dex, { skill, skill_variant: variant, kind: "time" }); putDraft(draft); }
}

export function openVideoAnalysis(w, ex) {
  const body = h("div", { class: "stack", style: "gap:12px" });
  let ctl = null, vid = null;
  const close = sheet(() => [h("h2", {}, ex.name), body], { label: `Analizar vídeo: ${ex.name}` });
  close.closed.then(() => { ctl?.abort(); vid?.close(); });
  // A tap outside must not throw away an analysis in progress or its results.
  document.getElementById("sheet").onclick = null;

  const show = (...nodes) => body.replaceChildren(...nodes.filter(Boolean));

  // ---- step 0: which skill is this exercise (once) ----
  const askLink = () => show(
    h("p", { class: "muted small", style: "margin:0" }, "¿Qué estás grabando en este ejercicio? Se recordará para la próxima vez."),
    ...choices().map((c) => h("button", {
      class: `block${c.skill === ex.skill && c.variant === ex.skill_variant ? " primary" : ""}`,
      onclick: async () => {
        try { await linkExercise(w, ex, c.skill, c.variant); }
        catch (e) { toast(e instanceof OfflineError ? "Sin conexión: esto necesita internet." : e.message); return; }
        pick();
      },
    }, c.label)));

  // ---- step 1: choose the video ----
  const pick = () => {
    const sk = SKILLS[ex.skill];
    const input = h("input", { type: "file", accept: "video/*", hidden: true,
      onchange: () => input.files[0] && analyse(input.files[0]) });
    show(
      h("div", { class: "row between" },
        h("span", {}, h("strong", {}, variantName(sk, ex.skill_variant))),
        h("button", { class: "ghost small", onclick: askLink }, "Cambiar")),
      h("p", { class: "muted small", style: "margin:0" }, sk.filming),
      h("p", { class: "muted small", style: "margin:0" }, "El vídeo se analiza en el móvil y no se sube: solo se guardan los tiempos y los ángulos."),
      input,
      h("button", { class: "primary block", autofocus: true, onclick: () => input.click() }, "Elegir vídeo"));
  };

  // ---- step 2: analyse it ----
  const analyse = async (file) => {
    const bar = h("progress", { max: 1, value: 0, class: "vid-progress" });
    const label = h("div", { class: "muted small" }, "Cargando el modelo (la primera vez tarda un poco)…");
    ctl = new AbortController();
    show(h("strong", {}, file.name), bar, label,
      h("p", { class: "muted small", style: "margin:0" }, "Deja la app abierta y la pantalla encendida mientras analiza; arriba ves el tiempo que queda."),
      h("button", { class: "block", onclick: () => close() }, "Cancelar"));
    let holds;
    try {
      const [{ openVideo }, detector] = await Promise.all([import("/static/lab/video.js"), SKILLS[ex.skill].detector()]);
      vid = await openVideo(file);
      const t0 = Date.now();
      const frames = await vid.poses({
        signal: ctl.signal,
        onProgress: (p) => {
          bar.value = p;
          const left = p > 0.05 ? Math.round(((Date.now() - t0) / p) * (1 - p) / 1000) : null;
          label.textContent = `Analizando… ${Math.round(p * 100)} %${left != null ? ` · quedan ~${left < 60 ? `${left} s` : `${Math.round(left / 60)} min`}` : ""}`;
        },
      });
      holds = detector.detectHolds(frames);
      // the skeleton of each hold, to review it later (Progreso → the hold)
      for (const hd of holds) hd.pose = makeTrack(frames, hd.start, hd.end, { side: hd.side, duration: vid.duration });
      label.textContent = "Preparando las imágenes…";
      for (const hd of holds) hd.thumb = await vid.thumb((hd.start + hd.end) / 2);
    } catch (e) {
      if (e.name === "AbortError") return;
      show(h("p", {}, `No se pudo analizar: ${e.message}`), h("button", { class: "block", onclick: pick }, "Probar otro vídeo"));
      return;
    }
    results(file, holds);
  };

  // ---- step 3: review and save ----
  const results = (file, holds) => {
    const sk = SKILLS[ex.skill];
    if (!holds.length) {
      show(h("p", {}, "No encontré ningún aguante en este vídeo."),
        h("p", { class: "muted small", style: "margin:0" }, `Cuenta desde ~1,5 s con las piernas juntas arriba. ${sk.filming}`),
        h("button", { class: "block", onclick: pick }, "Probar otro vídeo"));
      return;
    }
    const rows = holds.map((hd) => {
      hd.keep = true; hd.variant = ex.skill_variant;
      const box = h("input", { type: "checkbox", checked: true, "aria-label": `Guardar el aguante de ${fmt.sec(hd.seconds)}`,
        onchange: () => { hd.keep = box.checked; update(); } });
      const sel = h("select", { "aria-label": "Tipo", onchange: () => { hd.variant = sel.value; } },
        Object.entries(sk.variants).map(([v, V]) => h("option", { value: v, selected: v === hd.variant }, V.label)));
      return h("label", { class: "vid-hold" },
        box,
        h("img", { src: hd.thumb, alt: "", class: "vid-thumb" }),
        h("div", { class: "stack", style: "gap:2px" },
          h("strong", { class: "num" }, fmt.sec(hd.seconds)),
          h("span", { class: "muted small" }, `en el vídeo ${clock(hd.start)}–${clock(hd.end)}`),
          sel));
    });
    const saveBtn = h("button", { class: "primary", onclick: () => save(file, holds, saveBtn) });
    const update = () => {
      const n = holds.filter((hd) => hd.keep).length;
      saveBtn.textContent = n ? `Guardar ${n === 1 ? "1 serie" : `${n} series`}` : "Nada que guardar";
      saveBtn.disabled = !n;
    };
    update();
    show(h("p", { style: "margin:0" }, `${holds.length === 1 ? "1 aguante" : `${holds.length} aguantes`} en el vídeo.`),
      h("p", { class: "muted small", style: "margin:0" }, "Desmarca los que no quieras guardar (por ejemplo, un intento que no cuenta)."),
      ...rows,
      h("div", { class: "dlg-actions" }, h("button", { onclick: () => close() }, "Cancelar"), saveBtn));
  };

  const save = async (file, holds, btn) => {
    const keep = holds.filter((hd) => hd.keep);
    const stem = stemOf(file.name);
    btn.disabled = true;
    try {
      await api("/api/holds", { method: "POST", body: { holds: keep.map((hd) => ({
        id: `${stem}#${hd.start.toFixed(1)}`, date: w.date, skill: ex.skill, variant: hd.variant,
        seconds: hd.seconds, video: stem, start_s: hd.start, end_s: hd.end, metrics: hd.metrics, pose: hd.pose,
      })) } });
    } catch (e) {
      btn.disabled = false;
      toast(e instanceof OfflineError ? "Sin conexión: guardar el análisis necesita internet." : e.message);
      return;
    }
    // Sets: one per hold, with an id derived from the video and the second it starts, so
    // analysing the same video again updates them. Empty rows of this exercise go away.
    for (const s of ex.sets.filter((s) => !isFilled(s))) queueDel(s.id);
    const filled = ex.sets.filter(isFilled);
    let pos = Math.max(-1, ...filled.map((s) => s.position));
    for (const hd of keep) {
      const id = `v:${w.id.slice(0, 8)}:${stem}#${hd.start.toFixed(1)}`;
      const prev = filled.find((s) => s.id === id);
      queuePut(id, { workout_id: w.id, exercise_id: ex.id, position: prev ? prev.position : ++pos,
        reps: null, seconds: Math.round(hd.seconds), weight_kg: prev?.weight_kg ?? null });
    }
    await flush();
    toast(`${keep.length === 1 ? "1 serie guardada" : `${keep.length} series guardadas`} desde el vídeo`);
    await close();
    nav.refresh();
  };

  if (ex.skill && SKILLS[ex.skill]?.detector) pick(); else askLink();
}

