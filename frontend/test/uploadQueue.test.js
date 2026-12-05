import { test } from "node:test";
import assert from "node:assert/strict";
import { MIME_CANDIDATES, createUploadQueue, isRetryable, pickMime, retryWithBackoff, sha256Hex } from "../src/utils/uploadQueue.js";

const err = (status, error) => Object.assign(new Error("api"), { status, body: error ? { error } : {} });
const noSleep = async () => {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("which failures are worth sending again", () => {
  for (const e of [err(0, "network_error"), err(408), err(429), err(500), err(503), err(409, "conflict"), err(400, "checksum_mismatch")]) assert.equal(isRetryable(e), true, JSON.stringify(e.body) + e.status);
  for (const e of [err(400, "not_webm"), err(400, "invalid_mime"), err(401), err(403), err(404, "not_found"), err(409, "chunk_conflict"), err(409, "recording_closed"), err(410, "purged"), err(413, "payload_too_large"), err(409, "phase_not_started")]) assert.equal(isRetryable(e), false, e.status + JSON.stringify(e.body));
  assert.equal(isRetryable(new Error("our own bug")), false); // no status: not a server answer
  assert.equal(isRetryable(null), false);
});

test("the best supported video format is chosen, and none gives null", () => {
  assert.equal(pickMime(() => true), "video/webm;codecs=vp9,opus");
  assert.equal(pickMime((m) => m === "video/webm;codecs=vp8,opus"), "video/webm;codecs=vp8,opus");
  assert.equal(pickMime((m) => m === "video/webm"), "video/webm"); // the plain fallback
  assert.equal(pickMime(() => false), null);
  assert.equal(pickMime(() => { throw new Error("odd browser"); }), null);
  assert.deepEqual(MIME_CANDIDATES, ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]);
});

test("SHA-256 matches the known value (the server compares the same way)", async () => {
  const bytes = new TextEncoder().encode("abc");
  assert.equal(await sha256Hex(bytes.buffer), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("retryWithBackoff: retries retryable errors with growing delays, stops on a final one", async () => {
  const delays = [];
  let n = 0;
  const out = await retryWithBackoff(async () => { if (++n < 3) throw err(0); return "ok"; }, { sleep: async (ms) => delays.push(ms), delays: [10, 20, 40] });
  assert.deepEqual([out, n, delays], ["ok", 3, [10, 20]]);
  let m = 0;
  await assert.rejects(() => retryWithBackoff(async () => { m++; throw err(403); }, { sleep: noSleep }), { status: 403 });
  assert.equal(m, 1); // a final error is not retried
  let k = 0;
  await assert.rejects(() => retryWithBackoff(async () => { k++; throw err(500); }, { sleep: noSleep, delays: [1, 1] }), { status: 500 });
  assert.equal(k, 3); // first try + 2 retries
});

test("chunks are sent one at a time, in order", async () => {
  const log = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const q = createUploadQueue({ send: async (seq) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await wait(5); log.push(seq); inFlight--; }, sleep: noSleep });
  [0, 1, 2, 3].forEach((s) => q.push(s, new Blob([String(s)])));
  assert.equal(await q.drain(2000), true);
  assert.deepEqual(log, [0, 1, 2, 3]);
  assert.equal(maxInFlight, 1);
  assert.deepEqual(q.stats(), { sent: 4, failed: 0, dropped: 0, retries: 0, pending: 0 });
});

test("a chunk that fails on the network is sent again before the next one, so order is kept", async () => {
  const log = [];
  let fail = 2;
  const sleeps = [];
  const q = createUploadQueue({
    send: async (seq) => { if (seq === 1 && fail-- > 0) throw err(0); log.push(seq); },
    sleep: async (ms) => sleeps.push(ms), delays: [100, 200, 400],
  });
  [0, 1, 2].forEach((s) => q.push(s, new Blob(["x"])));
  await q.drain(2000);
  assert.deepEqual(log, [0, 1, 2]);
  assert.deepEqual(sleeps, [100, 200]); // growing wait between tries
  assert.deepEqual(q.stats(), { sent: 3, failed: 0, dropped: 0, retries: 2, pending: 0 });
});

test("a chunk the server refuses for good is dropped and the rest still go", async () => {
  const log = [];
  const q = createUploadQueue({ send: async (seq) => { if (seq === 1) throw err(400, "not_webm"); log.push(seq); }, sleep: noSleep });
  [0, 1, 2].forEach((s) => q.push(s, new Blob(["x"])));
  await q.drain(2000);
  assert.deepEqual(log, [0, 2]);
  assert.deepEqual(q.stats(), { sent: 2, failed: 1, dropped: 0, retries: 0, pending: 0 });
});

test("memory is capped: the oldest waiting chunk is dropped, never the one being sent", async () => {
  const log = [];
  let release;
  const gate = new Promise((r) => (release = r));
  const q = createUploadQueue({ send: async (seq) => { if (seq === 0) await gate; log.push(seq); }, sleep: noSleep, maxBuffered: 3 });
  for (let s = 0; s < 6; s++) q.push(s, new Blob(["x"])); // 0 is stuck in flight
  assert.equal(q.stats().dropped, 3);
  assert.equal(q.stats().pending, 3);
  release();
  await q.drain(2000);
  assert.deepEqual(log, [0, 4, 5]); // 1, 2 and 3 were the oldest waiting; the server will flag them as gaps
});

test("drain gives up after a few tries when the server stays down, and does not hang", async () => {
  const q = createUploadQueue({ send: async () => { throw err(503); }, sleep: noSleep, closedTries: 3 });
  q.push(0, new Blob(["x"]));
  q.push(1, new Blob(["x"]));
  assert.equal(await q.drain(2000), true); // empty: both given up
  assert.deepEqual(q.stats(), { sent: 0, failed: 2, dropped: 0, retries: 4, pending: 0 });
});

test("drain returns false when the time limit passes first", async () => {
  const q = createUploadQueue({ send: () => new Promise(() => {}), sleep: noSleep }); // never answers
  q.push(0, new Blob(["x"]));
  const t0 = Date.now();
  assert.equal(await q.drain(60), false);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(q.stats().pending, 1);
});

test("an empty queue drains at once, and the change callback sees progress", async () => {
  const seen = [];
  const q = createUploadQueue({ send: async () => {}, sleep: noSleep, onChange: (s) => seen.push(s.pending) });
  assert.equal(await q.drain(50), true);
  q.push(0, new Blob(["x"]));
  await q.drain(500);
  assert.deepEqual(seen.at(-1), 0);
  assert.ok(seen.includes(1));
});
