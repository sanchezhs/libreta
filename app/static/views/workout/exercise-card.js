// One exercise of a workout: its sets (reps × kg, or time × kg), "last time", the
// ↑/↓ against it, the stopwatch or the video analysis, delete with undo, and its menu.
// It wires features together: set entry (copy, several at once, the pad), records
// (↑ and the new-best moment), rest, haptics, and "hecho" (folds the card).
// Every change to its sets fires a "sets" event on the card, for the session header.
import * as nav from "../../core/nav.js";
import { h } from "../../core/dom.js";
import { sheet, toast } from "../../ui/overlays.js";
import { fmtDay, fmtDur, fmtKg, fmtSets, isFilled, parseDur, parseNum, parseTargets, unitOf } from "../../core/format.js";
import { api, OfflineError, uuid } from "../../data/api.js";
import { flush, queueDel, queuePut } from "../../data/queue.js";
import { getDraft, putDraft } from "../../data/drafts.js";
import { openTimer } from "../../features/workout/stopwatch/stopwatch.js";
import { autoRest } from "../../features/workout/rest/rest.js";
import { SKILLS } from "../../features/skills/skills.js";
import { nativePose } from "../../features/skills/analysis/engine.js";
import { beatsLastBest, comparable, compareSets, refSet } from "../../features/workout/records/logic.js";
import { changingField, nextValues, step } from "../../features/workout/sets/logic.js";
import { openQuickAdd } from "../../features/workout/sets/quick-add.js";
import { setEntrySettings } from "../../features/workout/sets/settings.js";
import { usePad } from "../../ui/numpad.js";
import { haptic } from "../../platform/haptics.js";
import { fmtProgress, fmtRepsRange } from "../../features/blocks/logic.js";
import { icon } from "../../ui/icons.js";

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

