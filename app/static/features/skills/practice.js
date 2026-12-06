// "Practicar" (Inicio): go straight to the live camera for a skill. Inicio picks the
// workout (today's open one, or starts one) and leaves a note; the workout screen
// takes it once it shows, puts the skill's exercise in the workout if it isn't there,
// and opens the camera. Its holds are then sets of that exercise, as always.
import { api } from "../../data/api.js";
import { SKILLS } from "./skills.js";

const KEY = "libreta.practice";

/** Ask the next workout screen to open the camera for `slug`. */
export function requestPractice(slug) {
  try { sessionStorage.setItem(KEY, slug); } catch {}
}

/** The pending request, once (null if none). */
export function takePractice() {
  try { const s = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY); return s && SKILLS[s] ? s : null; }
  catch { return null; }
}

/**
 * The exercise linked to the skill (the first one, if several), or a new one named
 * after it ("Pino") linked to it, the type detected per hold. Needs the server.
 */
export async function skillExercise(slug) {
  const { exercises } = await api("/api/routine");
  const linked = exercises.find((e) => e.skill === slug);
  if (linked) return linked;
  const ex = await api("/api/exercises", { method: "POST", body: { name: SKILLS[slug].name, kind: "time" } });
  await api(`/api/exercises/${ex.id}`, { method: "PATCH", body: { skill: slug, skill_variant: null } });
  return { ...ex, kind: "time", skill: slug, skill_variant: null };
}
