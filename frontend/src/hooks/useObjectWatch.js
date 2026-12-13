import { useCallback, useEffect, useRef, useState } from "react";
import { getObjectDetector } from "../utils/mediapipe.js";
import { COCO_LABELS, OBJECT_CONFIG, ObjectMonitor, summarizeDetections } from "../utils/objects.js";

/* Looks for a phone, a laptop, a book or a second person in the camera picture, every few seconds, inside the browser
   (MediaPipe ObjectDetector). If the model cannot load, the interview goes on and the status says "unavailable", so the
   results show that this was NOT checked. status: idle | loading | on | unavailable */
export function useObjectWatch(stream, { onEvent } = {}) {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(""); // why the check is unavailable, in words
  const monitor = useRef(new ObjectMonitor()).current;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  monitor.onConfirm = (e) => onEventRef.current?.(e.type, { agoMs: Math.max(0, Math.round(performance.now() - e.startedAt)) });

  useEffect(() => {
    if (!stream) {
      setStatus("idle");
      return undefined;
    }
    let stopped = false;
    let timer;
    let video;
    let failures = 0;
    setStatus("loading");
    getObjectDetector(COCO_LABELS)
      .then((detector) => {
        if (stopped) return;
        video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        Object.assign(video.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
        document.body.appendChild(video);
        video.play().catch(() => {});
        setStatus("on");
        const check = () => {
          try {
            if (video.readyState < 2 || video.videoWidth === 0) return; // no picture yet: not a failed look
            const result = detector.detectForVideo(video, performance.now());
            monitor.ingest(summarizeDetections(result, video.videoWidth, video.videoHeight), performance.now());
            failures = 0;
          } catch (e) {
            monitor.ingest(null, performance.now());
            if (++failures >= 3) {
              clearInterval(timer);
              setError(String(e?.message ?? e).slice(0, 200));
              setStatus("unavailable");
            }
          }
        };
        timer = setInterval(check, OBJECT_CONFIG.checkMs);
        setTimeout(check, 1500);
      })
      .catch((e) => {
        if (stopped) return;
        setError(String(e?.message ?? e).slice(0, 200));
        setStatus("unavailable");
      });
    return () => {
      stopped = true;
      clearInterval(timer);
      if (video) {
        video.srcObject = null;
        video.remove();
      }
    };
  }, [stream, monitor]);

  const snapshot = useCallback(() => ({ ...monitor.stats }), [monitor]);
  /** Looks made since `since` (a copy of the stats taken when the round began). */
  const looksSince = useCallback((since) => monitor.stats.checks - since.checks, [monitor]);
  const rearm = useCallback(() => monitor.rearm(performance.now()), [monitor]);
  return { status, error, snapshot, looksSince, rearm };
}
