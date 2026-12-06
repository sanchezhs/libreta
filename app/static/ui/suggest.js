// Suggestions while typing a name, as a list in the page right under the field.
// Replaces <datalist>: in the Android WebView its popup is drawn by the system over
// the page, and loses its place when the keyboard opens or the page scrolls.
//
//   const list = suggest(input, { names: () => [...], onPick: (name) => … });
//   row.after(list);   // the caller puts it where it belongs, under the field
import { h } from "../core/dom.js";
import { matchNames } from "../core/search.js";

// Scroll just enough to show `el` above whatever covers the bottom: the keyboard
// (the visual viewport shrinks) and the fixed tabs. scrollIntoView ignores the tabs.
function reveal(el) {
  const vv = window.visualViewport;
  let bottom = vv ? vv.offsetTop + vv.height : innerHeight;
  const tabs = document.querySelector(".tabs");
  if (tabs && getComputedStyle(tabs).visibility !== "hidden") bottom = Math.min(bottom, tabs.getBoundingClientRect().top);
  const over = el.getBoundingClientRect().bottom + 8 - bottom;
  if (over > 0) window.scrollBy(0, over);
}

export function suggest(input, { names, onPick }) {
  const list = h("div", { class: "suggest", role: "listbox", hidden: true });
  let picking = false;
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-autocomplete", "list");
  const draw = () => {
    if (picking) return;
    const found = document.activeElement === input ? matchNames(input.value, names()) : [];
    list.replaceChildren(...found.map((name) => h("button", {
      type: "button", role: "option", class: "suggest-item",
      onclick: () => {
        input.value = name;
        picking = true;   // the field's own listeners hear it; the list stays closed
        input.dispatchEvent(new Event("input", { bubbles: true }));
        picking = false;
        list.hidden = true;
        onPick?.(name);
      },
    }, name)));
    list.hidden = !found.length;
    if (found.length) requestAnimationFrame(() => reveal(list));
  };
  input.addEventListener("input", draw);
  input.addEventListener("focus", draw);
  // A tap on a suggestion must not blur the field first (that would hide the list).
  list.addEventListener("pointerdown", (e) => e.preventDefault());
  list.addEventListener("mousedown", (e) => e.preventDefault());
  input.addEventListener("blur", () => { list.hidden = true; });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") list.hidden = true; });
  return list;
}
