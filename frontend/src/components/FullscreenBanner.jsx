/** Shown during a round when the candidate is not in fullscreen. Returning needs a click (the browser requires it). */
export default function FullscreenBanner({ env, active }) {
  if (!active || env.fullscreen || !env.info.fullscreenSupported) return null;
  return (
    <p role="alert" data-testid="fullscreen-banner" className="mt-4 flex flex-wrap items-center gap-3 rounded-md border border-line bg-surface p-3 text-sm text-signal">
      <span>You are not in fullscreen. Please go back to fullscreen for the rest of the interview.</span>
      <button type="button" onClick={env.returnToFullscreen} className="rounded-md border border-line px-3 py-1 text-ink hover:bg-bg">Return to fullscreen</button>
    </p>
  );
}
