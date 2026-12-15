/* Resume upload (Step 10): POST /api/interview/parse-resume (multipart, field "resume"), GET and DELETE /api/interview/resume.
   Only the SUMMARY (contact details removed) and the detected skills are kept. The PDF file itself is not stored. */
import { cleanText, detectSkills, enoughText, looksLikePdf, safeFileName, summarize } from "../services/resume.js";
import { PdfError, extractPdfText } from "../services/pdfText.js";

const view = (r) => ({ fileName: r.fileName, pages: r.pages, chars: r.chars, skills: Array.from(r.skills ?? []), summary: r.summary, uploadedAt: r.uploadedAt });

export function makeResumeController({ Resume, now = () => new Date(), maxPages = 10 }) {
  const fail = (res, status, error) => res.status(status).json({ error });
  return {
    async parse(req, res) {
      const file = req.file;
      if (!file || !file.buffer?.length) return fail(res, 400, "no_file");
      // The signature decides, not the file name or the Content-Type that the browser said.
      if (!looksLikePdf(file.buffer)) return fail(res, 400, "not_a_pdf");
      let extracted;
      try {
        extracted = await extractPdfText(file.buffer, { maxPages });
      } catch (e) {
        if (!(e instanceof PdfError)) throw e;
        return fail(res, e.code === "too_many_pages" ? 400 : 422, e.code);
      }
      const text = cleanText(extracted.text);
      if (!enoughText(text)) return fail(res, 422, "no_text_found"); // for example a scan: pictures of text, no real text
      const data = {
        fileName: safeFileName(file.originalname),
        pages: extracted.pages,
        chars: text.length,
        summary: summarize(text),
        skills: detectSkills(text),
        uploadedAt: now(),
      };
      const saved = await Resume.findOneAndUpdate({ candidate: req.auth.userId }, data, { upsert: true, new: true, setDefaultsOnInsert: true });
      res.status(201).json({ resume: view(saved) });
    },

    async get(req, res) {
      const r = await Resume.findOne({ candidate: req.auth.userId });
      res.json({ resume: r ? view(r) : null });
    },

    async remove(req, res) {
      await Resume.deleteOne({ candidate: req.auth.userId });
      res.json({ ok: true });
    },
  };
}
