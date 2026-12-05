/* Pure rules for the ready screen and for taking pictures. No browser APIs here, so they can be tested. */

/** Was the WHOLE screen shared? track.getSettings().displaySurface is "monitor" for a whole screen,
    "window" or "browser" for less. Some browsers do not report it: then it cannot be verified. */
export function surfaceVerdict(settings) {
  const s = settings?.displaySurface;
  if (s === "monitor") return { ok: true, verified: true };
  if (s === "window" || s === "browser") return { ok: false, verified: true, reason: "not_whole_screen" };
  return { ok: true, verified: false, reason: "cannot_verify" };
}

/** Size to draw a picture at: never larger than maxWidth, same shape, whole pixels. */
export function fitSize(width, height, maxWidth) {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxWidth / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const SNAPSHOT = { maxWidth: 640, quality: 0.75 };
export const SCREENSHOT = { maxWidth: 1280, quality: 0.7 };

const MISSING_TEXT = {
  consent: "Tick the box to agree.",
  version: "This page is out of date. Refresh it and try again.",
  camera: "Turn on your camera and microphone.",
  microphone: "No microphone was found in your camera stream.",
  photo: "Take your reference photo.",
  screen_surface: "Share your whole screen, or stop sharing.",
  screen_asking: "Finish choosing what to share.",
};

/** What is still missing before Start can be pressed. The screen share is optional (practice mode), but if it is
    half done it blocks Start so the candidate does not believe it is working when it is not. */
export function readiness({ consentTicked, versionOk = true, cameraOn, hasAudio = true, photoDone, photoRequired = true, screenStatus = "idle" }) {
  const missing = [];
  if (!versionOk) missing.push("version");
  if (!consentTicked) missing.push("consent");
  if (!cameraOn) missing.push("camera");
  else if (!hasAudio) missing.push("microphone");
  if (photoRequired && !photoDone) missing.push("photo");
  if (screenStatus === "wrong_surface") missing.push("screen_surface");
  if (screenStatus === "asking") missing.push("screen_asking");
  return { ready: missing.length === 0, missing, messages: missing.map((m) => MISSING_TEXT[m]) };
}
