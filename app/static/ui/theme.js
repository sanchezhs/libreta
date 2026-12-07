// Light / dark: "auto" follows the phone; "light" / "dark" force it. The choice is
// per device (localStorage); index.html applies it before the first paint.
import { setStatusBarTheme } from "../platform/native.js";

const KEY = "libreta.theme";
const BG = { light: "#f6f5f2", dark: "#151514" };   // as --bg in app.css

export const getTheme = () => {
  try { const t = localStorage.getItem(KEY); return t === "light" || t === "dark" ? t : "auto"; } catch { return "auto"; }
};

export function setTheme(t) {
  try { if (t === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch {}
  applyTheme();
}

export function applyTheme() {
  const t = getTheme(), root = document.documentElement;
  if (t === "auto") delete root.dataset.theme; else root.dataset.theme = t;
  // the browser bar color: forced theme → both metas get its color; auto → back to each scheme
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
    const scheme = (m.media || "").includes("dark") ? "dark" : "light";
    m.content = BG[t === "auto" ? scheme : t];
  }
  setStatusBarTheme(t);   // the app: clock and battery icons readable on the header
}
