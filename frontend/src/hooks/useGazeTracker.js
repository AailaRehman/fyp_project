import { useCallback, useEffect, useRef, useState } from "react";
import { GazeMonitor, SAMPLE_MS, featuresFromResult } from "../utils/gaze.js";
import { getFaceLandmarker } from "../utils/mediapipe.js";

/* Watches where the candidate looks, using the camera stream that is already on for the interview.
   If MediaPipe cannot load or stops working, status becomes "unavailable" and the interview carries on without it.
   status: idle | loading | on | unavailable */
export function useGazeTracker(stream, { onEvent, profile } = {}) {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const statusRef = useRef("idle");
  const reasonRef = useRef("");
  const monitor = useRef(new GazeMonitor()).current;
  const mouthCheck = useRef(null); // an extra, quick look at the mouth (set once the camera is ready)
  const fastTimer = useRef(null);
  const look = useRef(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  // Told once per spell, at the check that makes it an event, with how long ago the spell began. This is when the
  // picture is taken, so it shows the candidate still looking away rather than coming back.
  monitor.onConfirm = (e) => onEventRef.current?.({ type: e.type, agoMs: Math.max(0, Math.round(performance.now() - e.startedAt)) });

  const update = (s, reason = "") => {
    statusRef.current = s;
    reasonRef.current = reason;
    setError(reason);
    setStatus(s);
  };

  useEffect(() => {
    if (!stream) {
      update("idle");
      return undefined;
    }
    let stopped = false;
    let timer = null;
    let video = null;
    let errors = 0;
    update("loading");

    (async () => {
      try {
        const landmarker = await getFaceLandmarker();
        if (stopped) return;
        // A hidden copy of the camera picture, so the check does not depend on what is on screen.
        video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        Object.assign(video.style, { position: "fixed", width: "1px", height: "1px", opacity: "0", pointerEvents: "none" });
        document.body.appendChild(video);
        await video.play();
        if (stopped) return;
        monitor.startQuestion(performance.now());
        update("on");

        let check = () => {
          try {
            if (video.readyState < 2 || video.videoWidth === 0) return; // no picture yet
            const t = performance.now();
            monitor.ingest(featuresFromResult(landmarker.detectForVideo(video, t)), t);
            errors = 0;
          } catch {
            errors += 1;
            if (errors >= 3) {
              clearInterval(timer);
              update("unavailable", "tracking_error");
            }
          }
        };
        let lastDetect = 0;
        const baseCheck = check;
        // Every look at the camera picture must have a later timestamp than the one before.
        // One extra look at the face right now (never closer than 100 ms to the last one: timestamps must increase).
        look.current = () => {
          try {
            const t = performance.now();
            if (video.readyState < 2 || video.videoWidth === 0 || t - lastDetect < 100) return null;
            lastDetect = t;
            return featuresFromResult(landmarker.detectForVideo(video, t));
          } catch {
            return null; /* a missed look just means "unknown" for that moment */
          }
        };
        mouthCheck.current = () => {
          const f = look.current?.();
          if (f) monitor.noteMouth(f, performance.now());
        };
        check = () => {
          lastDetect = performance.now();
          baseCheck();
        };
        setTimeout(check, 800); // first look early, so the ready screen can learn how the candidate sits
        timer = setInterval(check, SAMPLE_MS);
      } catch (e) {
        if (!stopped) update("unavailable", e?.message === "timeout" ? "timeout" : String(e?.message ?? "load_failed").slice(0, 200));
      }
    })();

    return () => {
      stopped = true;
      clearInterval(timer);
      clearInterval(fastTimer.current);
      fastTimer.current = null;
      mouthCheck.current = null;
      look.current = null;
      if (video) {
        video.srcObject = null;
        video.remove();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream]);

  /** Call when a new question appears. */
  const startQuestion = useCallback(() => monitor.startQuestion(performance.now()), [monitor]);
  /** Call when the candidate sits at the screen normally, for example when they press Start. */
  const calibrate = useCallback(() => monitor.calibrate(), [monitor]);

  // A personal calibration made on another page (or earlier) is applied here.
  useEffect(() => {
    monitor.setProfile(profile ?? null);
  }, [profile, monitor]);

  /** Collects face features for `ms` milliseconds, about 4 a second (used while the candidate looks at the calibration dots). */
  const capture = useCallback(async (ms, stepMs = 250) => {
    const out = [];
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const f = look.current?.();
      if (f) out.push(f);
      await new Promise((r) => setTimeout(r, stepMs));
    }
    return out;
  }, []);
  /** Ends the question and returns what to send to the server. "unavailable" means nothing was checked. */
  const drain = useCallback(() => {
    const r = monitor.drain(performance.now());
    if (statusRef.current !== "on") {
      return { status: "unavailable", reason: reasonRef.current || "not_running", samples: 0, faceSamples: 0, events: [] };
    }
    return { status: "on", samples: r.samples, faceSamples: r.faceSamples, events: r.events };
  }, [monitor]);

  /** Was the candidate's own mouth closed between two moments (performance.now() times)? { verdict: closed | open | unknown } */
  const mouthVerdict = useCallback((from, to) => monitor.mouthVerdict(from, to), [monitor]);
  /** While someone speaks, look at the mouth about twice a second instead of every 2 seconds. These looks never feed the
      looking-away rules, so the face check does not become more sensitive. */
  const fastMouth = useCallback((on) => {
    if (on && !fastTimer.current) fastTimer.current = setInterval(() => mouthCheck.current?.(), 500);
    if (!on) {
      clearInterval(fastTimer.current);
      fastTimer.current = null;
    }
  }, []);

  return { status, error, startQuestion, calibrate, drain, mouthVerdict, fastMouth, capture };
}
