// The app's icons: one drawn set (24-unit grid, round 1.9 strokes, like the tab bar),
// in place of text characters such as ✓ ⋯ ✕ ▶, which each font draws differently.
// icon("check") → an <svg> in the text's colour, hidden from screen readers (the
// button around it carries the label).
import { svg } from "../core/dom.js";

const PATHS = {
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  more: [],   // drawn as dots below
  play: ["M8 5.5v13l10.5-6.5z"],
  trash: ["M4 7h16", "M9 7V4.5h6V7", "M6.5 7l1 12.5h9l1-12.5", "M10 11v5", "M14 11v5"],
  chevron: ["M9 6l6 6-6 6"],
  up: ["M12 19V5", "M6 11l6-6 6 6"],
  down: ["M12 5v14", "M6 13l6 6 6-6"],
  info: ["M12 11v6", "M12 7v.01"],
  alert: ["M12 4l9 16H3z", "M12 10v4", "M12 17v.01"],
  trophy: ["M8 4h8v5a4 4 0 0 1-8 0z", "M8 6H5a3 3 0 0 0 3 4", "M16 6h3a3 3 0 0 1-3 4", "M12 13v4", "M8.5 20h7", "M10 17h4"],
};
const FILLED = new Set(["play"]);

export function icon(name, size = 20) {
  const el = svg("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: `ic ic-${name}` });
  if (name === "more") {
    for (const cx of [5, 12, 19]) el.append(svg("circle", { cx, cy: 12, r: 1.6, fill: "currentColor", stroke: "none" }));
  }
  for (const d of PATHS[name] || []) el.append(svg("path", { d, ...(FILLED.has(name) ? { fill: "currentColor" } : {}) }));
  return el;
}
