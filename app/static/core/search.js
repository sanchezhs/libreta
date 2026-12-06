// Finding names as you type them. Pure: strings in, strings out.

export const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Names matching what's typed, best first: starts with it, then a word starts with
 *  it, then contains it. Case and accents don't matter; the exact name isn't offered. */
export function matchNames(query, names, limit = 6) {
  const q = fold(query);
  if (!q) return [];
  const ranked = [];
  for (const name of names) {
    const n = fold(name);
    if (n === q) continue;
    const rank = n.startsWith(q) ? 0 : n.split(/\s+/).some((w) => w.startsWith(q)) ? 1 : n.includes(q) ? 2 : -1;
    if (rank >= 0) ranked.push([rank, name]);
  }
  return ranked.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1], "es")).slice(0, limit).map(([, n]) => n);
}
