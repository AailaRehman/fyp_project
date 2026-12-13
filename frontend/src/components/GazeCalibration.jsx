import { useEffect, useRef, useState } from "react";
import { CALIBRATION_TARGETS, buildProfile } from "../utils/gaze.js";

const SPOT = { center: { left: 50, top: 50 }, left: { left: 5, top: 50 }, right: { left: 95, top: 50 }, up: { left: 50, top: 8 }, down: { left: 50, top: 92 } };
const WORDS = { center: "the dot in the middle", left: "the dot at the left edge", right: "the dot at the right edge", up: "the dot at the top", down: "the dot at the bottom" };
const SETTLE_MS = 900; // time to move the eyes there
const LOOK_MS = 1300; // time during which the face is measured
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAIL = {
  not_enough_center: "We could not see your face clearly enough. Sit so your whole face is in view, with light on your face, and try again.",
  not_enough_targets: "We lost your face when you looked to the sides. Turn mostly with your eyes, keep your whole face in view, and try again.",
};

/* Full-screen dots: the candidate looks at the middle, left, right, top and bottom of the screen. The face measurements
   taken meanwhile give personal limits for "looking away" (see buildProfile in utils/gaze.js). */
export default function GazeCalibration({ gaze, onDone, onCancel }) {
  const [step, setStep] = useState(0);
  const [measuring, setMeasuring] = useState(false);
  const [failure, setFailure] = useState("");
  const [run, setRun] = useState(0);
  const samples = useRef({});

  useEffect(() => {
    let cancelled = false;
    samples.current = {};
    setFailure("");
    (async () => {
      for (let i = 0; i < CALIBRATION_TARGETS.length; i++) {
        const t = CALIBRATION_TARGETS[i];
        if (cancelled) return;
        setStep(i);
        setMeasuring(false);
        await sleep(SETTLE_MS);
        if (cancelled) return;
        setMeasuring(true);
        samples.current[t] = await gaze.capture(LOOK_MS, 250);
      }
      if (cancelled) return;
      const profile = buildProfile(samples.current);
      if (profile.ok) onDone(profile);
      else setFailure(FAIL[profile.reason] ?? "The calibration did not work. Please try again.");
    })();
    return () => { cancelled = true; };
  }, [run]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const target = CALIBRATION_TARGETS[step];
  return (
    <div role="dialog" aria-modal="true" aria-label="Face check calibration" data-testid="calibration" className="fixed inset-0 z-50 bg-bg">
      <div className="absolute left-1/2 top-[22%] w-[min(32rem,90%)] -translate-x-1/2 text-center">
        {failure ? (
          <>
            <p role="alert" className="text-danger" data-testid="calibration-failed">{failure}</p>
            <div className="mt-4 flex justify-center gap-3">
              <button onClick={() => setRun((n) => n + 1)} className="rounded-md bg-brand px-5 py-2 text-brand-ink">Try again</button>
              <button onClick={onCancel} className="rounded-md border border-line px-5 py-2">Cancel</button>
            </div>
          </>
        ) : (
          <>
            <p className="font-display text-xl font-semibold">Look at {WORDS[target]}</p>
            <p className="mt-1 text-sm text-muted">Keep your head still and move only your eyes, as when you read the screen. Step {step + 1} of {CALIBRATION_TARGETS.length}. {measuring ? "Measuring..." : "Get ready..."}</p>
            <button onClick={onCancel} className="mt-4 text-sm underline">Cancel (Esc)</button>
          </>
        )}
      </div>
      {!failure && (
        <span
          aria-hidden="true"
          className={`absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ${measuring ? "ring-4 ring-brand/40" : "animate-pulse"}`}
          style={{ left: `${SPOT[target].left}%`, top: `${SPOT[target].top}%` }}
        />
      )}
    </div>
  );
}
