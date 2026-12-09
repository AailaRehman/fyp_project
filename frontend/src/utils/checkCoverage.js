/* How much of a round one automatic check really covered. Shared by the object check and the camera-health check. */
export const MIN_SHARE = 0.8; // at least this share of the expected looks must have been made to say "on"

/** samples = looks that were made, expected = looks that should have been made in that time. */
export function coverageOf(samples, expected) {
  if (!(samples > 0)) return { status: "unavailable", samples: 0, expected: Math.max(0, Math.round(expected) || 0) };
  const exp = Math.max(0, Math.round(expected) || 0);
  return { status: exp > 0 && samples / exp < MIN_SHARE ? "partial" : "on", samples, expected: Math.max(exp, samples) };
}
export const percentOf = (c) => (c?.expected > 0 ? Math.min(100, Math.round((c.samples / c.expected) * 100)) : null);
