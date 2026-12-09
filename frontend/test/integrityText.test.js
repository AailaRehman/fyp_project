import { test } from "node:test";
import assert from "node:assert/strict";
import { LABEL, WHAT, noticeText, ruleText, strikesText } from "../src/utils/integrityText.js";

const GAZE_AND_SCREEN = ["looking_away", "no_face", "multiple_faces", "screen_share_stopped", "speech_detected", "speech_mouth_closed", "phone_visible", "second_person_visible", "laptop_visible", "book_visible", "camera_covered", "camera_frozen", "fullscreen_exit", "second_monitor", "virtual_camera"];
const LAYER1 = ["tab_switch", "window_blur", "copy", "cut", "paste", "context_menu"];

test("every event type has a notice and a results label", () => {
  for (const t of [...LAYER1, ...GAZE_AND_SCREEN]) {
    assert.ok(WHAT[t], t);
    assert.ok(LABEL[t], t);
  }
});

test("with no limit (evidence mode) the notice never promises an automatic submission or counts 'of 0'", () => {
  for (const t of [...LAYER1, ...GAZE_AND_SCREEN]) {
    const text = noticeText({ type: t, count: 2 }, 0);
    assert.doesNotMatch(text, /submitted automatically|of 0|Warning 2/, t);
  }
  assert.match(noticeText({ type: "tab_switch", count: 1 }, 0), /recorded with a picture.*Nothing is rejected automatically/);
  assert.equal(strikesText(4, 0), "Recorded so far: 4");
  assert.doesNotMatch(ruleText(0), /Reject\b(?!ed)/);
  assert.match(ruleText(0), /Nothing is rejected automatically/);
});

test("with a limit (old Step 8 rule switched on) the notice counts warnings", () => {
  assert.match(noticeText({ type: "copy", count: 2, limit: 3 }, 3), /Warning 2 of 3\. After 3 warnings your interview is submitted automatically/);
  assert.match(noticeText({ type: "copy", count: null }, 3), /This is recorded\./);
  assert.equal(strikesText(2, 3), "Warnings used: 2 of 3");
  assert.match(ruleText(3), /After 3 warnings the interview is submitted automatically/);
});

test("right-click is a note, not a warning, in both modes", () => {
  assert.match(noticeText({ type: "context_menu" }, 3), /does not count as a warning/);
  assert.match(noticeText({ type: "context_menu" }, 0), /does not count as a warning/);
});

test("an unknown type still gives a sensible sentence", () => {
  assert.match(noticeText({ type: "new_thing" }, 0), /Something was noticed/);
});

test("events that never count as warnings do not mention warnings or automatic submission, even with a limit", () => {
  for (const t of ["looking_away", "no_face", "multiple_faces", "screen_share_stopped"]) {
    const text = noticeText({ type: t, counted: false }, 3);
    assert.doesNotMatch(text, /Warning|submitted automatically|of 3/, t);
    assert.match(text, /recorded with a picture/);
  }
});
