import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, GazeMonitor, SAMPLE_MS, classify, eyeDirection, featuresFromResult, headAngles } from "../src/utils/gaze.js";

const RAD = Math.PI / 180;
// 4x4 matrix, column-major, for a head turned `yaw` degrees and tilted `pitch` degrees (scale optional)
function matrix(yawDeg, pitchDeg = 0, scale = 1) {
  const y = yawDeg * RAD, p = pitchDeg * RAD;
  const f = [Math.sin(y) * Math.cos(p), -Math.sin(p), Math.cos(y) * Math.cos(p)]; // where the face points
  return [1, 0, 0, 0, 0, 1, 0, 0, ...f.map((v) => v * scale), 0, 0, 0, 0, 1];
}
const cats = (o) => Object.entries(o).map(([categoryName, score]) => ({ categoryName, score }));
const face = (over = {}) => ({ faces: 1, yaw: 0, pitch: 0, h: 0, v: 0, blink: 0, ...over });
const NO_FACE = { faces: 0 };
const TWO = { faces: 2 };

test("head angles come out right for a head turned and tilted", () => {
  const a = headAngles(matrix(40, 0));
  assert.ok(Math.abs(Math.abs(a.yaw) - 40) < 0.001 && Math.abs(a.pitch) < 0.001);
  const b = headAngles(matrix(0, 30));
  assert.ok(Math.abs(Math.abs(b.pitch) - 30) < 0.001 && Math.abs(b.yaw) < 0.001);
  const c = headAngles(matrix(0, 0));
  assert.ok(Math.abs(c.yaw) < 0.001 && Math.abs(c.pitch) < 0.001);
});

test("the size of the matrix and which way it faces do not matter", () => {
  assert.ok(Math.abs(headAngles(matrix(25, 10, 7)).yaw - headAngles(matrix(25, 10, 1)).yaw) < 0.001);
  const flipped = matrix(25, 0).map((v, i) => (i >= 8 && i <= 10 ? -v : v)); // a model that faces the other way
  assert.ok(Math.abs(Math.abs(headAngles(flipped).yaw) - 25) < 0.001);
});

test("bad matrices give no angles instead of nonsense", () => {
  for (const m of [null, undefined, [], [1, 2, 3], new Array(16).fill(NaN), "abc"]) assert.equal(headAngles(m), null);
  assert.ok(headAngles(new Float32Array(16).fill(0.5)));
});

test("eye direction: right, left, up, down and blinking", () => {
  assert.ok(Math.abs(eyeDirection(cats({ eyeLookInLeft: 0.6, eyeLookOutRight: 0.6 })).h - 0.6) < 1e-9);
  assert.ok(Math.abs(eyeDirection(cats({ eyeLookOutLeft: 0.8, eyeLookInRight: 0.4 })).h + 0.6) < 1e-9);
  assert.ok(Math.abs(eyeDirection(cats({ eyeLookUpLeft: 0.5, eyeLookUpRight: 0.5 })).v - 0.5) < 1e-9);
  assert.ok(Math.abs(eyeDirection(cats({ eyeLookDownLeft: 0.7, eyeLookDownRight: 0.7 })).v + 0.7) < 1e-9);
  assert.equal(eyeDirection(cats({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.3 })).blink, 0.3); // both eyes must be closed
  assert.equal(eyeDirection([]), null);
  assert.equal(eyeDirection(undefined), null);
});

test("features are read from a MediaPipe-shaped result", () => {
  const res = {
    faceLandmarks: [[{}]],
    faceBlendshapes: [{ categories: cats({ eyeLookInLeft: 0.4, eyeLookOutRight: 0.4 }) }],
    facialTransformationMatrixes: [{ data: matrix(10, 0) }],
  };
  const f = featuresFromResult(res);
  assert.equal(f.faces, 1);
  assert.ok(Math.abs(Math.abs(f.yaw) - 10) < 0.001);
  assert.ok(Math.abs(f.h - 0.4) < 1e-9);
  assert.deepEqual(featuresFromResult({ faceLandmarks: [] }), { faces: 0 });
  assert.deepEqual(featuresFromResult({ faceLandmarks: [[{}], [{}]] }), { faces: 2 });
  assert.deepEqual(featuresFromResult(undefined), { faces: 0 });
  const bare = featuresFromResult({ faceLandmarks: [[{}]] }); // blendshapes and matrix switched off
  assert.deepEqual([bare.yaw, bare.h, bare.blink], [null, null, 0]);
});

