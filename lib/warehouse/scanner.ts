// A different readable tag is a new presentation. For the same tag, require several
// clear frames as well as elapsed time; a single failed decode is common while focusing.
export function presentationGate(onHeld?: (held: boolean) => void, requireClear = false) {
  let held = "",
    absentSince: number | null = null,
    misses = 0,
    last = "",
    lastAt = -Infinity;
  return (code: string | null, now: number): boolean => {
    if (!code) {
      absentSince ??= now;
      misses++;
      if (held && misses >= 3 && now - absentSince >= (requireClear ? 800 : 450)) {
        held = "";
        onHeld?.(false);
      }
      return false;
    }
    absentSince = null;
    misses = 0;
    if (requireClear && held) return false;
    if (code === held || (code === last && now - lastAt < 600)) return false;
    held = last = code;
    lastAt = now;
    onHeld?.(true);
    return true;
  };
}
