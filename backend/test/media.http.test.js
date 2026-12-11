import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { makeFakeUser, makeFakeInterview, makeFakeRecording, makeFakeAi } = await import("../testing/fakes.js");
const { createStorage } = await import("../src/services/storage/index.js");
const { purgeExpired } = await import("../src/jobs/purge.js");
const { CONSENT_VERSION } = await import("../src/constants.js");
const { sha256Hex } = await import("../src/services/media.js");

let nowMs = Date.parse("2026-01-01T00:00:00Z");
const advance = (s) => (nowMs += s * 1000);
const dir = await mkdtemp(path.join(os.tmpdir(), "fyp-media-"));
const storage = createStorage({ driver: "local", dir });
const fake = { interviews: makeFakeInterview(), recordings: makeFakeRecording(), ai: makeFakeAi() };
const users = makeFakeUser();
let server, base, cand, other, rec;

const makeServer = (extra = {}) =>
  createApp({
    userModel: users, interviewModel: fake.interviews, recordingModel: fake.recordings, aiClient: fake.ai, storage,
    now: () => new Date(nowMs), startLimit: 1000, voiceQuestions: 3, idleMinutes: 30, shuffleOptions: false, requireReferencePhoto: false, requireScreenShare: false, ...extra,
  }).listen(0);

const call = async (method, p, token, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
// raw upload / download (binary)
const put = async (p, token, buf, headers = {}) => {
  const r = await fetch(base + p, { method: "PUT", headers: { "content-type": "application/octet-stream", ...(token && { authorization: `Bearer ${token}` }), ...headers }, body: buf });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const getFile = async (p, token, headers = {}) => {
  const r = await fetch(base + p, { headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers } });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, buf, json: () => { try { return JSON.parse(buf.toString()); } catch { return {}; } } };
};
const register = async (name, role) => (await call("POST", "/api/auth/register", null, { name, email: `${name}@example.com`, password: "Passw0rdOK", role })).body.token;

const jpeg = (n = 300, fill = 7) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);
const chunk = (seq, n = 200) => (seq === 0 ? Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(n, 10)]) : Buffer.alloc(n, 20 + seq));
const consent = (screenCapture = false) => ({ version: CONSENT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture } });

const create = async (t = cand) => (await call("POST", "/api/interview/start", t, { role: "Backend Developer", level: "mid", count: 5 })).body.id;
const begin = (t, id, screen = false) => call("POST", `/api/interview/${id}/mcq/begin`, t, { consent: consent(screen) });
const started = async (screen = false, t = cand) => { const id = await create(t); await put(`/api/interview/${id}/reference-photo`, t, jpeg()); assert.equal((await begin(t, id, screen)).status, 200); return id; };
const row = (id) => fake.interviews.rows.find((r) => String(r._id) === id);
const finish = async (t, id) => { advance(1000); await call("GET", `/api/interview/${id}`, t); };
const upChunk = (id, phase, seq, buf = chunk(seq), over = {}, t = cand) =>
  put(`/api/interview/${id}/recording/${phase}/chunks/${seq}`, t, buf, { "x-recording-mime": "video/webm;codecs=vp9,opus", "x-chunk-sha256": sha256Hex(buf), ...over });
const recFinish = (id, phase, chunkCount, durationMs = 20000, t = cand) => call("POST", `/api/interview/${id}/recording/${phase}/finish`, t, { chunkCount, durationMs });
const evidenceUrl = (id, seq, kind) => `/api/interview/${id}/events/${seq}/evidence/${kind}`;
const gaze = (id, type = "no_face") => call("POST", `/api/interview/${id}/events`, cand, { type });

before(async () => {
  server = makeServer();
  base = `http://127.0.0.1:${server.address().port}`;
  cand = await register("cand", "candidate");
  other = await register("other", "candidate");
  rec = await register("rec", "recruiter");
});
after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

