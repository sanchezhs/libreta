// Drawing a pose skeleton on a canvas (the review of a hold, the live camera).

/** Pairs of MediaPipe landmarks drawn as bones: arms, hands, torso, legs. */
export const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [15, 19], [16, 20]];

/**
 * Where an image w × h shows inside a box W × H with "fit" (letterboxed, centred):
 * { x, y, s } maps a normalized point (u, v) to (x + u·w·s, y + v·h·s).
 */
export function fitRect(w, h, W, H) {
  const s = Math.min(W / w, H / h);
  return { x: (W - w * s) / 2, y: (H - h * s) / 2, s, w, h };
}

/** The bones of pts ([[x, y, visibility] × 33], normalized) in `color`; faint joints skipped. */
export function drawBones(ctx, pts, r, { color = "#fff", mirrored = false, width = 4, minVis = 0.3 } = {}) {
  const P = (j) => [r.x + (mirrored ? 1 - pts[j][0] : pts[j][0]) * r.w * r.s, r.y + pts[j][1] * r.h * r.s];
  ctx.lineCap = "round";
  for (const [a, b] of BONES) {
    if (pts[a][2] < minVis || pts[b][2] < minVis) continue;
    const [x1, y1] = P(a), [x2, y2] = P(b);
    ctx.strokeStyle = "rgb(0 0 0 / .45)"; ctx.lineWidth = width + 3;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
}
