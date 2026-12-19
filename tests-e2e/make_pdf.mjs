// Writes test PDFs: node tests-e2e/make_pdf.mjs /tmp   ->  resume.pdf (a normal resume), scan.pdf (a page with no text), notes.txt (not a PDF)
import { writeFileSync } from "node:fs";
import { makePdf, RESUME_LINES } from "../backend/testing/makePdf.js";
const out = process.argv[2] || "/tmp";
writeFileSync(`${out}/resume.pdf`, makePdf([RESUME_LINES]));
writeFileSync(`${out}/scan.pdf`, makePdf([[]]));
writeFileSync(`${out}/notes.txt`, "These are not a resume in PDF form.");
console.log("test files written to", out);
