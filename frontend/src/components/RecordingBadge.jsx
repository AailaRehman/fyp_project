/** Tells the candidate that recording is on, and warns when the upload is falling behind. */
export default function RecordingBadge({ recorder }) {
  const { status, pending, failed, dropped } = recorder;
  if (status === "idle") return null;
  const text =
    status === "recording" ? "Recording"
    : status === "unavailable" ? "Recording is not available in this browser"
    : status === "stopped" ? "Recording finished"
    : "";
  const trouble = pending > 6 || failed > 0 || dropped > 0;
  return (
    <p className="mt-2 flex items-center gap-2 text-xs text-muted" data-testid="recording-badge">
      {status === "recording" && <span aria-hidden="true" className="inline-block h-2 w-2 animate-pulse rounded-full bg-danger" />}
      <span>{text}</span>
      {trouble && status !== "unavailable" && <span role="status" className="text-signal">Your connection is slow, so some video may be missing.</span>}
    </p>
  );
}
