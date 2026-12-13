import { useCallback, useEffect, useRef, useState } from "react";
import { CAMERA_CONFIG, CameraMonitor, frameStats, lumaOf, meanAbsDiff } from "../utils/cameraHealth.js";

/* Notices a camera that is covered or frozen by looking at a tiny copy (32 x 24) of the picture every 2 seconds.
   A covered lens would also hide everything the face check and the object check are looking for.
   status: idle | on | unavailable */
export function useCameraHealth(stream, { onEvent } = {}) {
  const [status, setStatus] = useState("idle");
  const monitor = useRef(new CameraMonitor()).current;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  monitor.onConfirm = (e) => onEventRef.current?.(e.type, { agoMs: Math.max(0, Math.round(performance.now() - e.startedAt)) });

  useEffect(() => {
    if (!stream || !stream.getVideoTracks().length) {
      setStatus("idle");
      return undefined;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    Object.assign(video.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
    document.body.appendChild(video);
    video.play().catch(() => {});
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let previous = null;
    let failures = 0;
    setStatus("on");
    const timer = setInterval(() => {
      try {
        if (video.readyState < 2 || video.videoWidth === 0) return;
        ctx.drawImage(video, 0, 0, 32, 24);
        const luma = lumaOf(ctx.getImageData(0, 0, 32, 24).data);
        const { mean, std } = frameStats(luma);
        monitor.ingest({ mean, std, diff: meanAbsDiff(previous, luma) }, performance.now());
        previous = luma;
        failures = 0;
      } catch {
        if (++failures >= 3) {
          clearInterval(timer);
          setStatus("unavailable");
        }
      }
    }, CAMERA_CONFIG.checkMs);
    return () => {
      clearInterval(timer);
      video.srcObject = null;
      video.remove();
    };
  }, [stream, monitor]);

  const snapshot = useCallback(() => ({ ...monitor.stats }), [monitor]);
  const looksSince = useCallback((since) => monitor.stats.checks - since.checks, [monitor]);
  const rearm = useCallback(() => monitor.rearm(performance.now()), [monitor]);
  return { status, error: "", snapshot, looksSince, rearm };
}
