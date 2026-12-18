import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText, detectSkills, enoughText, looksLikePdf, redactContacts, safeFileName, summarize } from "../src/services/resume.js";
import { PdfError, extractPdfText } from "../src/services/pdfText.js";
import { RESUME_LINES, makePdf } from "../testing/makePdf.js";

test("a PDF is recognised by its first bytes, not by its name", () => {
  assert.equal(looksLikePdf(makePdf([RESUME_LINES])), true);
  assert.equal(looksLikePdf(Buffer.from("<html><script>alert(1)</script></html>")), false);
  assert.equal(looksLikePdf(Buffer.from("PK\u0003\u0004 a zip file renamed to resume.pdf")), false);
  assert.equal(looksLikePdf(Buffer.from("%PDF")), false); // too short to be a file
  assert.equal(looksLikePdf("%PDF-1.4 as a string"), false);
  assert.equal(looksLikePdf(undefined), false);
});

test("text is cleaned: control and invisible characters go, blank runs collapse, length is capped", () => {
  assert.equal(cleanText("a\r\nb\u0000c\u200bd\ufeff"), "a\nbcd");
  assert.equal(cleanText("one\n\n\n\n\ntwo"), "one\n\ntwo");
  assert.equal(cleanText("  spaced   out \t text  "), "spaced out text");
  assert.equal(cleanText("x\u202eevil\u202c"), "xevil"); // right-to-left override characters
  assert.equal(cleanText(undefined), "");
  assert.equal(cleanText("a".repeat(30000)).length, 20000);
});

test("contact details are removed before anything leaves the server", () => {
  const out = redactContacts(RESUME_LINES.join("\n"));
  assert.doesNotMatch(out, /jane\.doe@example\.com/);
  assert.doesNotMatch(out, /\+92 300 1234567/);
  assert.doesNotMatch(out, /linkedin\.com\/in\/janedoe/);
  assert.doesNotMatch(out, /github\.com\/janedoe/);
  assert.match(out, /\[email\]/);
  assert.match(out, /\[phone\]/);
  assert.match(out, /\[link\]/);
  assert.equal(out.split("\n")[0], "[name]"); // "Jane Doe" on the first line
  assert.match(out, /Node\.js, Express and MongoDB/); // the useful content stays
  assert.match(out, /2021 - 2024/); // a date range is not a phone number
  assert.match(out, /2017 - 2021/);
});

test("redaction details: the first line is only removed when it looks like a name; other phone formats", () => {
  assert.equal(redactContacts("Senior Backend Developer and Team Lead at Example\nmore").split("\n")[0], "Senior Backend Developer and Team Lead at Example"); // not a name
  assert.equal(redactContacts("Jane Q. Doe\nx").split("\n")[0], "[name]");
  assert.equal(redactContacts("Summary: 5 years of work\nx").split("\n")[0], "Summary: 5 years of work"); // has a colon and digits
  for (const phone of ["0300-1234567", "(042) 111 222 333", "+1 (415) 555-0132", "03001234567"]) assert.match(redactContacts(`Call ${phone} now`), /\[phone\]/, phone);
  assert.equal(redactContacts("Won 3 awards in 2019 - 2022"), "Won 3 awards in 2019 - 2022");
  assert.equal(redactContacts("write to a.b+c@sub.example.co.uk please"), "write to [email] please");
  assert.equal(redactContacts("see www.example.com/me and https://x.io/a?b=1"), "see [link] and [link]");
  assert.equal(redactContacts(undefined), "");
});

test("skills are found as whole words only", () => {
  const s = detectSkills("Built APIs with Node.js, Express and MongoDB in JavaScript and C++. Used Git daily; also CI/CD, Docker, C# and .NET.");
  for (const k of ["Node.js", "Express", "MongoDB", "JavaScript", "C++", "Git", "CI/CD", "Docker", "C#", ".NET"]) assert.ok(s.includes(k), k);
  assert.ok(!detectSkills("I like going to the gym and writing javascripture").includes("Go")); // "going" is not Go
  assert.ok(!detectSkills("javascripture").includes("JavaScript"));
  assert.ok(!detectSkills("Reacting quickly").includes("React"));
  assert.deepEqual(detectSkills("nothing technical here"), []);
  assert.equal(detectSkills("python PYTHON Python").filter((x) => x === "Python").length, 1); // each once, any case
  assert.ok(detectSkills(Object.keys({ ...Array(80).fill("x") }).join(" ") + " Python Java React Docker AWS", 3).length <= 3); // the limit
});

test("the summary is redacted, cut at a line, and never longer than the limit", () => {
  const long = Array.from({ length: 200 }, (_, i) => `Line ${i} about my work on project ${i} with Python`).join("\n");
  const s = summarize(`Jane Doe\njane@example.com\n${long}`, 500);
  assert.ok(s.length <= 500);
  assert.doesNotMatch(s, /jane@example\.com/);
  assert.match(s, /^\[name\]\n\[email\]/);
  assert.ok(!s.endsWith("with Pyth")); // not cut in the middle of a line
  assert.equal(summarize("Worked on APIs and databases for three years"), "Worked on APIs and databases for three years");
  assert.equal(summarize("Short Text"), "[name]"); // two capitalised words on the first line look like a name: removed, which is the safe side
});

test("enough text means real words, not a few stray characters", () => {
  assert.equal(enoughText(cleanText(RESUME_LINES.join("\n"))), true);
  assert.equal(enoughText(""), false);
  assert.equal(enoughText("just a few words"), false);
  assert.equal(enoughText("x".repeat(500)), false); // long but one "word"
});

test("file names are made safe for display", () => {
  assert.equal(safeFileName("my resume (final).pdf"), "my resume (final).pdf");
  assert.equal(safeFileName("../../etc/passwd<script>.pdf"), ".._.._etc_passwd_script_.pdf");
  assert.equal(safeFileName(""), "resume.pdf");
  assert.equal(safeFileName(undefined), "resume.pdf");
  assert.equal(safeFileName("a".repeat(300) + ".pdf").length, 80);
});

test("PDF reading: a normal resume, several pages, and a page with no text", async () => {
  const one = await extractPdfText(makePdf([RESUME_LINES]));
  assert.equal(one.pages, 1);
  assert.match(one.text, /Backend developer with three years/);
  const three = await extractPdfText(makePdf([["page one"], ["page two"], ["page three"]]));
  assert.equal(three.pages, 3);
  assert.match(three.text, /page one[\s\S]*page two[\s\S]*page three/);
  const scan = await extractPdfText(makePdf([[]]));
  assert.equal(scan.text.trim(), ""); // a scanned page: drawing, no text
});

test("PDF reading: too many pages, a damaged file, and the time limit give clear errors without hurting the server", async () => {
  await assert.rejects(() => extractPdfText(makePdf(Array(4).fill(["x"])), { maxPages: 3 }), { code: "too_many_pages" });
  await assert.rejects(() => extractPdfText(Buffer.from("%PDF-1.4 this is not really a pdf at all")), { code: "unreadable_pdf" });
  await assert.rejects(() => extractPdfText(makePdf([RESUME_LINES]), { timeoutMs: 1 }), (e) => e instanceof PdfError && e.code === "parse_timeout");
  assert.equal((await extractPdfText(makePdf([RESUME_LINES]))).pages, 1); // and the next file is read normally
});
