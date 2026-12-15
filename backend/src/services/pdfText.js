import pdfParse from "pdf-parse/lib/pdf-parse.js"; // not "pdf-parse": its index file tries to read a test file when imported

export class PdfError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // "unreadable_pdf" | "parse_timeout" | "too_many_pages"
  }
}

/** Plain text and page count of a PDF, with a time limit (a hostile file must not keep the server busy). */
export async function extractPdfText(buffer, { maxPages = 10, timeoutMs = 15000 } = {}) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new PdfError("parse_timeout")), timeoutMs);
  });
  try {
    const out = await Promise.race([pdfParse(buffer, { max: maxPages + 1 }), limit]); // reads one page more, only to notice a long file
    if (out.numpages > maxPages) throw new PdfError("too_many_pages");
    return { text: out.text ?? "", pages: out.numpages };
  } catch (e) {
    if (e instanceof PdfError) throw e;
    throw new PdfError("unreadable_pdf"); // damaged, encrypted, or not really a PDF
  } finally {
    clearTimeout(timer);
  }
}
