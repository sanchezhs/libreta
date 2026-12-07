// Exercises marked "hecho" in the open workout: their cards fold up. Optional and kept
// on this device only; nothing else depends on it.
import { storedValue } from "../../../core/store.js";

const store = storedValue("libreta.done.v1");   // { workout: id, exercises: [ids] }

export function doneSet(wid) {
  const v = store.get();
  return new Set(v?.workout === wid ? v.exercises : []);
}
export function setDone(wid, exId, on) {
  const s = doneSet(wid);
  on ? s.add(exId) : s.delete(exId);
  store.set({ workout: wid, exercises: [...s] });
}
