import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeAi } = await import("../testing/fakes.js");
const { CONSENT_VERSION, CLIENT_EVENT_TYPES, EVENT_TYPES, PHASE_ONLY } = await import("../src/constants.js");
const { buildInterview, beginRound, submitAnswer } = await import("../src/services/mcq.js");
const { startVoice } = await import("../src/services/voice.js");
const { audioCoverage, integrityView, recordCoverage, recordEvent } = await import("../src/services/integrity.js");

const T0 = Date.parse("2026-01-01T00:00:00Z");
const at = (s) => new Date(T0 + s * 1000);
const qs = Array.from({ length: 5 }, (_, i) => ({ question: `Q${i}?????`, options: ["a", "b", "c", "d"], correct_index: 0, explanation: "e" }));
const mcqDoc = (opts = {}) => ({ _id: "1", ...buildInterview({ candidateId: "u", role: "Dev", level: "mid", questions: qs, limitSeconds: 30, now: at(0), ...opts }) });
const voiceDoc = () => {
  const d = mcqDoc();
  d.status = "mcq_passed";
  startVoice(d, { question: "Opening?", type: "opening" }, { total: 3, now: at(100) });
  return d;
};

test("audio event types: source audio, a warning, one phase each", () => {
  for (const t of ["speech_detected", "speech_mouth_closed"]) {
    assert.deepEqual(EVENT_TYPES[t], { source: "audio", severity: "warning" });
    assert.ok(CLIENT_EVENT_TYPES.includes(t));
  }
  assert.deepEqual(PHASE_ONLY, { speech_detected: "mcq", speech_mouth_closed: "voice" });
});

test("speech while the MCQ round runs is an event; the voice interview, where speaking is expected, refuses it", () => {
  const m = mcqDoc();
  const ok = recordEvent(m, { type: "speech_detected", agoMs: 3000 }, at(20));
  assert.equal(ok.recorded, true);
  assert.deepEqual([ok.event.source, ok.event.phase, ok.event.severity], ["audio", "mcq", "warning"]);
  assert.throws(() => recordEvent(m, { type: "speech_mouth_closed" }, at(30)), { code: "wrong_phase" });
  const v = voiceDoc();
  assert.throws(() => recordEvent(v, { type: "speech_detected" }, at(110)), { code: "wrong_phase" });
  const closed = recordEvent(v, { type: "speech_mouth_closed" }, at(110));
  assert.deepEqual([closed.recorded, closed.event.phase, closed.event.source], [true, "voice", "audio"]);
});

test("coverage is capped by elapsed time, replaced by newer reports and never by older ones", () => {
  const d = mcqDoc();
  assert.equal(recordCoverage(d, { phase: "mcq", check: "audio", status: "on", samples: 99999 }, at(10)), true);
  assert.deepEqual(audioCoverage(d).mcq, { status: "on", samples: 150 }); // 10 s = 100 looks + 50 allowance
  assert.equal(recordCoverage(d, { phase: "mcq", check: "audio", status: "on", samples: 60 }, at(11)), false); // older, smaller
  assert.equal(audioCoverage(d).mcq.samples, 150);
  assert.equal(recordCoverage(d, { phase: "mcq", check: "audio", status: "partial", samples: 200 }, at(20)), true);
  assert.deepEqual(audioCoverage(d).mcq, { status: "partial", samples: 200 });
  const silent = mcqDoc();
  recordCoverage(silent, { phase: "mcq", check: "audio", status: "unavailable", samples: 500 }, at(30));
  assert.deepEqual(audioCoverage(silent).mcq, { status: "unavailable", samples: 0 }); // nothing was checked, so no samples are claimed
});

test("coverage needs a started phase and valid values; 'unknown' is the default", () => {
  assert.deepEqual(audioCoverage(mcqDoc()), { mcq: { status: "unknown", samples: 0 }, voice: { status: "unknown", samples: 0 } });
  assert.throws(() => recordCoverage(mcqDoc({ awaitStart: true }), { phase: "mcq", check: "audio", status: "on", samples: 1 }, at(5)), { code: "not_started" });
  assert.throws(() => recordCoverage(mcqDoc(), { phase: "voice", check: "audio", status: "on", samples: 1 }, at(5)), { code: "not_started" }); // voice not started
  assert.throws(() => recordCoverage(mcqDoc(), { phase: "x", check: "audio", status: "on", samples: 1 }, at(5)), { code: "unknown_phase" });
  assert.throws(() => recordCoverage(mcqDoc(), { phase: "mcq", check: "audio", status: "great", samples: 1 }, at(5)), { code: "unknown_status" });
  const v = voiceDoc();
  assert.equal(recordCoverage(v, { phase: "voice", check: "audio", status: "on", samples: 30 }, at(110)), true);
  assert.equal(integrityView(v).coverage.audio.voice.status, "on");
  assert.equal(integrityView(v).coverage.audio.mcq.status, "unknown");
});

test("audio events count in the integrity level like any other", () => {
  const d = mcqDoc();
  recordEvent(d, { type: "speech_detected" }, at(10));
  recordEvent(d, { type: "no_face" }, at(20));
  assert.equal(integrityView(d).level, "needs_review"); // 2 warnings = 2 points
  assert.equal(integrityView(d).counts.warning, 2);
});