test("reference photo: taken on the ready screen, stored, shown back only to its owner", async () => {
  const id = await create();
  const photo = jpeg(500, 3);
  const up = await put(`/api/interview/${id}/reference-photo`, cand, photo);
  assert.deepEqual([up.status, up.body.ok, up.body.bytes], [200, true, photo.length]);
  assert.equal((await call("GET", `/api/interview/${id}`, cand)).body.referencePhoto, true); // ready screen can show "done"
  const got = await getFile(`/api/interview/${id}/reference-photo`, cand);
  assert.equal(got.status, 200);
  assert.ok(got.buf.equals(photo));
  assert.equal(got.headers.get("content-type"), "image/jpeg");
  assert.equal(got.headers.get("cache-control"), "private, no-store");
  assert.equal(got.headers.get("x-content-type-options"), "nosniff");
  assert.equal(got.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.ok((await readFile(path.join(dir, "interviews", id, "reference.jpg"))).equals(photo)); // really on disk, under the interview id
  const second = jpeg(600, 4);
  assert.equal((await put(`/api/interview/${id}/reference-photo`, cand, second)).status, 200); // a retake is allowed before Start
  assert.ok((await getFile(`/api/interview/${id}/reference-photo`, cand)).buf.equals(second));
  assert.equal((await begin(cand, id)).status, 200);
  assert.equal((await put(`/api/interview/${id}/reference-photo`, cand, jpeg())).body.error, "already_started"); // not after the clock runs
  await finish(cand, id);
});

test("reference photo: wrong file types, sizes and people are refused", async () => {
  const id = await create();
  const url = `/api/interview/${id}/reference-photo`;
  assert.equal((await put(url, cand, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300)]))).body.error, "invalid_image"); // png
  assert.equal((await put(url, cand, Buffer.from("<script>alert(1)</script>".padEnd(300)), { "content-type": "image/jpeg" })).body.error, "invalid_image"); // lying header
  assert.equal((await put(url, cand, Buffer.alloc(0))).status, 400);
  assert.equal((await put(url, cand, jpeg(1024 * 1024 + 10))).status, 413); // over 1 MB
  assert.equal((await put(url, null, jpeg())).status, 401);
  assert.equal((await put(url, rec, jpeg())).status, 403);
  assert.equal((await put(url, other, jpeg())).status, 404);
  assert.equal((await getFile(url, cand)).status, 404); // nothing stored by all of the above
  assert.equal((await put("/api/interview/not-an-id/reference-photo", cand, jpeg())).status, 404);
  assert.deepEqual(await readdir(path.join(dir, "interviews", id)).catch(() => []), []);
  await begin(cand, id); await finish(cand, id);
});

