import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = "x".repeat(40);
process.env.MONGO_URI = "mongodb://localhost/test";
process.env.AI_SERVICE_URL = "http://127.0.0.1:8000";
process.env.CLIENT_URL = "http://localhost:5173";

const media = await import("../src/services/media.js");
const { createStorage } = await import("../src/services/storage/index.js");
const { createLocalStorage } = await import("../src/services/storage/local.js");
const { signFileToken, verifyFileToken } = await import("../src/services/fileToken.js");
const { signToken } = await import("../src/utils/token.js");
const { canViewFiles } = await import("../src/services/access.js");

const jpeg = (n = 300, fill = 7) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);
const webm = (n = 100) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(n, 9)]);

test("jpeg check looks at the signature at both ends, not at the name", () => {
  assert.equal(media.isJpeg(jpeg()), true);
  assert.equal(media.isJpeg(Buffer.from("<html><script>alert(1)</script></html>".padEnd(300, " "))), false);
  assert.equal(media.isJpeg(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300)])), false); // a PNG
  assert.equal(media.isJpeg(jpeg().subarray(0, 200)), false); // cut off: no end marker
  assert.equal(media.isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), false); // too small to be a picture
  assert.equal(media.isJpeg("not a buffer"), false);
  assert.equal(media.isJpeg(Buffer.alloc(0)), false);
});

test("webm start, mime and checksum checks", () => {
  assert.equal(media.isWebmStart(webm()), true);
  assert.equal(media.isWebmStart(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(40)])), false);
  assert.equal(media.isWebmStart(jpeg()), false);
  assert.equal(media.normalizeMime("video/webm"), "video/webm");
  assert.equal(media.normalizeMime(" Video/WebM; codecs=vp9,opus "), "video/webm;codecs=vp9,opus");
  for (const bad of ["video/mp4", "text/html", "video/webm;codecs=<script>", "", undefined, "video/webm; boundary=x", "x".repeat(200)]) assert.equal(media.normalizeMime(bad), null, String(bad));
  assert.equal(media.sha256Hex(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(media.isSha256("a".repeat(64)), true);
  assert.equal(media.isSha256("A".repeat(64)), false); // lower case only; the server lower-cases before checking
  assert.equal(media.isSha256("a".repeat(63)), false);
});

test("missing chunk numbers are found", () => {
  assert.deepEqual(media.missingChunks([0, 1, 2], 3), []);
  assert.deepEqual(media.missingChunks([0, 2, 5], 6), [1, 3, 4]);
  assert.deepEqual(media.missingChunks([], 2), [0, 1]);
  assert.deepEqual(media.missingChunks([2, 0, 1], 3), []); // order does not matter
});

