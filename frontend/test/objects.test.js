import { test } from "node:test";
import assert from "node:assert/strict";
import { COCO_LABELS, EVENT_OF, OBJECT_CONFIG, ObjectMonitor, present, summarizeDetections } from "../src/utils/objects.js";
import { coverageOf, percentOf } from "../src/utils/checkCoverage.js";

const W = 640;
const H = 480;
const det = (name, score, w = 100, h = 100) => ({ categories: [{ categoryName: name, score }], boundingBox: { originX: 0, originY: 0, width: w, height: h } });
const sum = (...d) => summarizeDetections({ detections: d }, W, H);

test("only the four wanted things are counted, above their minimum score", () => {
  assert.deepEqual(COCO_LABELS.sort(), ["book", "cell phone", "laptop", "person"]);
  assert.deepEqual(sum(det("cell phone", 0.9), det("laptop", 0.7), det("book", 0.8), det("person", 0.9, 300, 300)), { phone: 1, person: 1, laptop: 1, book: 1 });
  assert.deepEqual(sum(det("cell phone", 0.3)), { phone: 0, person: 0, laptop: 0, book: 0 }); // under 0.35
  assert.deepEqual(sum(det("cell phone", 0.35)), { phone: 1, person: 0, laptop: 0, book: 0 }); // exactly at the limit counts
  assert.deepEqual(sum(det("laptop", 0.44), det("book", 0.49)), { phone: 0, person: 0, laptop: 0, book: 0 });
  assert.deepEqual(sum(det("cup", 0.99), det("chair", 0.99), det("tv", 0.99)), { phone: 0, person: 0, laptop: 0, book: 0 }); // other things are ignored
  assert.deepEqual(summarizeDetections(undefined, W, H), { phone: 0, person: 0, laptop: 0, book: 0 });
  assert.deepEqual(summarizeDetections({ detections: [{}] }, W, H), { phone: 0, person: 0, laptop: 0, book: 0 });
});

test("the highest-scoring label of a detection decides what it is", () => {
  const mixed = { categories: [{ categoryName: "book", score: 0.62 }, { categoryName: "cell phone", score: 0.9 }], boundingBox: { width: 50, height: 50 } };
  assert.deepEqual(summarizeDetections({ detections: [mixed] }, W, H), { phone: 1, person: 0, laptop: 0, book: 0 });
});

test("tiny people far in the background are ignored, but a second real person counts", () => {
  const tiny = det("person", 0.9, 40, 60); // 2400 px of 307200 = 0.8%
  assert.equal(sum(tiny).person, 0);
  assert.equal(sum(det("person", 0.9, 300, 400), tiny).person, 1);
  assert.equal(sum(det("person", 0.9, 300, 400), det("person", 0.8, 200, 300)).person, 2);
  assert.equal(summarizeDetections({ detections: [det("person", 0.9, 5, 5)] }, 0, 0).person, 1); // no picture size known: cannot judge size
});

test("what counts as present: a phone once, but a SECOND person means two people", () => {
  assert.deepEqual(present({ phone: 1, person: 1, laptop: 0, book: 0 }), { phone: true, person: false, laptop: false, book: false }); // one person is the candidate
  assert.equal(present({ phone: 0, person: 2, laptop: 0, book: 0 }).person, true);
  assert.equal(present({ phone: 0, person: 0, laptop: 0, book: 0 }).phone, false);
});

const S = (o = {}) => ({ phone: 0, person: 0, laptop: 0, book: 0, ...o });
function run(frames, cfg) {
  const m = new ObjectMonitor(cfg);
  const events = [];
  m.onConfirm = (e) => events.push(e);
  frames.forEach((f, i) => m.ingest(f, 1000 + i * 3000));
  return { m, events };
}

test("an event needs two looks in a row; one look is never enough", () => {
  assert.deepEqual(run([S(), S({ phone: 1 }), S(), S({ phone: 1 }), S()]).events, []); // flickering
  const { events } = run([S(), S({ phone: 1 }), S({ phone: 1 }), S({ phone: 1 }), S({ phone: 1 })]);
  assert.deepEqual(events, [{ type: "phone_visible", startedAt: 4000, at: 7000 }]); // announced once, at the second look, with the time it was first seen
});

test("each kind has its own event type and its own streak", () => {
  const { events } = run([S({ phone: 1, laptop: 1, person: 2 }), S({ phone: 1, laptop: 1, person: 2 }), S({ book: 1 }), S({ book: 1 })]);
  assert.deepEqual(events.map((e) => e.type).sort(), ["laptop_visible", "phone_visible", "second_person_visible"].concat(["book_visible"]).sort());
  assert.deepEqual(EVENT_OF, { phone: "phone_visible", person: "second_person_visible", laptop: "laptop_visible", book: "book_visible" });
});

test("after an event the same kind is held back for the cooldown, then reported again", () => {
  const frames = [S({ phone: 1 }), S({ phone: 1 }), S(), S({ phone: 1 }), S({ phone: 1 }), S(), S(), S(), S(), S(), S(), S(), S({ phone: 1 }), S({ phone: 1 })];
  const { events } = run(frames); // looks are 3 s apart: the second spell is 9 s after the first (inside 20 s), the third is 33 s after
  assert.equal(events.length, 2);
  assert.ok(events[1].at - events[0].at >= OBJECT_CONFIG.cooldownMs);
});

test("a failed look says nothing: it neither starts nor breaks a spell, and it is counted", () => {
  const { m, events } = run([S({ phone: 1 }), null, S({ phone: 1 })]);
  assert.equal(events.length, 1); // the failed look in between did not reset the streak
  assert.deepEqual(m.stats, { checks: 2, failed: 1 });
});

test("coverage: made looks against expected looks", () => {
  assert.deepEqual(coverageOf(0, 20), { status: "unavailable", samples: 0, expected: 20 });
  assert.deepEqual(coverageOf(20, 20), { status: "on", samples: 20, expected: 20 });
  assert.deepEqual(coverageOf(16, 20), { status: "on", samples: 16, expected: 20 }); // exactly 80%
  assert.equal(coverageOf(15, 20).status, "partial");
  assert.deepEqual(coverageOf(22, 20), { status: "on", samples: 22, expected: 22 }); // more looks than expected never exceeds 100%
  assert.equal(coverageOf(3, 0).status, "on"); // too short to expect anything
  assert.equal(percentOf({ samples: 47, expected: 50 }), 94);
  assert.equal(percentOf({ samples: 60, expected: 50 }), 100);
  assert.equal(percentOf({ samples: 0, expected: 0 }), null);
  assert.equal(percentOf(undefined), null);
});

test("something already in view when the round starts is announced at the next look (it was ignored before the round)", () => {
  const m = new ObjectMonitor();
  const events = [];
  m.onConfirm = (e) => events.push(e);
  m.ingest(S({ phone: 1 }), 1000);
  m.ingest(S({ phone: 1 }), 3000); // announced here, but the round has not started: the page drops it
  assert.equal(events.length, 1);
  m.ingest(S({ phone: 1 }), 5000);
  assert.equal(events.length, 1); // without rearm it would never be announced again
  m.rearm(5500);
  m.ingest(S({ phone: 1 }), 7000);
  assert.deepEqual(events[1], { type: "phone_visible", startedAt: 5500, at: 7000 }); // counts from the start of the round
  m.rearm(7500); // a round start when nothing is in view changes nothing
  m.ingest(S(), 9000);
  m.ingest(S({ phone: 1 }), 11000);
  assert.equal(events.length, 2);
});
