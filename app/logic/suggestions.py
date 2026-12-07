"""Suggestions in the workout: deload sets and double progression."""

import math


def round_to(x: float, step: float) -> float:
    return round(round(x / step) * step, 2) if step > 0 else x


def deload_suggestion(sets: list[dict], settings: dict) -> list[dict]:
    """Keep the heaviest ceil(n * factor) sets (in original order), same reps or time.
    Among sets of equal weight the longest holds are kept."""
    sets = [s for s in sets if s.get("reps") or s.get("seconds")]
    if not sets:
        return []
    keep = max(1, math.ceil(len(sets) * settings["deload_sets_factor"]))
    ranked = sorted(range(len(sets)),
                    key=lambda i: (-(sets[i]["weight_kg"] or 0), -(sets[i].get("seconds") or 0), i))[:keep]
    out = []
    for i in sorted(ranked):
        w = sets[i]["weight_kg"] or 0
        if w:
            w = round_to(w * settings["deload_load_factor"], settings["weight_step"])
        out.append({"reps": sets[i]["reps"], "seconds": sets[i].get("seconds"), "weight_kg": w})
    return out


def parse_range(text: str | None) -> tuple[int, int] | None:
    """A rep range as written in a block or the routine: "8-12", "8–12", "4/6", "10".
    Anything else ("3+", "30-45s", "") is not a range of reps."""
    if not text:
        return None
    parts = [p.strip() for p in text.replace("–", "-").replace("/", "-").split("-")]
    if not 1 <= len(parts) <= 2 or not all(p.isdigit() for p in parts):
        return None
    lo, hi = int(parts[0]), int(parts[-1])
    return (lo, hi) if 0 < lo <= hi else None


def progress_suggestion(sets: list[dict], rng: tuple[int, int], step: float) -> dict | None:
    """Double progression on the top set of the last normal session (its heaviest
    weight, the most reps at it): at the top of the range or past it → up one step of
    weight; inside it → same weight, one more rep; below it → same weight until the
    range is reached. Only for exercises done with weight."""
    weighted = [s for s in sets if s.get("reps") and (s.get("weight_kg") or 0) > 0]
    if not weighted or step <= 0:
        return None
    w = max(s["weight_kg"] for s in weighted)
    r = max(s["reps"] for s in weighted if s["weight_kg"] == w)
    lo, hi = rng
    base = {"from": {"weight_kg": w, "reps": r}, "range": [lo, hi]}
    if r >= hi:
        return {**base, "action": "up", "why": "above", "weight_kg": round_to(w + step, step) or w + step, "reps": lo}
    if r < lo:
        return {**base, "action": "keep", "why": "below", "weight_kg": w, "reps": lo}
    return {**base, "action": "keep", "why": "in", "weight_kg": w, "reps": min(r + 1, hi)}
