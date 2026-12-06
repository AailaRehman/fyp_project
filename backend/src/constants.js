// Lists shared by the database model, the rules and the request checks, so they cannot drift apart.
export const GAZE_EVENT_TYPES = ["looking_away", "no_face", "multiple_faces"];

// What the browser can report as a rule break during an interview (Layer 1 anti-cheating).
export const VIOLATION_TYPES = ["tab_switch", "window_blur", "copy", "cut", "paste", "context_menu"];
// Which of them count towards the automatic submission. Right-click is blocked and logged, but people do it by habit,
// so it is a note and not a strike. Change this list to change the rule.
export const COUNTED_VIOLATION_TYPES = ["tab_switch", "window_blur", "copy", "cut", "paste"];

// ---------- Step 9A: one timeline for every integrity event ----------
export const EVENT_SOURCES = ["browser", "gaze", "audio", "object", "environment"];
export const SEVERITIES = ["info", "warning", "serious"];
// Every event type the system knows. Later parts (audio, objects, fullscreen) add their types here.
// source and severity are decided by the SERVER from the type, never trusted from the browser.
export const EVENT_TYPES = {
  tab_switch: { source: "browser", severity: "warning" },
  window_blur: { source: "browser", severity: "warning" },
  copy: { source: "browser", severity: "warning" },
  cut: { source: "browser", severity: "warning" },
  paste: { source: "browser", severity: "warning" },
  context_menu: { source: "browser", severity: "info" },
  screen_share_stopped: { source: "browser", severity: "serious" },
  looking_away: { source: "gaze", severity: "warning" },
  no_face: { source: "gaze", severity: "warning" },
  multiple_faces: { source: "gaze", severity: "serious" },
  // Part 2 (audio). The sound is analysed in the browser only as loudness and frequency band: no words are understood.
  speech_detected: { source: "audio", severity: "warning" }, // multiple-choice round: sustained speech
  speech_mouth_closed: { source: "audio", severity: "warning" }, // voice round: speech while the candidate's own mouth is closed
};
export const ALL_EVENT_TYPES = Object.keys(EVENT_TYPES);
// Some events only make sense in one phase: speaking is expected in the voice interview, and not in the multiple-choice round.
export const PHASE_ONLY = { speech_detected: "mcq", speech_mouth_closed: "voice" };
// What the browser may report on POST /:id/events (the Layer 1 types still go to /violations).
export const CLIENT_EVENT_TYPES = [...GAZE_EVENT_TYPES, "screen_share_stopped", "speech_detected", "speech_mouth_closed"];
// Checks whose coverage the browser reports (POST /:id/coverage). Part 3 adds "objects" and "environment".
export const COVERAGE_CHECKS = ["audio"];

// Consent text version. If the wording changes, change this, and old consents show the old version.
export const CONSENT_VERSION = "2026-12-v2"; // v2: sound analysis added to the automatic checks
export const CONSENT_CHOICES = ["video", "audio", "snapshots", "screenCapture"];
