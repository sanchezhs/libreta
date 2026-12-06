// One exercise of a workout: its sets (reps × kg, or time × kg), "last time", the
// ↑/↓ against it, the stopwatch or the video analysis, delete with undo, and its menu.
import * as nav from "../nav.js";
import { h } from "../dom.js";
import { sheet, toast } from "../ui.js";
import { fmtDay, fmtDur, fmtKg, fmtSets, isFilled, parseDur, parseNum, parseTargets, unitOf } from "../format.js";
import { api, OfflineError, uuid } from "../api.js";
import { flush, getDraft, putDraft, queueDel, queuePut } from "../offline.js";
import { openTimer } from "../timer.js";
import { autoRest } from "../rest.js";
import { SKILLS } from "../skills.js";

/** The skill variant of a video set ({ label, short }), if any. */
const variantOf = (ex, s) => (s.variant ? SKILLS[ex.skill]?.variants[s.variant] : null);
/** Sets grouped by type, in order of first appearance: [[label or "", sets]]. */
function byType(ex, sets) {
  const groups = new Map();
  for (const s of sets) {
    const k = s.variant ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  if (groups.size < 2 && !sets[0]?.variant) return [["", sets]];
  return [...groups].map(([k, g]) => [k ? `${variantOf(ex, g[0])?.short || k}:` : "", g]);
}

// ---- comparing with last time ----
// A set "scores" by what matters for its kind: seconds for timed sets, estimated 1RM
// (Epley) when both have weight, reps when neither does. Mixed (weight now, none
// before) isn't comparable: no arrow rather than a misleading one.
export function compareSets(s, ref, timed) {
  if (!ref || !isFilled(s)) return 0;
  if (timed) return s.seconds == null || ref.seconds == null ? 0 : Math.sign(s.seconds - ref.seconds);
  if (s.reps == null || ref.reps == null) return 0;
  const kg = s.weight_kg || 0, rkg = ref.weight_kg || 0;
  if (kg > 0 && rkg > 0) {
    const a = kg * (1 + s.reps / 30), b = rkg * (1 + ref.reps / 30);
    return Math.abs(a - b) < 0.05 ? 0 : Math.sign(a - b);
  }
  return kg === 0 && rkg === 0 ? Math.sign(s.reps - ref.reps) : 0;
}
// The set to compare with: the same position last time, counting only sets of the
// same type (a free handstand isn't compared with one against the wall).
const sameType = (a, b) => (a.variant ?? null) === (b.variant ?? null);
export const refSet = (ex, s) => {
  const i = ex.sets.filter((x) => sameType(x, s)).indexOf(s);
  return i < 0 ? undefined : ex.last?.sets?.filter((x) => sameType(x, s))[i];
};
export const comparable = (w, ex) => !w.is_deload && ex.last?.sets?.length;

export function exerciseCard(w, ex, timers) {
  const timed = ex.kind === "time";
  const video = timed && !!SKILLS[ex.skill];   // its sets name their type: "Libre ›" (wider column)
  const list = h("div", { class: `sets${timed ? " timed" : ""}${video ? " video" : ""}` });
  const card = h("section", { class: "card" });

  const goal = ex.target_reps ? (timed ? targetTime(ex.target_reps) : `${ex.target_reps} reps`) : null;
  const target = ex.target_sets && ex.target_reps ? `${ex.target_sets} × ${timed ? goal : ex.target_reps}`
    : ex.target_sets ? `${ex.target_sets} series` : goal;
  // [ Name               (Reps|Tiempo) ]
  // [ Objetivo 3 × 8-10                ]
  const head = h("div", { class: "ex-head" },
    h("div", { class: "ex-title" },
      h("a", { href: `#/ejercicio/${ex.id}` }, ex.name),
      target ? h("div", { class: "muted small" }, `Objetivo ${target}`) : null),
    h("button", { class: "icon ghost ex-menu", "aria-label": `Opciones de ${ex.name}`, onclick: () => exerciseMenu(w, ex) }, "⋯"));
  card.append(head);

  if (ex.suggestion && ex.suggestion.sets.length) {
    card.append(h("div", { class: "hint deload" },
      h("strong", {}, "Descarga: "), h("span", { class: "num" }, fmtSets(ex.suggestion.sets), unitOf(ex.suggestion.sets)),
      h("div", { class: "small" }, timed ? `Menos series que el ${fmtDay(ex.suggestion.from_date)}, último entreno normal. Sin llegar al límite.`
        : `Menos series que el ${fmtDay(ex.suggestion.from_date)}, último entreno normal. Deja ${ex.suggestion.rir} reps en recámara.`)));
  } else if (ex.last) {
    card.append(h("div", { class: "hint" },
      h("span", { class: "muted" }, `Última vez (${fmtDay(ex.last.date)}): `),
      ...byType(ex, ex.last.sets).map(([label, sets], k) => h("span", { class: "num" },
        k ? " · " : "", label ? `${label} ` : "", fmtSets(sets), unitOf(sets)))));
  }

  const labels = h("div", { class: `set-labels${timed ? " timed" : ""}${video ? " video" : ""}` }, h("span"), h("span", {}, timed ? "tiempo" : "reps"),
    h("span", { class: "x" }, "×"), h("span", {}, "kg"), timed ? h("span") : null, h("span"));
  const refreshTrends = () => { for (const row of list.children) row._trend?.(); };   // positions shift after a delete
  const renumber = () => {
    [...list.children].forEach((row, i) => { row.querySelector(".n").textContent = i + 1; });
    labels.hidden = !list.children.length;
  };

  const save = (s) => queuePut(s.id, {
    workout_id: w.id, exercise_id: ex.id, position: s.position, reps: s.reps, seconds: s.seconds ?? null, weight_kg: s.weight_kg,
  });

  const addRow = (s, focus) => {
    // Normal exercises: reps × kg. Timed ones: time × kg, where the time is typed
    // ("45", "1:30") or measured with the stopwatch (▶).
    const reps = timed
      ? h("input", {
          type: "text", inputmode: "decimal", "aria-label": "Tiempo (segundos o min:seg)", placeholder: "seg",
          value: fmtDur(s.seconds), enterkeyhint: "next",
        })
      : h("input", {
          type: "text", inputmode: "numeric", pattern: "[0-9]*", "aria-label": "Repeticiones",
          value: s.reps ?? "", enterkeyhint: "next",
        });
    const kg = h("input", {
      type: "text", inputmode: "decimal", "aria-label": "Kilos", value: fmtKg(s.weight_kg), enterkeyhint: "done",
    });
    const trend = h("span", { class: "trend" });
    const showTrend = () => {
      const c = comparable(w, ex) ? compareSets(s, refSet(ex, s), timed) : 0;
      trend.textContent = c > 0 ? "↑" : c < 0 ? "↓" : "";
      trend.className = `trend${c > 0 ? " up" : c < 0 ? " down" : ""}`;
      trend.setAttribute("aria-label", c > 0 ? "mejor que la última vez" : c < 0 ? "peor que la última vez" : "");
    };
    const onChange = () => {
      if (timed) {
        s.seconds = parseDur(reps.value);
        s.reps = null;
      } else {
        const r = parseNum(reps.value);
        s.reps = r == null ? null : Math.max(0, Math.round(r));
      }
      s.weight_kg = parseNum(kg.value);
      save(s);
      showTrend();
    };
    reps.addEventListener("input", onChange);
    kg.addEventListener("input", onChange);
    // Logging the latest set (typed and left the field) starts the rest, if wanted.
    // Correcting an earlier set doesn't.
    const logged = () => { if (w.status === "open" && isFilled(s) && ex.sets.at(-1) === s) autoRest(ex.name); };
    reps.addEventListener("change", logged);
    kg.addEventListener("change", logged);
    // "90" typed becomes "1:30" when you leave the field, so you see what was understood.
    if (timed) reps.addEventListener("blur", () => { if (s.seconds != null) reps.value = fmtDur(s.seconds); });
    reps.addEventListener("keydown", (e) => { if (e.key === "Enter") kg.focus(); });
    kg.addEventListener("keydown", (e) => { if (e.key === "Enter") kg.blur(); });
    reps.addEventListener("focus", () => reps.select());
    kg.addEventListener("focus", () => kg.select());

    const timeIt = (resume) => {
      const i = ex.sets.indexOf(s);
      const prev = ex.sets[i - 1]?.seconds ?? ex.last?.sets?.[i]?.seconds ?? ex.last?.sets?.at(-1)?.seconds;
      openTimer({
        name: ex.name, setNo: i + 1, targets: parseTargets(ex.target_reps), targetText: goal, prev, resume,
        key: { workout_id: w.id, set_id: s.id },
        onSave: (secs) => {
          if (!ex.sets.includes(s)) return;  // the set was deleted meanwhile
          s.seconds = secs; s.reps = null;
          reps.value = fmtDur(secs);
          save(s); showTrend();
          toast(`${fmtDur(secs)} guardado en la serie ${ex.sets.indexOf(s) + 1}`);
          if (w.status === "open") autoRest(ex.name);
        },
      });
    };
    if (timed) timers.set(s.id, timeIt);

    const row = h("div", { class: "set" },
      h("span", { class: "n-cell" }, h("span", { class: "n" }), trend),
      reps, h("span", { class: "x" }, "×"), kg,
      // sets logged from a video open their hold (skeleton / video); the rest, the stopwatch
      s.id.startsWith("v:")
        ? h("a", { class: "set-review", href: `#/aguante/${encodeURIComponent(s.id.split(":").slice(2).join(":"))}`,
          "aria-label": `Revisar este aguante${s.variant ? ` (${variantOf(ex, s)?.label.toLowerCase() || s.variant})` : ""}` },
          variantOf(ex, s)?.short || "Ver", " ›")
        : timed ? h("button", { class: "icon ghost set-timer", "aria-label": "Cronometrar esta serie", onclick: () => timeIt() }, "▶") : null,
      h("button", {
        class: "icon ghost set-del", "aria-label": "Borrar serie",
        onclick: () => {
          // Gone from the screen at once; really deleted only if not undone in 5 s
          // (or when the app goes to the background), so a stray tap costs nothing.
          const at = ex.sets.indexOf(s), next = row.nextSibling;
          ex.sets = ex.sets.filter((x) => x !== s);
          row.remove(); renumber(); refreshTrends();
          const commit = () => { document.removeEventListener("visibilitychange", onHide); queueDel(s.id); timers.delete(s.id); };
          const onHide = () => { if (document.hidden) t.dismiss(); };
          const t = toast(`Serie ${at + 1} borrada`, {
            action: "Deshacer", onTimeout: commit,
            onAction: () => {
              document.removeEventListener("visibilitychange", onHide);
              ex.sets.splice(at, 0, s);
              list.insertBefore(row, next && next.parentNode === list ? next : null);
              renumber(); refreshTrends();
            },
          });
          document.addEventListener("visibilitychange", onHide);
        },
      }, "✕"));
    row._trend = showTrend;
    list.append(row);
    renumber(); showTrend();
    if (focus) reps.focus();
  };

  for (const s of ex.sets) addRow(s, false);

  const addBtn = h("button", {
    class: "block", onclick: () => {
      const i = ex.sets.length;
      const prev = ex.sets.at(-1);
      const ref = prev
        || ex.suggestion?.sets?.[i] || ex.suggestion?.sets?.at(-1)
        || ex.last?.sets?.[i] || ex.last?.sets?.at(-1);
      const s = {
        id: uuid(),
        position: (prev?.position ?? -1) + 1,
        reps: timed ? null : ref?.reps ?? null,
        seconds: timed ? ref?.seconds ?? null : null,
        weight_kg: ref?.weight_kg ?? null,
      };
      ex.sets.push(s);
      save(s);
      // "+ Serie" with values copied from the last one is how most sets get logged.
      // Not for timed ones: there it comes before the hold, and saving the stopwatch
      // starts the rest instead.
      if (w.status === "open" && !timed && isFilled(s)) autoRest(ex.name);
      // A timed set starts empty-handed only if there is nothing to copy; the
      // keyboard doesn't pop up for it, since you may want the stopwatch instead.
      addRow(s, !timed && s.reps == null);
    },
  }, "+ Serie");

  // Static skills (handstand…) are logged from a video of the session by default;
  // typing or timing a set by hand still works for days without video.
  const fromVideo = timed && SKILLS[ex.skill]?.detector;
  const videoBtn = timed ? h("button", {
    class: fromVideo ? "primary block" : "ghost small",
    onclick: async () => (await import("./video-analysis.js")).openVideoAnalysis(w, ex),
  }, fromVideo ? "Analizar vídeos" : "Registrar con vídeo") : null;
  if (fromVideo) addBtn.className = "ghost block";

  card.append(labels, list, ...(fromVideo ? [videoBtn, addBtn] : [addBtn, videoBtn].filter(Boolean)));
  labels.hidden = !ex.sets.length;
  return card;
}

/** Settings of an exercise you rarely change: how it's measured, its history. */
function exerciseMenu(w, ex) {
  const kind = ex.kind === "time" ? "time" : "reps";
  sheet((close) => [
    h("h2", {}, ex.name),
    h("div", { class: "field" }, "Se mide en",
      h("div", { class: "seg kind-seg", role: "group", "aria-label": `${ex.name}: se mide en` },
        [["reps", "Repeticiones"], ["time", "Tiempo"]].map(([k, label]) => h("button", {
          class: k === kind ? "on" : "", "aria-pressed": String(k === kind),
          onclick: async () => { await close(); if (k !== kind) changeKind(w, ex, k); },
        }, label))),
      h("span", { class: "muted small" }, "Cambia el ejercicio en la rutina y en todos los entrenos.")),
    h("button", { class: "block", onclick: () => close(`#/ejercicio/${ex.id}`) }, "Ver su historial"),
  ], { label: `Opciones de ${ex.name}` });
}

// Reps <-> time. The type belongs to the exercise, so this changes it in the routine
// and in every workout. Sets already written in this workout move to the other field
// (30 reps -> 0:30), which is what you want when you typed a hold into "reps".
async function changeKind(w, ex, kind) {
  await flush();
  try {
    await api(`/api/exercises/${ex.id}`, { method: "PATCH", body: { kind } });
  } catch (e) {
    toast(e instanceof OfflineError ? "Sin conexión: cambiar el tipo necesita internet." : e.message);
    return;
  }
  let moved = 0;
  for (const s of ex.sets) {
    const value = kind === "time" ? s.reps : s.seconds;
    if (value != null) moved++;
    queuePut(s.id, {
      workout_id: w.id, exercise_id: ex.id, position: s.position, weight_kg: s.weight_kg,
      reps: kind === "time" ? null : value, seconds: kind === "time" ? value : null,
    });
  }
  const draft = getDraft(w.id);
  const dex = draft?.exercises.find((e) => e.id === ex.id);
  if (dex) { dex.kind = kind; putDraft(draft); }
  await flush();
  toast(kind === "time"
    ? `${ex.name} se mide en tiempo${moved ? ` · ${moved === 1 ? "1 serie pasada" : `${moved} series pasadas`} a segundos` : ""}`
    : `${ex.name} se mide en repeticiones`);
  nav.refresh();
}

// "30-45s" -> "0:30-0:45"; text that isn't a time is shown as written.
function targetTime(t) {
  const xs = parseTargets(t);
  return xs.length ? xs.map(fmtDur).join("-") : t;
}
