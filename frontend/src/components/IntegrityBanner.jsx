import { noticeText, strikesText } from "../utils/integrityText.js";

/** A notice when something was recorded, and a running count. */
export default function IntegrityBanner({ notice, count, limit }) {
  return (
    <div>
      {notice && (
        <p role="alert" data-testid="integrity-notice" className="mt-4 rounded-md border border-line bg-surface p-3 text-sm text-signal">
          {noticeText(notice, limit)}
        </p>
      )}
      {count > 0 && (
        <p className="mt-2 text-xs text-muted" data-testid="strikes">
          {strikesText(count, limit)}
        </p>
      )}
    </div>
  );
}
