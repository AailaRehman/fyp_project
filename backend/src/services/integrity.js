/* Integrity events (Step 9A). Pure functions: no database, no network.
   One timeline for everything the system notices: browser rule breaks (Step 8), gaze events (Step 7) and,
   in later parts, audio and objects. The browser only says WHAT it saw. The server decides the source,
   the severity, the phase, the question number, the time, and whether evidence (snapshot) may be kept.
   Nothing here rejects a candidate. The level is a hint for the human who reads the report. */
import { EVENT_TYPES, PHASE_ONLY } from "../constants.js";
import { IN_PROGRESS, StateError, isBegun } from "./mcq.js";
import { VOICE_IN_PROGRESS } from "./voice.js";

export const COALESCE_MS = 1500; // two browser reports this close together are one incident (a tab switch also blurs the window)
export const MAX_EVENTS = 200; // every event is kept up to here; after that new ones are dropped
export const MAX_AGO_MS = 120000; // how far back a delayed report may claim the event happened
export const MAX_OFFSET_MS = 4 * 3600 * 1000; // a recording position above 4 hours is nonsense
export const EVIDENCE_GAP_MS = 10000; // at most one picture per event type per 10 seconds
export const LEGACY_MATCH_MS = 5000; // old-style gaze events this close to a live one are the same incident

export const POINTS = { info: 0, warning: 1, serious: 3 };
export const DEFAULT_THRESHOLDS = { reviewPoints: 2, highPoints: 6 };

const ms = (d) => new Date(d).getTime();

/** Records one event. Returns { recorded, event }. recorded=false means it was merged with the one before
    or the limit was reached (a normal outcome, not an error). */
export function recordEvent(doc, { type, agoMs = 0, videoOffsetMs = null }, now, { maxEvidence = 60 } = {}) {
  const def = EVENT_TYPES[type];
  if (!def) throw new StateError("unknown_event_type");
  if (doc.status !== IN_PROGRESS && doc.status !== VOICE_IN_PROGRESS) throw new StateError("not_in_progress");
  const phase = doc.status === IN_PROGRESS ? "mcq" : "voice";
  if (phase === "mcq" && !isBegun(doc)) throw new StateError("not_started"); // nothing is watched on the ready screen
  if (PHASE_ONLY[type] && PHASE_ONLY[type] !== phase) throw new StateError("wrong_phase");

  const events = doc.events;
  const at = new Date(ms(now) - Math.min(Math.max(0, Math.round(agoMs) || 0), MAX_AGO_MS));
  if (events.length >= MAX_EVENTS) return { recorded: false, event: null };
  const prev = [...events].reverse().find((e) => (def.source === "browser" ? e.source === "browser" : e.type === type));
  if (prev && Math.abs(ms(at) - ms(prev.at)) < COALESCE_MS) return { recorded: false, event: null };

  // Evidence rules: a hard cap per interview, and a short gap between pictures of the same kind.
  let evidenceAllowed = true;
  let evidenceNote = null;
  const withEvidence = events.filter((e) => e.evidenceAllowed);
  if (withEvidence.length >= maxEvidence) {
    evidenceAllowed = false;
    evidenceNote = "cap_reached";
  } else {
    const same = [...withEvidence].reverse().find((e) => e.type === type);
    if (same && Math.abs(ms(at) - ms(same.at)) < EVIDENCE_GAP_MS) {
      evidenceAllowed = false;
      evidenceNote = "rate_limited";
    }
  }

  const questionNumber = (phase === "mcq" ? doc.mcq.currentIndex : doc.voice.currentIndex) + 1;
  const offset = Number.isFinite(videoOffsetMs) ? Math.min(Math.max(0, Math.round(videoOffsetMs)), MAX_OFFSET_MS) : null;
  const event = {
    seq: events.length + 1,
    type,
    source: def.source,
    severity: def.severity,
    at,
    phase,
    questionNumber,
    videoOffsetMs: offset,
    evidenceAllowed,
    evidenceNote,
    evidence: { snapshot: null, screen: null },
  };
  events.push(event);
  return { recorded: true, event: events[events.length - 1] };
}

/** One list, oldest first, that covers every source. Old interviews (before Step 9A) have no `events`, so their
    Step 8 violations and Step 7 gaze events are merged in, unless a live event already describes the same incident. */