test("when the setting is on, Start needs the reference photo", async () => {
  const strict = makeServer({ requireReferencePhoto: true });
  const b = `http://127.0.0.1:${strict.address().port}`;
  const j = (m, p, body, buf) => fetch(b + p, { method: m, headers: { authorization: `Bearer ${cand}`, "content-type": buf ? "application/octet-stream" : "application/json" }, body: buf ?? (body && JSON.stringify(body)) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    const id = (await j("POST", "/api/interview/start", { role: "Backend Developer", level: "mid", count: 5 })).body.id;
    const ready = (await j("GET", `/api/interview/${id}`)).body;
    assert.deepEqual([ready.referencePhoto, ready.requireReferencePhoto], [false, true]);
    const no = await j("POST", `/api/interview/${id}/mcq/begin`, { consent: consent() });
    assert.deepEqual([no.status, no.body.error], [409, "reference_photo_required"]);
    assert.equal(row(id).mcq.questionStartedAt, null); // clock did not start
    await j("PUT", `/api/interview/${id}/reference-photo`, null, jpeg());
    assert.equal((await j("POST", `/api/interview/${id}/mcq/begin`, { consent: consent() })).status, 200);
    await finish(cand, id);
  } finally {
    strict.close();
  }
});

test("evidence: a snapshot is attached to its event, stored, and shown in the timeline", async () => {
  const id = await started();
  advance(2);
  const ev = await gaze(id);
  assert.deepEqual([ev.body.eventSeq, ev.body.evidenceAllowed], [1, true]);
  const pic = jpeg(800, 5);
  const up = await put(evidenceUrl(id, 1, "snapshot"), cand, pic);
  assert.deepEqual([up.status, up.body.ok], [200, true]);
  assert.ok((await readFile(path.join(dir, "interviews", id, "evidence", "1-snapshot.jpg"))).equals(pic));
  const back = await getFile(evidenceUrl(id, 1, "snapshot"), cand);
  assert.equal(back.status, 200);
  assert.ok(back.buf.equals(pic));
  assert.equal(back.headers.get("content-type"), "image/jpeg");
  assert.equal((await put(evidenceUrl(id, 1, "snapshot"), cand, pic)).body.duplicate, true); // retry after a lost reply is fine
  const different = await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg(800, 6));
  assert.deepEqual([different.status, different.body.error], [409, "already_attached"]); // evidence is never replaced
  assert.ok((await getFile(evidenceUrl(id, 1, "snapshot"), cand)).buf.equals(pic));
  assert.equal((await getFile(evidenceUrl(id, 1, "screen"), cand)).status, 404); // no screen capture taken
  await finish(cand, id);
  const t = (await call("GET", `/api/interview/${id}`, cand)).body.integrity.timeline;
  assert.deepEqual(t[0].evidence, { snapshot: true, screen: false });
  assert.equal(JSON.stringify(t).includes("interviews/"), false); // storage keys never reach the browser
});

test("evidence: only where the server allowed it, only for real events, only for a short time", async () => {
  const id = await started();
  advance(2); await gaze(id); // 1: allowed
  advance(4); const limited = await gaze(id); // 2: same type within 10 s -> no picture
  assert.equal(limited.body.evidenceAllowed, false);
  const refused = await put(evidenceUrl(id, 2, "snapshot"), cand, jpeg());
  assert.deepEqual([refused.status, refused.body.error, refused.body.note], [409, "evidence_not_allowed", "rate_limited"]);
  assert.equal((await put(evidenceUrl(id, 9, "snapshot"), cand, jpeg())).body.error, "event_not_found");
  for (const bad of ["video", "SNAPSHOT", "x.jpg"]) assert.equal((await put(evidenceUrl(id, 1, bad), cand, jpeg())).status, 400, bad);
  for (const seq of [0, -1, "x", 1.5, 201]) assert.equal((await put(evidenceUrl(id, seq, "snapshot"), cand, jpeg())).status, 400, String(seq));
  assert.equal((await put(evidenceUrl(id, 1, "snapshot"), cand, Buffer.from("not a picture".padEnd(300)))).body.error, "invalid_image");
  advance(6 * 60); // 6 minutes later
  assert.deepEqual([(await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg())).status, (await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg())).body.error], [409, "too_late"]);
  await finish(cand, id);
});

test("evidence: a screen capture needs the candidate's consent to screen capture", async () => {
  const no = await started(false);
  advance(2); await gaze(no);
  const r = await put(evidenceUrl(no, 1, "screen"), cand, jpeg());
  assert.deepEqual([r.status, r.body.error], [403, "screen_capture_not_consented"]);
  assert.equal((await put(evidenceUrl(no, 1, "snapshot"), cand, jpeg())).status, 200); // the camera picture is separate
  await finish(cand, no);

  const yes = await started(true);
  advance(2); await gaze(yes);
  assert.equal((await put(evidenceUrl(yes, 1, "screen"), cand, jpeg(900, 8))).status, 200);
  assert.deepEqual(row(yes).events[0].evidence.screen, `interviews/${yes}/evidence/1-screen.jpg`);
  await finish(cand, yes);
});

