import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeAi } = await import("../testing/fakes.js");
const { CONSENT_VERSION } = await import("../src/constants.js");

let nowMs = Date.parse("2026-01-01T00:00:00Z");
const advance = (s) => (nowMs += s * 1000);
const fake = { interviews: makeFakeInterview(), ai: makeFakeAi() };
let server, base, cand, other, rec;

const call = async (method, path, token, body) => {
  const r = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const register = async (name, role) =>
  (await call("POST", "/api/auth/register", null, { name, email: `${name}@example.com`, password: "Passw0rdOK", role })).body.token;
const consent = (over = {}) => ({ version: CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture: false }, ...over });
const create = (t) => call("POST", "/api/interview/start", t, { role: "Backend Developer", level: "mid", count: 5 });
const begin = (t, id, c = consent()) => call("POST", `/api/interview/${id}/mcq/begin`, t, { consent: c });
const mcq = (t, id, i, sel, extra = {}) => call("POST", `/api/interview/${id}/mcq/answer`, t, { questionIndex: i, selectedIndex: sel, ...extra });
const event = (t, id, type, extra = {}) => call("POST", `/api/interview/${id}/events`, t, { type, ...extra });
const violation = (t, id, type, extra = {}) => call("POST", `/api/interview/${id}/violations`, t, { type, ...extra });
const get = (t, id) => call("GET", `/api/interview/${id}`, t);
const row = (id) => fake.interviews.rows.find((r) => String(r._id) === id);
const finish = async (t, id) => { advance(1000); await get(t, id); }; // everything left times out

function makeServer(extra) {
  return createApp({ requireReferencePhoto: false, requireScreenShare: false, userModel: users, interviewModel: fake.interviews, aiClient: fake.ai, now: () => new Date(nowMs), startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, ...extra }).listen(0);
}
const users = makeFakeUser();

before(async () => {
  server = makeServer({ shuffleOptions: false });
  base = `http://127.0.0.1:${server.address().port}`;
  cand = await register("cand", "candidate");
  other = await register("other", "candidate");
  rec = await register("rec", "recruiter");
});
after(() => server.close());

test("a new interview waits on the ready screen: no question, no answer key, no clock", async () => {
  const s = await create(cand);
  assert.equal(s.status, 201);
  assert.equal(s.body.ready, true);
  assert.equal(s.body.current, undefined);
  assert.equal(s.body.consentVersion, CONSENT_VERSION);
  assert.deepEqual([s.body.mode, s.body.retentionDays, s.body.referencePhoto], ["practice", 30, false]); // what the ready screen needs to word the consent
  assert.equal(JSON.stringify(s.body).includes("Call 1 question"), false); // not even the question text
  assert.equal(row(s.body.id).mcq.questionStartedAt, null);
  assert.equal((await mcq(cand, s.body.id, 0, 0)).status, 409);
  assert.equal((await mcq(cand, s.body.id, 0, 0)).body.error, "not_started");
  assert.equal((await violation(cand, s.body.id, "copy")).body.error, "not_started");
  assert.equal((await event(cand, s.body.id, "no_face")).status, 409);
  advance(3600); // an hour on the ready screen costs nothing...
  const g = await get(cand, s.body.id);
  assert.equal(g.status, 200);
  assert.deepEqual([g.body.status, g.body.result.abandoned, g.body.result.verdictReason], ["abandoned", true, "not_started"]);
  assert.equal((await create(cand)).status, 201); // and it no longer blocks a new interview
  const open = row((await call("GET", "/api/interview/history", cand)).body.interviews[0].id);
  await begin(cand, open._id); await finish(cand, open._id); // ...but not forever (idle limit is 30 min)
});

