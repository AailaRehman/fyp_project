import { useCallback, useEffect, useRef, useState } from "react";
import { fullscreenChange, isVirtualCamera, secondMonitor } from "../utils/environment.js";
import { enterFullscreen, fullscreenSupported, isFullscreen } from "../utils/fullscreen.js";

/* Checks of the candidate's setup: virtual camera software, a second screen, and leaving fullscreen.
   - virtual camera and second screen are noted ONCE when a round starts (and a second screen again if it is connected later)
   - leaving fullscreen during a round is an event
   `info` is for the ready screen: what was found, so the candidate can fix it before Start. */
export function useEnvironment(stream, { active, onEvent } = {}) {
  const [fullscreen, setFullscreen] = useState(isFullscreen());
  const [info, setInfo] = useState({ virtualCamera: null, secondMonitor: false, fullscreenSupported: fullscreenSupported() });
  const activeRef = useRef(active);
  activeRef.current = active;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const was = useRef(isFullscreen());

  // What is true now (for the ready screen).
  useEffect(() => {
    const label = stream?.getVideoTracks?.()[0]?.label ?? "";
    const update = () => setInfo({ virtualCamera: isVirtualCamera(label) ? label : null, secondMonitor: secondMonitor(window.screen).extended, fullscreenSupported: fullscreenSupported() });
    update();
    window.screen?.addEventListener?.("change", update);
    return () => window.screen?.removeEventListener?.("change", update);
  }, [stream]);

  // Noted when the round starts.
  useEffect(() => {
    if (!active) return undefined;
    if (info.virtualCamera) onEventRef.current?.("virtual_camera", { detail: info.virtualCamera });
    if (info.secondMonitor) onEventRef.current?.("second_monitor");
    return undefined;
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // A second screen connected during the round.
  const lastSecond = useRef(info.secondMonitor);
  useEffect(() => {
    if (active && info.secondMonitor && !lastSecond.current) onEventRef.current?.("second_monitor");
    lastSecond.current = info.secondMonitor;
  }, [info.secondMonitor, active]);

  useEffect(() => {
    const onChange = () => {
      const now = isFullscreen();
      const change = fullscreenChange(was.current, now, !!activeRef.current);
      was.current = now;
      setFullscreen(now);
      if (change === "exit") onEventRef.current?.("fullscreen_exit");
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const returnToFullscreen = useCallback(() => enterFullscreen(), []);
  return { fullscreen, info, returnToFullscreen };
}
