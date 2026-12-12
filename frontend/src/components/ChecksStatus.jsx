const WORDS = { idle: "waiting for the camera", loading: "getting ready...", on: "on", unavailable: "NOT working" };
const REASON = { timeout: "the model took too long to load (is your internet slow or blocked?)", load_failed: "the model could not be loaded" };

/** One line per automatic check, so a check that silently failed to start is visible to the candidate (and to whoever tests). */
export default function ChecksStatus({ gaze, objects, health, audio }) {
  const rows = [
    ["face", "Face check", gaze?.status, gaze?.error],
    ["objects", "Object check", objects?.status, objects?.error],
    ["camera", "Camera check", health?.status, health?.error],
    ["sound", "Sound check", audio?.status, ""],
  ].filter(([, , status]) => status !== undefined);
  if (rows.length === 0) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-xs text-muted" data-testid="checks-status">
      {rows.map(([key, label, status, reason]) => (
        <li key={key} data-testid={key === "face" ? "gaze-status" : `check-${key}`} className={status === "unavailable" ? "text-signal" : ""}>
          {label}: {WORDS[status] ?? status}
          {status === "unavailable" && reason ? ` (${REASON[reason] ?? reason})` : ""}
        </li>
      ))}
    </ul>
  );
}
