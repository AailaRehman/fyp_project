/* Checks done in the browser before a resume is sent (the server checks everything again). Pure functions. */
export const MAX_RESUME_MB = 5;

/** Returns an error text for a file that cannot be a resume, or null. Name and type only help the candidate early;
    the server decides by the real content of the file. */
export function validateResumeFile(file, maxMb = MAX_RESUME_MB) {
  if (!file) return "Choose a PDF file.";
  const nameOk = /\.pdf$/i.test(file.name ?? "");
  const typeOk = !file.type || file.type === "application/pdf";
  if (!nameOk || !typeOk) return "Please choose a PDF file (the name should end in .pdf).";
  if (!(file.size > 0)) return "This file is empty.";
  if (file.size > maxMb * 1024 * 1024) return `This file is too large. The limit is ${maxMb} MB.`;
  return null;
}

/** "3 pages, 2,450 characters" */
export function describeResume(r) {
  const pages = `${r.pages} page${r.pages === 1 ? "" : "s"}`;
  return `${pages}, ${Number(r.chars).toLocaleString("en-US")} characters`;
}
