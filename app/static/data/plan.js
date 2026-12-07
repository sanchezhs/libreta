// The plan (routine days + last session + deload suggestion), kept on the phone so a
// workout can be started with no signal at all.
import { api } from "./api.js";

const PKEY = "libreta.plan.v1";
/** The plan kept on the phone, without asking the server. */
export function savedPlan() {
  try { return JSON.parse(localStorage.getItem(PKEY)); } catch { return null; }
}

export async function getPlan() {
  try {
    const p = await api("/api/plan", { today: true });
    try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch {}
    return p;
  } catch {
    try { return JSON.parse(localStorage.getItem(PKEY)); } catch { return null; }
  }
}
