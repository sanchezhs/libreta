// Review one hold: its skeleton frame by frame over the hold's clip (cut by the phone
// when it was analysed, kept by the server) or on its own. Live angles, the main angle
// along the hold, and the hold against your typical one. The player is the skills
// feature's (features/skills/player/); what to show comes from the skill's `review`
// entry in skills.js and its detector's frameMetrics().
import * as nav from "../core/nav.js";
import { h } from "../core/dom.js";
import { toast } from "../ui/overlays.js";
import { fmtDate } from "../core/format.js";
import { api, OfflineError } from "../data/api.js";
import { SKILLS, skillOf, variantName } from "../features/skills/skills.js";
import { median, trackFrames } from "../features/skills/analysis/pose.js";
import { createStage } from "../features/skills/player/stage.js";
import { createPlayer } from "../features/skills/player/player.js";

const DAY = 86400000;
const MODE_KEY = "libreta.review.mode";

const enc = (id) => encodeURIComponent(id);
const secs = (s) => `${(Math.round(s * 10) / 10).toLocaleString("es-ES")} s`;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const valueOf = (hd, key) => (key === "seconds" ? hd.seconds : hd.metrics?.[key] ?? null);

/** Your typical value: median of the same variant in the 4 weeks up to that day (other videos). */
function typical(all, hold, key) {
  const end = new Date(hold.date).getTime(), from = end - 27 * DAY;
  const vs = all.filter((x) => x.variant === hold.variant && x.video !== hold.video
    && new Date(x.date).getTime() >= from && new Date(x.date).getTime() <= end)
    .map((x) => valueOf(x, key)).filter((v) => v != null);
  return vs.length >= 3 ? median(vs) : null;
}

function summary(skill, spec, hold, all) {
  const anyRef = spec.summary.some((m) => m.better && typical(all, hold, m.key) != null);
  return h("section", { class: "card" },
    h("div", { class: "row between" },
      h("h2", { style: "margin:0" }, `Este aguante · ${secs(hold.seconds)}`),
      anyRef ? h("span", { class: "muted small" }, "vs. tu típico") : null),
    h("div", { class: "rv-sum" }, spec.summary.map((m) => {
      const v = valueOf(hold, m.key);
      const ref = m.better ? typical(all, hold, m.key) : null;
      const better = ref != null && v != null && (
        m.better === "higher" ? v > ref : m.better === "lower" ? v < ref : Math.abs(v) < Math.abs(ref));
      return h("div", { class: "rv-row" },
        h("span", {}, m.label),
        h("span", { class: "rv-v" }, v == null ? "—" : m.format(v)),
        h("span", { class: `rv-c${better ? " better" : ""}` },
          m.note || (ref == null ? "" : `${better ? "✓ " : ""}típico ${m.format(ref)}`)));
    })),
    anyRef ? h("p", { class: "muted small", style: "margin:0" },
      `Típico: la mediana de tus aguantes ${(skill.variants[hold.variant]?.label || hold.variant).toLowerCase()} de las 4 semanas hasta ese día.`) : null);
}

/** The hold's type, to correct it if the video analysis got it wrong. */
function typePicker(skill, hold) {
  const sel = h("select", {
    "aria-label": "Tipo de aguante",
    onchange: async () => {
      const prev = hold.variant;
      sel.disabled = true;
      try {
        await api(`/api/holds/${enc(hold.id)}`, { method: "PATCH", body: { variant: sel.value } });
      } catch (e) {
        sel.value = prev; sel.disabled = false;
        toast(e instanceof OfflineError ? "Sin conexión: cambiar el tipo necesita internet." : e.message);
        return;
      }
      toast(`Ahora es ${variantName(skill, sel.value)}`);
      nav.refresh();   // title, "tu típico" and the progress charts follow the new type
    },
  }, Object.entries(skill.variants).map(([v, V]) => h("option", { value: v, selected: v === hold.variant }, V.label)));
  return h("label", { class: "row small vid-type", style: "margin-top:8px" }, h("span", { class: "muted" }, "Tipo:"), sel);
}

