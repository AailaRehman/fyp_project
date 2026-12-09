/* Words and rules for the evidence view in the results (Step 9A, part 1E). Pure functions, no browser objects.
   The view must never let "nothing was noticed" look like "everything was checked": see coverageWarning(). */
import { LABEL } from "./integrityText.js";

export const LEVELS = {
  clean: { label: "Clean", tone: "ok", text: "Nothing that needs a closer look was noticed." },
  needs_review: { label: "Needs review", tone: "warn", text: "A few things were noticed. A person should look at the evidence below." },
  high_concern: { label: "High concern", tone: "alert", text: "Several or serious things were noticed. A person should look at the evidence below before deciding. This is not a verdict, and the automatic checks can be wrong." },
};
export const levelInfo = (level) => LEVELS[level] ?? { label: "Not available", tone: "ok", text: "" };

export const PHASE_NAME = { mcq: "Multiple-choice round", voice: "Voice interview" };
const PHASE_SHORT = { mcq: "Multiple-choice", voice: "Voice" };

export function formatOffset(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** What the face check covered in one round. unknown = the browser never said (not the same as "on"). */
export function coverageInfo(status) {
  switch (status) {
    case "on": return { text: "The face check ran for the whole round.", warn: false };
    case "partial": return { text: "The face check ran for only part of the round. The rest was not checked.", warn: true };
    case "unavailable": return { text: "The face check was not available, so where you looked and whether your face was in view was not checked.", warn: true };
    default: return { text: "The face check did not report anything for this round, so it may not have run.", warn: true };
  }
}

/** What the sound check covered in one round. Only loudness and pitch range are measured, so this says nothing about words. */
export function audioCoverageInfo(status) {
  switch (status) {
    case "on": return { text: "The sound check ran for the whole round.", warn: false };
    case "partial": return { text: "The sound check ran for only part of the round (for example it waits while a question is read aloud). The rest was not checked.", warn: true };
    case "unavailable": return { text: "The sound check was not available: no sound reached it (the microphone may have been muted), so speech was not checked.", warn: true };
    default: return { text: "The sound check did not report anything for this round, so it may not have run.", warn: true };
  }
}

/** A warning to show next to the level when some part was not checked, so an empty list is not read as proof.
    The sound check counts too when the server reports it (older servers do not). */
export function coverageWarning(coverage, rounds = ["mcq", "voice"]) {
  const gaps = rounds.filter(
    (r) => (coverage?.[r] && coverage[r].status !== "on") || ["audio", "objects", "camera"].some((check) => coverage?.[check] && coverage[check][r]?.status !== "on")
  );
  if (gaps.length === 0) return null;
  return `Not everything was checked (${gaps.map((r) => PHASE_NAME[r].toLowerCase()).join(", ")}), so "nothing noticed" does not mean "nothing happened".`;
}

/** How complete a recording is. rec comes from GET /recording/:phase. */
export function recordingInfo(rec) {
  if (!rec || rec.exists === false) return { label: "No recording was saved.", warn: true, playable: false };
  if (rec.purged) return { label: "The recording was deleted after the retention period.", warn: false, playable: false };
  const length = rec.durationMs ? ` (${formatOffset(rec.durationMs)})` : "";
  if (rec.status === "complete") return { label: `Recording complete${length}.`, warn: false, playable: true };
  if (rec.status === "incomplete") {
    const n = rec.gaps?.length ?? 0;
    return { label: `Recording incomplete${length}: ${n} short part${n === 1 ? "" : "s"} missing.`, warn: true, playable: true };
  }
  return { label: "Recording was not finished (the page was closed or the connection was lost). Part of it may be missing.", warn: true, playable: (rec.chunks ?? 0) > 0 };
}

export const TIMELINE_TEXT = {
  tab_switch: "You left the interview page (switched tab or minimised).",
  window_blur: "You switched to another window.",
  copy: "You tried to copy.",
  cut: "You tried to cut.",
  paste: "You tried to paste.",
  context_menu: "You used right-click (it is turned off).",
  screen_share_stopped: "Your screen sharing stopped.",
  looking_away: "You looked away from the screen.",
  no_face: "Your face was not in view of the camera.",
  multiple_faces: "More than one face was in view of the camera.",
  speech_detected: "Speech was heard during the multiple-choice round, where speaking is not allowed.",
  speech_mouth_closed: "Speech was heard while your own mouth was closed. Someone else may have been speaking, or the check may be wrong.",
  phone_visible: "A phone was in view of the camera.",
  second_person_visible: "A second person was in view of the camera.",
  laptop_visible: "A laptop was in view of the camera.",
  book_visible: "A book was in view of the camera.",
  camera_covered: "The camera picture was dark or blocked, as if the lens was covered.",
  camera_frozen: "The camera picture stopped changing.",
  fullscreen_exit: "You left fullscreen.",
  second_monitor: "A second screen was connected.",
  virtual_camera: "The camera looks like virtual camera software.",
};

/** One sentence for an event in the timeline. */
export function eventTitle(e) {
  if (e.type === "virtual_camera" && e.detail) return `The camera looks like virtual camera software (named "${e.detail}").`;
  return TIMELINE_TEXT[e.type] ?? "Something was noticed.";
}

const CHECK_NAME = { objects: "The object check (phone, laptop, book, another person)", camera: "The camera check (covered or frozen)" };

/** What the object check or the camera check covered in one round. c = { status, samples, expected? } from the server. */
export function checkCoverageInfo(check, c) {
  const name = CHECK_NAME[check] ?? "The check";
  const pct = c?.expected > 0 ? Math.min(100, Math.round((c.samples / c.expected) * 100)) : null;
  const share = pct === null ? "" : ` (${pct}% of the looks)`;
  switch (c?.status) {
    case "on": return { text: `${name} ran for the whole round${share}.`, warn: false };
    case "partial": return { text: `${name} ran for only part of the round${share}. The rest was not checked.`, warn: true };
    case "unavailable": return { text: `${name} was not available, so it was not checked.`, warn: true };
    default: return { text: `${name} did not report anything for this round, so it may not have run.`, warn: true };
  }
}

/** A sentence for a hint (a pattern, not an event). */
export function hintText(h) {
  if (h.code === "fast_correct_answers") return `${h.count} answers were correct and were given within ${h.seconds} seconds of the question appearing.`;
  if (h.code === "repeated_event") return `${(LABEL[h.type] ?? h.type).replace(/^./, (c) => c.toUpperCase())}: ${h.count} times.`;
  return "";
}

export function eventWhere(e) {
  const t = e.videoOffsetMs !== null && e.videoOffsetMs !== undefined ? ` · ${formatOffset(e.videoOffsetMs)} in the video` : "";
  return `${PHASE_SHORT[e.phase] ?? e.phase} · question ${e.questionNumber}${t}`;
}

export const SEVERITY = {
  info: { label: "Note", tone: "note" },
  warning: { label: "Warning", tone: "warning" },
  serious: { label: "Serious", tone: "serious" },
};

/** Why an event has no picture. Returns null when it has at least one. */
export function noPictureText(e) {
  if (e.evidence?.snapshot || e.evidence?.screen) return null;
  switch (e.evidenceNote) {
    case "rate_limited": return "No picture: another picture of this kind was taken a few seconds earlier.";
    case "cap_reached": return "No picture: the limit of pictures for this interview was reached.";
    case "purged": return "The pictures were deleted after the retention period.";
    default: return "No picture was saved for this event.";
  }
}

/** Where to jump in the video: a few seconds before the event, so the cause is visible. null = unknown. */
export function seekSeconds(e, leadSeconds = 3) {
  return Number.isFinite(e.videoOffsetMs) ? Math.max(0, e.videoOffsetMs / 1000 - leadSeconds) : null;
}

export const groupByPhase = (timeline) => ({ mcq: timeline.filter((e) => e.phase === "mcq"), voice: timeline.filter((e) => e.phase === "voice") });
