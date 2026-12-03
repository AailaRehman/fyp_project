import { test } from "node:test";
import assert from "node:assert/strict";
import { beginRound, buildInterview, expireOverdue, publicState as mcqState, remainingMs, sanitizeCoverage, submitAnswer, StateError } from "../src/services/mcq.js";
import { startVoice, submitTurn, sanitizePauses, sanitizeGaze } from "../src/services/voice.js";
import { EVIDENCE_GAP_MS, MAX_EVENTS, buildTimeline, gazeCoverage, integrityLevel, recordEvent } from "../src/services/integrity.js";
import { recordViolation } from "../src/services/violations.js";
import { shuffleList } from "../src/services/shuffle.js";
import { ALL_EVENT_TYPES, CLIENT_EVENT_TYPES, EVENT_SOURCES, EVENT_TYPES, SEVERITIES, VIOLATION_TYPES } from "../src/constants.js";

const T0 = Date.parse("2026-01-01T00:00:00Z");
const at = (s) => new Date(T0 + s * 1000);
const qs = (n) => Array.from({ length: n }, (_, i) => ({ question: `Q${i}?????`, options: ["a", "b", "c", "d"].map((o) => `${o}${i}`), correct_index: 0, explanation: "e" }));
const mcqDoc = (opts = {}) => ({ _id: "1", ...buildInterview({ candidateId: "u", role: "Dev", level: "mid", questions: qs(5), limitSeconds: 30, now: at(0), ...opts }) });
const consent = { version: "v", choices: { video: true, audio: true, snapshots: true, screenCapture: false } };
const voiceDoc = () => {
  const d = mcqDoc();
  d.status = "mcq_passed";
  startVoice(d, { question: "Opening?", type: "opening" }, { total: 3, now: at(0) });
  return d;
};

test("the event type table is consistent", () => {
  for (const [type, def] of Object.entries(EVENT_TYPES)) {
    assert.ok(EVENT_SOURCES.includes(def.source), type);
    assert.ok(SEVERITIES.includes(def.severity), type);
  }
  assert.ok(VIOLATION_TYPES.every((t) => ALL_EVENT_TYPES.includes(t)));
  assert.ok(CLIENT_EVENT_TYPES.every((t) => ALL_EVENT_TYPES.includes(t)));
  assert.ok(!CLIENT_EVENT_TYPES.some((t) => VIOLATION_TYPES.includes(t))); // each kind has one endpoint
});

test("source, severity, phase, question number and time are set by the server", () => {
  const d = mcqDoc();
  submitAnswer(d, { questionIndex: 0, selectedIndex: 0 }, at(5));
  const { recorded, event } = recordEvent(d, { type: "multiple_faces", agoMs: 2000, source: "browser", severity: "info" }, at(10));
  assert.equal(recorded, true);
  assert.deepEqual([event.seq, event.type, event.source, event.severity, event.phase, event.questionNumber], [1, "multiple_faces", "gaze", "serious", "mcq", 2]);
  assert.equal(event.at.getTime(), at(8).getTime());
  assert.deepEqual(event.evidence, { snapshot: null, screen: null });
  assert.throws(() => recordEvent(d, { type: "teleport" }, at(11)), { code: "unknown_event_type" });
});

test("nothing is recorded on the ready screen or after the round", () => {
  const ready = mcqDoc({ awaitStart: true });
  assert.throws(() => recordEvent(ready, { type: "no_face" }, at(1)), { code: "not_started" });
  assert.throws(() => recordViolation(ready, { type: "copy" }, at(1)), { code: "not_started" });
  const done = mcqDoc();
  for (let i = 0; i < 5; i++) submitAnswer(done, { questionIndex: i, selectedIndex: 0 }, at(i + 1));
  assert.throws(() => recordEvent(done, { type: "no_face" }, at(9)), { code: "not_in_progress" });
});

test("browser events close together are one incident, gaze events are judged per type", () => {
  const d = mcqDoc();
  assert.equal(recordEvent(d, { type: "window_blur" }, at(10)).recorded, true);
  assert.equal(recordEvent(d, { type: "tab_switch" }, at(10.5)).recorded, false);
  assert.equal(recordEvent(d, { type: "no_face" }, at(10.6)).recorded, true); // another source: not merged
  assert.equal(recordEvent(d, { type: "looking_away" }, at(10.7)).recorded, true); // another gaze type: not merged
  assert.equal(recordEvent(d, { type: "no_face" }, at(11)).recorded, false); // same gaze type within 1.5 s
  assert.equal(d.events.length, 3);
});

test("evidence: one picture per type per 10 s, the event itself is always kept", () => {
  const d = mcqDoc();
  const a = recordEvent(d, { type: "no_face" }, at(10)).event;
  const b = recordEvent(d, { type: "no_face" }, at(10 + EVIDENCE_GAP_MS / 1000 - 6)).event; // 4 s later
  const c = recordEvent(d, { type: "looking_away" }, at(15)).event; // another type is independent
  const e = recordEvent(d, { type: "no_face" }, at(10 + EVIDENCE_GAP_MS / 1000)).event; // exactly 10 s later
  assert.deepEqual([a.evidenceAllowed, b.evidenceAllowed, c.evidenceAllowed, e.evidenceAllowed], [true, false, true, true]);
  assert.equal(b.evidenceNote, "rate_limited");
  assert.equal(d.events.length, 4);
});

