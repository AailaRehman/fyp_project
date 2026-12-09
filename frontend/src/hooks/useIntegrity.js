import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiUpload } from "../utils/api.js";
import { createGuard } from "../utils/guard.js";
import { retryWithBackoff } from "../utils/uploadQueue.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_TRIES = 5;
const NOTICE_MS = 10000;
const settled = (fn) => (async () => { try { return (await fn?.()) ?? null; } catch { return null; } })(); // starts now, never throws

/* Integrity events in the browser: Layer 1 (tab switch, lost focus, copy, cut, paste, right-click, which are also
   blocked) and, through reportEvent, face-check events and "screen sharing stopped". Every event is sent to the server,
   which decides what it means. Reports that fail because of the network are retried, so a bad connection cannot hide one.

   capture (optional) = { offsetMs(), snapshot(), screenshot() }. The pictures are taken the moment the event is
   noticed, BEFORE the report is sent, so they show that moment. They are uploaded only if the server says a picture is
   allowed for this event (the server limits how many), otherwise they are thrown away. */
export function useIntegrity({ id, active, limit = 0, serverCount = 0, onAutoSubmit, capture }) {
  const [notice, setNotice] = useState(null); // { type, count, limit, counted }
  const [localCount, setLocalCount] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const idRef = useRef(id);
  idRef.current = id;
  const autoRef = useRef(onAutoSubmit);
  autoRef.current = onAutoSubmit;
  const captureRef = useRef(capture);
  captureRef.current = capture;
  const queue = useRef([]);
  const busy = useRef(false);

  async function uploadEvidence(seq, shots) {
    const [snapshot, screen] = await Promise.all([shots.snapshot, shots.screen]);
    for (const [kind, blob] of [["snapshot", snapshot], ["screen", screen]]) {
      if (!blob) continue;
      try {
        await retryWithBackoff(() => apiUpload(`/api/interview/${idRef.current}/events/${seq}/evidence/${kind}`, blob));
      } catch {
        /* the event itself is already saved; only its picture is missing */
      }
    }
  }

  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (queue.current.length) {
        const item = queue.current[0];
        try {
          const agoMs = Math.max(0, Math.min(120000, Math.round(performance.now() - item.t)));
          const body = { type: item.type, agoMs, ...(item.offsetMs !== null && { videoOffsetMs: item.offsetMs }), ...(item.detail && { detail: item.detail }) };
          const out = await api(`/api/interview/${idRef.current}/${item.kind === "event" ? "events" : "violations"}`, { method: "POST", body });
          queue.current.shift();
          if (out.count !== undefined) setLocalCount((c) => Math.max(c, out.count));
          if (out.counted) setNotice({ type: item.type, count: out.count, limit: out.limit });
          if (out.evidenceAllowed && out.eventSeq && item.shots) uploadEvidence(out.eventSeq, item.shots); // not awaited: the queue goes on
          if (out.autoSubmitted && out.state) {
            queue.current = [];
            autoRef.current?.(out.state);
          }
        } catch (e) {
          if (e.status === 409 && (e.body?.error === "not_in_progress" || e.body?.error === "not_started")) {
            queue.current = []; // the interview is over (or not started): nothing more to report
            break;
          }
          if (e.status && e.status !== 409 && e.status < 500) {
            queue.current.shift(); // refused for good, retrying would not help
            continue;
          }
          item.tries = (item.tries || 0) + 1; // network problem or a clash with another request: try again
          if (item.tries >= MAX_TRIES) queue.current.shift();
          else await sleep(1500);
        }
      }
    } finally {
      busy.current = false;
    }
  }, []);

  const enqueue = useCallback(
    (kind, type, agoMs, detail) => {
      if (!activeRef.current) return;
      const c = captureRef.current;
      const offset = c?.offsetMs?.() ?? null;
      const shots = c && { snapshot: settled(c.snapshot), screen: settled(c.screenshot) }; // taken NOW
      queue.current.push({
        kind,
        type,
        detail,
        t: performance.now() - agoMs,
        offsetMs: offset === null ? null : Math.max(0, offset - agoMs),
        shots,
      });
      flush();
    },
    [flush]
  );

  /** Layer 1 report (from the page watchers below). */
  const report = useCallback(
    (type) => {
      if (!activeRef.current) return;
      setNotice({ type, count: null, limit }); // say something at once; the count follows from the server
      enqueue("violation", type, 0);
    },
    [enqueue, limit]
  );

  /** Face-check events and "screen sharing stopped". agoMs = how long ago it began. Never counts as a warning. */
  const reportEvent = useCallback(
    (type, { agoMs = 0, detail } = {}) => {
      if (!activeRef.current) return;
      setNotice({ type, count: null, limit, counted: false });
      enqueue("event", type, agoMs, detail);
    },
    [enqueue, limit]
  );

  useEffect(() => {
    if (!active) return undefined;
    const guard = createGuard({ report });
    const onVisibility = () => guard.visibility(document.visibilityState === "hidden");
    const onBlur = () => guard.blur();
    const onFocus = () => guard.focus();
    const block = (kind) => (e) => {
      e.preventDefault(); // copy, cut and paste do nothing
      guard.clipboard(kind);
    };
    const onCopy = block("copy");
    const onCut = block("cut");
    const onPaste = block("paste");
    const onMenu = (e) => {
      e.preventDefault(); // no right-click menu
      guard.contextMenu();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    document.addEventListener("contextmenu", onMenu);
    return () => {
      guard.dispose();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("contextmenu", onMenu);
    };
  }, [active, report]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  return { notice, count: Math.max(serverCount, localCount), limit, reportEvent };
}