test("classify: facing the screen is fine, turning past the limit is not", () => {
  assert.equal(classify(face()), "on_screen");
  assert.equal(classify(face({ yaw: CONFIG.yawDeg - 1 })), "on_screen");
  assert.equal(classify(face({ yaw: CONFIG.yawDeg + 1 })), "away");
  assert.equal(classify(face({ yaw: -(CONFIG.yawDeg + 1) })), "away");
  assert.equal(classify(face({ pitch: CONFIG.pitchDeg + 1 })), "away");
  assert.equal(classify(face({ h: CONFIG.eyeH + 0.05 })), "away");
  assert.equal(classify(face({ h: -(CONFIG.eyeH + 0.05) })), "away");
  assert.equal(classify(face({ v: -(CONFIG.eyeV + 0.05) })), "away");
});

test("classify: no face, two faces, and checks that say nothing", () => {
  assert.equal(classify(NO_FACE), "no_face");
  assert.equal(classify(undefined), "no_face");
  assert.equal(classify(TWO), "multiple_faces");
  assert.equal(classify({ faces: 1, yaw: null, pitch: null, h: null, v: null, blink: 0 }), "unknown");
});

test("classify: a blink is not looking away, but a turned head still is", () => {
  assert.equal(classify(face({ blink: 0.9 })), "unknown");
  assert.equal(classify(face({ blink: 0.9, h: 0.9 })), "unknown"); // closed eyes cannot show direction
  assert.equal(classify(face({ blink: 0.9, yaw: 50 })), "away");
});

test("classify: a personal baseline moves the limits", () => {
  const base = { yaw: 12, pitch: 0, h: 0, v: -0.2 };
  assert.equal(classify(face({ yaw: 40, v: -0.2 }), base), "on_screen"); // 28 degrees from where they normally sit
  assert.equal(classify(face({ yaw: 40, v: -0.2 })), "away");
  assert.equal(classify(face({ yaw: 45, v: -0.2 }), base), "away");
});

// ---------- the monitor ----------
const T = (n) => n * SAMPLE_MS;
function feed(m, states, from = 0) {
  const map = { on: face(), away: face({ yaw: 50 }), none: NO_FACE, two: TWO, blink: face({ blink: 0.9 }) };
  states.forEach((s, i) => m.ingest(map[s], from + T(i)));
}

test("one glance away is not an event, two checks in a row are", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["on", "away", "on", "on", "away", "away", "on"]);
  const r = m.drain(T(7));
  assert.deepEqual(r.events, [{ type: "looking_away", atMs: T(4), durationMs: T(1) + SAMPLE_MS }]);
});

test("a long spell away is one event whose length covers every check in it", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["on", "away", "away", "away", "away", "on"]);
  assert.deepEqual(m.drain(T(6)).events, [{ type: "looking_away", atMs: T(1), durationMs: T(3) + SAMPLE_MS }]);
});

test("blinks are ignored: they neither start nor break a spell away", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["away", "blink", "away", "blink", "on"]);
  const r = m.drain(T(5));
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].type, "looking_away");
  assert.equal(r.samples, 5); // blinks still count as checks that ran
});

test("no face and two faces are separate kinds of event", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["on", "none", "none", "on", "two", "two", "two", "on"]);
  assert.deepEqual(m.drain(T(8)).events.map((e) => e.type), ["no_face", "multiple_faces"]);
});

test("changing from one kind of trouble to another closes the first event", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["away", "away", "none", "none", "on"]);
  assert.deepEqual(m.drain(T(5)).events.map((e) => e.type), ["looking_away", "no_face"]);
});

test("a spell still going when the question ends is closed and reported", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["on", "away", "away"]);
  assert.equal(m.drain(T(3)).events.length, 1);
  assert.equal(m.drain(T(3)).events.length, 0); // and it does not leak into the next question
});

