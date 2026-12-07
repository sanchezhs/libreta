// Light / dark: "auto" follows the phone; "light" / "dark" force it. The palette
// ("classic", "steel", "steel-blue") is a separate choice: the colours of each mode.
// Both are per device (localStorage); index.html applies them before the first paint.
import { setStatusBarTheme } from "../platform/native.js";

const KEY = "libreta.theme";
const PALETTE_KEY = "libreta.palette";
export const PALETTES = ["classic", "steel", "steel-blue"];
// --bg of each palette in app.css, for the browser bar
const BG = {
  classic: { light: "#f6f5f2", dark: "#151514" },
  steel: { light: "#e6eef5", dark: "#0e1216" },
};
const bgOf = (palette) => BG[palette.startsWith("steel") ? "steel" : "classic"];

export const getTheme = () => {
  try { const t = localStorage.getItem(KEY); return t === "light" || t === "dark" ? t : "auto"; } catch { return "auto"; }
};

export const getPalette = () => {
  try { const p = localStorage.getItem(PALETTE_KEY); return PALETTES.includes(p) ? p : "classic"; } catch { return "classic"; }
};

export function setTheme(t) {
  try { if (t === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch {}
  applyTheme();
}

export function setPalette(p) {
  try { if (p === "classic") localStorage.removeItem(PALETTE_KEY); else localStorage.setItem(PALETTE_KEY, p); } catch {}
  applyTheme();
}

export function applyTheme() {
  const t = getTheme(), p = getPalette(), root = document.documentElement;
  if (t === "auto") delete root.dataset.theme; else root.dataset.theme = t;
  if (p === "classic") delete root.dataset.palette; else root.dataset.palette = p;
  // the browser bar color: forced theme → both metas get its color; auto → back to each scheme
  const bg = bgOf(p);
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    const scheme = (m.media || "").includes("dark") ? "dark" : "light";
    m.content = bg[t === "auto" ? scheme : t];
  }
  setStatusBarTheme(t);   // the app: clock and battery icons readable on the header
}
