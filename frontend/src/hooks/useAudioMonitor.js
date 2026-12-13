import { useCallback, useEffect, useRef, useState } from "react";
import { SpeechMonitor, frameFromAnalyser } from "../utils/voiceActivity.js";

const FRAME_MS = 100;
const TAIL_MS = 1500; // after the page finishes reading a question aloud, wait this long before listening again (room echo)

/* Listens to the microphone of the interview stream and reports speech. Only loudness and the voice frequency band are
   measured: no words are understood and the sound is not stored by this code (the recording is separate).
   - multiple-choice round: enough speech in one episode -> onEvent("speech_detected")
   - voice interview: one unbroken burst of speech while the candidate's own mouth was closed -> onEvent("speech_mouth_closed")
   It cannot tell whose voice it is. status: idle | on | unavailable. */
export function useAudioMonitor(stream, { phase, active, onEvent, mouthVerdict, fastMouth } = {}) {
  const [status, setStatus] = useState("idle");
  const [level, setLevel] = useState(0); // 0 to 1, for the microphone meter on the ready screen
  const [muted, setMuted] = useState(false); // the microphone gives only silence
  const monitor = useRef(new SpeechMonitor()).current;
  const activeRef = useRef(active);
  activeRef.current = active;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const cb = useRef({});
  cb.current = { onEvent, mouthVerdict, fastMouth };

  const ago = (startedAt) => Math.max(0, Math.round(performance.now() - startedAt));
  monitor.onEpisode = (e) => {
    if (activeRef.current && phaseRef.current === "mcq") cb.current.onEvent?.("speech_detected", { agoMs: ago(e.startedAt) });
  };
  monitor.onBurst = (e) => {
    if (!activeRef.current || phaseRef.current !== "voice") return;
    const v = cb.current.mouthVerdict?.(e.startedAt, e.at);
    if (v?.verdict === "closed") cb.current.onEvent?.("speech_mouth_closed", { agoMs: ago(e.startedAt) });
  };
  monitor.onActive = (a) => {
    if (activeRef.current && phaseRef.current === "voice") cb.current.fastMouth?.(a); // look at the mouth more often while someone speaks
  };

  useEffect(() => {
    const track = stream?.getAudioTracks?.()[0];
    if (!stream) {
      setStatus("idle");
      return undefined;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!track || !AudioCtx) {
      setStatus("unavailable");
      return undefined;
    }
    let ctx;
    let timer;
    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser(); // not connected to the speakers: nothing is played back
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      ctx.resume?.().catch(() => {});
      const time = new Float32Array(analyser.fftSize);
      const db = new Float32Array(analyser.frequencyBinCount);
      let n = 0;
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(time);
        analyser.getFloatFrequencyData(db);
        const frame = frameFromAnalyser(time, db, ctx.sampleRate, analyser.fftSize);
        monitor.ingest(frame, performance.now());
        n += 1;
        if (n % 3 === 0) setLevel(Math.min(1, frame.rms * 4));
        if (n % 20 === 0) setMuted(monitor.stats.frames > 40 && monitor.stats.nonZero / monitor.stats.frames < 0.05);
      }, FRAME_MS);
      setStatus("on");
    } catch {
      setStatus("unavailable");
    }
    return () => {
      clearInterval(timer);
      ctx?.close?.().catch(() => {});
    };
  }, [stream, monitor]);

  /** The page starts or stops reading a question aloud: the microphone would hear it, so nothing is counted meanwhile. */
  const speaking = useCallback(
    (on) => monitor.suppress(on ? Infinity : performance.now() + TAIL_MS),
    [monitor]
  );
  /** Call when the candidate presses Start: learns the background noise, unless someone is talking right then. */
  const calibrate = useCallback(() => monitor.calibrate(monitor.recent), [monitor]);
  const snapshot = useCallback(() => ({ ...monitor.stats }), [monitor]);
  const coverage = useCallback(
    (since) => (status === "unavailable" ? { status: "unavailable", samples: 0 } : monitor.coverage(since)),
    [monitor, status]
  );

  const debug = useCallback(() => monitor.debug(), [monitor]);
  const rearm = useCallback(() => monitor.rearm(), [monitor]);
  return { status, level, muted, speaking, calibrate, snapshot, coverage, debug, rearm };
}
