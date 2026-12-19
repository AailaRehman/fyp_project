import { test } from "node:test";
import assert from "node:assert/strict";
import { describeResume, validateResumeFile } from "../src/utils/resume.js";
import { consentSections } from "../src/utils/consent.js";

const f = (name, type, size) => ({ name, type, size });
const MB = 1024 * 1024;

test("a resume file is checked early in the browser (the server checks the real content again)", () => {
  assert.equal(validateResumeFile(f("cv.pdf", "application/pdf", 200000)), null);
  assert.equal(validateResumeFile(f("My CV.PDF", "application/pdf", 200000)), null); // upper case name
  assert.equal(validateResumeFile(f("cv.pdf", "", 200000)), null); // some systems give no type
  assert.match(validateResumeFile(f("cv.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 1000)), /PDF/);
  assert.match(validateResumeFile(f("cv.pdf", "image/png", 1000)), /PDF/);
  assert.match(validateResumeFile(f("cv", "application/pdf", 1000)), /PDF/);
  assert.match(validateResumeFile(f("cv.pdf", "application/pdf", 0)), /empty/);
  assert.match(validateResumeFile(f("cv.pdf", "application/pdf", 5 * MB + 1)), /too large.*5 MB/);
  assert.equal(validateResumeFile(f("cv.pdf", "application/pdf", 5 * MB)), null); // exactly the limit
  assert.match(validateResumeFile(undefined), /Choose/);
});

test("what is shown about the resume", () => {
  assert.equal(describeResume({ pages: 1, chars: 950 }), "1 page, 950 characters");
  assert.equal(describeResume({ pages: 3, chars: 12450 }), "3 pages, 12,450 characters");
});

test("the consent mentions the resume summary only when a resume is used", () => {
  const without = consentSections({ resumeUsed: false }).recorded.join(" ");
  const withIt = consentSections({ resumeUsed: true }).recorded.join(" ");
  assert.doesNotMatch(without, /resume/i);
  assert.match(withIt, /summary of your resume \(name, email, phone number and links removed\) is sent to the AI service/);
});
