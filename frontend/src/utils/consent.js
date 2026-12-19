/* The consent the candidate agrees to before the clock starts (Step 9A).
   CONSENT_TEXT_VERSION must equal the server's CONSENT_VERSION. If the wording changes, change BOTH, so a stored
   consent always says which wording was shown. The text lists only what is really recorded or checked in this version:
   when a new kind of check is added, the version is raised and the text extended. */
export const CONSENT_TEXT_VERSION = "2026-12-v4"; // v2: sound analysis added. v3: object check, camera health, fullscreen, second screen, camera name. v4: resume summary sent to the AI service

export const consentMatches = (serverVersion) => serverVersion === CONSENT_TEXT_VERSION;

export function consentBody({ screenCapture }) {
  return {
    version: CONSENT_TEXT_VERSION,
    accepted: true,
    choices: { video: true, audio: true, snapshots: true, screenCapture: !!screenCapture },
  };
}

export const RULES = [
  "Do not open other tabs or windows.",
  "Keep this window in fullscreen.",
  "Be alone: no other people and no other devices in view of the camera.",
  "Do not speak during the multiple-choice round.",
  "Copy, cut, paste and right-click are switched off.",
];

export function consentSections({ mode = "practice", retentionDays = 30, screenOn = false, screenRequired = false, resumeUsed = false } = {}) {
  const days = retentionDays === 1 ? "1 day" : `${retentionDays} days`;
  return {
    recorded: [
      "Video, with sound, from your camera and microphone, during the multiple-choice round and the voice interview.",
      "Camera pictures, taken at the moment something is noticed.",
      screenOn
        ? `Screen pictures (single screenshots, not a screen recording), taken at the same moments, because you ${screenRequired ? "share your screen, which is required for this interview" : "chose to share your screen"}.`
        : "Screen pictures are NOT taken: you have not shared your screen.",
      "Automatic checks in your browser: leaving the page or window, copy, cut, paste and right-click, whether your face is in view, and where you look.",
      "A look at the camera picture in your browser for a phone, a laptop, a book or another person in view, and for a camera that is covered or frozen. Nothing is sent anywhere for this: it runs on your computer.",
      "Whether this window is fullscreen, whether a second screen is connected, and the name of your camera (to notice virtual camera software).",
      "A sound check in your browser: whether someone is speaking, and, during the voice interview, whether it is you (your mouth moving). Only loudness and pitch range are measured. No words are understood and no voices are identified.",
      "Your answers, how long you took, and the pauses in your speech.",
      ...(resumeUsed ? ["A short summary of your resume (name, email, phone number and links removed) is sent to the AI service that writes the voice interview questions."] : []),
    ],
    who: mode === "practice" ? "Only you can see this. This is a practice interview, so no recruiter sees it." : "The recruiter who invited you can see this, in your report.",
    retention: `Pictures and video are deleted automatically after ${days}. The notes about what was noticed and when stay in your results.`,
    evidence: "When something is noticed it is recorded with a picture and shown in your results. Nothing is rejected automatically: a person decides. Automatic checks can be wrong (for example with glasses, or someone walking past).",
    stop: "You can stop at any time by closing the page. The interview then stays unfinished.",
  };
}
