const API = import.meta.env.VITE_API_URL || "http://localhost:5000";
const TOKEN_KEY = "si_token";

/** URL of a stored file with a short link token (for <img> and <video>, which cannot send a header). */
export const fileUrl = (path, token) => `${API}${path}?ft=${encodeURIComponent(token)}`;

export const tokenStore = {
  get: () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set: (t) => { try { localStorage.setItem(TOKEN_KEY, t); } catch {} },
  clear: () => { try { localStorage.removeItem(TOKEN_KEY); } catch {} },
};

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `http_${status}`);
    this.status = status;
    this.body = body;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  const token = tokenStore.get();
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: "network_error" });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Sends raw bytes (a picture or a video chunk). Same login and error handling as api(). */
/** Sends a form with a file (multipart). The browser sets the Content-Type itself, with the boundary. */
export async function apiForm(path, formData, { method = "POST" } = {}) {
  const token = tokenStore.get();
  let res;
  try {
    res = await fetch(`${API}${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }) }, body: formData });
  } catch {
    throw new ApiError(0, { error: "network_error" });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export async function apiUpload(path, blob, { method = "PUT", headers = {} } = {}) {
  const token = tokenStore.get();
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { "Content-Type": "application/octet-stream", ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: blob,
    });
  } catch {
    throw new ApiError(0, { error: "network_error" });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export function errorMessage(e) {
  const b = e?.body;
  if (b?.issues?.length) return b.issues.map((i) => i.message).join(". ");
  const map = {
    email_taken: "An account with this email already exists.",
    invalid_credentials: "Incorrect email or password.",
    network_error: "Cannot reach the server. Is the backend running?",
    too_many_requests: "Too many attempts. Please wait a few minutes.",
    ai_unavailable: "The AI service is not available. Make sure it is running, then try again.",
    ai_bad_response: "The AI gave an unusable reply. Please try again.",
    interview_in_progress: "You already have an interview in progress.",
    not_found: "That interview could not be found.",
    conflict: "Something changed. Please refresh the page.",
    mcq_not_passed: "You need at least 60% in the multiple-choice round before the voice interview.",
    interview_abandoned: "This interview was closed because it was left idle. Please start a new one.",
    already_completed: "This interview is already finished.",
    reference_photo_required: "Take your reference photo first.",
    no_file: "No file was received. Choose a PDF file.",
    not_a_pdf: "This is not a PDF file. Please choose your resume as a PDF.",
    file_too_large: "This file is too large. The limit is 5 MB.",
    too_many_pages: "This PDF has too many pages. A resume should be 10 pages or fewer.",
    no_text_found: "No readable text was found. A scanned PDF (a picture of a page) cannot be read: please export your resume as a PDF from Word or Google Docs.",
    unreadable_pdf: "This PDF could not be read. It may be damaged or password protected.",
    parse_timeout: "This PDF took too long to read. Please try a simpler file.",
    no_resume: "There is no resume saved. Upload it again.",
    bad_upload: "The upload was not understood. Please try again.",
    consent_outdated: "The rules were updated. Please refresh the page and agree again.",
    invalid_image: "The picture could not be used. Please try again.",
    already_started: "The interview has already started.",
    payload_too_large: "The picture was too large. Please try again.",
  };
  return map[e?.message] || "Something went wrong. Please try again.";
}