test("evidence: the cap per interview stops pictures, not events", () => {
  const d = mcqDoc();
  const types = ["no_face", "looking_away", "multiple_faces"];
  const out = types.map((type, i) => recordEvent(d, { type }, at(10 + i * 3), { maxEvidence: 2 }).event);
  assert.deepEqual(out.map((e) => e.evidenceAllowed), [true, true, false]);
  assert.equal(out[2].evidenceNote, "cap_reached");
  assert.equal(recordEvent(mcqDoc(), { type: "no_face" }, at(10), { maxEvidence: 0 }).event.evidenceAllowed, false);
});

test("the number of events is capped", () => {
  const d = mcqDoc();
  d.events = Array.from({ length: MAX_EVENTS }, (_, i) => ({ seq: i + 1, type: "no_face", source: "gaze", severity: "warning", at: at(-100), evidenceAllowed: false }));
  assert.equal(recordEvent(d, { type: "looking_away" }, at(10)).recorded, false);
  assert.equal(d.events.length, MAX_EVENTS);
});

test("videoOffsetMs is kept when sensible and cleaned otherwise", () => {
  const d = mcqDoc();
  const off = (v, t) => recordEvent(d, { type: "no_face", videoOffsetMs: v }, at(t)).event.videoOffsetMs;
  assert.equal(off(12345.6, 10), 12346);
  assert.equal(off(-5, 20), 0);
  assert.equal(off(undefined, 30), null);
  assert.equal(off(Number.NaN, 40), null);
  assert.equal(off(1e12, 50), 4 * 3600 * 1000);
});

test("integrity level: clean, needs review, high concern", () => {
  const ev = (...sev) => sev.map((severity) => ({ severity }));
  assert.equal(integrityLevel([]).level, "clean");
  assert.equal(integrityLevel(ev("info", "info", "info", "info")).level, "clean"); // notes carry no weight
  assert.equal(integrityLevel(ev("warning")).level, "clean");
  assert.equal(integrityLevel(ev("warning", "warning")).level, "needs_review"); // 2 points
  assert.equal(integrityLevel(ev("serious")).level, "needs_review"); // 3 points
  assert.equal(integrityLevel(ev("serious", "serious")).level, "high_concern"); // 6 points
  assert.equal(integrityLevel(ev("warning", "warning", "warning", "warning", "warning", "warning")).level, "high_concern");
  assert.deepEqual(integrityLevel(ev("warning", "serious", "info")), { level: "needs_review", points: 4, counts: { info: 1, warning: 1, serious: 1 }, events: 3 });
  assert.equal(integrityLevel(ev("warning"), { reviewPoints: 1, highPoints: 5 }).level, "needs_review"); // thresholds are settings
});

test("the timeline merges old-style records and does not double count live events", () => {
  const d = voiceDoc();
  // Step 8 violation without a live event (an interview made before 9A) and one that has a live event
  d.violations.push({ type: "copy", at: at(5), phase: "voice", questionNumber: 1, counted: true });
  recordViolation(d, { type: "paste" }, at(8), 0);
  // Step 7 gaze event stored in the turn, and a live gaze event for the same incident
  const g = sanitizeGaze({ status: "on", samples: 10, faceSamples: 8, events: [{ type: "no_face", atMs: 12000, durationMs: 4000 }, { type: "looking_away", atMs: 14000, durationMs: 3000 }] }, 20000);
  recordEvent(d, { type: "no_face" }, at(12));
  submitTurn(d, { turnIndex: 0, answer: "words", pauses: sanitizePauses({}, 20000), gaze: g },
    { technical: 5, communication: 5, confidence: 5, overall: 5, feedback: "f" }, { question: "Next?????", type: "follow_up" }, at(20));
  const t = buildTimeline(d);
  assert.deepEqual(t.map((e) => e.type), ["copy", "paste", "no_face", "looking_away"]);
  assert.deepEqual(t.map((e) => e.seq), [null, 1, 2, null]);
  assert.equal(t.find((e) => e.type === "copy").severity, "warning");
  assert.deepEqual(t.map((e) => e.source), ["browser", "browser", "gaze", "gaze"]);
});

