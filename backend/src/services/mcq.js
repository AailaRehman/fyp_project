/* MCQ round rules. Pure functions: no database, no network, so they are easy to test.
   The server owns the clock and the answer key. The browser only shows questions and sends choices. */

import { CONSENT_VERSION } from "../constants.js";

export const PASS_PERCENT = 60;
export const GRACE_MS = 2000; // allowance for network delay when an answer arrives just after the limit
export const IN_PROGRESS = "mcq_in_progress";

export class StateError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const ms = (d) => new Date(d).getTime();

/** Has the candidate pressed Start? Interviews made before Step 9A have no begunAt but did start their clock. */
export const isBegun = (doc) => !!(doc.mcq.begunAt || doc.mcq.questionStartedAt);

/** shuffle(list) -> a new list in random order. The options are shuffled ONCE, here, and stored that way, so the
    answer key (correctIndex) always matches what the candidate sees and a refresh shows the same order. */
function arrange(q, shuffle) {
  const order = shuffle ? shuffle(q.options.map((_, i) => i)) : q.options.map((_, i) => i);
  return { options: order.map((i) => q.options[i]), correctIndex: order.indexOf(q.correct_index) };
}

/** awaitStart=true makes a "ready" interview: questions exist but the clock does not run until beginRound.
    The default (false) starts the clock at once, which the pure-logic tests use. */
export function buildInterview({ candidateId, role, level, questions, limitSeconds, now, mode = "practice", awaitStart = false, shuffle = null }) {
  return {
    candidate: candidateId,
    mode,
    role,
    level,
    status: IN_PROGRESS,
    verdict: null,
    verdictReason: null,
    autoSubmitted: false,
    violations: [],
    events: [],
    consent: null,
    mcq: {
      questions: questions.map((q) => {
        const { options, correctIndex } = arrange(q, shuffle);
        return { question: q.question, options, correctIndex, explanation: q.explanation || "" };
      }),
      answers: [],
      currentIndex: 0,
      readyAt: now,
      begunAt: awaitStart ? null : now,
      questionStartedAt: awaitStart ? null : now,
      limitSeconds,
      correctCount: 0,
      percent: null,
      passed: null,
      completedAt: null,
    },
  };
}

/** The candidate pressed Start (after the consent): only now does the clock begin. Calling it again changes nothing.
    Returns true if this call started the round. */
export function beginRound(doc, consent, now) {
  if (doc.status !== IN_PROGRESS) throw new StateError("not_in_progress");
  if (isBegun(doc)) return false;
  doc.mcq.begunAt = now;
  doc.mcq.questionStartedAt = now;
  doc.consent = { version: consent.version, acceptedAt: now, choices: consent.choices };
  return true;
}

export function remainingMs(doc, now) {
  const limit = doc.mcq.limitSeconds * 1000;
  if (!doc.mcq.questionStartedAt) return limit; // not started yet
  const left = limit - (ms(now) - ms(doc.mcq.questionStartedAt));
  return Math.max(0, Math.min(limit, left));
}

function finish(doc, at) {
  const m = doc.mcq;
  const total = m.questions.length;
  m.completedAt = at;
  m.percent = Math.round((m.correctCount * 1000) / total) / 10;
  m.passed = m.correctCount * 100 >= PASS_PERCENT * total; // integer maths, so 6 of 10 is exactly 60%
  doc.status = m.passed ? "mcq_passed" : "rejected";
  doc.verdict = m.passed ? null : "Reject";
  doc.verdictReason = m.passed ? null : "mcq_below_60";
}

function record(doc, selectedIndex, at, coverage) {
  const m = doc.mcq;
  const i = m.currentIndex;
  const correct = selectedIndex !== null && selectedIndex === m.questions[i].correctIndex;
  m.answers.push({ index: i, selectedIndex, correct, timedOut: selectedIndex === null, answeredAt: at, ...(coverage && { coverage }) });
  if (correct) m.correctCount += 1;
  m.currentIndex = i + 1;
  if (m.currentIndex >= m.questions.length) finish(doc, at);
  else m.questionStartedAt = at;
}

/** Ends the round on the spot (too many violations). Questions not yet reached count as unanswered, and the round
    is a Reject however well it was going. */
