import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSENT_TEXT_VERSION, RULES, consentBody, consentMatches, consentSections } from "../src/utils/consent.js";

test("the consent body has the version, the tick and exactly the choices the server expects", () => {
  assert.deepEqual(consentBody({ screenCapture: false }), { version: CONSENT_TEXT_VERSION, accepted: true, choices: { video: true, audio: true, snapshots: true, screenCapture: false } });
  assert.equal(consentBody({ screenCapture: true }).choices.screenCapture, true);
  assert.equal(consentBody({}).choices.screenCapture, false);
});

test("the text version must match the server's (a changed wording needs a new version)", () => {
  assert.equal(consentMatches(CONSENT_TEXT_VERSION), true);
  assert.equal(consentMatches("2020-old"), false);
  assert.equal(consentMatches(undefined), false);
});

test("the consent says what is recorded, who sees it, how long it is kept and that nothing is rejected automatically", () => {
  const c = consentSections({ mode: "practice", retentionDays: 30, screenOn: false });
  const all = JSON.stringify(c).toLowerCase();
  for (const word of ["video", "microphone", "camera pictures", "automatic checks", "sound check", "no words are understood", "phone, a laptop, a book or another person", "fullscreen", "second screen", "name of your camera", "deleted automatically after 30 days", "nothing is rejected automatically", "stop at any time"]) {
    assert.ok(all.includes(word), word);
  }
  assert.match(c.who, /only you/i);
  assert.match(c.recorded.join(" "), /NOT taken/); // without a screen share it says so
});

test("with a screen share the screen pictures are listed, and a recruiter session names the recruiter", () => {
  const c = consentSections({ mode: "session", retentionDays: 1, screenOn: true });
  assert.match(c.recorded.join(" "), /single screenshots, not a screen recording/);
  assert.doesNotMatch(c.recorded.join(" "), /NOT taken/);
  assert.match(c.who, /recruiter who invited you/i);
  assert.match(c.retention, /after 1 day\./);
});

test("the rules cover the list the supervisor asked for", () => {
  const all = RULES.join(" ").toLowerCase();
  for (const word of ["tabs or windows", "fullscreen", "other people", "other devices", "speak", "copy, cut, paste and right-click"]) assert.ok(all.includes(word), word);
});

test("with a required screen share, the consent says it is required", () => {
  const c = consentSections({ screenOn: true, screenRequired: true });
  assert.match(c.recorded.join(" "), /required for this interview/);
  assert.doesNotMatch(consentSections({ screenOn: true, screenRequired: false }).recorded.join(" "), /required/);
});
