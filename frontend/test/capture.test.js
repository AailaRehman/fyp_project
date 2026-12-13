import { test } from "node:test";
import assert from "node:assert/strict";
import { fitSize, readiness, surfaceVerdict } from "../src/utils/capture.js";

test("only a whole-screen share passes; a window or tab is refused; unknown is allowed but not verified", () => {
  assert.deepEqual(surfaceVerdict({ displaySurface: "monitor" }), { ok: true, verified: true });
  assert.deepEqual(surfaceVerdict({ displaySurface: "window" }), { ok: false, verified: true, reason: "not_whole_screen" });
  assert.deepEqual(surfaceVerdict({ displaySurface: "browser" }), { ok: false, verified: true, reason: "not_whole_screen" });
  assert.deepEqual(surfaceVerdict({}), { ok: true, verified: false, reason: "cannot_verify" });
  assert.deepEqual(surfaceVerdict(undefined), { ok: true, verified: false, reason: "cannot_verify" });
});

test("pictures are scaled down, never up, and keep their shape", () => {
  assert.deepEqual(fitSize(1920, 1080, 1280), { width: 1280, height: 720 });
  assert.deepEqual(fitSize(640, 480, 640), { width: 640, height: 480 });
  assert.deepEqual(fitSize(320, 240, 640), { width: 320, height: 240 });
  assert.deepEqual(fitSize(3000, 1, 100), { width: 100, height: 1 });
  assert.deepEqual(fitSize(0, 480, 640), { width: 0, height: 0 });
  assert.deepEqual(fitSize(undefined, undefined, 640), { width: 0, height: 0 });
});

const ok = { consentTicked: true, cameraOn: true, photoDone: true };

test("Start is ready only when everything needed is done", () => {
  assert.deepEqual(readiness(ok), { ready: true, missing: [], messages: [] });
  assert.deepEqual(readiness({ ...ok, consentTicked: false }).missing, ["consent"]);
  assert.deepEqual(readiness({ ...ok, cameraOn: false }).missing, ["camera"]);
  assert.deepEqual(readiness({ ...ok, hasAudio: false }).missing, ["microphone"]);
  assert.deepEqual(readiness({ ...ok, photoDone: false }).missing, ["photo"]);
  assert.deepEqual(readiness({ ...ok, versionOk: false }).missing, ["version"]);
  assert.equal(readiness({ ...ok, photoDone: false, photoRequired: false }).ready, true); // setting off
});

test("the screen share is optional, but a half-done one blocks Start", () => {
  for (const s of ["idle", "on", "denied", "unsupported", "ended"]) assert.equal(readiness({ ...ok, screenStatus: s }).ready, true, s);
  assert.deepEqual(readiness({ ...ok, screenStatus: "wrong_surface" }).missing, ["screen_surface"]);
  assert.deepEqual(readiness({ ...ok, screenStatus: "asking" }).missing, ["screen_asking"]);
});

test("when sharing is required, Start also needs a working share", () => {
  const need = { ...ok, screenRequired: true };
  assert.deepEqual(readiness(need).missing, ["screen_required"]);
  assert.deepEqual(readiness({ ...need, screenStatus: "idle" }).missing, ["screen_required"]);
  assert.deepEqual(readiness({ ...need, screenStatus: "denied" }).missing, ["screen_required"]); // refusing is not a way around it
  assert.deepEqual(readiness({ ...need, screenStatus: "unsupported" }).missing, ["screen_required"]); // a phone cannot start the interview
  assert.deepEqual(readiness({ ...need, screenStatus: "ended" }).missing, ["screen_required"]);
  assert.deepEqual(readiness({ ...need, screenStatus: "on", screenOn: false }).missing, ["screen_required"]); // sharing started but the test screenshot failed
  assert.deepEqual(readiness({ ...need, screenStatus: "wrong_surface" }).missing, ["screen_surface"]); // one message, not two
  assert.deepEqual(readiness({ ...need, screenStatus: "asking" }).missing, ["screen_asking"]);
  assert.deepEqual(readiness({ ...need, screenStatus: "on", screenOn: true }), { ready: true, missing: [], messages: [] });
  assert.match(readiness(need).messages[0], /required/);
});

test("every missing item has a message, in the order shown", () => {
  const r = readiness({ consentTicked: false, cameraOn: false, photoDone: false });
  assert.deepEqual(r.missing, ["consent", "camera", "photo"]);
  assert.equal(r.messages.length, 3);
  assert.ok(r.messages.every((m) => typeof m === "string" && m.length > 5));
});

test("calibration of the face check is needed only when the face check is running", () => {
  assert.deepEqual(readiness({ ...ok, calibrationRequired: true, calibrated: false }).missing, ["calibration"]);
  assert.equal(readiness({ ...ok, calibrationRequired: true, calibrated: true }).ready, true);
  assert.equal(readiness({ ...ok, calibrationRequired: false, calibrated: false }).ready, true); // face model not available: nothing to calibrate
  assert.match(readiness({ ...ok, calibrationRequired: true }).messages[0], /five dots/);
});
