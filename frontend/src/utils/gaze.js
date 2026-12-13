/* Decides from MediaPipe face data whether a candidate is looking at the screen.
   Everything here is plain arithmetic on numbers, so it is easy to test without a camera.

   IMPORTANT: the limits in CONFIG are starting values chosen from how MediaPipe's outputs are normally
   scaled. They have not been tuned on real people yet. If they flag honest candidates, or miss someone
   clearly looking elsewhere, change the numbers here and nothing else. */

export const SAMPLE_MS = 2000; // the camera image is checked about every 2 seconds

export const CONFIG = Object.freeze({
  yawDeg: 30, // head turned left or right by more than this
  pitchDeg: 25, // head tilted up or down by more than this
  eyeH: 0.45, // eyes pointing left or right by more than this (scale 0 to 1)
  eyeV: 0.5, // eyes pointing up or down by more than this (scale 0 to 1)
  blink: 0.6, // both eyes at least this closed counts as a blink
  awaySamples: 2, // this many checks in a row are needed before it counts as an event
  baselineLimit: Object.freeze({ yaw: 20, pitch: 20, h: 0.3, v: 0.3 }), // a "normal" posture must be within these
});

const ZERO = Object.freeze({ yaw: 0, pitch: 0, h: 0, v: 0 });
const DEG = 180 / Math.PI;
const EVENT_OF = { away: "looking_away", no_face: "no_face", multiple_faces: "multiple_faces" };

/** Head turn (yaw) and tilt (pitch) in degrees from MediaPipe's 4x4 face transformation matrix (column-major).
    The third column is the direction the face points in, so only its direction matters, not its sign or scale. */
export function headAngles(matrix) {
  if (!matrix || typeof matrix.length !== "number" || matrix.length < 16) return null;
  const x = Number(matrix[8]);
  const y = Number(matrix[9]);
  const z = Number(matrix[10]);
  if (![x, y, z].every(Number.isFinite)) return null;
  return { yaw: Math.atan2(x, Math.abs(z)) * DEG, pitch: Math.atan2(y, Math.hypot(x, z)) * DEG };
}

/** Where the eyes point, from MediaPipe's blendshape scores. "Left" and "right" are the person's own left and right.
    h is positive when looking to the person's right; v is positive when looking up. */
export function eyeDirection(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return null;
  const m = {};
  for (const c of categories) m[c.categoryName] = c.score;
  const s = (k) => (Number.isFinite(m[k]) ? m[k] : 0);
  const right = (s("eyeLookInLeft") + s("eyeLookOutRight")) / 2;
  const left = (s("eyeLookOutLeft") + s("eyeLookInRight")) / 2;
  const up = (s("eyeLookUpLeft") + s("eyeLookUpRight")) / 2;
  const down = (s("eyeLookDownLeft") + s("eyeLookDownRight")) / 2;
  return { h: right - left, v: up - down, blink: Math.min(s("eyeBlinkLeft"), s("eyeBlinkRight")) };
}

/** How far the jaw is open (0 closed, 1 wide open), or null when the blendshape is missing. */
export function jawOpen(categories) {
  const c = Array.isArray(categories) ? categories.find((x) => x.categoryName === "jawOpen") : null;
  return c && Number.isFinite(c.score) ? c.score : null;
}

export const MOUTH_CONFIG = Object.freeze({
  jawClosed: 0.08, // below this the mouth counts as closed (untuned: mumbling can look closed)
  minSamples: 3, // fewer face checks than this inside the window say nothing
  leadMs: 500, // a check just before the speech started still describes the same moment
});

/** Was the candidate's own mouth closed while someone spoke between from and to?
    "closed" only when EVERY check in the window saw exactly one face with a closed mouth. A single open mouth means the
    candidate may be the one speaking ("open"). Too few checks, a face missing, or no jaw value: "unknown" (no event). */
export function mouthVerdict(samples, from, to, cfg = MOUTH_CONFIG) {
  const inside = samples.filter((s) => s.t >= from - cfg.leadMs && s.t <= to);
  if (inside.length < cfg.minSamples) return { verdict: "unknown", n: inside.length };
  if (inside.some((s) => s.faces !== 1 || s.jaw === null || s.jaw === undefined)) return { verdict: "unknown", n: inside.length };
  return { verdict: inside.every((s) => s.jaw < cfg.jawClosed) ? "closed" : "open", n: inside.length };
}

