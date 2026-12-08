// Light / dark: "auto" follows the phone; "light" / "dark" force it. The palette is a
// separate choice: the colours of each mode (app.css, :root[data-palette]). Both are
// per device (localStorage); index.html applies them before the first paint.
import { setStatusBarTheme } from "../platform/native.js";

const KEY = "libreta.theme";
const PALETTE_KEY = "libreta.palette";
// Each palette's background, surface and accent as app.css sets them, light and dark:
// for the swatches in Ajustes and the browser bar.
export const PALETTES = [
  { id: "classic", name: "Clásico", light: { bg: "#f6f5f2", surface: "#ffffff", accent: "#2f5bd3" }, dark: { bg: "#151514", surface: "#1f1f1d", accent: "#7d9dff" } },
  { id: "steel", name: "Acero naranja", light: { bg: "#e6eef5", surface: "#f7fafc", accent: "#c25a00" }, dark: { bg: "#0e1216", surface: "#161c22", accent: "#ff8a1d" } },
  { id: "steel-blue", name: "Acero azul", light: { bg: "#e6eef5", surface: "#f7fafc", accent: "#1673b8" }, dark: { bg: "#0e1216", surface: "#161c22", accent: "#3fb6ff" } },
  { id: "ocean", name: "Océano", light: { bg: "#eef5f4", surface: "#ffffff", accent: "#0b6f68" }, dark: { bg: "#0d1615", surface: "#142120", accent: "#4fd1c1" } },
  { id: "terracotta", name: "Terracota", light: { bg: "#f7f1ea", surface: "#fffdf9", accent: "#a8401f" }, dark: { bg: "#17120f", surface: "#211a16", accent: "#f08a63" } },
  { id: "violet", name: "Violeta", light: { bg: "#f5f3fa", surface: "#ffffff", accent: "#6741d9" }, dark: { bg: "#13111a", surface: "#1c1925", accent: "#b197fc" } },
  { id: "graphite", name: "Grafito", light: { bg: "#f3f3f2", surface: "#ffffff", accent: "#4a7300" }, dark: { bg: "#0f0f10", surface: "#19191b", accent: "#c6f432" } },
];
const paletteOf = (id) => PALETTES.find((p) => p.id === id) || PALETTES[0];

export const getTheme = () => {
  try { const t = localStorage.getItem(KEY); return t === "light" || t === "dark" ? t : "auto"; } catch { return "auto"; }
};

export const getPalette = () => {
  try { const p = localStorage.getItem(PALETTE_KEY); return PALETTES.some((x) => x.id === p) ? p : "classic"; } catch { return "classic"; }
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
  const pal = paletteOf(p);
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    const scheme = (m.media || "").includes("dark") ? "dark" : "light";
    m.content = pal[t === "auto" ? scheme : t].bg;
  }
  setStatusBarTheme(t);   // the app: clock and battery icons readable on the header
}

/** Whether the app shows its dark colours now (forced, or the phone's mode). */
export function isDark() {
  const t = getTheme();
  return t === "auto" ? !!window.matchMedia?.("(prefers-color-scheme: dark)").matches : t === "dark";
}
