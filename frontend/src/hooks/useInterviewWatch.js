import { useEffect, useMemo, useRef } from "react";
import { useGazeTracker } from "./useGazeTracker.js";
import { useIntegrity } from "./useIntegrity.js";
import { useRecorder } from "./useRecorder.js";
import { snapshotFromStream } from "../utils/frames.js";

/* Everything that watches and records one round of the interview, in one place, so the multiple-choice page and the
   voice page behave the same: video recording, face check, Layer 1 watchers, and a camera picture plus (if the
   candidate shared the screen) a screenshot for every event. `active` is true while the round is running. */
export function useInterviewWatch({ id, phase, active, limit, serverCount, onAutoSubmit, media }) {
  const recorder = useRecorder({ stream: media.camera.stream, interviewId: id, phase, active });

  const refs = useRef({});
  refs.current = { stream: media.camera.stream, grab: media.screen.grab, offsetMs: recorder.offsetMs };
  const capture = useMemo(
    () => ({
      offsetMs: () => refs.current.offsetMs(),
      snapshot: () => snapshotFromStream(refs.current.stream),
      screenshot: () => refs.current.grab(),
    }),
    []
  );

  const reportRef = useRef(null);
  const gaze = useGazeTracker(media.camera.stream, { onEvent: (e) => reportRef.current?.(e.type, { agoMs: e.agoMs }) });
  const integrity = useIntegrity({ id, active, limit, serverCount, onAutoSubmit, capture });
  reportRef.current = integrity.reportEvent;

  const { onScreenStopped } = media;
  const { reportEvent } = integrity;
  useEffect(() => {
    if (!active) return undefined;
    return onScreenStopped(() => reportEvent("screen_share_stopped"));
  }, [active, onScreenStopped, reportEvent]);

  return { gaze, integrity, recorder };
}
