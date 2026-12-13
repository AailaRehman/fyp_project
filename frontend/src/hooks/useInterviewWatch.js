import { useEffect, useMemo, useRef } from "react";
import { api } from "../utils/api.js";
import { useAudioMonitor } from "./useAudioMonitor.js";
import { useCameraHealth } from "./useCameraHealth.js";
import { useEnvironment } from "./useEnvironment.js";
import { useObjectWatch } from "./useObjectWatch.js";
import { coverageOf } from "../utils/checkCoverage.js";
import { CAMERA_CONFIG } from "../utils/cameraHealth.js";
import { OBJECT_CONFIG } from "../utils/objects.js";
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
  const gaze = useGazeTracker(media.camera.stream, { onEvent: (e) => reportRef.current?.(e.type, { agoMs: e.agoMs }), profile: media.gazeProfile });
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

  // Object check (phone, laptop, book, second person), camera health (covered, frozen) and setup checks (virtual camera,
  // second screen, fullscreen). All report through the same path, so every event gets a camera picture.
  const onCheckEvent = (type, opts) => reportRef.current?.(type, opts);
  const objects = useObjectWatch(media.camera.stream, { onEvent: onCheckEvent });
  const health = useCameraHealth(media.camera.stream, { onEvent: onCheckEvent });
  const env = useEnvironment(media.camera.stream, { active, onEvent: onCheckEvent });

  // Tell the server how much of this round each check really covered (every 20 s, and when the round ends), so "nothing
  // noticed" can be told apart from "it was not being looked at".
  const checks = useRef({});
  checks.current = { audio, objects, health };
  // When the round starts, anything that is ALREADY true (a covered lens, a phone in view, someone talking) counts from now.
  // Such things were noticed on the ready screen, where nothing is recorded.
  useEffect(() => {
    if (!active) return;
    const c = checks.current;
    c.objects.rearm();
    c.health.rearm();
    c.audio.rearm();
  }, [active]);
  useEffect(() => {
    if (!active || !id) return undefined;
    const c0 = checks.current;
    const since = { audio: c0.audio.snapshot(), objects: c0.objects.snapshot(), camera: c0.health.snapshot(), t: performance.now() };
    const post = (check, c) =>
      api(`/api/interview/${id}/coverage`, { method: "POST", body: { phase, check, status: c.status, samples: c.samples, ...(c.expected !== undefined && { expected: c.expected }) } }).catch(() => {});
    const send = () => {
      const now = checks.current;
      const elapsed = performance.now() - since.t;
      post("audio", now.audio.coverage(since.audio));
      const looks = (watch, ms, base) => (watch.status === "unavailable" ? { status: "unavailable", samples: 0 } : coverageOf(watch.looksSince(base), Math.floor(elapsed / ms)));
      post("objects", looks(now.objects, OBJECT_CONFIG.checkMs, since.objects));
      post("camera", looks(now.health, CAMERA_CONFIG.checkMs, since.camera));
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

  return { gaze, integrity, recorder, audio, objects, health, env };
}