test("files of an interview are invisible to other people", async () => {
  const id = await started();
  advance(2); await gaze(id);
  await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg());
  for (const who of [other, rec]) {
    assert.ok([403, 404].includes((await getFile(evidenceUrl(id, 1, "snapshot"), who)).status));
    assert.ok([403, 404].includes((await put(evidenceUrl(id, 1, "screen"), who, jpeg())).status));
    assert.ok([403, 404].includes((await getFile(`/api/interview/${id}/reference-photo`, who)).status));
    assert.ok([403, 404].includes((await getFile(`/api/interview/${id}/recording/mcq/video`, who)).status));
  }
  assert.equal((await getFile(evidenceUrl(id, 1, "snapshot"), null)).status, 401);
  assert.equal((await getFile(`/api/interview/${id}/recording/mcq`, null)).status, 401);
  // direct disk paths are not served: there is no static route
  assert.equal((await getFile(`/uploads/interviews/${id}/reference.jpg`, cand)).status, 404);
  assert.equal((await getFile(`/interviews/${id}/reference.jpg`, cand)).status, 404);
  await finish(cand, id);
});

test("link tokens let <img> and <video> load a file without a header, for one interview only", async () => {
  const id = await started();
  const id2 = await started(false, other);
  advance(2); await gaze(id);
  const pic = jpeg(400, 1);
  await put(evidenceUrl(id, 1, "snapshot"), cand, pic);
  const tk = await call("GET", `/api/interview/${id}/files-token`, cand);
  assert.equal(tk.status, 200);
  assert.ok(tk.body.expiresInSeconds <= 300);
  const viaToken = await getFile(`${evidenceUrl(id, 1, "snapshot")}?ft=${tk.body.token}`, null);
  assert.equal(viaToken.status, 200);
  assert.ok(viaToken.buf.equals(pic));
  assert.equal((await getFile(`${evidenceUrl(id, 1, "snapshot")}?ft=garbage`, null)).status, 401);
  assert.equal((await getFile(`${evidenceUrl(id, 1, "snapshot")}?ft=${cand}`, null)).status, 401); // a login token is not a link token
  assert.equal((await getFile(`/api/interview/${id2}/reference-photo?ft=${tk.body.token}`, null)).status, 401); // another interview
  assert.equal((await getFile(`${evidenceUrl(id, 1, "snapshot")}?ft=`, null)).status, 401);
  assert.equal((await call("GET", `/api/interview/${id}`, tk.body.token)).status, 401); // and it does not log you in
  assert.equal((await call("POST", `/api/interview/${id}/events`, tk.body.token, { type: "no_face" })).status, 401);
  assert.equal((await put(evidenceUrl(id, 1, "screen"), null, pic, {})).status, 401); // uploads never take a link token
  assert.equal((await call("GET", `/api/interview/${id}/files-token`, other)).status, 404); // you cannot get a token for someone else's interview
  assert.equal((await call("GET", `/api/interview/${id}/files-token`, rec)).status, 403);
  await finish(cand, id); await finish(other, id2);
});

