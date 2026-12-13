import { test } from "node:test";
import assert from "node:assert/strict";
import { CAMERA_CONFIG, CameraMonitor, frameStats, lumaOf, meanAbsDiff } from "../src/utils/cameraHealth.js";
import { fullscreenChange, isVirtualCamera, secondMonitor } from "../src/utils/environment.js";

test("brightness from RGBA pixels, and the average and spread of a picture", () => {
  const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual(Array.from(lumaOf(white)), [255, 255]);
  assert.deepEqual(Array.from(lumaOf(new Uint8ClampedArray([255, 0, 0, 255]))), [76]); // pure red
  assert.deepEqual(frameStats(Uint8Array.from([10, 10, 10, 10])), { mean: 10, std: 0 });
  const s = frameStats(Uint8Array.from([0, 100, 0, 100]));
  assert.deepEqual([s.mean, s.std], [50, 50]);
  assert.deepEqual(frameStats(new Uint8Array(0)), { mean: 0, std: 0 });
});

test("how much two looks differ", () => {
  assert.equal(meanAbsDiff(Uint8Array.from([1, 2, 3]), Uint8Array.from([1, 2, 3])), 0);
  assert.equal(meanAbsDiff(Uint8Array.from([0, 0]), Uint8Array.from([10, 20])), 15);
  assert.equal(meanAbsDiff(Uint8Array.from([1]), Uint8Array.from([1, 2])), null); // different sizes
  assert.equal(meanAbsDiff(null, Uint8Array.from([1])), null);
});

const frame = (mean, std, diff = 5) => ({ mean, std, diff });
function run(frames) {
  const m = new CameraMonitor();
  const events = [];
  m.onConfirm = (e) => events.push([e.type, e.startedAt, e.at]);
  frames.forEach((f, i) => m.ingest(f, 2000 + i * 2000));
  return { m, events };
}

test("covered: dark and flat (or bright and flat) for 3 looks in a row; a dark room with a face in it is not covered", () => {
  assert.deepEqual(run([frame(5, 1), frame(6, 1), frame(5, 1)]).events, [["camera_covered", 2000, 6000]]);
  assert.deepEqual(run([frame(245, 2), frame(246, 2), frame(247, 2)]).events.map((e) => e[0]), ["camera_covered"]); // paper held to the lens
  assert.deepEqual(run([frame(5, 1), frame(6, 1), frame(90, 40), frame(5, 1), frame(5, 1)]).events, []); // broken by a normal picture
  assert.deepEqual(run([frame(20, 30), frame(20, 30), frame(20, 30), frame(20, 30)]).events, []); // dark but with detail (a dim room): not covered
  assert.deepEqual(run([frame(120, 2), frame(120, 2), frame(120, 2)]).events, []); // a flat grey wall in the middle of the range is not covered
});

test("frozen: no change at all for 5 looks in a row; a real camera's noise keeps it from firing", () => {
  const still = (n) => Array.from({ length: n }, () => frame(100, 30, 0.05));
  assert.deepEqual(run(still(4)).events, []);
  assert.deepEqual(run(still(5)).events, [["camera_frozen", 2000, 10000]]);
  assert.deepEqual(run(Array.from({ length: 12 }, () => frame(100, 30, 1.2))).events, []); // ordinary sensor noise
  assert.deepEqual(run([...still(4), frame(100, 30, 3), ...still(4)]).events, []); // movement resets it
  assert.deepEqual(run([{ mean: 100, std: 30, diff: null }, ...still(3)]).events, []); // the first look has nothing to compare
});

test("a covered lens is reported as covered only, not also as frozen", () => {
  const covered = Array.from({ length: 8 }, () => frame(4, 0.5, 0));
  assert.deepEqual(run(covered).events.map((e) => e[0]), ["camera_covered"]);
});

test("each event is announced once per spell, and held back by the cooldown", () => {
  const dark = (n) => Array.from({ length: n }, () => frame(4, 0.5));
  const normal = (n) => Array.from({ length: n }, () => frame(100, 30));
  assert.equal(run([...dark(10)]).events.length, 1); // a long spell: one event
  assert.equal(run([...dark(3), ...normal(2), ...dark(3)]).events.length, 1); // second spell 10 s later: inside the 30 s cooldown
  assert.equal(run([...dark(3), ...normal(20), ...dark(3)]).events.length, 2); // far later: reported again
  assert.equal(CAMERA_CONFIG.coveredChecks * CAMERA_CONFIG.checkMs, 6000);
});

test("virtual camera names", () => {
  for (const n of ["OBS Virtual Camera", "OBS-Camera", "ManyCam Virtual Webcam", "Snap Camera", "NVIDIA Broadcast", "DroidCam Source 3", "Iriun Webcam", "XSplit VCam", "Camo", "mmhmm Camera", "Virtual Camera"]) {
    assert.equal(isVirtualCamera(n), true, n);
  }
  for (const n of ["Integrated Camera (04f2:b6ea)", "HD Webcam C920", "FaceTime HD Camera", "USB2.0 HD UVC WebCam", "Logitech BRIO", "fake_device_0", "Observer cam", "", undefined, null, 42]) {
    assert.equal(isVirtualCamera(n), false, String(n));
  }
});

test("second monitor: true, false, and 'this browser cannot say'", () => {
  assert.deepEqual(secondMonitor({ isExtended: true }), { known: true, extended: true });
  assert.deepEqual(secondMonitor({ isExtended: false }), { known: true, extended: false });
  assert.deepEqual(secondMonitor({}), { known: false, extended: false });
  assert.deepEqual(secondMonitor(undefined), { known: false, extended: false });
});

test("fullscreen: leaving during a round is an exit; leaving otherwise or entering is not", () => {
  assert.equal(fullscreenChange(true, false, true), "exit");
  assert.equal(fullscreenChange(true, false, false), "left");
  assert.equal(fullscreenChange(false, true, true), "enter");
  assert.equal(fullscreenChange(false, false, true), null);
  assert.equal(fullscreenChange(true, true, true), null);
});

test("a covered lens that was already covered when the round starts is announced after the start", () => {
  const m = new CameraMonitor();
  const events = [];
  m.onConfirm = (e) => events.push([e.type, e.startedAt, e.at]);
  [2000, 4000, 6000, 8000].forEach((t) => m.ingest(frame(4, 0.5), t)); // announced at 6000, before the round
  assert.equal(events.length, 1);
  m.rearm(9000);
  [10000, 12000, 14000].forEach((t) => m.ingest(frame(4, 0.5), t));
  assert.deepEqual(events[1], ["camera_covered", 9000, 10000]); // reported again at the next look, counted from the start of the round
});
