import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiUpload } from "../utils/api.js";
import { createUploadQueue, pickMime, sha256Hex } from "../utils/uploadQueue.js";

const CHUNK_MS = 5000; // one chunk about every 5 seconds: small, so a lost chunk is a short gap
const VIDEO_BPS = 400000; // 640x480 at about 400 kbps keeps the free storage tier usable
const AUDIO_BPS = 32000;
const DRAIN_MS = 20000;

// How many chunks each recording has produced, kept outside React so a re-run of the effect cannot reuse a number.
const produced = new Map();

/* Records the camera and microphone stream while a round is running, one recording per phase ("mcq" or "voice").
   The video leaves in small checked chunks (see utils/uploadQueue.js). When the round ends the recorder stops, the
   queue is emptied and the server is told how many chunks there should be, so any missing one is flagged as a gap.
   status: idle | recording | unavailable | stopped */
export function useRecorder({ stream, interviewId, phase, active }) {
  const [info, setInfo] = useState({ status: "idle", sent: 0, pending: 0, failed: 0, dropped: 0, retries: 0 });
  const startedAt = useRef(null);

  /** Milliseconds since this recording began, or null when nothing is being recorded. */
  const offsetMs = useCallback(() => (startedAt.current === null ? null : Math.max(0, Math.round(performance.now() - startedAt.current))), []);

  useEffect(() => {
    if (!active || !interviewId) return undefined;
    const key = `${interviewId}:${phase}`;
    if (typeof MediaRecorder === "undefined") {
      setInfo((i) => ({ ...i, status: "unavailable" }));
      return undefined;
    }
    if (!stream || (produced.get(key) ?? 0) > 0) return undefined; // no camera yet, or this recording already ran
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    let recorder;
    try {
      if (!mime) throw new Error("no_format");
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS });
    } catch {
      setInfo((i) => ({ ...i, status: "unavailable" }));
      return undefined;
    }

    const base = `/api/interview/${interviewId}/recording/${phase}`;
    const queue = createUploadQueue({
      send: async (seq, blob) => {
        const sha = await sha256Hex(await blob.arrayBuffer());
        return apiUpload(`${base}/chunks/${seq}`, blob, { headers: { "X-Recording-Mime": mime, "X-Chunk-Sha256": sha } });
      },
      onChange: (s) => setInfo((i) => ({ ...i, ...s })),
    });
    produced.set(key, 0);
    let seq = 0;
    recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      queue.push(seq, e.data);
      seq += 1;
      produced.set(key, seq);
    };
    recorder.onstart = () => {
      startedAt.current = performance.now();
      setInfo((i) => ({ ...i, status: "recording" }));
    };
    recorder.onerror = () => setInfo((i) => ({ ...i, status: "stopped" }));
    recorder.start(CHUNK_MS);

    return () => {
      // The round is over (or the page is closing): stop, send what is left, then say how many chunks there should be.
      const durationMs = startedAt.current === null ? 0 : Math.round(performance.now() - startedAt.current);
      (async () => {
        if (recorder.state !== "inactive") {
          await new Promise((resolve) => {
            recorder.addEventListener("stop", resolve, { once: true }); // the last chunk arrives just before "stop"
            try { recorder.stop(); } catch { resolve(); }
          });
        }
        await queue.drain(DRAIN_MS);
        if (seq > 0) {
          try {
            await api(`${base}/finish`, { method: "POST", body: { chunkCount: seq, durationMs: Math.min(durationMs, 4 * 3600 * 1000) } });
          } catch {
            /* the server then shows the recording as unfinished */
          }
        }
        startedAt.current = null;
        setInfo((i) => ({ ...i, status: "stopped" }));
      })();
    };
  }, [active, stream, interviewId, phase]);

  return { ...info, offsetMs };
}