test("event times are measured from the start of each question", () => {
  const m = new GazeMonitor();
  m.startQuestion(10000);
  feed(m, ["on", "away", "away", "on"], 10000);
  assert.equal(m.drain(20000).events[0].atMs, T(1));
  feed(m, ["on", "on", "away", "away", "on"], 20000);
  assert.equal(m.drain(40000).events[0].atMs, T(2));
});

test("the counts say how many checks ran and how many had a face", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  feed(m, ["on", "none", "none", "on", "two"]);
  const r = m.drain(T(5));
  assert.equal(r.samples, 5);
  assert.equal(r.faceSamples, 3);
});

test("calibration learns how this person normally sits", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  [12, 14, 13, 12].forEach((yaw, i) => m.ingest(face({ yaw, v: -0.2 }), T(i)));
  assert.equal(m.calibrate(), true);
  assert.ok(Math.abs(m.baseline.yaw - 12.5) < 1e-9);
  feed(m, ["on"], T(5));
  m.drain(T(6));
  m.ingest(face({ yaw: 40, v: -0.2 }), T(7)); m.ingest(face({ yaw: 40, v: -0.2 }), T(8));
  assert.equal(m.drain(T(9)).events.length, 0); // 40 degrees is fine for someone who sits at 12
  m.ingest(face({ yaw: 50, v: -0.2 }), T(10)); m.ingest(face({ yaw: 50, v: -0.2 }), T(11));
  assert.equal(m.drain(T(12)).events.length, 1);
});

test("calibration refuses too little data and extreme postures", () => {
  const m = new GazeMonitor();
  assert.equal(m.calibrate(), false);
  m.ingest(face(), 0);
  assert.equal(m.calibrate(), false); // one check is not enough
  const m2 = new GazeMonitor(); // someone already sitting well off to the side is not "normal"
  [25, 26, 25].forEach((yaw, i) => m2.ingest(face({ yaw }), T(i)));
  assert.equal(m2.calibrate(), false);
  assert.deepEqual(m2.baseline, { yaw: 0, pitch: 0, h: 0, v: 0 });
});

test("onConfirm fires once, at the check that makes it an event, not when the spell ends", () => {
  const m = new GazeMonitor();
  const seen = [];
  m.onConfirm = (e) => seen.push(e);
  m.startQuestion(0);
  m.ingest(NO_FACE, 1000);
  assert.deepEqual(seen, []); // one check is not enough
  m.ingest(NO_FACE, 3000);
  assert.deepEqual(seen, [{ type: "no_face", startedAt: 1000, at: 3000 }]); // confirmed now, while the spell is still going
  m.ingest(NO_FACE, 5000);
  m.ingest(NO_FACE, 7000);
  assert.equal(seen.length, 1); // a long spell is announced once
  m.ingest(face(), 9000);
  m.ingest(face(), 11000);
  assert.equal(seen.length, 1);
});

test("onConfirm: a glance, a blink and unknown checks announce nothing; a new spell announces again", () => {
  const m = new GazeMonitor();
  const seen = [];
  m.onConfirm = (e) => seen.push(e.type);
  m.startQuestion(0);
  m.ingest(face({ yaw: 60 }), 1000); // one glance away
  m.ingest(face(), 3000);
  m.ingest(face({ yaw: 60 }), 5000);
  m.ingest(face({ blink: 0.9, yaw: 0, h: 0, v: 0 }), 7000); // unknown: neither starts nor ends a spell
  assert.deepEqual(seen, []);
  m.ingest(face({ yaw: 60 }), 9000);
  assert.deepEqual(seen, ["looking_away"]); // 5000 and 9000 were away, the blink in between did not break the spell
  m.ingest(TWO, 11000);
  m.ingest(TWO, 13000);
  m.ingest(face(), 15000);
  m.ingest(NO_FACE, 17000);
  m.ingest(NO_FACE, 19000);
  assert.deepEqual(seen, ["looking_away", "multiple_faces", "no_face"]);
});

test("onConfirm does not change what drain reports", () => {
  const withHook = new GazeMonitor();
  const without = new GazeMonitor();
  withHook.onConfirm = () => {};
  for (const m of [withHook, without]) {
    m.startQuestion(0);
    for (const [f, t] of [[NO_FACE, 1000], [NO_FACE, 3000], [face(), 5000]]) m.ingest(f, t);
  }
  assert.deepEqual(withHook.drain(6000), without.drain(6000));
});