test("Start needs the consent, in the current version, with the required choices", async () => {
  const s = await create(cand);
  const id = s.body.id;
  assert.equal((await call("POST", `/api/interview/${id}/mcq/begin`, cand, {})).status, 400);
  assert.equal((await begin(cand, id, consent({ accepted: false }))).status, 400);
  assert.equal((await begin(cand, id, consent({ choices: { video: false, audio: true, snapshots: true, screenCapture: false } }))).status, 400);
  assert.equal((await begin(cand, id, consent({ choices: { video: true, audio: true, snapshots: true } }))).status, 400); // screenCapture must be stated
  const old = await begin(cand, id, consent({ version: "2020-old" }));
  assert.deepEqual([old.status, old.body.error, old.body.consentVersion], [400, "consent_outdated", CONSENT_VERSION]);
  assert.equal(row(id).mcq.questionStartedAt, null); // all refused: the clock did not start
  assert.equal(row(id).consent, null);
  assert.equal((await begin(cand, id)).status, 200);
});

test("only the owner can press Start, and only a candidate", async () => {
  const id = (await create(cand)).body.id;
  assert.equal((await begin(null, id)).status, 401);
  assert.equal((await begin(rec, id)).status, 403);
  assert.equal((await begin(other, id)).status, 404);
  assert.equal((await call("POST", "/api/interview/not-an-id/mcq/begin", cand, { consent: consent() })).status, 404);
  await begin(cand, id);
  await finish(cand, id);
});

test("the clock starts at Start and the consent is stored with the server time", async () => {
  const id = (await create(cand)).body.id;
  advance(600); // ten minutes on the ready screen
  const b = await begin(cand, id, consent({ choices: { video: true, audio: true, snapshots: true, screenCapture: true } }));
  assert.equal(b.status, 200);
  assert.equal(b.body.current.remainingMs, 30000); // full time, not 600 s behind
  assert.equal(b.body.current.index, 0);
  const doc = row(id);
  assert.equal(doc.consent.version, CONSENT_VERSION);
  assert.equal(doc.consent.acceptedAt.getTime(), nowMs);
  assert.deepEqual(doc.consent.choices, { video: true, audio: true, snapshots: true, screenCapture: true });
  advance(10);
  const again = await begin(cand, id, consent()); // a second press (double click, reload) must not give more time
  assert.equal(again.status, 200);
  assert.equal(again.body.current.remainingMs, 20000);
  assert.equal(doc.consent.choices.screenCapture, true); // and does not rewrite the stored consent
  await finish(cand, id);
  assert.equal((await begin(cand, id)).status, 409); // after the round it is over
});

test("events: gaze and screen-share events get their source and severity from the server", async () => {
  const id = (await create(cand)).body.id;
  await begin(cand, id);
  advance(2);
  const r = await event(cand, id, "multiple_faces", { videoOffsetMs: 2000, source: "audio", severity: "info" });
  assert.deepEqual(r.body, { recorded: true, eventSeq: 1, evidenceAllowed: true, evidenceNote: null });
  advance(3);
  await event(cand, id, "screen_share_stopped");
  const e = row(id).events;
  assert.deepEqual(e.map((x) => [x.type, x.source, x.severity, x.phase, x.questionNumber]), [["multiple_faces", "gaze", "serious", "mcq", 1], ["screen_share_stopped", "browser", "serious", "mcq", 1]]);
  assert.equal(e[0].videoOffsetMs, 2000);
  assert.equal(e[0].at.getTime(), nowMs - 3000);
  assert.equal(row(id).violations.length, 0); // events are not strikes
  const st = (await get(cand, id)).body;
  assert.equal(st.integrity.level, "high_concern"); // two serious events = 6 points
  assert.equal(st.integrity.timeline, undefined); // the full list comes when the interview is over
  await finish(cand, id);
  const done = (await get(cand, id)).body;
  assert.deepEqual(done.integrity.timeline.map((x) => x.type), ["multiple_faces", "screen_share_stopped"]);
  assert.deepEqual(done.integrity.timeline[0].evidence, { snapshot: false, screen: false });
});