/** The main angle along the hold (spec.chart), with the player's time on it: tap or drag to move. */
function angleChart(skill, spec, hold, frameMetrics, span, player) {
  const { clock } = player;
  const tl = h("canvas", { class: "rv-timeline", role: "slider", "aria-label": spec.chart.label,
    "aria-valuemin": String(clock.from), "aria-valuemax": String(clock.to) });
  const ctx = tl.getContext("2d");
  const series = trackFrames(hold.pose).map((f) => ({ tau: f.t - span.start, f }))
    .filter(({ tau, f }) => f.pts && tau >= -0.05 && tau <= span.length + 0.05)
    .map(({ tau, f }) => ({ tau, v: frameMetrics(f, hold.pose.side).values[spec.chart.key] }));
  const variantColor = skill.variants[hold.variant]?.color;
  function draw(t) {
    const r = tl.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!r.width) return;
    if (tl.width !== Math.round(r.width * dpr)) { tl.width = Math.round(r.width * dpr); tl.height = Math.round(r.height * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
    const W = r.width, H = r.height, M = spec.chart.range;
    const X = (tau) => ((tau - clock.from) / (clock.to - clock.from)) * W, Y = (d) => H / 2 - (Math.max(-M, Math.min(M, d)) / M) * (H / 2 - 4);
    ctx.fillStyle = css("--surface-2"); ctx.fillRect(X(0), 0, X(span.length) - X(0), H);
    ctx.strokeStyle = css("--border"); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(W, Y(0)); ctx.stroke();
    ctx.fillStyle = css("--muted"); ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "top"; ctx.fillText("0°", 2, Y(0) + 2);
    ctx.strokeStyle = variantColor?.startsWith("var(") ? css(variantColor.slice(4, -1)) : css("--s1");
    ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.beginPath();
    let last = null;   // gaps (frames without a pose) are left open
    for (const p of series) {
      if (last == null || p.tau - last > 0.35) ctx.moveTo(X(p.tau), Y(p.v)); else ctx.lineTo(X(p.tau), Y(p.v));
      last = p.tau;
    }
    ctx.stroke();
    ctx.strokeStyle = css("--text"); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(X(t), 0); ctx.lineTo(X(t), H); ctx.stroke();
    tl.setAttribute("aria-valuenow", t.toFixed(1));
  }
  player.onTick(draw);
  const fromPointer = (e) => { const r = tl.getBoundingClientRect(); clock.seek(clock.from + ((e.clientX - r.left) / r.width) * (clock.to - clock.from)); };
  tl.addEventListener("pointerdown", (e) => { clock.pause(); tl.setPointerCapture(e.pointerId); fromPointer(e); });
  tl.addEventListener("pointermove", (e) => { if (tl.hasPointerCapture(e.pointerId)) fromPointer(e); });
  return h("section", { class: "card" },
    h("div", { class: "row between" }, h("h2", { style: "margin:0" }, spec.chart.label), h("span", { class: "muted small" }, "toca para saltar")),
    tl,
    h("p", { class: "muted small", style: "margin:0" }, spec.chart.help));
}

export async function renderReview(id) {
  const hold = await api(`/api/holds/${enc(id)}`);
  const { holds: all } = await api(`/api/holds?skill=${enc(hold.skill)}`);
  const skill = skillOf(hold.skill, all);
  const spec = skill.review;
  const siblings = all.filter((x) => x.video && x.video === hold.video && x.date === hold.date)
    .sort((a, b) => a.start_s - b.start_s);

  const header = h("div", {},
    h("h1", { style: "margin:0" }, `${SKILLS[hold.skill] ? variantName(skill, hold.variant) : skill.name} · ${fmtDate(hold.date, { day: "numeric", month: "short" })}`),
    h("div", { class: "muted small" }, [hold.video, siblings.length > 1 ? `${siblings.length} aguantes en el vídeo` : null].filter(Boolean).join(" · ")),
    SKILLS[hold.skill] ? typePicker(skill, hold) : null);
  const chips = siblings.length > 1 ? h("div", { class: "rv-chips" }, siblings.map((x, i) => h("button", {
    class: x.id === hold.id ? "on" : "", "aria-pressed": String(x.id === hold.id),
    onclick: () => { if (x.id !== hold.id) nav.replace(`#/aguante/${enc(x.id)}`); },
  }, `${i + 1} · ${secs(x.seconds)}`))) : null;

  if (!hold.pose || !spec || !skill.detector) {
    return [header, chips, spec ? summary(skill, spec, hold, all) : null,
      h("p", { class: "muted small" }, "Este aguante se guardó sin el esqueleto, así que no se puede reproducir. Los que analices desde ahora sí.")]
      .filter(Boolean);
  }

  const { frameMetrics } = await skill.detector();
  const live = Object.fromEntries(spec.live.map((m) => [m.key, h("strong", {}, "–")]));
  const stage = createStage(hold, { frameMetrics, spec, onFrame: (values, held) => {
    for (const m of spec.live) live[m.key].textContent = held && values ? m.format(values[m.key]) : "–";
  } });
  const player = createPlayer([stage], { fps: hold.pose.fps });

  // ---- over the clip or the skeleton alone ----
  const modeBtns = { video: h("button", { disabled: !stage.hasClip, onclick: () => setMode("video", true) }, "Sobre el vídeo"),
    skeleton: h("button", { onclick: () => setMode("skeleton", true) }, "Solo esqueleto") };
  async function setMode(want, chosen = false) {
    if (chosen) sessionStorage.setItem(MODE_KEY, want);
    player.clock.pause();
    const got = await stage.setMode(want);
    if (want === "video" && got !== "video") toast("No se pudo cargar el clip de este aguante");
    for (const [k, b] of Object.entries(modeBtns)) { b.classList.toggle("on", k === got); b.setAttribute("aria-pressed", String(k === got)); }
    player.clock.redraw();
  }

  const view = [
    header, chips,
    h("div", { class: "seg rv-mode", role: "group", "aria-label": "Qué ver" }, modeBtns.video, modeBtns.skeleton),
    stage.hasClip ? null : h("p", { class: "muted small", style: "margin:0" },
      "El clip de este aguante aún no está en el servidor (el móvil lo sube cuando tiene conexión): de momento, solo el esqueleto."),
    stage.el,
    player.controls,
    h("div", { class: "rv-live" }, spec.live.map((m) => h("div", {}, h("span", {}, m.label), live[m.key]))),
    angleChart(skill, spec, hold, frameMetrics, stage.span, player),
    summary(skill, spec, hold, all),
  ].filter(Boolean);

  player.clock.seek(0);   // at the start of the hold
  // once the screen is in the page: over the clip unless you chose the skeleton
  requestAnimationFrame(() => setMode(stage.hasClip && sessionStorage.getItem(MODE_KEY) !== "skeleton" ? "video" : "skeleton"));
  return view;
}
