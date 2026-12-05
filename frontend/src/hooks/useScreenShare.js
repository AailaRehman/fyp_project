import { useCallback, useEffect, useRef, useState } from "react";
import { surfaceVerdict } from "../utils/capture.js";
import { screenshotFromStream } from "../utils/frames.js";

/* Optional screen sharing, used only to take single screenshots at the moment something is noticed (never a
   continuous recording). It needs a click from the candidate (getDisplayMedia).
   status: idle | asking | on | wrong_surface | denied | unsupported | ended | error
   wrong_surface = the candidate shared a window or a tab instead of the whole screen: the share is closed and they
   are asked to share again. ended = the share stopped after it had started (the browser's "Stop sharing" button). */
export function useScreenShare({ onStopped } = {}) {
  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;
  const [status, setStatus] = useState(supported ? "idle" : "unsupported");
  const [stream, setStream] = useState(null);
  const [verified, setVerified] = useState(false);
  const ref = useRef(null);
  const stoppedRef = useRef(onStopped);
  stoppedRef.current = onStopped;

  const release = useCallback(() => {
    const s = ref.current;
    ref.current = null; // cleared first, so the "ended" event of a deliberate stop is ignored
    s?.getTracks().forEach((t) => t.stop());
    setStream(null);
  }, []);

  const start = useCallback(async () => {
    if (!supported) {
      setStatus("unsupported");
      return null;
    }
    release();
    setStatus("asking");
    let s;
    try {
      s = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "monitor" }, // a hint: the picker opens on "Entire screen"
        audio: false,
        selfBrowserSurface: "exclude",
      });
    } catch (e) {
      setStatus(e?.name === "NotAllowedError" ? "denied" : "error");
      return null;
    }
    const track = s.getVideoTracks()[0];
    const verdict = surfaceVerdict(track.getSettings?.());
    if (!verdict.ok) {
      s.getTracks().forEach((t) => t.stop());
      setStatus("wrong_surface");
      return null;
    }
    ref.current = s;
    setStream(s);
    setVerified(verdict.verified);
    setStatus("on");
    track.addEventListener("ended", () => {
      if (ref.current !== s) return; // we stopped it ourselves
      ref.current = null;
      setStream(null);
      setStatus("ended");
      stoppedRef.current?.();
    });
    return s;
  }, [supported, release]);

  /** The candidate chooses not to share (or closes the share on purpose). */
  const stop = useCallback(() => {
    release();
    setStatus(supported ? "idle" : "unsupported");
  }, [release, supported]);

  /** One screenshot as a JPEG Blob, or null when nothing is shared or the picture could not be taken. */
  const grab = useCallback(async () => {
    if (!ref.current) return null;
    try {
      return await screenshotFromStream(ref.current);
    } catch {
      return null;
    }
  }, []);

  useEffect(() => () => ref.current?.getTracks().forEach((t) => t.stop()), []);

  return { status, stream, verified, supported, start, stop, grab };
}