/** Reduces one MediaPipe result to the few numbers we need. */
export function featuresFromResult(res) {
  const faces = res?.faceLandmarks?.length ?? 0;
  if (faces !== 1) return { faces };
  const eyes = eyeDirection(res.faceBlendshapes?.[0]?.categories);
  const jaw = jawOpen(res.faceBlendshapes?.[0]?.categories);
  const head = headAngles(res.facialTransformationMatrixes?.[0]?.data);
  return { faces, yaw: head?.yaw ?? null, pitch: head?.pitch ?? null, h: eyes?.h ?? null, v: eyes?.v ?? null, blink: eyes?.blink ?? 0, jaw };
}

/** One check: no_face | multiple_faces | unknown (cannot tell, for example a blink) | away | on_screen. */
export function classify(f, base = ZERO, cfg = CONFIG) {
  if (!f || f.faces === 0) return "no_face";
  if (f.faces > 1) return "multiple_faces";
  const off = (value, from, limit) => value !== null && value !== undefined && Math.abs(value - from) > limit;
  const blinking = f.blink > cfg.blink;
  const headAway = off(f.yaw, base.yaw, cfg.yawDeg) || off(f.pitch, base.pitch, cfg.pitchDeg);
  const eyesAway = !blinking && (off(f.h, base.h, cfg.eyeH) || off(f.v, base.v, cfg.eyeV)); // closed eyes say nothing about direction
  if (headAway || eyesAway) return "away";
  const hasData = [f.yaw, f.pitch, f.h, f.v].some((x) => x !== null && x !== undefined);
  return hasData && !blinking ? "on_screen" : "unknown";
}