// ---------- mouth state for the sound check (Step 9B) ----------
import { jawOpen, mouthVerdict, MOUTH_CONFIG } from "../src/utils/gaze.js";

test("jaw opening is read from the blendshapes, and missing means null", () => {
  assert.equal(jawOpen([{ categoryName: "jawOpen", score: 0.3 }, { categoryName: "x", score: 1 }]), 0.3);
  assert.equal(jawOpen([{ categoryName: "x", score: 1 }]), null);
  assert.equal(jawOpen(undefined), null);
  assert.equal(jawOpen([{ categoryName: "jawOpen", score: NaN }]), null);
});

const s = (t, jaw, faces = 1) => ({ t, faces, jaw });

test("mouth verdict: closed only when every check in the window saw one face with a closed mouth", () => {
  const closed = [s(1000, 0.01), s(1500, 0.02), s(2000, 0.0), s(2500, 0.03)];
  assert.deepEqual(mouthVerdict(closed, 1000, 2600), { verdict: "closed", n: 4 });
  assert.deepEqual(mouthVerdict([...closed, s(2550, 0.25)], 1000, 2600), { verdict: "open", n: 5 }); // one open mouth: they may be the speaker
  assert.equal(mouthVerdict(closed.slice(0, 2), 1000, 2600).verdict, "unknown"); // too few checks
  assert.equal(mouthVerdict([...closed, s(2550, 0.01, 0)], 1000, 2600).verdict, "unknown"); // no face at one check
  assert.equal(mouthVerdict([...closed, s(2550, 0.01, 2)], 1000, 2600).verdict, "unknown"); // two faces: the gaze check already reports it
  assert.equal(mouthVerdict([...closed, s(2550, null)], 1000, 2600).verdict, "unknown"); // no jaw value
  assert.equal(mouthVerdict([s(100, 0.5), s(200, 0.5), s(300, 0.5)], 1000, 2600).verdict, "unknown"); // checks outside the window do not count
  assert.equal(mouthVerdict([s(600, 0.01), ...closed], 1000, 2600).n, 5); // a check just before the speech started (lead 500 ms) counts
  assert.equal(MOUTH_CONFIG.jawClosed, 0.08);
});

test("the monitor keeps recent mouth states from every check, capped", () => {
  const m = new GazeMonitor();
  m.startQuestion(0);
  for (let i = 0; i < 70; i++) m.ingest({ faces: 1, yaw: 0, pitch: 0, h: 0, v: 0, blink: 0, jaw: 0.01 }, 1000 + i * 100);
  assert.equal(m.mouth.length, 60);
  assert.equal(m.mouthVerdict(6000, 7000).verdict, "closed");
  m.noteMouth({ faces: 1, jaw: 0.4 }, 7050); // an extra quick check made while someone speaks
  assert.equal(m.mouthVerdict(6000, 7100).verdict, "open");
  assert.equal(featuresFromResult({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: "jawOpen", score: 0.2 }] }], facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] }).jaw, 0.2);
  assert.equal(featuresFromResult({ faceLandmarks: [] }).jaw, undefined); // no single face: no features
});

// ---------- personal calibration ----------
import { CALIBRATION_TARGETS, buildProfile } from "../src/utils/gaze.js";

const f = (yaw, pitch, h = 0, v = 0) => ({ faces: 1, yaw, pitch, h, v, blink: 0 });
const cluster = (n, yaw, pitch, h = 0, v = 0) => Array.from({ length: n }, (_, i) => f(yaw + (i % 2 ? 0.5 : -0.5), pitch + (i % 2 ? 0.3 : -0.3), h, v));
const typical = {
  center: cluster(5, 1, -2, 0.02, 0.01),
  left: cluster(5, -12, -2, -0.3, 0.02),
  right: cluster(5, 13, -2, 0.32, 0.02),
  up: cluster(5, 1, -9, 0.02, -0.25),
  down: cluster(5, 1, 8, 0.02, 0.3),
};