/** opts: { timers (set id → open its stopwatch), weightStep, done, onDone(on) } */
export function exerciseCard(w, ex, { timers, weightStep = 2.5, done = false, onDone }) {
  const timed = ex.kind === "time";
  const pad = setEntrySettings().pad;
  const celebrated = new WeakSet();   // sets already celebrated as a new best
  const video = timed && !!SKILLS[ex.skill];   // its sets name their type: "Libre ›" (wider column)
  const list = h("div", { class: `sets${timed ? " timed" : ""}${video ? " video" : ""}` });
  const card = h("section", { class: "card ex-card", "data-ex": ex.id });
  const changed = () => card.dispatchEvent(new CustomEvent("sets", { bubbles: true }));

  const goal = ex.target_reps ? (timed ? targetTime(ex.target_reps) : `${ex.target_reps} reps`) : null;
  const target = ex.target_sets && ex.target_reps ? `${ex.target_sets} × ${timed ? goal : ex.target_reps}`
    : ex.target_sets ? `${ex.target_sets} series` : goal;
  // [ Name               (Reps|Tiempo) ]
  // [ Objetivo 3 × 8-10                ]
  const head = h("div", { class: "ex-head" },
    h("div", { class: "ex-title" },
      h("a", { href: `#/ejercicio/${ex.id}` }, ex.name),
      target ? h("div", { class: "muted small" }, `Objetivo ${target}`) : null,
      fmtRepsRange(ex.reps_range) ? h("div", { class: "muted small ex-range" }, fmtRepsRange(ex.reps_range)) : null),
    h("div", { class: "ex-actions" },
      w.status === "open" && onDone ? h("button", {
        class: "icon ghost ex-done", "aria-pressed": String(done), "aria-label": `${ex.name}: hecho`, title: "Hecho: plegar la tarjeta",
        onclick: () => { haptic("done"); onDone(!done); },
      }, icon("check", 22)) : null,
      h("button", { class: "icon ghost ex-menu", "aria-label": `Opciones de ${ex.name}`, onclick: () => exerciseMenu(w, ex) }, icon("more", 22))));
  card.append(head);
  if (done) {
    // folded: what was done, in one line; ✓ again unfolds it
    const filled = ex.sets.filter(isFilled);
    card.classList.add("done");
    card.append(h("div", { class: "muted small num ex-folded" },
      filled.length ? [fmtSets(filled), unitOf(filled)] : "Sin series"));
    return card;
  }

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
  // the next weight for the top set (double progression in the block's or routine's range)
  const prog = ex.suggestion ? null : fmtProgress(ex.progress);
  if (prog) {
    card.append(h("div", { class: `hint progress${prog.up ? " up" : ""}` },
      h("strong", {}, prog.text), h("div", { class: "small" }, prog.detail)));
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
    reps.dataset.field = timed ? "seconds" : "reps";
    kg.dataset.field = "weight_kg";
    if (pad) {
      const no = () => ex.sets.indexOf(s) + 1;
      const nextInput = (input) => () => {
        const all = [...list.querySelectorAll("input")];
        return all[all.indexOf(input) + 1] || null;
      };
      usePad(reps, {
        kind: timed ? "time" : "int", label: () => `Serie ${no()} · ${timed ? "tiempo" : "reps"}`, next: nextInput(reps),
        step: (dir) => timed ? fmtDur(step(parseDur(reps.value), dir, "seconds")) : String(step(parseNum(reps.value), dir, "reps")),
      });
      usePad(kg, {
        kind: "decimal", label: () => `Serie ${no()} · kg`, next: nextInput(kg),
        step: (dir) => fmtKg(step(parseNum(kg.value), dir, "weight_kg", weightStep)),
      });
    }
    const trend = h("span", { class: "trend" });
    const showTrend = (quiet) => {
      const c = comparable(w, ex) ? compareSets(s, refSet(ex, s), timed) : 0;
      // the moment: a set typed now that beats everything of last time
      if (!quiet && !celebrated.has(s) && beatsLastBest(w, ex, s)) {
        celebrated.add(s);
        haptic("best");
        row.classList.add("best");
        row.addEventListener("animationend", () => row.classList.remove("best"), { once: true });
        toast("¡Mejor que todo lo de la última vez!", { duration: 2500 });
      }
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
      changed();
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
          save(s); showTrend(); changed();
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
        : timed ? h("button", { class: "icon ghost set-timer", "aria-label": "Cronometrar esta serie", onclick: () => timeIt() }, icon("play", 18)) : null,
      h("button", {
        class: "icon ghost set-del", "aria-label": "Borrar serie",
        onclick: () => {
          // Gone from the screen at once; really deleted only if not undone in 5 s
          // (or when the app goes to the background), so a stray tap costs nothing.
          const at = ex.sets.indexOf(s), next = row.nextSibling;
          haptic("delete");
          ex.sets = ex.sets.filter((x) => x !== s);
          row.remove(); renumber(); refreshTrends(); changed();
          const commit = () => { document.removeEventListener("visibilitychange", onHide); queueDel(s.id); timers.delete(s.id); };
          const onHide = () => { if (document.hidden) t.dismiss(); };
          const t = toast(`Serie ${at + 1} borrada`, {
            action: "Deshacer", onTimeout: commit,
            onAction: () => {
              document.removeEventListener("visibilitychange", onHide);
              haptic("undo");
              ex.sets.splice(at, 0, s);
              list.insertBefore(row, next && next.parentNode === list ? next : null);
              renumber(); refreshTrends(); changed();
            },
          });
          document.addEventListener("visibilitychange", onHide);
        },
      }, icon("close", 18)));
    row._trend = () => showTrend(true);
    list.append(row);
    renumber(); showTrend(true);
    if (focus) (focus === "weight_kg" ? kg : reps).focus();
  };

  for (const s of ex.sets) addRow(s, false);

  /** New sets with these values, saved and shown; the last one's field `focus` is focused. */
  const addSets = (values, count = 1, focus = null) => {
    for (let k = 0; k < count; k++) {
      const s = { id: uuid(), position: (ex.sets.at(-1)?.position ?? -1) + 1, ...values };
      ex.sets.push(s);
      save(s);
      addRow(s, k === count - 1 ? focus : null);
    }
    haptic("add");
    changed();
    // Logging sets starts the rest only if "Empezar solo" is on (off by default).
    // Not for timed ones: there "+ Serie" comes before the hold, and the stopwatch
    // starts the rest when it saves.
    if (w.status === "open" && !timed && isFilled(ex.sets.at(-1))) autoRest(ex.name);
  };

  // "+ Serie" copies the last set and puts you on the value that usually changes (with
  // the pad: one tap to correct it, none if it's right; with the system keyboard only
  // when there was nothing to copy). Timed sets aren't focused: you may want the stopwatch.
  const addBtn = h("button", {
    class: "block", onclick: () => {
      const values = nextValues(ex);
      const field = changingField(ex);
      addSets(values, 1, timed ? null : pad || values[field] == null ? field : null);
    },
  }, "+ Serie");
  const manyBtn = h("button", {
    class: "add-many", "aria-label": "Añadir varias series iguales", onclick: () => {
      const left = (ex.target_sets || 0) - ex.sets.filter(isFilled).length;
      openQuickAdd({
        name: ex.name, timed, values: nextValues(ex), count: left > 1 ? left : 3,
        onAdd: ({ count, reps, seconds, weight_kg }) => addSets({ reps, seconds, weight_kg }, count),
      });
    },
  }, "+ Varias");
  const addRowBtns = h("div", { class: "add-sets" }, addBtn, manyBtn);

  // Static skills (handstand…) are logged from a video of the session by default;
  // typing or timing a set by hand still works for days without video.
  const fromVideo = timed && SKILLS[ex.skill]?.detector;
  const videoBtn = timed ? h("button", {
    class: fromVideo ? "primary block" : "ghost small",
    onclick: async () => (await import("../../features/skills/video-analysis.js")).openVideoAnalysis(w, ex),
  }, fromVideo ? "Analizar vídeos" : "Registrar con vídeo") : null;
  if (fromVideo) addBtn.className = "ghost block";
  // In the app: count the holds live with the camera (and record the video)
  const liveBtn = fromVideo && nativePose() ? h("button", {
    class: "primary block",
    onclick: async () => (await import("../../features/skills/live-session.js")).openLive(w, ex),
  }, "En directo") : null;
  const videoRow = liveBtn ? h("div", { class: "video-row" }, liveBtn, videoBtn) : videoBtn;

  card.append(labels, list, ...(fromVideo ? [videoRow, addRowBtns] : [addRowBtns, videoBtn].filter(Boolean)));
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