// ---------- personal calibration ----------
export const CALIBRATION_TARGETS = ["center", "left", "right", "up", "down"];
const PROFILE_MARGIN = { yaw: 6, pitch: 6, h: 0.08, v: 0.08 }; // extra room beyond the furthest point of the screen
const PROFILE_MIN = { yaw: 12, pitch: 10, h: 0.18, v: 0.18 }; // never stricter than this, so ordinary movement is not flagged
const SPREAD_FACTOR = 1.35;
const medianOf = (xs) => {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  if (a.length === 0) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

/** Personal limits from what the candidate's head and eyes did while looking at the centre and the four edges of the
    screen. samples = { center: [features...], left: [...], right: [...], up: [...], down: [...] } (features as from
    featuresFromResult). "Away" then means: clearly beyond the furthest point of the candidate's own screen. The limits
    never exceed the default ones and never go below a minimum. Returns { ok: false, reason } when the data is not enough. */
export function buildProfile(samples, cfg = CONFIG) {
  const valid = {};
  for (const t of CALIBRATION_TARGETS) valid[t] = (samples?.[t] ?? []).filter((f) => f && f.faces === 1);
  if (valid.center.length < 4) return { ok: false, reason: "not_enough_center" };
  const others = CALIBRATION_TARGETS.filter((t) => t !== "center" && valid[t].length >= 2);
  if (others.length < 3) return { ok: false, reason: "not_enough_targets" };

  const baseline = {};
  const limit = {};
  const ceiling = { yaw: cfg.yawDeg, pitch: cfg.pitchDeg, h: cfg.eyeH, v: cfg.eyeV };
  for (const m of ["yaw", "pitch", "h", "v"]) {
    const c = medianOf(valid.center.map((f) => f[m]));
    if (c === null) {
      baseline[m] = 0;
      limit[m] = ceiling[m]; // this measure had no data (for example the eyes): keep the default limit
      continue;
    }
    baseline[m] = c;
    let spread = 0;
    for (const t of ["center", ...others]) {
      const med = medianOf(valid[t].map((f) => f[m]));
      if (med !== null) spread = Math.max(spread, Math.abs(med - c));
    }
    limit[m] = Math.min(ceiling[m], Math.max(PROFILE_MIN[m], spread * SPREAD_FACTOR + PROFILE_MARGIN[m]));
  }
  return { ok: true, baseline, limits: { yawDeg: limit.yaw, pitchDeg: limit.pitch, eyeH: limit.h, eyeV: limit.v }, usedTargets: ["center", ...others] };
}

/** Why classify() says what it says, with the numbers: used by the diagnostics page so the limits can be tuned on real faces. */
export function explainClassify(f, base = ZERO, cfg = CONFIG) {
  const state = classify(f, base, cfg);
  if (!f || f.faces !== 1) return { state, rows: [] };
  const row = (name, value, from, limit, unit) => ({
    name, unit, value: value === null || value === undefined ? null : value, from, limit,
    off: value !== null && value !== undefined && Math.abs(value - from) > limit,
    delta: value === null || value === undefined ? null : value - from,
  });
  return {
    state,
    blinking: f.blink > cfg.blink,
    rows: [row("Head turn (yaw)", f.yaw, base.yaw, cfg.yawDeg, "deg"), row("Head tilt (pitch)", f.pitch, base.pitch, cfg.pitchDeg, "deg"), row("Eyes left/right", f.h, base.h, cfg.eyeH, ""), row("Eyes up/down", f.v, base.v, cfg.eyeV, "")],
  };
}

/** Turns a stream of checks into events: looking away, no face in view, or more than one face in view.
    A single check is never enough, so a glance, a blink or one bad frame does not count. */
export class GazeMonitor {
  constructor(cfg = CONFIG) {
    this.cfg = cfg;
    this.baseline = { ...ZERO };
    this.recent = [];
    this.cur = null;
    this.q = { start: 0, samples: 0, faceSamples: 0, events: [] };
    // Optional. Called ONCE per spell, at the check that makes it an event (not when it ends), with
    // { type, startedAt, at }. This is the moment to take a picture as evidence.
    this.onConfirm = null;
    this.mouth = []; // recent { t, faces, jaw } for the sound check (does the mouth move while someone speaks?)
  }

  /** Remember the mouth state of one face check. Also called for the extra quick checks made while someone speaks. */
  noteMouth(f, t) {
    this.mouth.push({ t, faces: f?.faces ?? 0, jaw: f?.jaw ?? null });
    if (this.mouth.length > 60) this.mouth.shift();
  }

  mouthVerdict(from, to) {
    return mouthVerdict(this.mouth, from, to);
  }

  /** Call when a new question appears. Times are in milliseconds from any steady clock. */
  startQuestion(t) {
    this.cur = null;
    this.q = { start: t, samples: 0, faceSamples: 0, events: [] };
  }

  ingest(features, t) {
    this.noteMouth(features, t);
    const state = classify(features, this.baseline, this.cfg);
    this.q.samples += 1;
    if (features && features.faces > 0) this.q.faceSamples += 1;
    if (state === "on_screen") {
      this.recent.push(features);
      if (this.recent.length > 5) this.recent.shift();
    }
    if (state === "unknown") return state; // ignored: it neither starts nor ends an event
    const type = EVENT_OF[state];
    if (!type) {
      this._close();
      this.cur = null;
    } else if (this.cur && this.cur.type === type) {
      this.cur.lastAt = t;
      this.cur.count += 1;
    } else {
      this._close();
      this.cur = { type, firstAt: t, lastAt: t, count: 1 };
    }
    if (this.cur && !this.cur.announced && this.cur.count >= this.cfg.awaySamples) {
      this.cur.announced = true;
      this.onConfirm?.({ type: this.cur.type, startedAt: this.cur.firstAt, at: t });
    }
    return state;
  }

  _close() {
    const c = this.cur;
    if (c && c.count >= this.cfg.awaySamples) {
      this.q.events.push({
        type: c.type,
        atMs: Math.max(0, Math.round(c.firstAt - this.q.start)),
        durationMs: Math.round(c.lastAt - c.firstAt + SAMPLE_MS),
      });
    }
  }

  /** Learns what "looking at the screen" looks like for this person, from the last few normal checks.
      Returns false if there were not enough, or if they were too extreme to be a normal posture. */
  /** Use the limits of a personal calibration (see buildProfile). The automatic "how do I sit" calibration is then not used. */
  setProfile(profile) {
    if (profile?.ok) {
      this.profile = profile;
      this.baseline = { ...profile.baseline };
      this.cfg = { ...CONFIG, ...profile.limits };
    } else {
      this.profile = null;
      this.cfg = CONFIG;
    }
  }

  calibrate() {
    if (this.profile) return true; // the personal calibration is better than a guess from the last few looks
    const lim = this.cfg.baselineLimit;
    const within = (v, l) => v === null || v === undefined || Math.abs(v) <= l;
    const ok = this.recent.filter((f) => within(f.yaw, lim.yaw) && within(f.pitch, lim.pitch) && within(f.h, lim.h) && within(f.v, lim.v));
    if (ok.length < 2) return false;
    const median = (k) => {
      const xs = ok.map((f) => f[k]).filter(Number.isFinite).sort((a, b) => a - b);
      if (xs.length === 0) return 0;
      const mid = xs.length >> 1;
      return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
    };
    this.baseline = { yaw: median("yaw"), pitch: median("pitch"), h: median("h"), v: median("v") };
    return true;
  }

  /** Ends the current question: returns what was noticed and starts counting again from t. */
  drain(t) {
    this._close();
    this.cur = null;
    const out = { samples: this.q.samples, faceSamples: this.q.faceSamples, events: this.q.events };
    this.q = { start: t, samples: 0, faceSamples: 0, events: [] };
    return out;
  }
}
