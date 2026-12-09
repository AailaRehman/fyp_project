import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCoverageInfo, hintText, audioCoverageInfo, coverageInfo, coverageWarning, eventTitle, eventWhere, formatOffset, groupByPhase, levelInfo, noPictureText, recordingInfo, seekSeconds } from "../src/utils/evidenceView.js";

test("the three levels have a label, and the high one says it is not a verdict", () => {
  assert.equal(levelInfo("clean").label, "Clean");
  assert.equal(levelInfo("needs_review").label, "Needs review");
  assert.equal(levelInfo("high_concern").label, "High concern");
  assert.match(levelInfo("high_concern").text, /not a verdict/);
  assert.equal(levelInfo("what").label, "Not available"); // never crashes on an unexpected value
  assert.equal(levelInfo(undefined).label, "Not available");
});

test("time in the video is shown as minutes and seconds", () => {
  assert.equal(formatOffset(0), "0:00");
  assert.equal(formatOffset(4621), "0:05");
  assert.equal(formatOffset(65400), "1:05");
  assert.equal(formatOffset(3600000), "60:00");
  for (const bad of [null, undefined, -5, NaN, "x"]) assert.equal(formatOffset(bad), "-", String(bad));
});

test("coverage: only 'on' is fully checked; unknown is NOT treated as on", () => {
  assert.equal(coverageInfo("on").warn, false);
  for (const s of ["partial", "unavailable", "unknown", undefined, "weird"]) assert.equal(coverageInfo(s).warn, true, String(s));
  assert.match(coverageInfo("unavailable").text, /not checked/);
  assert.match(coverageInfo("unknown").text, /may not have run/);
});

test("a clean-looking result with unchecked parts carries a warning", () => {
  const ok = { mcq: { status: "on" }, voice: { status: "on" } };
  assert.equal(coverageWarning(ok), null);
  assert.match(coverageWarning({ mcq: { status: "on" }, voice: { status: "unavailable" } }), /voice interview.*does not mean/);
  assert.match(coverageWarning({ mcq: { status: "unknown" }, voice: { status: "partial" } }), /multiple-choice round, voice interview/);
  assert.equal(coverageWarning({ mcq: { status: "on" }, voice: { status: "unknown" } }, ["mcq"]), null); // a round that never happened is not a gap
  assert.equal(coverageWarning(undefined), null);
});

test("recording status: complete, incomplete, unfinished, missing, deleted", () => {
  assert.deepEqual(recordingInfo({ exists: true, status: "complete", durationMs: 65000 }), { label: "Recording complete (1:05).", warn: false, playable: true });
  const inc = recordingInfo({ exists: true, status: "incomplete", gaps: [2, 5], durationMs: 20000 });
  assert.deepEqual([inc.warn, inc.playable], [true, true]);
  assert.match(inc.label, /2 short parts missing/);
  assert.match(recordingInfo({ exists: true, status: "incomplete", gaps: [2] }).label, /1 short part missing/);
  const open = recordingInfo({ exists: true, status: "recording", chunks: 4 });
  assert.deepEqual([open.warn, open.playable], [true, true]);
  assert.equal(recordingInfo({ exists: true, status: "recording", chunks: 0 }).playable, false);
  assert.deepEqual(recordingInfo({ exists: false }), { label: "No recording was saved.", warn: true, playable: false });
  assert.equal(recordingInfo(undefined).playable, false);
  const gone = recordingInfo({ exists: true, purged: true, status: "complete" });
  assert.deepEqual([gone.playable, gone.warn], [false, false]);
  assert.match(gone.label, /deleted/);
});

test("every known event type has a sentence, and unknown ones still read sensibly", () => {
  for (const type of ["tab_switch", "window_blur", "copy", "cut", "paste", "context_menu", "screen_share_stopped", "looking_away", "no_face", "multiple_faces", "speech_detected", "speech_mouth_closed", "phone_visible", "second_person_visible", "laptop_visible", "book_visible", "camera_covered", "camera_frozen", "fullscreen_exit", "second_monitor", "virtual_camera"]) {
    assert.match(eventTitle({ type }), /\.$/, type);
    assert.doesNotMatch(eventTitle({ type }), /You was|undefined/, type);
  }
  assert.equal(eventTitle({ type: "tab_switch" }), "You left the interview page (switched tab or minimised).");
  assert.equal(eventTitle({ type: "no_face" }), "Your face was not in view of the camera.");
  assert.equal(eventTitle({ type: "future_type" }), "Something was noticed.");
});

test("where an event happened", () => {
  assert.equal(eventWhere({ phase: "mcq", questionNumber: 2, videoOffsetMs: 65000 }), "Multiple-choice · question 2 · 1:05 in the video");
  assert.equal(eventWhere({ phase: "voice", questionNumber: 1, videoOffsetMs: null }), "Voice · question 1"); // no recording position: nothing invented
  assert.equal(eventWhere({ phase: "voice", questionNumber: 3 }), "Voice · question 3");
  assert.equal(eventWhere({ phase: "mcq", questionNumber: 1, videoOffsetMs: 0 }), "Multiple-choice · question 1 · 0:00 in the video");
});