test("video chunks: checks on every chunk", async () => {
  const id = await started();
  assert.equal((await upChunk(id, "mcq", 0)).status, 200);
  assert.equal((await upChunk(id, "mcq", 1, undefined, { "x-chunk-sha256": undefined })).body.error, "checksum_required");
  assert.equal((await upChunk(id, "mcq", 1, undefined, { "x-chunk-sha256": "a".repeat(64) })).body.error, "checksum_mismatch");
  assert.equal((await upChunk(id, "mcq", 1, undefined, { "x-chunk-sha256": "not-hex" })).body.error, "checksum_required");
  assert.equal((await upChunk(id, "mcq", 1, undefined, { "x-recording-mime": "video/mp4" })).body.error, "invalid_mime");
  assert.equal((await upChunk(id, "mcq", 1, undefined, { "x-recording-mime": "video/webm" })).body.error, "mime_changed"); // first chunk said vp9
  assert.equal((await upChunk(id, "mcq", 3000)).status, 400);
  assert.equal((await upChunk(id, "mcq", -1)).status, 400);
  assert.equal((await upChunk(id, "audio", 0)).body.error, "bad_phase");
  assert.equal((await upChunk(id, "mcq", 1, Buffer.alloc(0))).status, 400);
  assert.equal((await upChunk(id, "mcq", 1, Buffer.alloc(2 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await upChunk(id, "mcq", 1, undefined, {}, other)).status, 404);
  assert.equal((await upChunk(id, "mcq", 1, undefined, {}, rec)).status, 403);
  assert.equal((await upChunk(id, "mcq", 1, undefined, {}, null)).status, 401);
  assert.equal(fake.recordings.rows.find((r) => String(r.interview) === id).chunks.length, 1); // only the good first chunk was kept
  assert.equal(JSON.stringify((await call("GET", `/api/interview/${id}/recording/mcq`, cand)).body).includes("interviews/"), false);
  await finish(cand, id);
});

test("video chunks: the first one must be a WebM, nothing is recorded before the round starts", async () => {
  const ready = await create();
  assert.equal((await upChunk(ready, "mcq", 0)).body.error, "phase_not_started"); // ready screen: not recording yet
  await put(`/api/interview/${ready}/reference-photo`, cand, jpeg());
  await begin(cand, ready);
  const notWebm = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(100)]);
  assert.equal((await upChunk(ready, "mcq", 0, notWebm)).body.error, "not_webm");
  assert.equal((await upChunk(ready, "voice", 0)).body.error, "phase_not_started"); // voice has not started
  assert.equal(fake.recordings.rows.filter((r) => String(r.interview) === ready).length, 0);
  assert.deepEqual((await call("GET", `/api/interview/${ready}/recording/mcq`, cand)).body, { exists: false });
  await finish(cand, ready);
});

test("video chunks: retries are safe, gaps are flagged, missing chunks can be sent later", async () => {
  const id = await started();
  assert.deepEqual([(await upChunk(id, "mcq", 0)).body.received, (await upChunk(id, "mcq", 1)).body.received], [1, 2]);
  const again = await upChunk(id, "mcq", 1);
  assert.deepEqual([again.status, again.body.duplicate, again.body.received], [200, true, 2]); // same bytes again: no second copy
  const conflict = await upChunk(id, "mcq", 1, Buffer.alloc(200, 99)); // same number, different bytes
  assert.deepEqual([conflict.status, conflict.body.error], [409, "chunk_conflict"]);
  await upChunk(id, "mcq", 3); // chunk 2 never arrives
  assert.equal((await recFinish(id, "mcq", 2)).body.error, "chunk_count_too_small"); // browser says 2 chunks but 3 exists
  const f = await recFinish(id, "mcq", 4, 18000);
  assert.deepEqual(f.body, { status: "incomplete", received: 3, missing: [2] });
  const info = (await call("GET", `/api/interview/${id}/recording/mcq`, cand)).body;
  assert.deepEqual([info.status, info.gaps, info.expectedChunks, info.durationMs, info.chunks, info.mime], ["incomplete", [2], 4, 18000, 3, "video/webm;codecs=vp9,opus"]);
  assert.equal((await upChunk(id, "mcq", 2)).status, 200); // the browser still had it and sends it now
  assert.deepEqual((await recFinish(id, "mcq", 4, 18000)).body, { status: "complete", received: 4, missing: [] });
  assert.equal((await upChunk(id, "mcq", 4)).body.error, "recording_closed"); // complete is final
  await finish(cand, id);
});

