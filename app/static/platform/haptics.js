// Tactile feedback with a meaning: haptic("add"), haptic("best")… Touch feedback
// (everything but "end") can be turned off in Ajustes; "end" is the alert of a rest or
// a hold that finishes, and belongs to those timers (themselves optional).
import { stored } from "../core/store.js";
import { nativeHaptic, vibrate } from "./native.js";

// native: Capacitor Haptics (impact style or notification type); web: navigator.vibrate.
export const PATTERNS = {
  add:    { native: { impact: "LIGHT" }, web: 12 },            // a set added
  step:   { native: { impact: "LIGHT" }, web: 6 },             // a stepper or key of the pad
  delete: { native: { impact: "MEDIUM" }, web: 25 },
  undo:   { native: { impact: "LIGHT" }, web: [12, 50, 12] },
  done:   { native: { impact: "MEDIUM" }, web: 20 },           // an exercise marked done
  best:   { native: { notification: "SUCCESS" }, web: [20, 60, 40] },   // better than last time
  end:    { pattern: [300, 150, 300, 150, 500] },              // a rest or hold is over: long, unmistakable
};

const settings = stored("libreta.haptics.v1", { on: true });
export const hapticSettings = settings.get;
export const setHapticSettings = settings.set;

export function haptic(kind) {
  const p = PATTERNS[kind];
  if (!p) return;
  if (p.pattern) { vibrate(p.pattern); return; }
  if (!settings.get().on) return;
  if (!nativeHaptic(p.native)) { try { navigator.vibrate?.(p.web); } catch {} }
}
