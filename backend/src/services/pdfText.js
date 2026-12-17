import { fork } from "node:child_process";

export class PdfError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // "unreadable_pdf" | "parse_timeout" | "too_many_pages"
  }
}

/** Plain text and page count of a PDF. The reading happens in a separate PROCESS with a memory limit and a time limit:
    a damaged or hostile file can neither crash the server nor keep it busy (the process is killed). */
export function extractPdfText(buffer, { maxPages = 10, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    const child = fork(new URL("./pdfWorker.js", import.meta.url), [], { execArgv: ["--max-old-space-size=256"], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new PdfError("parse_timeout")), timeoutMs);
    child.on("message", (m) => {
      if (!m.ok) return finish(reject, new PdfError("unreadable_pdf")); // damaged, encrypted, or not really a PDF
      if (m.pages > maxPages) return finish(reject, new PdfError("too_many_pages"));
      finish(resolve, { text: m.text, pages: m.pages });
    });
    child.on("error", () => finish(reject, new PdfError("unreadable_pdf")));
    child.on("exit", () => finish(reject, new PdfError("unreadable_pdf"))); // ended without an answer (crash, memory limit)
    child.send({ pdf: buffer.toString("base64"), maxPages });
  });
}