// ---------- over HTTP ----------
let nowMs = T0;
const advance = (s) => (nowMs += s * 1000);
const fake = { interviews: makeFakeInterview(), ai: makeFakeAi() };
const users = makeFakeUser();
let server, base, cand, other, rec;
const call = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const register = async (name, role) => (await call("POST", "/api/auth/register", null, { name, email: `${name}@example.com`, password: "Passw0rdOK", role })).body.token;
const consent = { version: CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture: false } };
const started = async (t = cand) => {
  const id = (await call("POST", "/api/interview/start", t, { role: "Backend Developer", level: "mid", count: 5 })).body.id;
  await call("POST", `/api/interview/${id}/mcq/begin`, t, { consent });
  return id;
};
const cover = (t, id, body) => call("POST", `/api/interview/${id}/coverage`, t, body);
const finish = async (t, id) => { advance(1000); await call("GET", `/api/interview/${id}`, t); };

before(async () => {
  server = createApp({ userModel: users, interviewModel: fake.interviews, aiClient: fake.ai, now: () => new Date(nowMs), startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, shuffleOptions: false, requireReferencePhoto: false, requireScreenShare: false }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  cand = await register("cand", "candidate");
  other = await register("other", "candidate");
  rec = await register("rec", "recruiter");
});
after(() => server.close());

test("/events takes the audio types in the right phase only", async () => {
  const id = await started();
  advance(5);
  const ok = await call("POST", `/api/interview/${id}/events`, cand, { type: "speech_detected", agoMs: 3000, videoOffsetMs: 1500 });
  assert.deepEqual([ok.status, ok.body.recorded, ok.body.evidenceAllowed], [200, true, true]);
  const bad = await call("POST", `/api/interview/${id}/events`, cand, { type: "speech_mouth_closed" });
  assert.deepEqual([bad.status, bad.body.error], [409, "wrong_phase"]);
  assert.equal((await call("POST", `/api/interview/${id}/violations`, cand, { type: "speech_detected" })).status, 400); // not a Layer 1 type
  await finish(cand, id);
  const t = (await call("GET", `/api/interview/${id}`, cand)).body.integrity.timeline;
  assert.deepEqual([t[0].type, t[0].source, t[0].phase], ["speech_detected", "audio", "mcq"]);
});

test("POST /coverage stores the sound check coverage and shows it in the state", async () => {
  const id = await started();
  advance(10);
  assert.deepEqual((await call("GET", `/api/interview/${id}`, cand)).body.integrity.coverage.audio.mcq, { status: "unknown", samples: 0 });
  assert.equal((await cover(cand, id, { phase: "mcq", check: "audio", status: "on", samples: 90 })).status, 200);
  assert.deepEqual((await call("GET", `/api/interview/${id}`, cand)).body.integrity.coverage.audio.mcq, { status: "on", samples: 90 });
  await cover(cand, id, { phase: "mcq", check: "audio", status: "on", samples: 40 }); // older report is ignored
  assert.equal((await call("GET", `/api/interview/${id}`, cand)).body.integrity.coverage.audio.mcq.samples, 90);
  assert.deepEqual((await cover(cand, id, { phase: "mcq", check: "audio", status: "on", samples: 9999999 })).status, 400); // absurd number
  await finish(cand, id);
});

test("POST /coverage: bad input, wrong person, phase not started", async () => {
  const id = await started();
  for (const body of [{}, { phase: "x", check: "audio", status: "on", samples: 1 }, { phase: "mcq", check: "environment", status: "on", samples: 1 }, { phase: "mcq", check: "audio", status: "fine", samples: 1 }, { phase: "mcq", check: "audio", status: "on", samples: -1 }, { phase: "mcq", check: "audio", status: "on", samples: 1.5 }]) {
    assert.equal((await cover(cand, id, body)).status, 400, JSON.stringify(body));
  }
  const good = { phase: "mcq", check: "audio", status: "on", samples: 5 };
  assert.equal((await cover(null, id, good)).status, 401);
  assert.equal((await cover(rec, id, good)).status, 403);
  assert.equal((await cover(other, id, good)).status, 404);
  const v = await cover(cand, id, { ...good, phase: "voice" });
  assert.deepEqual([v.status, v.body.error], [409, "not_started"]);
  const ready = (await call("POST", "/api/interview/start", other, { role: "Backend Developer", level: "mid", count: 5 })).body.id;
  assert.equal((await cover(other, ready, good)).body.error, "not_started"); // ready screen: nothing is checked yet
  await finish(cand, id);
  await call("GET", `/api/interview/${ready}`, other);
});

test("the consent version is checked: a page that still shows an older text cannot start", async () => {
  assert.equal(CONSENT_VERSION, "2026-12-v3"); // v3: object check, camera health, fullscreen, second screen, camera name
  const id = (await call("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 })).body.id;
  const old = await call("POST", `/api/interview/${id}/mcq/begin`, cand, { consent: { ...consent, version: "2026-12-v2" } });
  assert.deepEqual([old.status, old.body.error], [400, "consent_outdated"]); // a page that still shows the v1 text cannot start
  await call("POST", `/api/interview/${id}/mcq/begin`, cand, { consent });
  await finish(cand, id);
});