test("video playback: chunks come back in order as one file, with Range support", async () => {
  const id = await started();
  const parts = [chunk(0, 100), chunk(1, 150), chunk(2, 50)];
  for (const [i, p] of [[2, parts[2]], [0, parts[0]], [1, parts[1]]]) await upChunk(id, "mcq", i, p); // arrive out of order
  await recFinish(id, "mcq", 3);
  const whole = Buffer.concat(parts);
  const full = await getFile(`/api/interview/${id}/recording/mcq/video`, cand);
  assert.equal(full.status, 200);
  assert.ok(full.buf.equals(whole));
  assert.deepEqual([full.headers.get("content-type"), full.headers.get("accept-ranges"), full.headers.get("content-length")], ["video/webm", "bytes", String(whole.length)]);
  assert.equal(full.headers.get("cache-control"), "private, no-store");
  const mid = await getFile(`/api/interview/${id}/recording/mcq/video`, cand, { range: "bytes=90-260" }); // crosses two chunk borders
  assert.equal(mid.status, 206);
  assert.ok(mid.buf.equals(whole.subarray(90, 261)));
  assert.equal(mid.headers.get("content-range"), `bytes 90-260/${whole.length}`);
  const tail = await getFile(`/api/interview/${id}/recording/mcq/video`, cand, { range: "bytes=-30" });
  assert.ok(tail.buf.equals(whole.subarray(whole.length - 30)));
  assert.equal((await getFile(`/api/interview/${id}/recording/mcq/video`, cand, { range: "bytes=9999-" })).status, 416);
  const tk = (await call("GET", `/api/interview/${id}/files-token`, cand)).body.token;
  assert.ok((await getFile(`/api/interview/${id}/recording/mcq/video?ft=${tk}`, null)).buf.equals(whole)); // <video src> with a link token
  assert.equal((await getFile(`/api/interview/${id}/recording/voice/video`, cand)).status, 404); // no voice recording
  await finish(cand, id);
});

test("video: the size limit is a setting", async () => {
  const small = makeServer({ maxRecordingMb: 1 });
  const b = `http://127.0.0.1:${small.address().port}`;
  const id = await started();
  const send = async (seq, buf) => (await fetch(`${b}/api/interview/${id}/recording/mcq/chunks/${seq}`, { method: "PUT", headers: { authorization: `Bearer ${cand}`, "x-recording-mime": "video/webm", "x-chunk-sha256": sha256Hex(buf), "content-type": "application/octet-stream" }, body: buf })).status;
  try {
    assert.deepEqual([await send(0, chunk(0, 600 * 1024)), await send(1, chunk(1, 300 * 1024))], [200, 200]);
    assert.equal(await send(2, chunk(2, 300 * 1024)), 413); // would pass 1 MB
    assert.equal(await send(2, chunk(2, 50 * 1024)), 200); // a smaller one still fits
  } finally {
    small.close();
  }
  await finish(cand, id);
});

test("video: the voice phase records separately once the voice interview has started", async () => {
  const id = await started();
  for (let i = 0; i < 5; i++) await call("POST", `/api/interview/${id}/mcq/answer`, cand, { questionIndex: i, selectedIndex: i < 3 ? i % 4 : 3 - (i % 4) }); // first 3 right: passes
  assert.equal((await call("POST", `/api/interview/${id}/voice/start`, cand)).status, 201);
  assert.equal((await upChunk(id, "voice", 0)).status, 200);
  assert.equal(fake.recordings.rows.filter((r) => String(r.interview) === id).map((r) => r.phase).join(), "voice");
  assert.equal((await upChunk(id, "mcq", 0)).status, 200); // the MCQ recording's last chunks may still be on their way
  assert.equal(fake.recordings.rows.filter((r) => String(r.interview) === id).length, 2); // two files, one per phase
  advance(40 * 60); // the candidate leaves: the idle limit closes the interview so it does not block the next test
  await call("GET", `/api/interview/${id}`, cand);
});

test("a save conflict gives 409 and the same upload works when sent again", async () => {
  const id = await started();
  await upChunk(id, "mcq", 0);
  fake.recordings.failNextSave = "VersionError";
  assert.deepEqual([(await upChunk(id, "mcq", 1)).status, (await upChunk(id, "mcq", 1)).status], [409, 200]);
  assert.equal(fake.recordings.rows.find((r) => String(r.interview) === id).chunks.length, 2);
  advance(2); await gaze(id);
  fake.interviews.failNextSave = "VersionError";
  assert.equal((await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg())).status, 409);
  assert.equal((await put(evidenceUrl(id, 1, "snapshot"), cand, jpeg())).status, 200);
  await finish(cand, id);
});

