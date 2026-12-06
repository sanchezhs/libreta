// Daily reminder ("Hoy toca Torso A") at a time of your choice. Android app only,
// optional and off by default (Ajustes → Recordatorio).
//
// The OS fires it with the app closed, so the next 14 days are scheduled ahead, each
// with its own text. They are worked out from the week the server sent (rest days,
// what's done) and, past this week, from the routine. Every visit to Inicio
// schedules them again, and starting a workout cancels today's.

import { isNative, cancelNotify, notifyAt } from "./native.js";
import { parseISO, todayISO } from "./format.js";

const SKEY = "libreta.reminder.v1";
const BKEY = "libreta.reminder.basis.v1";
const DAYS = 14;
const DEFAULTS = { on: false, time: "09:00" };

export const remindersAvailable = isNative;

export function reminderSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SKEY)) }; } catch { return { ...DEFAULTS }; }
}

/** Save the settings and reschedule. Resolves false if notifications aren't allowed. */
export async function setReminderSettings(patch) {
  const s = { ...reminderSettings(), ...patch };
  try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch {}
  return reschedule();
}

// One id per date, stable while it's within the next two weeks.
const idOf = (iso) => 7200 + Math.round(parseISO(iso).getTime() / 86_400_000) % 32;
const ALL_IDS = Array.from({ length: 32 }, (_, i) => 7200 + i);
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** From Inicio: the week (home.strip) and the routine (plan.days), kept for later. */
export function updateReminders(home, plan) {
  if (!isNative || !home?.strip) return;
  const basis = {
    week: Object.fromEntries(home.strip.map((d) => [d.date, {
      status: d.status, names: d.scheduled.map((s) => s.name) }])),
    routine: {},   // weekday -> [{ name, exercises }]
  };
  for (const d of plan?.days || []) {
    if (d.weekday == null) continue;
    (basis.routine[d.weekday] ||= []).push({ name: d.name, exercises: d.exercises.map((e) => e.name) });
  }
  try { localStorage.setItem(BKEY, JSON.stringify(basis)); } catch {}
  reschedule();
}

/** A workout was started on this date: no need to remind about it. */
export function reminderDone(iso = todayISO()) {
  if (isNative) cancelNotify([idOf(iso)]);
}

async function reschedule() {
  if (!isNative) return true;
  await cancelNotify(ALL_IDS);
  const s = reminderSettings();
  if (!s.on) return true;
  let basis = null;
  try { basis = JSON.parse(localStorage.getItem(BKEY)); } catch {}
  const [hh, mm] = s.time.split(":").map(Number);
  const alerts = [];
  const start = parseISO(todayISO());
  for (let i = 0; i < DAYS; i++) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    const iso = isoOf(d);
    const wd = (d.getDay() + 6) % 7;   // Monday = 0, like the routine
    const known = basis?.week?.[iso];
    let names, exercises = [];
    if (known) {
      if (known.status !== "today" && known.status !== "planned") continue;   // done, rest, free…
      names = known.names;
    } else {
      const days = basis?.routine?.[wd];
      if (!days?.length) continue;
      names = days.map((x) => x.name);
      if (days.length === 1) exercises = days[0].exercises;
    }
    if (!names?.length) continue;
    const at = new Date(d); at.setHours(hh, mm, 0, 0);
    alerts.push({ id: idOf(iso), at: at.getTime(), channel: "reminder",
      title: `Hoy toca ${names.join(" y ")}`,
      body: exercises.length ? exercises.join(" · ") : "Abre Libreta para empezar" });
  }
  return alerts.length ? notifyAt(alerts) : true;
}
