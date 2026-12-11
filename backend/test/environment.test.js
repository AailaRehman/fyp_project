import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeAi } = await import("../testing/fakes.js");
const C = await import("../src/constants.js");
const { buildInterview, submitAnswer } = await import("../src/services/mcq.js");
const { startVoice } = await import("../src/services/voice.js");
const I = await import("../src/services/integrity.js");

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
const NEW = ["phone_visible", "second_person_visible", "laptop_visible", "book_visible", "camera_covered", "camera_frozen", "fullscreen_exit", "second_monitor", "virtual_camera"];

test("new event types: sources, severities, and every one is accepted from the browser", () => {
  const want = {
    phone_visible: ["object", "serious"], second_person_visible: ["object", "serious"], laptop_visible: ["object", "warning"], book_visible: ["object", "info"],
    camera_covered: ["environment", "serious"], camera_frozen: ["environment", "warning"], fullscreen_exit: ["environment", "warning"],
    second_monitor: ["environment", "warning"], virtual_camera: ["environment", "warning"],
  };
  for (const t of NEW) {
    assert.deepEqual([C.EVENT_TYPES[t].source, C.EVENT_TYPES[t].severity], want[t], t);
    assert.ok(C.CLIENT_EVENT_TYPES.includes(t), t);
    assert.ok(!C.VIOLATION_TYPES.includes(t), t); // none of them goes through the Layer 1 endpoint or counts as a strike
  }
  assert.deepEqual(C.DETAIL_TYPES, ["virtual_camera"]);
});

test("they work in both phases, and a book carries no weight in the level", () => {
  for (const d of [mcqDoc(), voiceDoc()]) for (const [i, t] of NEW.entries()) assert.equal(I.recordEvent(d, { type: t }, at(120 + i * 20)).recorded, true, t);
  const d = mcqDoc();
  for (let i = 0; i < 5; i++) I.recordEvent(d, { type: "book_visible" }, at(10 + i * 30));
  assert.equal(I.integrityView(d).level, "clean"); // five books on a shelf: still clean
  I.recordEvent(d, { type: "phone_visible" }, at(300));
  assert.equal(I.integrityView(d).level, "needs_review"); // one phone: 3 points
});

test("the camera name is kept only for virtual_camera, cleaned, and cut at 80 characters", () => {
  const d = mcqDoc();
  const v = I.recordEvent(d, { type: "virtual_camera", detail: "  OBS\n Virtual\tCamera <script> " }, at(10)).event;
  assert.equal(v.detail, "OBS Virtual Camera script");
  assert.equal(I.recordEvent(d, { type: "phone_visible", detail: "should be dropped" }, at(20)).event.detail, null);
  assert.equal(I.recordEvent(d, { type: "second_monitor", detail: "x" }, at(30)).event.detail, null);
  assert.equal(I.recordEvent(d, { type: "virtual_camera", detail: "A".repeat(500) }, at(40)).event.detail.length, 80);
  assert.equal(I.recordEvent(d, { type: "virtual_camera", detail: 42 }, at(50)).event.detail, null);
  assert.equal(I.cleanDetail("   "), null);
  assert.equal(I.buildTimeline(d)[0].detail, "OBS Virtual Camera script"); // and it reaches the timeline
  assert.equal(I.buildTimeline(d)[1].detail, null);
});

test("coverage works for each check, caps by that check's own rhythm, and keeps 'expected'", () => {
  const d = mcqDoc();
  assert.equal(I.recordCoverage(d, { phase: "mcq", check: "objects", status: "on", samples: 9999, expected: 9999 }, at(60)), true);
  assert.deepEqual(I.checkCoverage(d, "objects").mcq, { status: "on", samples: 25, expected: 25 }); // 60 s / 3 s = 20, plus 5
  assert.equal(I.recordCoverage(d, { phase: "mcq", check: "camera", status: "partial", samples: 400, expected: 30 }, at(60)), true);
  assert.deepEqual(I.checkCoverage(d, "camera").mcq, { status: "partial", samples: 35, expected: 30 }); // 60 s / 2 s = 30, plus 5
  assert.deepEqual(I.checkCoverage(d, "audio").mcq, { status: "unknown", samples: 0 });
  assert.equal(I.recordCoverage(d, { phase: "mcq", check: "objects", status: "on", samples: 10 }, at(61)), false); // older report
  assert.equal(I.recordCoverage(d, { phase: "mcq", check: "objects", status: "on", samples: 25, expected: 5000 }, at(62)), true);
  assert.equal(I.checkCoverage(d, "objects").mcq.expected, 25);
  const none = mcqDoc();
  I.recordCoverage(none, { phase: "mcq", check: "objects", status: "unavailable", samples: 50, expected: 50 }, at(60));
  assert.deepEqual(I.checkCoverage(none, "objects").mcq, { status: "unavailable", samples: 0 }); // nothing was checked: no expected either
  assert.throws(() => I.recordCoverage(d, { phase: "mcq", check: "environment", status: "on", samples: 1 }, at(60)), { code: "unknown_check" });
  const v = voiceDoc();
  I.recordCoverage(v, { phase: "voice", check: "objects", status: "on", samples: 3, expected: 3 }, at(110));
  const view = I.integrityView(v).coverage;
  assert.deepEqual([view.objects.voice.status, view.objects.mcq.status, view.camera.voice.status, view.audio.voice.status], ["on", "unknown", "unknown", "unknown"]);
});

