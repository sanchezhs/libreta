// Settings and small state kept on this device (localStorage, as JSON). Storage can
// be full or blocked (private mode): reads then give the defaults and writes are lost,
// never an exception.

/** A stored object with defaults: get() merges what is saved over them; set(patch). */
export function stored(key, defaults = {}) {
  const get = () => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key)) }; } catch { return { ...defaults }; }
  };
  const set = (patch) => {
    const next = { ...get(), ...patch };
    try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
    return next;
  };
  return { get, set };
}

/** A single stored value (any JSON), or null when there is none. */
export function storedValue(key) {
  return {
    get: () => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
    set: (v) => { try { v == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(v)); } catch {} },
  };
}