test("events: wrong types, bad values and strangers are refused", async () => {
  const id = (await create(cand)).body.id;
  await begin(cand, id);
  for (const type of ["tab_switch", "copy", "teleport", "", 5]) assert.equal((await event(cand, id, type)).status, 400, String(type));
  assert.equal((await event(cand, id, "no_face", { videoOffsetMs: -1 })).status, 400);
  assert.equal((await event(cand, id, "no_face", { videoOffsetMs: "x" })).status, 400);
  assert.equal((await event(cand, id, "no_face", { agoMs: 999999 })).status, 400);
  assert.equal((await event(null, id, "no_face")).status, 401);
  assert.equal((await event(rec, id, "no_face")).status, 403);
  assert.equal((await event(other, id, "no_face")).status, 404);
  assert.equal((await violation(cand, id, "no_face")).status, 400); // gaze types do not go to /violations
  assert.equal(row(id).events.length, 0);
  await finish(cand, id);
  assert.equal((await event(cand, id, "no_face")).status, 409); // over: nothing to record
});

test("events: one picture per type per 10 s is allowed, the rest are logged without a picture", async () => {
  const id = (await create(cand)).body.id;
  await begin(cand, id);
  const first = await event(cand, id, "no_face");
  advance(4);
  const second = await event(cand, id, "no_face");
  advance(7);
  const third = await event(cand, id, "no_face");
  assert.deepEqual([first, second, third].map((r) => [r.body.recorded, r.body.evidenceAllowed, r.body.evidenceNote]), [
    [true, true, null], [true, false, "rate_limited"], [true, true, null],
  ]);
  assert.equal(row(id).events.length, 3);
  await finish(cand, id);
});

