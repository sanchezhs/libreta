// The clock of a player: hold time τ (logic.js holdSpan) over [from, to], with play,
// pause, seek and speed. Every stage draws from it each frame, so holds played together
// stay together. It can follow a playing video (follow), so the clip that leads is
// never corrected against itself, and it waits while a clip is buffering (stall).
// No DOM: now() and frame() come in (performance.now, requestAnimationFrame by default).

/** A clock over [from, to] seconds of hold time, starting at `from`, paused. */
export function createClock({ from, to, now = () => performance.now(), frame = (fn) => requestAnimationFrame(fn) }) {
  let t = from, wall = now(), rate = 1, playing = false, stalled = false, source = null, looping = false;
  const ticks = new Set();
  const clamp = (x) => Math.max(from, Math.min(to, x));
  // while playing, the source's time when it has one (and the wall clock from there on
  // when it stops having one: its clip ended, or it paused to buffer), else the wall clock
  const time = () => {
    if (!playing || stalled) return t;
    const s = source?.();
    if (s != null) { t = clamp(s); wall = now(); return t; }
    return clamp(t + ((now() - wall) / 1000) * rate);
  };
  const anchor = () => { t = time(); wall = now(); };
  const loop = () => {
    looping = false;
    const tau = time();
    if (playing && tau >= to - 0.01) { t = to; playing = false; }
    for (const fn of ticks) fn(playing ? tau : t);
    if (playing) { looping = true; frame(loop); }
  };
  /** Draw once more on the next frame (and keep going while playing). */
  const redraw = () => { if (!looping) { looping = true; frame(loop); } };

  return {
    from, to, time, redraw,
    playing: () => playing,
    rate: () => rate,
    /** Stopped at the end: the player offers to see it again. */
    ended: () => !playing && t >= to - 0.01,
    play() { if (time() >= to - 0.05) t = from; wall = now(); playing = true; redraw(); },
    pause() { anchor(); playing = false; redraw(); },
    seek(x) { t = clamp(x); wall = now(); redraw(); },
    setRate(r) { anchor(); rate = r; redraw(); },
    /** fn() → τ of the video that leads, or null when it can't say (ended, paused). */
    follow(fn) { anchor(); source = fn; },
    /** On while a clip buffers: time stands still, still playing. */
    stall(on) { if (on !== stalled) { anchor(); stalled = on; } },
    /** fn(τ) on every frame drawn; returns a function to stop. */
    onTick(fn) { ticks.add(fn); return () => ticks.delete(fn); },
  };
}
