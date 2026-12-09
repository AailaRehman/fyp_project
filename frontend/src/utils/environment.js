/* Checks of the candidate's setup (Step 9C): a camera that is really virtual camera software, a second screen, and
   fullscreen. Plain rules, no browser objects, so they can be tested. */

// Names of well-known virtual camera programs. A candidate can hide this by renaming the device, so a missing hit proves nothing.
const VIRTUAL_CAMERA = /\b(obs|obs-camera|virtual|manycam|snap camera|xsplit|droidcam|iriun|epoccam|camo|vcam|nvidia broadcast|splitcam|chromacam|youcam|streamlabs|webcamoid|e2esoft|mmhmm|ndi)\b/i;

export function isVirtualCamera(label) {
  return typeof label === "string" && VIRTUAL_CAMERA.test(label);
}

/** screen.isExtended is true when more than one screen is connected. undefined = this browser cannot say. */
export function secondMonitor(screenObj) {
  const v = screenObj?.isExtended;
  return typeof v === "boolean" ? { known: true, extended: v } : { known: false, extended: false };
}

/** Fullscreen changed: what does it mean? "exit" only when it was on and a round is running. */
export function fullscreenChange(wasFullscreen, isFullscreen, roundRunning) {
  if (wasFullscreen && !isFullscreen) return roundRunning ? "exit" : "left";
  if (!wasFullscreen && isFullscreen) return "enter";
  return null;
}