test("a personal profile: baseline is where the candidate sits, limits follow how far the screen edges are", () => {
  const p = buildProfile(typical);
  assert.equal(p.ok, true);
  assert.ok(Math.abs(p.baseline.yaw - 1) < 0.6 && Math.abs(p.baseline.pitch + 2) < 0.6);
  // yaw: furthest edge is about 13 from the centre -> 13 * 1.35 + 6 = 23.6 degrees
  assert.ok(p.limits.yawDeg > 22 && p.limits.yawDeg < 25, String(p.limits.yawDeg));
  // pitch: furthest edge is about 10 -> 10 * 1.35 + 6 = 19.5
  assert.ok(p.limits.pitchDeg > 18 && p.limits.pitchDeg < 21, String(p.limits.pitchDeg));
  assert.equal(p.limits.eyeH, 0.45); // 0.3 * 1.35 + 0.08 = 0.485, capped at the default
  assert.ok(p.limits.eyeV > 0.46 && p.limits.eyeV < 0.49, String(p.limits.eyeV)); // 0.29 * 1.35 + 0.08
  assert.deepEqual(p.usedTargets, CALIBRATION_TARGETS);
});

test("limits are never looser than the defaults and never stricter than the minimum", () => {
  const wide = buildProfile({ ...typical, left: cluster(5, -60, 0), right: cluster(5, 60, 0) });
  assert.equal(wide.limits.yawDeg, 30); // capped at the default
  const still = buildProfile({ center: cluster(5, 0, 0, 0, 0), left: cluster(5, 0, 0), right: cluster(5, 0, 0), up: cluster(5, 0, 0), down: cluster(5, 0, 0) });
  assert.deepEqual([still.limits.yawDeg, still.limits.pitchDeg, still.limits.eyeH, still.limits.eyeV], [12, 10, 0.18, 0.18]); // a candidate who barely moves still gets room
});

test("a measure with no data keeps its default limit", () => {
  const noEyes = {};
  for (const [k, v] of Object.entries(typical)) noEyes[k] = v.map((x) => ({ ...x, h: null, v: null }));
  const p = buildProfile(noEyes);
  assert.equal(p.ok, true);
  assert.deepEqual([p.limits.eyeH, p.limits.eyeV], [0.45, 0.5]);
  assert.deepEqual([p.baseline.h, p.baseline.v], [0, 0]);
});

test("not enough data is refused with a reason", () => {
  assert.deepEqual(buildProfile({ ...typical, center: cluster(3, 0, 0) }), { ok: false, reason: "not_enough_center" });
  assert.deepEqual(buildProfile({ center: typical.center, left: typical.left, right: [], up: [f(0, 0)], down: [] }), { ok: false, reason: "not_enough_targets" });
  assert.deepEqual(buildProfile({ center: typical.center, left: typical.left, right: typical.right, up: [], down: [] }), { ok: false, reason: "not_enough_targets" }); // two others are not enough
  assert.equal(buildProfile({ center: typical.center, left: typical.left, right: typical.right, up: typical.up, down: [] }).ok, true); // three other targets are
  assert.equal(buildProfile(undefined).ok, false);
  const noFace = { ...typical, center: typical.center.map(() => ({ faces: 0 })) };
  assert.equal(buildProfile(noFace).reason, "not_enough_center"); // frames without exactly one face do not count
  assert.equal(buildProfile({ ...typical, center: [...typical.center, ...Array(10).fill({ faces: 2, yaw: 50 })] }).ok, true); // and do not distort it
});

test("the profile changes what counts as looking away, and replaces the automatic calibration", () => {
  const m = new GazeMonitor();
  assert.equal(classify(f(20, 0), m.baseline, m.cfg), "on_screen"); // default limit 30
  m.setProfile(buildProfile({ center: cluster(5, 0, 0), left: cluster(5, -4, 0), right: cluster(5, 4, 0), up: cluster(5, 0, -3), down: cluster(5, 0, 3) })); // sits close, moves little
  assert.equal(m.cfg.yawDeg, 12);
  assert.equal(classify(f(20, 0), m.baseline, m.cfg), "away");
  assert.equal(classify(f(5, 0), m.baseline, m.cfg), "on_screen");
  m.recent = [f(40, 0)];
  assert.equal(m.calibrate(), true); // does not overwrite the personal baseline
  assert.ok(Math.abs(m.baseline.yaw) < 1, String(m.baseline.yaw));
  m.setProfile(null);
  assert.equal(m.cfg.yawDeg, 30);
  assert.equal(m.profile, null);
});
