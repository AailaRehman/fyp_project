import { useEffect, useRef, useState } from "react";
import { api, apiForm, errorMessage } from "../utils/api.js";
import { describeResume, validateResumeFile } from "../utils/resume.js";

const secondary = "rounded-md border border-line px-4 py-2 text-sm font-medium hover:bg-surface disabled:opacity-50";

/* Upload, view and delete the resume (PDF). It is read on the server; only a short summary (contact details removed),
   the skills found and a few counts are kept, and it can be deleted here at any time. */
export default function ResumeCard({ resume, onChange, retentionDays = 90 }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // so the same file can be chosen again
    setNote("");
    const problem = validateResumeFile(file);
    if (problem) return setError(problem);
    setError("");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("resume", file);
      const r = await apiForm("/api/interview/parse-resume", form);
      onChange(r.resume);
      setNote("Resume read. Check that the skills below look right.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError("");
    try {
      await api("/api/interview/resume", { method: "DELETE" });
      onChange(null);
      setNote("Resume deleted.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-lg border border-line bg-surface p-5" data-testid="resume-card" aria-labelledby="resume-title">
      <h2 id="resume-title" className="font-display text-xl font-semibold">Your resume (optional)</h2>
      <p className="mt-1 text-sm text-muted">
        Upload your resume as a PDF and the voice interview can start from something on it, such as a project or a skill. The PDF itself is not kept: only a short summary
        without your name, email, phone number and links, the skills found, and the page count. It is deleted after {retentionDays} days, or now if you press Delete. The summary is sent to the AI service that writes the questions.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept="application/pdf,.pdf" onChange={pick} className="sr-only" id="resume-file" data-testid="resume-input" />
        <button type="button" onClick={() => input.current?.click()} disabled={busy} className={secondary} data-testid="resume-choose">
          {busy ? "Reading..." : resume ? "Replace resume" : "Choose PDF"}
        </button>
        {resume && <button type="button" onClick={remove} disabled={busy} className={secondary} data-testid="resume-delete">Delete</button>}
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger" data-testid="resume-error">{error}</p>}
      {note && !error && <p role="status" className="mt-3 text-sm text-muted">{note}</p>}
      {resume && (
        <div className="mt-4 space-y-2 text-sm" data-testid="resume-summary">
          <p><strong className="font-medium">{resume.fileName}</strong> <span className="text-muted">({describeResume(resume)})</span></p>
          <p className="text-muted">Skills found: {resume.skills.length ? resume.skills.join(", ") : "none of the common ones"}</p>
          <details>
            <summary className="cursor-pointer text-brand underline">What the AI will see (contact details removed)</summary>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line p-3 text-xs">{resume.summary}</pre>
          </details>
        </div>
      )}
    </section>
  );
}
