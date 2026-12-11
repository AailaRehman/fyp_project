/** Shown during a round when screen sharing is required but the share has stopped. Sharing again needs a click. */
export default function ScreenShareBanner({ media, required, active }) {
  const { screen } = media;
  if (!active || !required || screen.status === "on" || screen.status === "asking") return null;
  return (
    <p role="alert" data-testid="screenshare-banner" className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface p-3 text-sm text-signal">
      <span>Your screen is not being shared. It is required for this interview. Please share your entire screen again.</span>
      <button type="button" onClick={screen.start} className="rounded-md border border-line px-3 py-1 text-ink hover:bg-bg">Share my whole screen</button>
    </p>
  );
}