export function buildTimeline(doc) {
  const live = Array.from(doc.events ?? []);
  const items = live.map((e) => ({
    seq: e.seq,
    type: e.type,
    source: e.source,
    severity: e.severity,
    at: e.at,
    phase: e.phase,
    questionNumber: e.questionNumber,
    videoOffsetMs: e.videoOffsetMs ?? null,
    evidence: { snapshot: !!e.evidence?.snapshot, screen: !!e.evidence?.screen },
    evidenceNote: e.evidenceNote ?? null,
  }));
  const legacy = (type, at, phase, questionNumber) => {
    const def = EVENT_TYPES[type];
    if (!def) return;
    const matched = live.some((e) => e.type === type && Math.abs(ms(e.at) - ms(at)) < (def.source === "gaze" ? LEGACY_MATCH_MS : COALESCE_MS));
    if (matched) return;
    items.push({ seq: null, type, source: def.source, severity: def.severity, at, phase, questionNumber, videoOffsetMs: null, evidence: { snapshot: false, screen: false }, evidenceNote: null });
  };
  for (const v of Array.from(doc.violations ?? [])) legacy(v.type, v.at, v.phase, v.questionNumber);
  for (const t of Array.from(doc.voice?.turns ?? [])) {
    for (const g of Array.from(t.gaze?.events ?? [])) legacy(g.type, g.at, "voice", t.index + 1);
  }
  return items.sort((a, b) => ms(a.at) - ms(b.at));
}

/** Clean / Needs review / High concern from the events. Thresholds come from the settings. */
export function integrityLevel(timeline, thresholds = DEFAULT_THRESHOLDS) {
  const counts = { info: 0, warning: 0, serious: 0 };
  for (const e of timeline) counts[e.severity] += 1;
  const points = counts.info * POINTS.info + counts.warning * POINTS.warning + counts.serious * POINTS.serious;
  const level = points >= thresholds.highPoints ? "high_concern" : points >= thresholds.reviewPoints ? "needs_review" : "clean";
  return { level, points, counts, events: timeline.length };
}

const statusOf = (statuses) => {
  if (!statuses.length) return "unknown";
  if (statuses.every((s) => s === "on")) return "on";
  if (statuses.every((s) => s === "unavailable")) return "unavailable";
  return "partial";
};

/** How much of the interview the camera checks actually covered. "unknown" means the browser never said, which is
    different from "on with nothing noticed". Without this, an empty timeline could be mistaken for a clean one. */
export function gazeCoverage(doc) {
  const answers = Array.from(doc.mcq?.answers ?? []).filter((a) => a.coverage?.status);
  const turns = Array.from(doc.voice?.turns ?? []).filter((t) => t.gaze?.status);
  return {
    mcq: { status: statusOf(answers.map((a) => a.coverage.status)), samples: answers.reduce((s, a) => s + (a.coverage.samples || 0), 0) },
    voice: { status: statusOf(turns.map((t) => t.gaze.status)), samples: turns.reduce((s, t) => s + (t.gaze.samples || 0), 0) },
  };
}

export const COVERAGE_STATUSES = ["on", "partial", "unavailable"];
export const COVERAGE_FRAME_MS = 100; // the sound check looks about every 100 ms

/** The browser reports how much of a phase one automatic check covered (for now only "audio").
    Samples are capped by the time that really passed, and an older report never replaces a newer one. */
export function recordCoverage(doc, { phase, check, status, samples }, now) {
  if (!["mcq", "voice"].includes(phase)) throw new StateError("unknown_phase");
  if (!COVERAGE_STATUSES.includes(status)) throw new StateError("unknown_status");
  const startedAt = phase === "mcq" ? (isBegun(doc) ? (doc.mcq.begunAt ?? doc.mcq.questionStartedAt) : null) : doc.voice?.startedAt;
  if (!startedAt) throw new StateError("not_started");
  const elapsedMs = Math.max(0, ms(now) - ms(startedAt));
  const capped = status === "unavailable" ? 0 : Math.min(Math.max(0, Math.round(samples) || 0), Math.floor(elapsedMs / COVERAGE_FRAME_MS) + 50);
  doc.coverage ??= {};
  doc.coverage[phase] ??= {};
  const old = doc.coverage[phase][check];
  if (old && old.samples > capped) return false; // a late, older report
  doc.coverage[phase][check] = { status, samples: capped, updatedAt: now };
  return true;
}

/** What the sound check covered per phase. "unknown" = it never reported, which is not the same as "on". */
export function audioCoverage(doc) {
  const of = (phase) => {
    const e = doc.coverage?.[phase]?.audio;
    return e?.status ? { status: e.status, samples: e.samples || 0 } : { status: "unknown", samples: 0 };
  };
  return { mcq: of("mcq"), voice: of("voice") };
}

/** Everything the candidate (or later the recruiter) needs about integrity, in one object. */
export function integrityView(doc, thresholds = DEFAULT_THRESHOLDS, { withTimeline = false } = {}) {
  const timeline = buildTimeline(doc);
  const out = { ...integrityLevel(timeline, thresholds), coverage: { ...gazeCoverage(doc), audio: audioCoverage(doc) } };
  if (withTimeline) out.timeline = timeline;
  return out;
}
