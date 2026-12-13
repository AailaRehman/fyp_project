/* Camera health (Step 9C): is the picture covered, or frozen? Plain arithmetic on a tiny copy of the camera picture
   (about 32 x 24 pixels), so it can be tested without a camera. A covered lens defeats the face check and the object
   check, which is why it is checked separately. The numbers are untuned starting values. */

export const CAMERA_CONFIG = Object.freeze({
  checkMs: 2000,
  darkMean: 25, // average brightness (0-255) below this ...
  brightMean: 235, // ... or above this (paper held up to the lens) ...
  flatStd: 6, // ... AND almost no difference between pixels = a covered lens
  frozenDiff: 0.3, // average change per pixel since the last look below this = the picture is not moving at all
  coveredChecks: 3, // looks in a row (6 seconds)
  frozenChecks: 5, // looks in a row (10 seconds). A real camera always has a little noise, so a still picture is unusual.
  cooldownMs: 30000,
});

/** RGBA pixels (as from canvas getImageData) to one brightness value per pixel. */
export function lumaOf(rgba) {
  const n = Math.floor(rgba.length / 4);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  return out;
}

export function frameStats(luma) {
  if (!luma || luma.length === 0) return { mean: 0, std: 0 };
  let sum = 0;
  for (let i = 0; i < luma.length; i++) sum += luma[i];
  const mean = sum / luma.length;
  let sq = 0;
  for (let i = 0; i < luma.length; i++) sq += (luma[i] - mean) ** 2;
  return { mean, std: Math.sqrt(sq / luma.length) };
}

/** Average absolute change per pixel between two looks, or null when they cannot be compared. */
export function meanAbsDiff(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export class CameraMonitor {
  constructor(cfg = CAMERA_CONFIG) {
    this.cfg = cfg;
    this.covered = 0;
    this.frozen = 0;
    this.first = { covered: null, frozen: null };
    this.announced = { covered: false, frozen: false };
    this.lastEvent = {};
    this.stats = { checks: 0 };
    this.onConfirm = null; // ({ type, startedAt, at })
  }

  /** A round has just started: a covered or frozen picture that was already there is announced again at the next look. */
  rearm(t) {
    for (const kind of ["covered", "frozen"]) {
      this.announced[kind] = false;
      delete this.lastEvent[kind];
      if (this[kind] > 0) this.first[kind] = t;
    }
  }

  /** frame = { mean, std, diff } (diff null for the first look). */
  ingest(frame, t) {
    const c = this.cfg;
    this.stats.checks += 1;
    const flat = frame.std < c.flatStd && (frame.mean < c.darkMean || frame.mean > c.brightMean);
    this._streak("covered", flat, t, c.coveredChecks, "camera_covered");
    // A covered lens is also "not moving"; that is already reported as covered, so do not report it a second time as frozen.
    const still = !flat && frame.diff !== null && frame.diff < c.frozenDiff;
    this._streak("frozen", still, t, c.frozenChecks, "camera_frozen");
  }

  _streak(kind, on, t, need, type) {
    if (!on) {
      this[kind] = 0;
      this.announced[kind] = false;
      return;
    }
    if (this[kind] === 0) this.first[kind] = t;
    this[kind] += 1;
    if (this[kind] >= need && !this.announced[kind]) {
      this.announced[kind] = true;
      const last = this.lastEvent[kind];
      if (last === undefined || t - last >= this.cfg.cooldownMs) {
        this.lastEvent[kind] = t;
        this.onConfirm?.({ type, startedAt: this.first[kind], at: t });
      }
    }
  }
}
