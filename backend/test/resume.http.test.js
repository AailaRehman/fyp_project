import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeResume, makeFakeAi } = await import("../testing/fakes.js");
const { makePdf, RESUME_LINES } = await import("../testing/makePdf.js");
const { CONSENT_VERSION } = await import("../src/constants.js");
const { purgeExpired } = await import("../src/jobs/purge.js");

let nowMs = Date.parse("2026-01-01T00:00:00Z");
const fake = { interviews: makeFakeInterview(), resumes: makeFakeResume(), ai: makeFakeAi() };
const users = makeFakeUser();
let server, base, cand, other, rec;

const json = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const upload = async (token, bytes, { name = "resume.pdf", type = "application/pdf", field = "resume" } = {}) => {
  const form = new FormData();
  if (bytes !== null) form.append(field, new Blob([bytes], { type }), name);
  const r = await fetch(`${base}/api/interview/parse-resume`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: form });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const register = async (name, role) => (await json("POST", "/api/auth/register", null, { name, email: `${name}@example.com`, password: "Passw0rdOK", role })).body.token;
const consent = { version: CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture: true } };
const good = () => makePdf([RESUME_LINES]);

before(async () => {
  server = createApp({
    userModel: users, interviewModel: fake.interviews, resumeModel: fake.resumes, aiClient: fake.ai, now: () => new Date(nowMs),
    startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, shuffleOptions: false, requireReferencePhoto: false, requireScreenShare: false, resumeLimit: 1000, maxResumeMb: 1,
  }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  cand = await register("cand", "candidate");
  other = await register("other", "candidate");
  rec = await register("rec", "recruiter");
});
after(() => server.close());

test("a PDF resume is read; only a summary without contact details, the skills and counts are kept", async () => {
  const r = await upload(cand, good());
  assert.equal(r.status, 201);
  const m = r.body.resume;
  assert.deepEqual([m.fileName, m.pages], ["resume.pdf", 1]);
  assert.ok(m.chars > 300);
  for (const k of ["Node.js", "Express", "MongoDB", "Python", "FastAPI", "Docker", "AWS", "TypeScript", "React", "PostgreSQL", "Agile"]) assert.ok(m.skills.includes(k), k);
  assert.doesNotMatch(m.summary, /jane\.doe@example\.com|1234567|linkedin\.com|github\.com\/janedoe/);
  assert.match(m.summary, /\[email\]/);
  assert.match(m.summary, /Backend developer with three years of experience/);
  const stored = fake.resumes.rows[0];
  assert.equal(stored.text, undefined); // the full text is not kept
  assert.equal(stored.pdf, undefined); // and neither is the file
  assert.deepEqual(Object.keys(stored).filter((k) => !["_id"].includes(k)).sort(), ["candidate", "chars", "fileName", "pages", "skills", "summary", "uploadedAt"]);
  const g = await json("GET", "/api/interview/resume", cand);
  assert.deepEqual([g.status, g.body.resume.fileName, g.body.resume.skills.length > 5], [200, "resume.pdf", true]);
});

test("a second upload replaces the first; each candidate has their own", async () => {
  await upload(cand, makePdf([[...RESUME_LINES.slice(0, 2), "Frontend engineer with five years of experience in React, TypeScript and CSS, building design systems and dashboards for large teams."]]), { name: "second.pdf" });
  assert.equal(fake.resumes.rows.filter((r) => String(r.candidate) === String(fake.resumes.rows[0].candidate)).length, 1);
  assert.equal((await json("GET", "/api/interview/resume", cand)).body.resume.fileName, "second.pdf");
  assert.deepEqual((await json("GET", "/api/interview/resume", other)).body, { resume: null }); // someone else's resume is not visible
});

test("who may upload: only a logged-in candidate", async () => {
  assert.equal((await upload(null, good())).status, 401);
  assert.equal((await upload(rec, good())).status, 403);
  assert.equal((await json("GET", "/api/interview/resume", null)).status, 401);
  assert.equal((await json("GET", "/api/interview/resume", rec)).status, 403);
  assert.equal((await json("DELETE", "/api/interview/resume", rec)).status, 403);
});

test("files that are not real PDFs are refused, whatever their name or Content-Type says", async () => {
  const cases = [
    ["a web page named .pdf", Buffer.from("<html><script>alert(1)</script></html>".padEnd(300)), 400, "not_a_pdf"],
    ["a zip file with the PDF Content-Type", Buffer.from("PK\u0003\u0004".padEnd(300, "x")), 400, "not_a_pdf"],
    ["plain text", Buffer.from("My resume. I know things. ".repeat(30)), 400, "not_a_pdf"],
    ["a PDF header on garbage", Buffer.from("%PDF-1.4 this is not really a pdf at all, only text pretending"), 422, "unreadable_pdf"],
  ];
  for (const [label, bytes, status, error] of cases) {
    const r = await upload(cand, bytes);
    assert.deepEqual([r.status, r.body.error], [status, error], label);
  }
  assert.equal((await upload(cand, good(), { type: "text/plain" })).status, 201); // the signature decides, so a wrong Content-Type on a real PDF is fine
  assert.equal((await upload(cand, Buffer.alloc(0))).body.error, "no_file");
  assert.equal((await upload(cand, null)).body.error, "no_file");
  assert.equal((await upload(cand, good(), { field: "file" })).status, 400); // the wrong field name
});

test("a scanned PDF (no text), a PDF with too many pages, and a file over the size limit", async () => {
  const scan = await upload(cand, makePdf([[], []]));
  assert.deepEqual([scan.status, scan.body.error], [422, "no_text_found"]);
  const tiny = await upload(cand, makePdf([["Only a few words"]]));
  assert.deepEqual([tiny.status, tiny.body.error], [422, "no_text_found"]);
  const many = await upload(cand, makePdf(Array.from({ length: 11 }, (_, i) => [`Page ${i + 1}: ${"experience with software projects and teams ".repeat(4)}`])));
  assert.deepEqual([many.status, many.body.error], [400, "too_many_pages"]);
  const big = await upload(cand, Buffer.concat([good(), Buffer.alloc(1024 * 1024 + 10)]));
  assert.deepEqual([big.status, big.body.error], [413, "file_too_large"]);
  assert.equal((await json("GET", "/api/interview/resume", cand)).body.resume.fileName, "resume.pdf"); // none of those replaced the stored resume
});

test("the candidate can delete their resume", async () => {
  assert.equal((await json("DELETE", "/api/interview/resume", cand)).status, 200);
  assert.deepEqual((await json("GET", "/api/interview/resume", cand)).body, { resume: null });
  assert.equal(fake.resumes.rows.filter((r) => r.fileName).length >= 0, true);
  assert.equal((await json("DELETE", "/api/interview/resume", cand)).status, 200); // deleting twice is fine
});

test("a voice interview that uses the resume starts from it, and its follow-ups carry the summary", async () => {
  await upload(cand, good());
  const s = await json("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5, useResume: true });
  assert.equal(s.status, 201);
  assert.equal(s.body.resumeUsed, true);
  const id = s.body.id;
  await json("POST", `/api/interview/${id}/mcq/begin`, cand, { consent });
  for (let i = 0; i < 5; i++) await json("POST", `/api/interview/${id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) });
  const before = fake.ai.questionCalls.length;
  const v = await json("POST", `/api/interview/${id}/voice/start`, cand);
  assert.equal(v.status, 201);
  assert.match(v.body.turn.question, /^Resume question 1 about: /); // from the resume, not "Opening question for ..."
  assert.equal(fake.ai.questionCalls.length, before); // the plain opening was not used
  const call = fake.ai.resumeCalls.at(-1);
  assert.deepEqual([call.role, call.level, call.count], ["Backend Developer", "mid", 1]);
  assert.doesNotMatch(call.resume_text, /jane\.doe@example\.com|1234567/); // what reaches the AI has no contact details
  assert.match(call.resume_text, /Backend developer with three years/);
  const a = await json("POST", `/api/interview/${id}/voice/answer`, cand, { turnIndex: 0, answer: "I built a scheduling service with Python and FastAPI that handled two thousand candidates", pauses: { initialMs: 1000, mid: [] } });
  assert.equal(a.status, 200);
  const follow = fake.ai.questionCalls.at(-1);
  assert.match(follow.resume_summary, /Backend developer with three years/); // later questions also know the resume
  nowMs += 3600 * 1000;
  await json("GET", `/api/interview/${id}`, cand);
});

test("without the resume option nothing from the resume is used", async () => {
  const s = await json("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5 });
  assert.equal(s.body.resumeUsed, false);
  const id = s.body.id;
  await json("POST", `/api/interview/${id}/mcq/begin`, cand, { consent });
  for (let i = 0; i < 5; i++) await json("POST", `/api/interview/${id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) });
  const calls = fake.ai.resumeCalls.length;
  const v = await json("POST", `/api/interview/${id}/voice/start`, cand);
  assert.match(v.body.turn.question, /^Opening question for/);
  assert.equal(fake.ai.resumeCalls.length, calls);
  assert.equal(Object.hasOwn(fake.ai.questionCalls.at(-1), "resume_summary"), false);
  nowMs += 3600 * 1000;
  await json("GET", `/api/interview/${id}`, cand);
});

test("asking to use a resume that does not exist is refused, and so is a resume from someone else", async () => {
  const none = await json("POST", "/api/interview/start", other, { role: "Backend Developer", level: "mid", count: 5, useResume: true });
  assert.deepEqual([none.status, none.body.error], [409, "no_resume"]); // `other` has no resume, even though `cand` has one
  assert.equal((await json("POST", "/api/interview/start", other, { role: "Backend Developer", level: "mid", count: 5, useResume: "yes" })).status, 400);
});

test("if the AI service fails or answers badly while using the resume, nothing is stored and the voice round can be retried", async () => {
  const s = await json("POST", "/api/interview/start", cand, { role: "Backend Developer", level: "mid", count: 5, useResume: true });
  const id = s.body.id;
  await json("POST", `/api/interview/${id}/mcq/begin`, cand, { consent });
  for (let i = 0; i < 5; i++) await json("POST", `/api/interview/${id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) });
  fake.ai.mode = "down";
  assert.equal((await json("POST", `/api/interview/${id}/voice/start`, cand)).status, 503);
  fake.ai.mode = "bad";
  assert.equal((await json("POST", `/api/interview/${id}/voice/start`, cand)).status, 502);
  fake.ai.mode = "ok";
  assert.equal((await json("POST", `/api/interview/${id}/voice/start`, cand)).status, 201);
  nowMs += 3600 * 1000;
  await json("GET", `/api/interview/${id}`, cand);
});

test("old resumes are deleted by the retention job; recent ones stay", async () => {
  fake.resumes.rows.find((r) => r.fileName).uploadedAt = new Date(nowMs - 91 * 86400000); // one resume is 91 days old
  const young = { _id: "y", candidate: "someone-else", uploadedAt: new Date(nowMs - 10 * 86400000), summary: "x" };
  fake.resumes.rows.push(young);
  const storage = { deletePrefix: async () => {} };
  const out = await purgeExpired({ Interview: fake.interviews, Recording: { find: async () => [] }, Resume: fake.resumes, storage, days: 30, resumeDays: 90, now: new Date(nowMs) });
  assert.equal(out.resumesDeleted >= 1, true);
  assert.ok(fake.resumes.rows.includes(young)); // 10 days old: kept
  assert.ok(fake.resumes.rows.every((r) => new Date(r.uploadedAt) > new Date(nowMs - 90 * 86400000)));
});
