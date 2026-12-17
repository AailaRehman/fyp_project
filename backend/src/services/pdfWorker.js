/* Runs in a SEPARATE PROCESS (see pdfText.js): reads one PDF and sends back its text. It is kept apart from the server on
   purpose: the PDF library can raise errors that nobody catches (which would stop a whole Node process) and a hostile file
   can keep it busy. If this process dies or hangs, only this process is lost. */
import pdfParse from "pdf-parse/lib/pdf-parse.js";

process.on("unhandledRejection", () => {}); // such errors must not end this process before it has answered

// The first read in a fresh process sometimes fails with "bad XRef entry" and the very same bytes then read fine, so a
// failed read is tried once more (with its own copy of the data) before the file is called unreadable.
async function read(bytes, maxPages) {
  const options = { max: maxPages + 1 }; // one page more, only to notice a long file
  try {
    return await pdfParse(Buffer.from(bytes), options);
  } catch {
    return await pdfParse(new Uint8Array(bytes), options);
  }
}

process.once("message", async ({ pdf, maxPages }) => {
  try {
    const out = await read(Buffer.from(pdf, "base64"), maxPages);
    process.send({ ok: true, text: out.text ?? "", pages: out.numpages }, () => process.exit(0));
  } catch {
    process.send({ ok: false }, () => process.exit(0));
  }
});