test("why an event has no picture", () => {
  const none = { evidence: { snapshot: false, screen: false } };
  assert.equal(noPictureText({ evidence: { snapshot: true, screen: false } }), null);
  assert.equal(noPictureText({ evidence: { snapshot: false, screen: true } }), null);
  assert.match(noPictureText({ ...none, evidenceNote: "rate_limited" }), /taken a few seconds earlier/);
  assert.match(noPictureText({ ...none, evidenceNote: "cap_reached" }), /limit of pictures/);
  assert.match(noPictureText({ ...none, evidenceNote: "purged" }), /deleted after the retention period/);
  assert.match(noPictureText({ ...none, evidenceNote: null }), /No picture was saved/); // e.g. the upload failed
  assert.match(noPictureText({}), /No picture was saved/);
});

test("jumping in the video starts a little before the event and never before zero", () => {
  assert.equal(seekSeconds({ videoOffsetMs: 10000 }), 7);
  assert.equal(seekSeconds({ videoOffsetMs: 2000 }), 0);
  assert.equal(seekSeconds({ videoOffsetMs: 10000 }, 0), 10);
  assert.equal(seekSeconds({ videoOffsetMs: null }), null);
  assert.equal(seekSeconds({}), null);
});

test("events are grouped by phase and keep their order", () => {
  const t = [{ phase: "mcq", type: "a" }, { phase: "voice", type: "b" }, { phase: "mcq", type: "c" }];
  const g = groupByPhase(t);
  assert.deepEqual(g.mcq.map((e) => e.type), ["a", "c"]);
  assert.deepEqual(g.voice.map((e) => e.type), ["b"]);
  assert.deepEqual(groupByPhase([]), { mcq: [], voice: [] });
});

test("sound check coverage: only 'on' is fully checked, and a missing report is not 'on'", () => {
  assert.equal(audioCoverageInfo("on").warn, false);
  for (const s of ["partial", "unavailable", "unknown", undefined]) assert.equal(audioCoverageInfo(s).warn, true, String(s));
  assert.match(audioCoverageInfo("unavailable").text, /microphone may have been muted/);
  assert.match(audioCoverageInfo("partial").text, /read aloud/);
});

test("the warning also counts the sound check, when the server reports it", () => {
  const faceOk = { mcq: { status: "on" }, voice: { status: "on" } };
  assert.equal(coverageWarning({ ...faceOk, audio: { mcq: { status: "on" }, voice: { status: "on" } } }), null);
  assert.match(coverageWarning({ ...faceOk, audio: { mcq: { status: "on" }, voice: { status: "unavailable" } } }), /voice interview/); // face check fine, sound check missing
  assert.match(coverageWarning({ ...faceOk, audio: { mcq: { status: "unknown" }, voice: { status: "on" } } }), /multiple-choice round/);
  assert.equal(coverageWarning(faceOk), null); // an older server without audio coverage: not treated as a gap
  assert.equal(coverageWarning({ ...faceOk, audio: { mcq: { status: "on" }, voice: { status: "unknown" } } }, ["mcq"]), null); // round that did not happen
});

test("the camera name is shown for virtual camera software, and nothing else gets a detail", () => {
  assert.equal(eventTitle({ type: "virtual_camera", detail: "OBS Virtual Camera" }), 'The camera looks like virtual camera software (named "OBS Virtual Camera").');
  assert.equal(eventTitle({ type: "virtual_camera", detail: null }), "The camera looks like virtual camera software.");
  assert.equal(eventTitle({ type: "phone_visible", detail: "ignored" }), "A phone was in view of the camera.");
});

test("object and camera check coverage show the share of looks and warn when incomplete", () => {
  const on = checkCoverageInfo("objects", { status: "on", samples: 47, expected: 50 });
  assert.deepEqual([on.warn, /94% of the looks/.test(on.text), /object check/.test(on.text)], [false, true, true]);
  assert.equal(checkCoverageInfo("camera", { status: "partial", samples: 10, expected: 50 }).warn, true);
  assert.match(checkCoverageInfo("camera", { status: "partial", samples: 10, expected: 50 }).text, /20% of the looks/);
  assert.match(checkCoverageInfo("objects", { status: "unavailable", samples: 0 }).text, /not available, so it was not checked/);
  assert.match(checkCoverageInfo("objects", undefined).text, /may not have run/);
  assert.doesNotMatch(checkCoverageInfo("objects", { status: "on", samples: 3 }).text, /%/); // no expected number: no percentage invented
  assert.equal(checkCoverageInfo("objects", { status: "on", samples: 60, expected: 50 }).text.includes("100%"), true); // never above 100
});

test("the warning counts the object and camera checks when the server reports them", () => {
  const base = { mcq: { status: "on" }, voice: { status: "on" }, audio: { mcq: { status: "on" }, voice: { status: "on" } } };
  const ok = { ...base, objects: { mcq: { status: "on" }, voice: { status: "on" } }, camera: { mcq: { status: "on" }, voice: { status: "on" } } };
  assert.equal(coverageWarning(ok), null);
  assert.match(coverageWarning({ ...ok, objects: { mcq: { status: "unavailable" }, voice: { status: "on" } } }), /multiple-choice round/);
  assert.match(coverageWarning({ ...ok, camera: { mcq: { status: "on" }, voice: { status: "partial" } } }), /voice interview/);
  assert.equal(coverageWarning(base), null); // an older server without these checks: not a gap
});

test("hints read as plain sentences", () => {
  assert.equal(hintText({ code: "fast_correct_answers", count: 4, seconds: 2.5 }), "4 answers were correct and were given within 2.5 seconds of the question appearing.");
  assert.equal(hintText({ code: "repeated_event", type: "looking_away", count: 5 }), "Looked away from the screen: 5 times.");
  assert.equal(hintText({ code: "unknown_code" }), "");
});
