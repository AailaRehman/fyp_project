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
const fake = { interviews: makeFakeInterview(), ai: makeFakeAi() };
const users = makeFakeUser();
const servers = [];
let cand;
const make = (extra) => {
  const s = createApp({ userModel: users, interviewModel: fake.interviews, aiClient: fake.ai, now: () => new Date(nowMs), startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, shuffleOptions: false, requireReferencePhoto: false, ...extra }).listen(0);
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}`;
};
const api = (base) => async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const consent = (screenCapture) => ({ version: CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture } });
const finish = async (call, id) => { nowMs += 1000 * 1000; await call("GET", `/api/interview/${id}`, cand); };

before(async () => {
  const reg = api(make({ requireScreenShare: false }));
  cand = (await reg("POST", "/api/auth/register", null, { name: "cand", email: "cand@example.com", password: "Passw0rdOK", role: "candidate" })).body.token;
});
after(() => servers.forEach((s) => s.close()));

test("when screen sharing is required, Start without it is refused and the clock does not start", async () => {
  const call = api(make({ requireScreenShare: true }));
  const s = await call("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 });
  assert.equal(s.body.ready, true);
  assert.equal(s.body.requireScreenShare, true); // the page needs to know
  const no = await call("POST", `/api/interview/${s.body.id}/mcq/begin`, cand, { consent: consent(false) });
  assert.deepEqual([no.status, no.body.error], [409, "screen_share_required"]);
  assert.equal(fake.interviews.rows.find((r) => String(r._id) === s.body.id).mcq.questionStartedAt, null);
  assert.equal(fake.interviews.rows.find((r) => String(r._id) === s.body.id).consent, null);
  const yes = await call("POST", `/api/interview/${s.body.id}/mcq/begin`, cand, { consent: consent(true) });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.requireScreenShare, true); // also in the running state, for the voice page
  assert.equal(fake.interviews.rows.find((r) => String(r._id) === s.body.id).consent.choices.screenCapture, true);
  await finish(call, s.body.id);
});

test("with the setting off (development), Start without a screen share still works", async () => {
  const call = api(make({ requireScreenShare: false }));
  const s = await call("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 });
  assert.equal(s.body.requireScreenShare, false);
  assert.equal((await call("POST", `/api/interview/${s.body.id}/mcq/begin`, cand, { consent: consent(false) })).status, 200);
  await finish(call, s.body.id);
});

test("the voice interview also needs the consent to include the screen share", async () => {
  const lax = api(make({ requireScreenShare: false }));
  const strict = api(make({ requireScreenShare: true }));
  const s = await lax("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 });
  await lax("POST", `/api/interview/${s.body.id}/mcq/begin`, cand, { consent: consent(false) }); // an interview that began without a share
  for (let i = 0; i < 5; i++) await lax("POST", `/api/interview/${s.body.id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) });
  const v = await strict("POST", `/api/interview/${s.body.id}/voice/start`, cand);
  assert.deepEqual([v.status, v.body.error], [409, "screen_share_required"]);
  assert.equal((await lax("POST", `/api/interview/${s.body.id}/voice/start`, cand)).status, 201);
  nowMs += 3600 * 1000;
  await lax("GET", `/api/interview/${s.body.id}`, cand);
});

test("a normal interview with the share passes through both rounds under the strict setting", async () => {
  const call = api(make({ requireScreenShare: true }));
  const s = await call("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 });
  await call("POST", `/api/interview/${s.body.id}/mcq/begin`, cand, { consent: consent(true) });
  for (let i = 0; i < 5; i++) await call("POST", `/api/interview/${s.body.id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) });
  assert.equal((await call("POST", `/api/interview/${s.body.id}/voice/start`, cand)).status, 201);
  nowMs += 3600 * 1000;
  await call("GET", `/api/interview/${s.body.id}`, cand);
});