test("coverage tells 'not checked' apart from 'nothing noticed'", () => {
  const d = mcqDoc();
  assert.equal(gazeCoverage(d).mcq.status, "unknown");
  submitAnswer(d, { questionIndex: 0, selectedIndex: 0, coverage: { status: "on", samples: 10, faceSamples: 9 } }, at(15));
  assert.deepEqual(gazeCoverage(d).mcq, { status: "on", samples: 10 });
  submitAnswer(d, { questionIndex: 1, selectedIndex: 0, coverage: { status: "unavailable" } }, at(16));
  assert.equal(gazeCoverage(d).mcq.status, "partial");
  assert.deepEqual(sanitizeCoverage({ status: "on", samples: 999, faceSamples: 5000 }, 4000), { status: "on", samples: 6, faceSamples: 6 }); // cannot check more often than time allows
  assert.equal(sanitizeCoverage(undefined, 1000), undefined);
  assert.equal(gazeCoverage(voiceDoc()).voice.status, "unknown"); // no answered question yet: nothing reported
});

test("the clock starts at Start, not when the interview is created", () => {
  const d = mcqDoc({ awaitStart: true });
  assert.equal(d.mcq.questionStartedAt, null);
  assert.equal(remainingMs(d, at(9999)), 30000); // however long the ready screen takes
  const view = mcqState(d, at(5));
  assert.equal(view.ready, true);
  assert.equal(view.current, undefined); // no question before Start
  assert.throws(() => submitAnswer(d, { questionIndex: 0, selectedIndex: 0 }, at(5)), { code: "not_started" });
  assert.equal(expireOverdue(d, at(600)), false); // nothing times out while waiting

  assert.equal(beginRound(d, consent, at(600)), true);
  assert.equal(d.mcq.questionStartedAt.getTime(), at(600).getTime());
  assert.deepEqual(d.consent, { version: "v", acceptedAt: at(600), choices: consent.choices });
  assert.equal(mcqState(d, at(610)).current.remainingMs, 20000);
  assert.equal(beginRound(d, consent, at(620)), false); // pressing Start twice does not restart the clock
  assert.equal(d.mcq.questionStartedAt.getTime(), at(600).getTime());
});

test("a ready interview that nobody starts is closed after the idle time", () => {
  const d = mcqDoc({ awaitStart: true });
  assert.equal(expireOverdue(d, at(1799), { readyMs: 1800000 }), false);
  assert.equal(expireOverdue(d, at(1801), { readyMs: 1800000 }), true);
  assert.equal(d.status, "abandoned");
  assert.throws(() => beginRound(d, consent, at(1802)), StateError);
});

test("interviews made before 9A (clock already running, no begunAt) still work", () => {
  const d = mcqDoc();
  d.mcq.begunAt = undefined;
  assert.equal(mcqState(d, at(5)).current.remainingMs, 25000);
  assert.equal(beginRound(d, consent, at(6)), false);
});

test("option shuffle keeps the answer key correct and shows the same order every time", () => {
  const reverse = (l) => [...l].reverse();
  const d = mcqDoc({ shuffle: reverse });
  d.mcq.questions.forEach((q, i) => {
    assert.deepEqual(Array.from(q.options), [`d${i}`, `c${i}`, `b${i}`, `a${i}`]);
    assert.equal(q.options[q.correctIndex], `a${i}`); // the original correct option
  });
  assert.deepEqual(mcqState(d, at(1)).current.options, ["d0", "c0", "b0", "a0"]);
  assert.equal(JSON.stringify(mcqState(d, at(1))).includes("correct"), false);
  submitAnswer(d, { questionIndex: 0, selectedIndex: 3 }, at(2)); // "a0" is now at position 3
  assert.equal(d.mcq.answers[0].correct, true);
  submitAnswer(d, { questionIndex: 1, selectedIndex: 0 }, at(3));
  assert.equal(d.mcq.answers[1].correct, false);
});

test("shuffleList returns a permutation and really varies", () => {
  const base = [0, 1, 2, 3];
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const s = shuffleList(base);
    assert.deepEqual([...s].sort(), base);
    seen.add(s.join(""));
  }
  assert.ok(seen.size > 12); // 24 orders exist
  assert.deepEqual(base, [0, 1, 2, 3]); // input untouched
  assert.deepEqual(shuffleList(base, () => 0), [1, 2, 3, 0]);
});

test("limit 0 never submits automatically, a limit above 0 still does", () => {
  const off = mcqDoc();
  for (let i = 0; i < 6; i++) assert.equal(recordViolation(off, { type: "copy" }, at(10 + i * 3), 0).autoSubmitted, false);
  assert.equal(off.status, "mcq_in_progress");
  assert.equal(off.violations.length, 6);
  assert.equal(off.events.length, 6); // evidence kept, interview continues

  const on = mcqDoc();
  const results = [0, 1, 2].map((i) => recordViolation(on, { type: "copy" }, at(10 + i * 3), 3).autoSubmitted);
  assert.deepEqual(results, [false, false, true]);
  assert.equal(on.status, "rejected");
});

test("the violation result keeps its old shape, with the event reachable on the side", () => {
  const d = mcqDoc();
  const r = recordViolation(d, { type: "tab_switch", videoOffsetMs: 7000 }, at(10), 3);
  assert.deepEqual(Object.keys(r).sort(), ["autoSubmitted", "counted", "recorded"]);
  assert.equal(r.event.videoOffsetMs, 7000);
  assert.equal(d.events[0].severity, "warning");
});