test("the evidence cap is a setting; events past it are still logged", async () => {
  const capped = makeServer({ shuffleOptions: false, maxEvidence: 2 });
  const b = `http://127.0.0.1:${capped.address().port}`;
  const post = async (path, token, body) => (await fetch(b + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  try {
    const id = (await post("/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 })).id;
    await post(`/api/interview/${id}/mcq/begin`, cand, { consent: consent() });
    const results = [];
    for (const type of ["no_face", "looking_away", "multiple_faces"]) { advance(3); results.push(await post(`/api/interview/${id}/events`, cand, { type })); }
    assert.deepEqual(results.map((r) => r.evidenceAllowed), [true, true, false]);
    assert.equal(results[2].evidenceNote, "cap_reached");
    assert.equal(row(id).events.length, 3);
    await finish(cand, id);
  } finally {
    capped.close();
  }
});

test("violations report their event number, recording position and evidence permission", async () => {
  const id = (await create(cand)).body.id;
  await begin(cand, id);
  advance(1);
  const r = await violation(cand, id, "tab_switch", { videoOffsetMs: 1234 });
  assert.deepEqual([r.body.recorded, r.body.eventSeq, r.body.evidenceAllowed, r.body.counted], [true, 1, true, true]);
  assert.equal(row(id).events[0].videoOffsetMs, 1234);
  assert.equal(row(id).violations.length, 1); // still kept in the Step 8 list too
  await finish(cand, id);
});

test("the camera coverage per question is kept, and capped by the time that passed", async () => {
  const id = (await create(cand)).body.id;
  await begin(cand, id);
  advance(10);
  await mcq(cand, id, 0, 0, { coverage: { status: "on", samples: 4000, faceSamples: 3999 } });
  await mcq(cand, id, 1, 0, { coverage: { status: "unavailable" } });
  assert.deepEqual(Object.assign({}, row(id).mcq.answers[0].coverage), { status: "on", samples: 12, faceSamples: 12 });
  assert.equal((await mcq(cand, id, 2, 0, { coverage: { status: "maybe" } })).status, 400);
  assert.equal((await get(cand, id)).body.integrity.coverage.mcq.status, "partial");
  await finish(cand, id);
});

test("by default nothing ends the interview: six violations, still running, level shows it", async () => {
  const plain = makeServer({ shuffleOptions: false }); // no violationLimit: the setting default (0) applies
  const b = `http://127.0.0.1:${plain.address().port}`;
  const post = async (path, body) => (await fetch(b + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${cand}` }, body: JSON.stringify(body) })).json();
  try {
    const id = (await post("/api/interview/start", { role: "Backend Developer", level: "mid", count: 5 })).id;
    await post(`/api/interview/${id}/mcq/begin`, { consent: consent() });
    let last;
    for (let i = 0; i < 6; i++) { advance(2); last = await post(`/api/interview/${id}/violations`, { type: "copy" }); }
    assert.deepEqual([last.recorded, last.count, last.limit, last.autoSubmitted], [true, 6, 0, false]);
    const st = (await (await fetch(`${b}/api/interview/${id}`, { headers: { authorization: `Bearer ${cand}` } })).json());
    assert.equal(st.status, "mcq_in_progress");
    assert.equal(st.autoSubmitted, false);
    assert.equal(st.violations.limit, 0);
    assert.equal(st.integrity.level, "high_concern");
    assert.equal(st.integrity.counts.warning, 6);
    const hist = await (await fetch(`${b}/api/interview/history`, { headers: { authorization: `Bearer ${cand}` } })).json();
    assert.equal(hist.violationLimit, 0);
    assert.equal(hist.interviews.find((i) => i.id === id).integrityLevel, "high_concern");
    await finish(cand, id);
  } finally {
    plain.close();
  }
});

test("a custom threshold setting changes the level", async () => {
  const strict = makeServer({ shuffleOptions: false, thresholds: { reviewPoints: 1, highPoints: 2 } });
  const b = `http://127.0.0.1:${strict.address().port}`;
  const post = async (path, body) => (await fetch(b + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${cand}` }, body: JSON.stringify(body) })).json();
  try {
    const id = (await post("/api/interview/start", { role: "Backend Developer", level: "mid", count: 5 })).id;
    await post(`/api/interview/${id}/mcq/begin`, { consent: consent() });
    advance(2);
    assert.equal((await post(`/api/interview/${id}/events`, { type: "no_face" })).recorded, true);
    const st = await (await fetch(`${b}/api/interview/${id}`, { headers: { authorization: `Bearer ${cand}` } })).json();
    assert.equal(st.integrity.level, "needs_review");
    await finish(cand, id);
  } finally {
    strict.close();
  }
});

test("shuffled options: different order per interview, answer key still right, nothing leaks", async () => {
  const shuffled = makeServer({}); // shuffleOptions from the setting: on
  const b = `http://127.0.0.1:${shuffled.address().port}`;
  const post = async (path, body) => (await fetch(b + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${cand}` }, body: JSON.stringify(body) })).json();
  const orders = new Set();
  try {
    for (let n = 0; n < 6; n++) {
      const s = await post("/api/interview/start", { role: "Backend Developer", level: "mid", count: 5 });
      let st = await post(`/api/interview/${s.id}/mcq/begin`, { consent: consent() });
      assert.equal(JSON.stringify(st).includes("correct"), false);
      for (let i = 0; i < 5; i++) {
        orders.add(st.current.options.join("|"));
        st = await post(`/api/interview/${s.id}/mcq/answer`, { questionIndex: i, selectedIndex: 0 }); // always the first shown option
      }
      assert.equal(st.status === "mcq_passed" || st.status === "rejected", true);
      st.result.review.forEach((q, i) => {
        const original = `${"ABCD"[i % 4]} option ${i + 1}`;
        assert.deepEqual([...q.options].sort(), ["A", "B", "C", "D"].map((o) => `${o} option ${i + 1}`)); // same four options
        assert.equal(q.options[q.correctIndex], original); // key follows the shuffle
        assert.equal(q.correct, q.selectedIndex === q.correctIndex);
      });
    }
    assert.ok(orders.size > 6, `orders seen: ${orders.size}`); // 30 questions would give one order if it were not shuffled per question
  } finally {
    shuffled.close();
  }
});