test("hints: very fast correct answers, and the same event repeated; they never change the level", () => {
  const d = mcqDoc();
  [1, 2, 3, 4].forEach((s, i) => submitAnswer(d, { questionIndex: i, selectedIndex: 0 }, at(s))); // 1 s each, all correct
  const h = I.hintsFor(d, []);
  assert.deepEqual(h, [{ code: "fast_correct_answers", count: 4, seconds: 2.5 }]);
  assert.equal(I.integrityView(d).level, "clean");
  const slow = mcqDoc();
  [10, 20, 30, 40].forEach((s, i) => submitAnswer(slow, { questionIndex: i, selectedIndex: 0 }, at(s)));
  assert.deepEqual(I.hintsFor(slow, []), []); // 10 s each: ordinary
  const wrong = mcqDoc();
  [1, 2, 3, 4].forEach((s, i) => submitAnswer(wrong, { questionIndex: i, selectedIndex: 2 }, at(s))); // fast but wrong
  assert.deepEqual(I.hintsFor(wrong, []), []);
  const two = mcqDoc();
  [1, 2].forEach((s, i) => submitAnswer(two, { questionIndex: i, selectedIndex: 0 }, at(s)));
  assert.deepEqual(I.hintsFor(two, []), []); // two is not a pattern
  const tl = [...Array(4)].map(() => ({ type: "looking_away" })).concat([...Array(3)].map(() => ({ type: "tab_switch" })), [{ type: "book_visible" }]);
  assert.deepEqual(I.hintsFor(mcqDoc(), tl), [{ code: "repeated_event", type: "looking_away", count: 4 }]);
});

// ---------- over HTTP ----------
let nowMs = T0;
const advance = (s) => (nowMs += s * 1000);
const fake = { interviews: makeFakeInterview(), ai: makeFakeAi() };
const users = makeFakeUser();
let server, base, cand;
const call = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
before(async () => {
  server = createApp({ userModel: users, interviewModel: fake.interviews, aiClient: fake.ai, now: () => new Date(nowMs), startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, shuffleOptions: false, requireReferencePhoto: false, requireScreenShare: false }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  cand = (await call("POST", "/api/auth/register", null, { name: "cand", email: "cand@example.com", password: "Passw0rdOK", role: "candidate" })).body.token;
});
after(() => server.close());

test("HTTP: the new events, the camera name, new coverage checks, and the hints in the state", async () => {
  const id = (await call("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 })).body.id;
  const consent = { version: C.CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture: false } };
  await call("POST", `/api/interview/${id}/mcq/begin`, cand, { consent });
  advance(5);
  const ev = (type, extra = {}) => call("POST", `/api/interview/${id}/events`, cand, { type, ...extra });
  const vc = await ev("virtual_camera", { detail: "OBS Virtual Camera" });
  assert.deepEqual([vc.status, vc.body.recorded, vc.body.evidenceAllowed], [200, true, true]);
  advance(5);
  assert.equal((await ev("phone_visible", { agoMs: 3000, detail: "ignored" })).body.recorded, true);
  assert.equal((await ev("phone_visible", { detail: "x".repeat(201) })).status, 400); // too long for the schema
  assert.equal((await ev("laptop_visible", { videoOffsetMs: -1 })).status, 400);
  assert.equal((await call("POST", `/api/interview/${id}/violations`, cand, { type: "phone_visible" })).status, 400); // not a Layer 1 type
  const cov = (check, body) => call("POST", `/api/interview/${id}/coverage`, cand, { phase: "mcq", check, ...body });
  assert.equal((await cov("objects", { status: "on", samples: 3, expected: 3 })).status, 200);
  assert.equal((await cov("camera", { status: "on", samples: 4, expected: 5 })).status, 200);
  assert.equal((await cov("environment", { status: "on", samples: 1 })).status, 400);
  const st = (await call("GET", `/api/interview/${id}`, cand)).body.integrity;
  assert.deepEqual(st.coverage.objects.mcq, { status: "on", samples: 3, expected: 3 });
  assert.deepEqual(st.coverage.camera.mcq, { status: "on", samples: 4, expected: 5 });
  assert.deepEqual(st.hints, []);
  assert.equal(st.level, "needs_review"); // virtual camera (warning, 1 point) + phone (serious, 3 points) = 4 points
  advance(1000);
  await call("GET", `/api/interview/${id}`, cand);
  const t = (await call("GET", `/api/interview/${id}`, cand)).body.integrity.timeline;
  assert.deepEqual(t.map((e) => [e.type, e.source, e.detail]), [["virtual_camera", "environment", "OBS Virtual Camera"], ["phone_visible", "object", null]]);
});
