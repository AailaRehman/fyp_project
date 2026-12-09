import { useEffect, useMemo, useRef } from "react";
import { api } from "../utils/api.js";
import { useAudioMonitor } from "./useAudioMonitor.js";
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

  // Sound check. It reports through the same path as every other event, so it gets a camera picture too.
  const audio = useAudioMonitor(media.camera.stream, {
    phase,
    active,
    onEvent: (type, { agoMs }) => reportRef.current?.(type, { agoMs }),
    mouthVerdict: (from, to) => gaze.mouthVerdict(from, to),
    fastMouth: (on) => gaze.fastMouth(on),
  });

  // Tell the server how much of this round the sound check really covered (every 20 s, and when the round ends), so
  // "no speech noticed" can be told apart from "the microphone was not being listened to".
  const audioRef = useRef(audio);
  audioRef.current = audio;
  useEffect(() => {
    if (!active || !id) return undefined;
    const since = audioRef.current.snapshot();
    const send = () => {
      const c = audioRef.current.coverage(since);
      api(`/api/interview/${id}/coverage`, { method: "POST", body: { phase, check: "audio", status: c.status, samples: c.samples } }).catch(() => {});
    };
    const timer = setInterval(send, 20000);
    return () => {
      clearInterval(timer);
      send();
    };
  }, [active, id, phase]);

  const { onScreenStopped } = media;
  const { reportEvent } = integrity;
  useEffect(() => {
    if (!active) return undefined;
    return onScreenStopped(() => reportEvent("screen_share_stopped"));
  }, [active, onScreenStopped, reportEvent]);

  return { gaze, integrity, recorder, audio };
}