test("Range header parsing", () => {
  assert.deepEqual(media.parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(media.parseRange("bytes=500-", 1000), { start: 500, end: 999 });
  assert.deepEqual(media.parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(media.parseRange("bytes=900-5000", 1000), { start: 900, end: 999 });
  assert.equal(media.parseRange("bytes=1000-1100", 1000), "unsatisfiable");
  assert.equal(media.parseRange("bytes=50-10", 1000), "unsatisfiable");
  for (const none of [undefined, "", "bytes=-", "items=0-5", "bytes=0-5,9-12", "garbage"]) assert.equal(media.parseRange(none, 1000), null, String(none));
});

test("storage keys are built from the interview id only", () => {
  assert.equal(media.referenceKey("abc"), "interviews/abc/reference.jpg");
  assert.equal(media.evidenceKey("abc", 3, "screen"), "interviews/abc/evidence/3-screen.jpg");
  assert.equal(media.chunkKey("abc", "voice", 12), "interviews/abc/video/voice/00012.chunk");
  assert.equal(media.interviewPrefix("abc"), "interviews/abc/");
});

test("local storage: put, get, replace, delete, delete a whole prefix", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fyp-store-"));
  try {
    const st = createLocalStorage(dir);
    assert.equal(st.driver, "local");
    assert.equal(await st.get("interviews/a/x.jpg"), null);
    await st.put("interviews/a/x.jpg", Buffer.from("one"));
    await st.put("interviews/a/video/mcq/00000.chunk", Buffer.from("c0"));
    await st.put("interviews/b/x.jpg", Buffer.from("other"));
    assert.equal((await st.get("interviews/a/x.jpg")).toString(), "one");
    await st.put("interviews/a/x.jpg", Buffer.from("two")); // replace
    assert.equal((await st.get("interviews/a/x.jpg")).toString(), "two");
    assert.deepEqual((await readdir(path.join(dir, "interviews/a"))).sort(), ["video", "x.jpg"]); // no .tmp left behind
    await st.delete("interviews/a/x.jpg");
    await st.delete("interviews/a/x.jpg"); // deleting twice is fine
    assert.equal(await st.get("interviews/a/x.jpg"), null);
    await st.deletePrefix("interviews/a/");
    assert.equal(await st.get("interviews/a/video/mcq/00000.chunk"), null);
    assert.equal((await st.get("interviews/b/x.jpg")).toString(), "other"); // a neighbour is untouched
    await st.deletePrefix("interviews/never-existed/"); // nothing to delete: no error
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("local storage refuses keys that try to leave its folder", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fyp-store-"));
  try {
    const st = createLocalStorage(path.join(dir, "root"));
    for (const key of ["../evil", "interviews/../../evil", "/etc/passwd", "interviews//x", "", "a\\b", "interviews/a\0b", ".hidden", 42, null]) {
      await assert.rejects(() => st.put(key, Buffer.from("x")), { message: "bad_storage_key" }, JSON.stringify(key));
      await assert.rejects(() => st.get(key), { message: "bad_storage_key" }, JSON.stringify(key));
    }
    await assert.rejects(() => st.deletePrefix("interviews"), { message: "bad_storage_key" }); // must end with /
    await assert.rejects(() => st.deletePrefix("../"), { message: "bad_storage_key" });
    await assert.rejects(() => stat(path.join(dir, "evil")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("storage factory: local works, cloudinary is not available until Step 15", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fyp-store-"));
  try {
    assert.equal(createStorage({ driver: "local", dir }).driver, "local");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.throws(() => createStorage({ driver: "cloudinary" }), /Step 15/);
});

test("link tokens: for one interview and one user, and not interchangeable with login tokens", () => {
  const t = signFileToken({ userId: "u1", interviewId: "i1" });
  assert.deepEqual(verifyFileToken(t), { userId: "u1", interviewId: "i1", role: "candidate" });
  assert.equal(verifyFileToken("garbage"), null);
  assert.equal(verifyFileToken(undefined), null);
  assert.equal(verifyFileToken(signToken({ id: "u1", role: "candidate" })), null); // a login token is not a file token
  const forged = jwt.sign({ sub: "u1", iid: "i1", purpose: "file" }, process.env.JWT_SECRET, { expiresIn: 300 }); // signed with the login key
  assert.equal(verifyFileToken(forged), null);
  const expired = jwt.sign({ sub: "u1", iid: "i1", purpose: "file" }, `${process.env.JWT_SECRET}:file-access`, { expiresIn: -10 });
  assert.equal(verifyFileToken(expired), null);
  const wrongPurpose = jwt.sign({ sub: "u1", iid: "i1", purpose: "login" }, `${process.env.JWT_SECRET}:file-access`, { expiresIn: 300 });
  assert.equal(verifyFileToken(wrongPurpose), null);
  assert.ok(jwt.decode(t).exp - jwt.decode(t).iat <= 300); // a few minutes only
});

test("who may open files: the owner, nobody else (recruiters come in Step 11/12)", () => {
  const doc = { candidate: "u1" };
  assert.equal(canViewFiles({ userId: "u1", role: "candidate" }, doc), true);
  assert.equal(canViewFiles({ userId: "u2", role: "candidate" }, doc), false);
  assert.equal(canViewFiles({ userId: "u1", role: "recruiter" }, doc), false);
  assert.equal(canViewFiles(null, doc), false);
  assert.equal(canViewFiles({ userId: "u1", role: "candidate" }, null), false);
});
