/** Fullscreen helpers. Entering needs a click from the candidate, so call enterFullscreen() from a click handler. */
export const fullscreenSupported = () => typeof document !== "undefined" && !!document.fullscreenEnabled;
export const isFullscreen = () => typeof document !== "undefined" && !!document.fullscreenElement;
export async function enterFullscreen() {
  if (!fullscreenSupported() || isFullscreen()) return isFullscreen();
  try {
    await document.documentElement.requestFullscreen();
    return true;
  } catch {
    return false; // refused by the browser: the interview goes on, and the results say it was not fullscreen
  }
}
export async function leaveFullscreen() {
  if (isFullscreen()) await document.exitFullscreen().catch(() => {});
}