test("retention: old files are deleted, the events stay, young interviews are untouched", async () => {
  const oldId = await started(true);
  advance(2); await gaze(oldId);
  await put(evidenceUrl(oldId, 1, "snapshot"), cand, jpeg());
  await put(evidenceUrl(oldId, 1, "screen"), cand, jpeg());
  await upChunk(oldId, "mcq", 0);
  await recFinish(oldId, "mcq", 1);
  await finish(cand, oldId);
  row(oldId).createdAt = new Date(nowMs - 31 * 86400000);

  const youngId = await started();
  advance(2); await gaze(youngId);
  await put(evidenceUrl(youngId, 1, "snapshot"), cand, jpeg());
  await upChunk(youngId, "mcq", 0);
  await finish(cand, youngId);
  row(youngId).createdAt = new Date(nowMs - 29 * 86400000);

  const deps = { Interview: fake.interviews, Recording: fake.recordings, storage, days: 30, now: new Date(nowMs) };
  const out = await purgeExpired(deps);
  assert.equal(out.failed, 0);
  assert.ok(out.purged >= 1);

  await assert.rejects(() => stat(path.join(dir, "interviews", oldId))); // the whole folder is gone
  const o = row(oldId);
  assert.equal(o.purgedAt.getTime(), nowMs);
  assert.equal(o.referencePhoto, null);
  assert.deepEqual(o.events[0].evidence, { snapshot: null, screen: null });
  assert.equal(o.events[0].evidenceNote, "purged");
  assert.equal(o.events[0].type, "no_face"); // WHAT happened is kept
  const orec = fake.recordings.rows.find((r) => String(r.interview) === oldId);
  assert.deepEqual([orec.purged, orec.chunks.length, orec.bytes], [true, 0, 0]);
  assert.equal((await getFile(evidenceUrl(oldId, 1, "snapshot"), cand)).status, 404);
  assert.equal((await getFile(`/api/interview/${oldId}/recording/mcq/video`, cand)).status, 404);
  assert.equal((await call("GET", `/api/interview/${oldId}/recording/mcq`, cand)).body.purged, true);
  assert.equal((await upChunk(oldId, "mcq", 1)).body.error, "purged");
  assert.equal((await put(evidenceUrl(oldId, 1, "snapshot"), cand, jpeg())).body.error, "purged");
  const done = (await call("GET", `/api/interview/${oldId}`, cand)).body;
  assert.equal(done.integrity.timeline[0].type, "no_face"); // the report still lists it

  assert.equal((await getFile(evidenceUrl(youngId, 1, "snapshot"), cand)).status, 200); // 29 days old: still there
  assert.equal(row(youngId).purgedAt ?? null, null);
  assert.equal((await purgeExpired(deps)).purged, 0); // running again does nothing
});

test("retention: one broken interview does not stop the rest", async () => {
  const a = await started(); await finish(cand, a);
  const b = await started(false, other); await finish(other, b);
  row(a).createdAt = new Date(nowMs - 90 * 86400000);
  row(b).createdAt = new Date(nowMs - 90 * 86400000);
  row(a).purgedAt = null; row(b).purgedAt = null;
  const flaky = { ...storage, deletePrefix: async (p) => { if (p.includes(a)) throw new Error("disk error"); return storage.deletePrefix(p); } };
  const origError = console.error; console.error = () => {};
  let out;
  try { out = await purgeExpired({ Interview: fake.interviews, Recording: fake.recordings, storage: flaky, days: 30, now: new Date(nowMs) }); } finally { console.error = origError; }
  assert.equal(out.failed, 1);
  assert.ok(out.purged >= 1);
  assert.equal(row(a).purgedAt ?? null, null); // retried on the next run
  assert.ok(row(b).purgedAt);
});