export function abortRound(doc, at) {
  while (doc.status === IN_PROGRESS) record(doc, null, at);
  doc.mcq.passed = false;
  doc.status = "rejected";
  doc.verdict = "Reject";
  doc.verdictReason = "auto_submitted";
  doc.autoSubmitted = true;
}

/** Marks every question whose time (plus the grace allowance) has passed as timed out.
    Refreshing the page or closing the tab therefore never gives extra time. Returns true if anything changed. */
export function expireOverdue(doc, now, { readyMs = 0 } = {}) {
  const m = doc.mcq;
  const limit = m.limitSeconds * 1000;
  let changed = false;
  if (doc.status === IN_PROGRESS && !isBegun(doc)) {
    // Nobody pressed Start for a long time: close it so it does not block a new interview.
    if (readyMs > 0 && ms(now) - ms(m.readyAt) > readyMs) {
      doc.status = "abandoned";
      return true;
    }
    return false;
  }
  while (doc.status === IN_PROGRESS && ms(now) - ms(m.questionStartedAt) > limit + GRACE_MS) {
    record(doc, null, new Date(ms(m.questionStartedAt) + limit));
    changed = true;
  }
  return changed;
}

const COVERAGE_STATUSES = ["on", "unavailable"];

/** What the browser says about its camera checks during one question. Capped by what the time allows. */
export function sanitizeCoverage(c, elapsedMs) {
  if (!c) return undefined;
  const status = COVERAGE_STATUSES.includes(c.status) ? c.status : "unavailable";
  if (status !== "on") return { status, samples: 0, faceSamples: 0 };
  const samples = Math.min(Math.max(0, Math.round(c.samples) || 0), Math.floor(Math.max(0, elapsedMs) / 1000) + 2);
  return { status, samples, faceSamples: Math.min(Math.max(0, Math.round(c.faceSamples) || 0), samples) };
}

export function submitAnswer(doc, { questionIndex, selectedIndex, coverage }, now) {
  expireOverdue(doc, now);
  if (doc.status !== IN_PROGRESS) throw new StateError("not_in_progress");
  if (!isBegun(doc)) throw new StateError("not_started");
  if (questionIndex !== doc.mcq.currentIndex) throw new StateError("stale_question");
  record(doc, selectedIndex, now, sanitizeCoverage(coverage, ms(now) - ms(doc.mcq.questionStartedAt)));
}

export function result(doc) {
  const m = doc.mcq;
  const total = m.questions.length;
  const out = {
    correctCount: m.correctCount,
    total,
    percent: m.percent,
    passed: m.passed,
    verdict: doc.verdict,
    verdictReason: doc.verdictReason,
    passPercent: PASS_PERCENT,
    nextPhase: m.passed ? "interview" : null,
  };
  if (doc.mode === "practice") {
    // Practice rounds show the answer key once the round is over. Recruiter sessions will not.
    out.review = m.questions.map((q, i) => ({
      question: q.question,
      options: Array.from(q.options),
      selectedIndex: m.answers[i].selectedIndex ?? null,
      correctIndex: q.correctIndex,
      correct: m.answers[i].correct,
      timedOut: m.answers[i].timedOut,
      explanation: q.explanation,
    }));
  }
  return out;
}

/** What the browser is allowed to see. While the round runs there is no answer key in here. */
export function publicState(doc, now) {
  const m = doc.mcq;
  const base = {
    id: String(doc._id),
    role: doc.role,
    level: doc.level,
    mode: doc.mode,
    status: doc.status,
    total: m.questions.length,
    limitSeconds: m.limitSeconds,
  };
  if (doc.status === IN_PROGRESS && !isBegun(doc)) {
    // Ready screen: no question is sent before the candidate presses Start.
    return { ...base, ready: true, consentVersion: CONSENT_VERSION };
  }
  if (doc.status === IN_PROGRESS) {
    const q = m.questions[m.currentIndex];
    return {
      ...base,
      current: { index: m.currentIndex, question: q.question, options: Array.from(q.options), remainingMs: remainingMs(doc, now) },
    };
  }
  if (doc.status === "abandoned") return { ...base, result: { abandoned: true, correctCount: 0, total: base.total, percent: null, passed: false, verdict: null, verdictReason: "not_started", nextPhase: null } };
  return { ...base, result: result(doc) };
}
