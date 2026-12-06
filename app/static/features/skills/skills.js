// Registry of static skills measured from video. The server stores holds for any
// skill/variant slug; this file says how to show them. To add a skill (e.g. front
// lever), add an entry here — the Progress screen draws a card for it on its own.
//
// skill = {
//   name: shown as the card title,
//   main: the variant used for the summary tiles and single-variant charts,
//   variants: { slug: { label, short, color } }  (fixed order = fixed colors; short: on a set row),
//   metrics: [{
//     key: "seconds" or a key of the hold's metrics object,
//     label, help, format (value -> text), axis (tick -> text, optional),
//     variants: "main" (default) or "all" (one line per variant),
//     bestAndTypical: for seconds — weekly best and weekly median of the main variant,
//     baseline: optional reference line (e.g. 0° = vertical),
//     column: short header for the data table (omit to leave it out of the table),
//   }],
//   tiles: { steadiness: metric key compared "last 4 weeks vs the 4 before" } (optional)
//   detector: () => import(module with detectHolds(frames)), to log it from video (optional);
//     if the module also has classify(holds) -> [variant], the variant of each hold is
//     suggested, so one exercise ("Pino") covers all its variants
//   filming: how to film it so the detector works
//   review: how to review one hold over its video (needs detector.frameMetrics) {
//     live: [{ key, label, format }]  values shown under the video, frame by frame,
//     line: { key, good, warn }        color of the drawn body line by |value| (degrees),
//     chart: { key, label, help, range }  that value along the hold (± range),
//     summary: [{ key, label, format, better: "higher"|"lower"|"zero", note }]  the hold vs your typical,
//   }
// }

const sec = (v) => `${(Math.round(v * 10) / 10).toLocaleString("es-ES")} s`;
const deg = (v) => `${Math.round(v)}°`;
const signed = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v))}°`;
const dec2 = (v) => (Math.round(v * 100) / 100).toLocaleString("es-ES");

export const fmt = { sec, deg, signed, dec2 };

export const SKILLS = {
  handstand: {
    name: "Pino",
    main: "free",
    variants: {
      free: { label: "Libre", short: "Libre", color: "var(--s1)" },
      wall_chest: { label: "Cara a la pared", short: "Pared", color: "var(--s2)" },
      wall_back: { label: "Espalda a la pared", short: "Espalda", color: "var(--s3)" },
    },
    metrics: [
      {
        key: "seconds", label: "Aguante", format: sec, axis: (v) => `${Math.round(v)} s`, bestAndTypical: true, column: "Aguante",
        help: "Segundos con las piernas juntas por encima de la cadera y el cuerpo recto, en el pino libre. La subida y la bajada no cuentan. «Típico» es la mediana de la semana: cuántos de tus intentos se convierten en aguantes de verdad.",
      },
      {
        key: "jitter", label: "Estabilidad", format: dec2, column: "Inestabilidad",
        help: "Cuánto cambia la inclinación del cuerpo de un fotograma a otro durante el aguante libre (mediana de la semana). Menos es más estable: menos correcciones.",
      },
      {
        key: "tilt_deg", label: "Inclinación", format: signed, baseline: 0, column: "Inclinación",
        help: "Ángulo del cuerpo respecto a la vertical en el pino libre (mediana de la semana). 0° es vertical; negativo, las piernas se quedan hacia el pecho, sin llegar arriba; positivo, se pasan hacia la espalda.",
      },
      {
        key: "shoulder_deg", label: "Hombro", format: deg, variants: "all", column: "Hombro",
        help: "Ángulo codo–hombro–cadera (mediana de la semana). Cuanto más cerca de 180°, más abierto el hombro y más apilado el cuerpo. Compara cada tipo consigo mismo: de espaldas a la pared el cuerpo va en plátano.",
      },
    ],
    tiles: { steadiness: "jitter" },
    detector: () => import("./analysis/handstand.js"),
    review: {
      live: [
        { key: "tilt_deg", label: "Inclinación", format: signed },
        { key: "shoulder_deg", label: "Hombro", format: deg },
        { key: "body_deg", label: "Cuerpo", format: deg },
      ],
      line: { key: "tilt_deg", good: 3, warn: 7 },
      chart: { key: "tilt_deg", label: "Inclinación durante el aguante", range: 12,
        help: "0° es vertical · abajo: piernas hacia el pecho · arriba: hacia la espalda" },
      summary: [
        { key: "seconds", label: "Aguante", format: sec, better: "higher" },
        { key: "jitter", label: "Inestabilidad", format: dec2, better: "lower" },
        { key: "tilt_deg", label: "Inclinación", format: signed, better: "zero" },
        { key: "shoulder_deg", label: "Hombro", format: deg, better: "higher" },
        { key: "body_deg", label: "Cuerpo (hombro–cadera–tobillo)", format: deg, note: "180° = recto" },
      ],
    },
    filming: "Móvil en el suelo, de lado respecto a ti, a 2-3 m, con todo el cuerpo a la vista (de las manos a los pies). Puedes grabar todos los intentos en un solo vídeo.",
  },
};

/** "Pino libre", "Pino cara a la pared"…: how a skill + variant reads as an exercise. */
export const variantName = (skill, variant) =>
  `${skill.name} ${(skill.variants[variant]?.label || variant).toLowerCase()}`;

/** A skill the app doesn't know yet still gets a card with its hold times. */
export function skillOf(slug, holds) {
  if (SKILLS[slug]) return SKILLS[slug];
  const palette = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];
  const variants = Object.fromEntries([...new Set(holds.map((hd) => hd.variant))]
    .map((v, i) => [v, { label: v.replaceAll("_", " "), color: palette[i % palette.length] }]));
  return {
    name: slug.replaceAll("_", " "), main: Object.keys(variants)[0], variants,
    metrics: [{ key: "seconds", label: "Aguante", format: sec, axis: (v) => `${Math.round(v)} s`, bestAndTypical: true, column: "Aguante",
      help: "Segundos en la posición, sin contar la entrada ni la salida." }],
  };
}
