/* Builds small, valid PDF files for tests (no library needed). pages = an array of arrays of text lines.
   An empty array makes a page with no text at all (only a drawing), like a scanned page. */
export function makePdf(pages) {
  const objs = []; // objs[i] is the body of object i + 1
  const pageIds = [];
  objs.push(""); // 1: catalog (filled in below)
  objs.push(""); // 2: pages (filled in below)
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"); // 3: font
  for (const lines of pages) {
    const stream = lines.length
      ? `BT /F1 11 Tf 50 780 Td 14 TL ${lines.map((l) => `(${l.replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ")} ET`
      : "0.8 g 50 50 300 300 re f"; // a grey rectangle: drawing but no text
    const contentId = objs.length + 1;
    objs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    const pageId = objs.length + 1;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  objs[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const RESUME_LINES = [
  "Jane Doe",
  "jane.doe@example.com | +92 300 1234567 | linkedin.com/in/janedoe | https://github.com/janedoe",
  "Backend developer with three years of experience building REST APIs with Node.js, Express and MongoDB.",
  "Experience: 2021 - 2024 Software Engineer at Example Technologies, Lahore.",
  "Built an interview scheduling service in Python and FastAPI used by 2000 candidates, deployed with Docker on AWS.",
  "Skills: JavaScript, TypeScript, React, SQL, PostgreSQL, Git, Docker, CI/CD, Agile.",
  "Education: BS Computer Science, 2017 - 2021. Final year project on machine learning for text classification.",
];
