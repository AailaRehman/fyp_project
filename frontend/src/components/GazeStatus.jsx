export default function GazeStatus({ status }) {
  const text = {
    idle: "",
    loading: "Face check: getting ready...",
    on: "Face check: on",
    unavailable: "Face check: not available. The interview works without it, and the report will say it was not checked.",
  }[status];
  return text ? <p className="mt-2 text-xs text-muted" data-testid="gaze-status">{text}</p> : null;
}
