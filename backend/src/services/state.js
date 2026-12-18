import * as mcq from "./mcq.js";
import * as voice from "./voice.js";
import { countedViolations } from "./violations.js";
import { DEFAULT_THRESHOLDS, integrityView } from "./integrity.js";

export const OPEN_STATUSES = [mcq.IN_PROGRESS, voice.VOICE_IN_PROGRESS];

/** The one place that decides what the browser sees, whichever phase the interview is in. */
export function publicState(doc, now, { violationLimit = 0, thresholds = DEFAULT_THRESHOLDS, requireReferencePhoto = false, requireScreenShare = false, retentionDays = 30 } = {}) {
  // An interview closed on the ready screen never reached the voice phase, so it has the MCQ-style state.
  const inVoice = voice.isVoiceStatus(doc.status) && !(doc.status === voice.ABANDONED && !doc.voice?.turns?.length);
  const base = inVoice ? voice.publicVoiceState(doc) : mcq.publicState(doc, now);
  const open = OPEN_STATUSES.includes(doc.status);
  // The ready screen needs to know whether the reference photo is done and whether Start will insist on it.
  if (base.ready) Object.assign(base, { referencePhoto: !!doc.referencePhoto, requireReferencePhoto, retentionDays, mode: doc.mode });
  return {
    ...base,
    autoSubmitted: !!doc.autoSubmitted,
    requireScreenShare, // the voice page needs it too: the share must still be on there
    resumeUsed: !!doc.resumeSummary, // the voice questions are shaped by the resume
    violations: violationView(doc, violationLimit),
    // The full timeline is only sent once the interview is over, the level is always there.
    integrity: integrityView(doc, thresholds, { withTimeline: !open }),
  };
}

/** What the candidate may see about rule breaks: how many count, and the log. limit 0 = no automatic submission. */
function violationView(doc, limit) {
  return {
    count: countedViolations(doc),
    limit,
    items: Array.from(doc.violations ?? [], (v) => ({ type: v.type, phase: v.phase, questionNumber: v.questionNumber, counted: v.counted })),
  };
}

/** One line per interview for the history list. */
export function summary(doc, thresholds = DEFAULT_THRESHOLDS) {
  const m = doc.mcq;
  const v = doc.voice;
  const started = v?.turns?.length > 0;
  return {
    id: String(doc._id),
    role: doc.role,
    level: doc.level,
    mode: doc.mode,
    status: doc.status,
    verdict: doc.verdict,
    total: m.questions.length,
    answered: m.answers.length,
    correctCount: m.correctCount,
    percent: m.percent,
    voice: started
      ? {
          total: v.total,
          answered: v.turns.filter((t) => t.answer !== null && t.answer !== undefined).length,
          overall: doc.status === voice.COMPLETED ? v.scores.overall : null,
          gazeEvents: doc.status === voice.COMPLETED ? v.gaze.events : null,
        }
      : null,
    violations: countedViolations(doc),
    integrityLevel: integrityView(doc, thresholds).level,
    autoSubmitted: !!doc.autoSubmitted,
    createdAt: doc.createdAt,
  };
}
