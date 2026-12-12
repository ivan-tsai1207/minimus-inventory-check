// A momentary decode failure while focusing must not admit the same tag again.
export function presentationGate(onHeld?: (held: boolean) => void, requireClear = false, waitForClear = false) {
  let held: string | null = waitForClear ? "" : null,
    absentSince: number | null = null,
    misses = 0,
    previousFrameAt: number | null = null,
    last = "",
    lastAt = -Infinity;
  return (code: string | null, now: number): boolean => {
    // Time spent paused or without fresh video cannot clear a tag.
    if (requireClear && previousFrameAt !== null && now - previousFrameAt > 450) {
      absentSince = null;
      misses = 0;
    }
    previousFrameAt = now;
    if (!code) {
      absentSince ??= now;
      misses++;
      if (held !== null && misses >= (requireClear ? 4 : 3) &&
          now - absentSince >= (requireClear ? 1000 : 450)) {
        held = null;
        onHeld?.(false);
      }
      return false;
    }
    absentSince = null;
    misses = 0;
    if (requireClear && held !== null) return false;
    if (code === held || (code === last && now - lastAt < 600)) return false;
    held = last = code;
    lastAt = now;
    onHeld?.(true);
    return true;
  };
}
