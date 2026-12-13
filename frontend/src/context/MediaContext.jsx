import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useCamera } from "../hooks/useCamera.js";
import { useScreenShare } from "../hooks/useScreenShare.js";
import { leaveFullscreen } from "../utils/fullscreen.js";

/* The camera, microphone and (optional) screen share belong to the whole interview, not to one page, so they live
   here. They stay on when the multiple-choice round hands over to the voice interview, and they are switched off
   as soon as the candidate leaves the interview pages. */
const MediaContext = createContext(null);

export function MediaProvider({ children }) {
  const camera = useCamera();
  const listeners = useRef(new Set());
  const screen = useScreenShare({ onStopped: () => listeners.current.forEach((fn) => fn()) });
  const { pathname } = useLocation();
  // The candidate's personal limits for the face check (from the five-dot calibration). Kept for the whole interview.
  const [gazeProfile, setGazeProfile] = useState(null);

  const stopAll = useCallback(() => {
    camera.stop();
    screen.stop();
    leaveFullscreen(); // the interview is over (or abandoned)
    setGazeProfile(null);
  }, [camera.stop, screen.stop]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Called when the screen share ends after it had started. Returns a function that removes the listener. */
  const onScreenStopped = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);

  useEffect(() => {
    if (!pathname.startsWith("/interview/")) stopAll();
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({ camera, screen, stopAll, onScreenStopped, gazeProfile, setGazeProfile }), [camera, screen, stopAll, onScreenStopped, gazeProfile]);
  return <MediaContext.Provider value={value}>{children}</MediaContext.Provider>;
}

export function useMedia() {
  const v = useContext(MediaContext);
  if (!v) throw new Error("useMedia needs a MediaProvider");
  return v;
}
