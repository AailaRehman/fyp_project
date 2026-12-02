/* Layer 1 anti-cheating rules (Step 8), now on top of the unified event timeline (Step 9A). Pure functions.
   The browser only reports what it noticed. The server decides what it means. Since Step 9A nothing ends the
   interview by default: the event is kept as evidence. The old "submit after N warnings" rule still exists, but only
   runs when the limit is above 0 (setting AUTO_SUBMIT_AFTER_VIOLATIONS). */
import { COUNTED_VIOLATION_TYPES } from "../constants.js";
import { IN_PROGRESS, StateError, abortRound } from "./mcq.js";
import { VOICE_IN_PROGRESS, abortVoice } from "./voice.js";
import { COALESCE_MS, MAX_AGO_MS, recordEvent } from "./integrity.js";

export { COALESCE_MS, MAX_AGO_MS };
export const MAX_STORED = 100;

export const countedViolations = (doc) => Array.from(doc.violations ?? []).filter((v) => v.counted).length;

/** Records one Layer 1 violation (it goes to the violations list AND the unified events list).
    limit = 0 means "never submit automatically". Returns { recorded, counted, autoSubmitted } and, hidden from comparisons, .event. */
export function recordViolation(doc, { type, agoMs = 0, videoOffsetMs = null }, now, limit = 0, { maxEvidence = 60 } = {}) {
  if (doc.status !== IN_PROGRESS && doc.status !== VOICE_IN_PROGRESS) throw new StateError("not_in_progress");
  if (doc.violations.length >= MAX_STORED) return { recorded: false, counted: false, autoSubmitted: false };
  const { recorded, event } = recordEvent(doc, { type, agoMs, videoOffsetMs }, now, { maxEvidence });
  if (!recorded) return { recorded: false, counted: false, autoSubmitted: false };
  const counted = COUNTED_VIOLATION_TYPES.includes(type);
  doc.violations.push({ type, at: event.at, phase: event.phase, questionNumber: event.questionNumber, counted });
  let autoSubmitted = false;
  if (limit > 0 && counted && countedViolations(doc) >= limit) {
    if (event.phase === "mcq") abortRound(doc, now);
    else abortVoice(doc, now);
    autoSubmitted = true;
  }
  const out = { recorded: true, counted, autoSubmitted };
  Object.defineProperty(out, "event", { value: event, enumerable: false }); // reachable, but the result keeps its Step 8 shape
  return out;
}
