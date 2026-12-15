/* Resume text handling (Step 10). Pure functions: no files, no network, no database.
   A resume is personal data written by the candidate and is UNTRUSTED text: it is cleaned, shortened, stripped of contact
   details before it goes to the AI service, and the AI prompts fence it so that instructions inside it are not obeyed. */

export const MAX_STORED_CHARS = 20000;
export const MIN_TEXT_CHARS = 100;
export const MIN_WORDS = 20;
export const SUMMARY_CHARS = 1500;

/** A PDF starts with "%PDF-" (the first bytes of the file, not its name or its Content-Type). */
export const looksLikePdf = (buf) => Buffer.isBuffer(buf) && buf.length >= 8 && buf.subarray(0, 5).toString("latin1") === "%PDF-";

/** Text from a PDF to plain text: line breaks kept, control and invisible characters removed, blank runs collapsed. */
export function cleanText(raw) {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\ufeff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_STORED_CHARS);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin|github|gitlab|bitbucket|twitter|x)\.com\/\S+/gi;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/** Removes email addresses, links and phone numbers, and the first line when it looks like a person's name. Best effort:
    it cannot find every address or name, so the summary is still treated as personal data. */
export function redactContacts(text) {
  const redacted = String(text ?? "")
    .replace(EMAIL, "[email]")
    .replace(URL_LIKE, "[link]")
    .replace(PHONE, (m) => (m.replace(/\D/g, "").length >= 9 ? "[phone]" : m)); // "2019 - 2022" has 8 digits: kept
  const lines = redacted.split("\n");
  const first = lines.findIndex((l) => l.trim());
  if (first !== -1) {
    const words = lines[first].trim().split(/\s+/);
    const nameLike = words.length >= 2 && words.length <= 4 && words.every((w) => /^[A-Za-z][A-Za-z'.-]*$/.test(w)) && lines[first].length <= 40;
    if (nameLike) lines[first] = "[name]";
  }
  return lines.join("\n");
}

// Well-known skills, shown to the candidate so they can see what was understood. Not used for any decision.
const SKILLS = [
  "JavaScript", "TypeScript", "Python", "Java", "C++", "C#", "Go", "Rust", "PHP", "Ruby", "Kotlin", "Swift", "SQL", "NoSQL",
  "React", "Angular", "Vue", "Next.js", "Node.js", "Express", "Django", "Flask", "FastAPI", "Spring", ".NET", "Laravel",
  "HTML", "CSS", "Tailwind", "MongoDB", "PostgreSQL", "MySQL", "Redis", "Firebase", "GraphQL", "REST",
  "Docker", "Kubernetes", "AWS", "Azure", "GCP", "Linux", "Git", "CI/CD", "Jenkins", "Terraform",
  "Machine Learning", "Deep Learning", "NLP", "TensorFlow", "PyTorch", "Pandas", "NumPy", "Scikit-learn", "OpenCV",
  "Data Analysis", "Power BI", "Tableau", "Excel", "Figma", "Agile", "Scrum", "Testing", "Android", "Flutter",
];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const SKILL_PATTERNS = SKILLS.map((name) => [name, new RegExp(`(?<![A-Za-z0-9+#])${escape(name)}(?![A-Za-z0-9+#])`, "i")]);

export function detectSkills(text, limit = 25) {
  const found = [];
  for (const [name, re] of SKILL_PATTERNS) {
    if (re.test(text)) found.push(name);
    if (found.length >= limit) break;
  }
  return found;
}

/** The text that may leave the server for the AI service: redacted, then cut at a line boundary. */
export function summarize(text, max = SUMMARY_CHARS) {
  const safe = redactContacts(text);
  if (safe.length <= max) return safe;
  const cut = safe.slice(0, max);
  const lastBreak = cut.lastIndexOf("\n");
  return (lastBreak > max * 0.6 ? cut.slice(0, lastBreak) : cut).trim();
}

/** Is there enough real text to work with? A scanned PDF (only pictures) has none. */
export function enoughText(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return text.length >= MIN_TEXT_CHARS && words >= MIN_WORDS;
}

/** A safe display name for the uploaded file. */
export const safeFileName = (name) => String(name ?? "resume.pdf").replace(/[^\w .()-]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "resume.pdf";
