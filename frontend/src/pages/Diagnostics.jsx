import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useCamera } from "../hooks/useCamera.js";
import { useAudioMonitor } from "../hooks/useAudioMonitor.js";
import { primaryBtn } from "../components/AuthForm.jsx";
import { CONFIG, classify, explainClassify, featuresFromResult } from "../utils/gaze.js";
import { OBJECT_CONFIG, summarizeDetections, present } from "../utils/objects.js";
import { CAMERA_CONFIG, frameStats, lumaOf, meanAbsDiff } from "../utils/cameraHealth.js";
import { isVirtualCamera, secondMonitor } from "../utils/environment.js";
import { createObjectDetector, getFaceLandmarker } from "../utils/mediapipe.js";

const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? "-" : Number(v).toFixed(d));
const secondary = "rounded-md border border-line px-4 py-2 text-sm font-medium hover:bg-surface";

/* A page to SEE what the automatic checks see, with real numbers, so limits can be tuned on real faces and rooms.
   Nothing here is stored or sent anywhere. "Copy report" puts the current numbers on the clipboard as text. */
export default function Diagnostics() {
  const cam = useCamera();
  const audio = useAudioMonitor(cam.stream, { phase: "mcq", active: false });
  const videoRef = useRef(null);
  const [face, setFace] = useState({ status: "idle", error: "", f: null, explain: null });
  const [obj, setObj] = useState({ status: "idle", error: "", detections: [], counts: null, size: [0, 0] });
  const [peaks, setPeaks] = useState({});
  const [health, setHealth] = useState(null);
  const [sound, setSound] = useState(null);
  const [copied, setCopied] = useState("");
  const history = useRef({ faceChecks: 0, faceWithFace: 0, objChecks: 0 });

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = cam.stream ?? null;
  }, [cam.stream]);

  // Face
  useEffect(() => {
    if (!cam.stream) return undefined;
    let stopped = false;
    let timer;
    setFace((x) => ({ ...x, status: "loading", error: "" }));
    getFaceLandmarker()
      .then((lm) => {
        if (stopped) return;
        setFace((x) => ({ ...x, status: "on" }));
        timer = setInterval(() => {
          const v = videoRef.current;
          if (!v || v.readyState < 2 || !v.videoWidth) return;
          try {
            const f = featuresFromResult(lm.detectForVideo(v, performance.now()));
            history.current.faceChecks += 1;
            if (f.faces > 0) history.current.faceWithFace += 1;
            setFace((x) => ({ ...x, f, explain: explainClassify(f) }));
          } catch (e) {
            setFace((x) => ({ ...x, status: "unavailable", error: String(e?.message ?? e).slice(0, 200) }));
          }
        }, 500);
      })
      .catch((e) => !stopped && setFace({ status: "unavailable", error: String(e?.message ?? e).slice(0, 200), f: null, explain: null }));
    return () => { stopped = true; clearInterval(timer); };
  }, [cam.stream]);

  // Objects: asks the model for EVERYTHING it sees above a low score, then shows what our rules would make of it.
  useEffect(() => {
    if (!cam.stream) return undefined;
    let stopped = false;
    let timer;
    setObj((x) => ({ ...x, status: "loading", error: "" }));
    createObjectDetector({ scoreThreshold: 0.15, maxResults: 12 })
      .then((det) => {
        if (stopped) return;
        setObj((x) => ({ ...x, status: "on" }));
        timer = setInterval(() => {
          const v = videoRef.current;
          if (!v || v.readyState < 2 || !v.videoWidth) return;
          try {
            const res = det.detectForVideo(v, performance.now());
            const list = (res.detections ?? []).map((d) => {
              const top = [...d.categories].sort((a, b) => b.score - a.score)[0];
              return { label: top.categoryName, score: top.score, box: d.boundingBox };
            });
            history.current.objChecks += 1;
            setPeaks((p) => {
              const n = { ...p };
              for (const d of list) n[d.label] = Math.max(n[d.label] ?? 0, d.score);
              return n;
            });
            setObj({ status: "on", error: "", detections: list, counts: summarizeDetections(res, v.videoWidth, v.videoHeight), size: [v.videoWidth, v.videoHeight] });
          } catch (e) {
            setObj((x) => ({ ...x, status: "unavailable", error: String(e?.message ?? e).slice(0, 200) }));
          }
        }, 1000);
      })
      .catch((e) => !stopped && setObj({ status: "unavailable", error: String(e?.message ?? e).slice(0, 200), detections: [], counts: null, size: [0, 0] }));
    return () => { stopped = true; clearInterval(timer); };
  }, [cam.stream]);

  // Camera health and sound
  useEffect(() => {
    if (!cam.stream) return undefined;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let prev = null;
    const timer = setInterval(() => {
      const v = videoRef.current;
      if (v && v.readyState >= 2 && v.videoWidth) {
        try {
          ctx.drawImage(v, 0, 0, 32, 24);
          const luma = lumaOf(ctx.getImageData(0, 0, 32, 24).data);
          const { mean, std } = frameStats(luma);
          setHealth({ mean, std, diff: meanAbsDiff(prev, luma) });
          prev = luma;
        } catch { /* ignored */ }
      }
      setSound(audio.debug());
    }, 500);
    return () => clearInterval(timer);
  }, [cam.stream, audio]);

  const label = cam.stream?.getVideoTracks?.()[0]?.label ?? "";
  const scr = secondMonitor(window.screen);
  const now = obj.counts ? present(obj.counts) : null;

  const report = useMemo(
    () => () => JSON.stringify({
      when: new Date().toISOString(),
      browser: navigator.userAgent,
      screen: { width: window.screen.width, height: window.screen.height, isExtended: window.screen.isExtended ?? "unknown" },
      camera: { label, virtual: isVirtualCamera(label), video: obj.size },
      face: { status: face.status, error: face.error, latest: face.f, checks: history.current.faceChecks, checksWithAFace: history.current.faceWithFace, limits: CONFIG },
      objects: { status: obj.status, error: obj.error, latest: obj.detections, ruleCounts: obj.counts, bestScoreSeenPerLabel: peaks, ourMinimums: OBJECT_CONFIG.minScore, looks: history.current.objChecks },
      cameraHealth: { latest: health, limits: CAMERA_CONFIG },
      sound: { status: audio.status, latest: sound },
    }, null, 2),
    [label, obj, face, peaks, health, sound, audio.status]
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(report());
      setCopied("Copied. Paste it in the chat.");
    } catch {
      setCopied("Could not copy automatically. Select the text below and copy it.");
    }
  }

  const statusText = (s, e) => (s === "on" ? "working" : s === "loading" ? "loading the model..." : s === "idle" ? "waiting for the camera" : `NOT working${e ? `: ${e}` : ""}`);

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6" data-testid="diagnostics">
      <h1 className="font-display text-3xl font-bold tracking-tight">Check your setup</h1>
      <p className="mt-2 max-w-3xl text-muted">
        This page shows what the automatic checks see, with the real numbers. Nothing here is saved or sent anywhere. Hold a phone up to the camera, let a second person stand behind you, look to the sides, then press "Copy report".
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        {cam.status !== "on" ? (
          <button onClick={cam.start} className={primaryBtn + " w-auto px-6"} data-testid="diag-start">Turn on camera and microphone</button>
        ) : (
          <button onClick={copy} className={secondary} data-testid="diag-copy">Copy report</button>
        )}
        <Link to="/candidate" className={secondary}>Back to dashboard</Link>
      </div>
      {cam.status === "denied" && <p role="alert" className="mt-3 text-danger">Camera or microphone access was blocked. Allow both in the address bar and try again.</p>}
      {copied && <p role="status" className="mt-3 text-sm text-muted">{copied}</p>}

      {cam.stream && (
        <div className="mt-6 grid gap-6 lg:grid-cols-[28rem_1fr]">
          <div>
            <div className="relative overflow-hidden rounded-lg border border-line bg-black">
              <video ref={videoRef} autoPlay muted playsInline className="block w-full" />
              {obj.detections.map((d, i) => {
                const [w, h] = obj.size;
                if (!w || !d.box) return null;
                return (
                  <div key={i} className="absolute border-2 border-brand" style={{ left: `${(d.box.originX / w) * 100}%`, top: `${(d.box.originY / h) * 100}%`, width: `${(d.box.width / w) * 100}%`, height: `${(d.box.height / h) * 100}%` }}>
                    <span className="absolute left-0 top-0 bg-brand px-1 text-[10px] text-brand-ink">{d.label} {fmt(d.score)}</span>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted">The picture is NOT mirrored here (so left and right match the numbers). Boxes: what the object model sees, with its score.</p>
          </div>

          <div className="space-y-5 text-sm">
            <section data-testid="diag-face">
              <h2 className="font-display text-lg font-semibold">Face and gaze</h2>
              <p className={face.status === "unavailable" ? "text-danger" : "text-muted"}>Face model: {statusText(face.status, face.error)}</p>
              {face.f && (
                <>
                  <p className="text-muted">Faces in view: <strong>{face.f.faces}</strong>. Verdict now: <strong>{face.explain?.state}</strong>{face.explain?.blinking ? " (blinking)" : ""}</p>
                  {face.explain?.rows.length > 0 && (
                    <table className="mt-1 w-full max-w-md text-left text-xs">
                      <thead><tr className="text-muted"><th>Measure</th><th>Value</th><th>Limit</th><th></th></tr></thead>
                      <tbody>{face.explain.rows.map((r) => (
                        <tr key={r.name}><td>{r.name}</td><td>{fmt(r.value, r.unit ? 1 : 2)}</td><td>±{r.limit}{r.unit}</td><td className={r.off ? "text-signal" : "text-muted"}>{r.value === null ? "no data" : r.off ? "AWAY" : "ok"}</td></tr>
                      ))}</tbody>
                    </table>
                  )}
                  <p className="mt-1 text-xs text-muted">Mouth open (jawOpen): {fmt(face.f.jaw)}. Blink: {fmt(face.f.blink)}.</p>
                </>
              )}
            </section>

            <section data-testid="diag-objects">
              <h2 className="font-display text-lg font-semibold">Objects</h2>
              <p className={obj.status === "unavailable" ? "text-danger" : "text-muted"}>Object model: {statusText(obj.status, obj.error)}</p>
              {obj.status === "on" && (
                <>
                  <p className="text-muted">Our rule now: {now ? Object.entries(now).filter(([, v]) => v).map(([k]) => k).join(", ") || "nothing counts" : "-"} (counts: {obj.counts ? JSON.stringify(obj.counts) : "-"}). Needed: phone ≥ {OBJECT_CONFIG.minScore.phone}, person ≥ {OBJECT_CONFIG.minScore.person}, laptop ≥ {OBJECT_CONFIG.minScore.laptop}, book ≥ {OBJECT_CONFIG.minScore.book}.</p>
                  <p className="text-xs text-muted">Seen now: {obj.detections.length ? obj.detections.map((d) => `${d.label} ${fmt(d.score)}`).join(", ") : "nothing above 0.15"}</p>
                  <p className="text-xs text-muted">Best score seen so far: {Object.keys(peaks).length ? Object.entries(peaks).map(([k, v]) => `${k} ${fmt(v)}`).join(", ") : "-"}</p>
                </>
              )}
            </section>

            <section data-testid="diag-camera">
              <h2 className="font-display text-lg font-semibold">Camera, sound and setup</h2>
              <p className="text-muted">Camera name: {label || "-"}{isVirtualCamera(label) ? " (looks like virtual camera software)" : ""}. Second screen: {scr.known ? (scr.extended ? "YES" : "no") : "this browser cannot say"}.</p>
              <p className="text-muted">Picture: brightness {fmt(health?.mean, 0)} (covered below {CAMERA_CONFIG.darkMean}), detail {fmt(health?.std, 1)} (flat below {CAMERA_CONFIG.flatStd}), change since last look {fmt(health?.diff, 2)} (frozen below {CAMERA_CONFIG.frozenDiff}).</p>
              <p className="text-muted">Sound ({audio.status}): level {fmt(sound?.rms, 3)}, voice-band share {fmt(sound?.bandRatio)} (needs {sound?.minBand ?? "-"}), variation {fmt(sound?.variation)} (needs {sound?.minVariation ?? "-"}), background {fmt(sound?.floor, 4)}, bar {fmt(sound?.threshold, 4)}. Speech heard now: <strong>{sound?.voiced ? "yes" : "no"}</strong></p>
            </section>
          </div>
        </div>
      )}
    </main>
  );
}
