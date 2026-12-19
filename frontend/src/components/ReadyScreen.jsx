import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, apiUpload, errorMessage } from "../utils/api.js";
import { primaryBtn } from "./AuthForm.jsx";
import CameraPreview from "./CameraPreview.jsx";
import ChecksStatus from "./ChecksStatus.jsx";
import GazeCalibration from "./GazeCalibration.jsx";
import { RULES, consentBody, consentMatches, consentSections } from "../utils/consent.js";
import { readiness } from "../utils/capture.js";
import { snapshotFromStream } from "../utils/frames.js";
import { enterFullscreen } from "../utils/fullscreen.js";

const secondaryBtn = "rounded-md border border-line px-4 py-2 text-sm font-medium hover:bg-surface disabled:opacity-50";

function Step({ n, title, done, children }) {
  return (
    <section className="rounded-lg border border-line p-4">
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
        <span aria-hidden="true" className={`flex h-6 w-6 items-center justify-center rounded-full border text-sm ${done ? "border-brand bg-brand text-brand-ink" : "border-line text-muted"}`}>{done ? "✓" : n}</span>
        {title}
        {done && <span className="sr-only"> (done)</span>}
      </h2>
      <div className="mt-3 space-y-3 text-sm">{children}</div>
    </section>
  );
}

/* The ready screen before the multiple-choice round: consent and rules, camera and microphone, optional screen
   share, reference photo, then Start. The server starts the clock only when Start is pressed. */
export default function ReadyScreen({ state, media, gaze, audio, env, objects, health, onStarted }) {
  const { camera, screen } = media;
  const [ticked, setTicked] = useState(false);
  const [photo, setPhoto] = useState({ status: state.referencePhoto ? "done" : "idle", url: null });
  const [screenCheck, setScreenCheck] = useState(null); // ok | failed: did a test screenshot work?
  const [starting, setStarting] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [error, setError] = useState("");
  const urlRef = useRef(null);

  const screenOn = screen.status === "on" && screenCheck === "ok";
  const screenRequired = state.requireScreenShare !== false; // required unless the server says otherwise
  const text = consentSections({ mode: state.mode, retentionDays: state.retentionDays, screenOn, screenRequired, resumeUsed: !!state.resumeUsed });
  const cameraOn = camera.status === "on" && !!camera.stream;
  const ready = readiness({
    consentTicked: ticked,
    versionOk: consentMatches(state.consentVersion),
    cameraOn,
    hasAudio: !cameraOn || camera.stream.getAudioTracks().length > 0,
    photoDone: photo.status === "done",
    photoRequired: state.requireReferencePhoto !== false,
    screenStatus: screen.status,
    screenRequired,
    screenOn,
    calibrationRequired: gaze.status === "on", // when the face check cannot run, there is nothing to calibrate
    calibrated: !!media.gazeProfile,
  });

  // Prove that a screenshot can really be taken from the share, so the consent never promises one that will fail.
  useEffect(() => {
    if (screen.status !== "on") {
      setScreenCheck(null);
      return undefined;
    }
    let cancelled = false;
    screen.grab().then((blob) => !cancelled && setScreenCheck(blob ? "ok" : "failed"));
    return () => { cancelled = true; };
  }, [screen.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => urlRef.current && URL.revokeObjectURL(urlRef.current), []);

  async function takePhoto() {
    setError("");
    setPhoto((p) => ({ ...p, status: "uploading" }));
    try {
      const blob = await snapshotFromStream(camera.stream);
      await apiUpload(`/api/interview/${state.id}/reference-photo`, blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(blob);
      setPhoto({ status: "done", url: urlRef.current });
    } catch (e) {
      setPhoto((p) => ({ ...p, status: p.url ? "done" : "idle" }));
      setError(e?.status ? errorMessage(e) : "The photo could not be taken. Check that your camera is on and try again.");
    }
  }

  async function start() {
    if (!ready.ready || starting) return;
    enterFullscreen(); // must happen inside this click; a refusal does not stop the interview
    setStarting(true);
    setError("");
    gaze.calibrate(); // "this is how I sit when I look at the screen"
    audio?.calibrate(); // and how quiet the room is
    try {
      onStarted(await api(`/api/interview/${state.id}/mcq/begin`, { method: "POST", body: { consent: consentBody({ screenCapture: screenOn }) } }));
    } catch (e) {
      if (e.status === 409 && e.body?.state) return onStarted(e.body.state);
      setError(errorMessage(e));
      setStarting(false);
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6" data-testid="ready-screen">
      {calibrating && (
        <GazeCalibration
          gaze={gaze}
          onDone={(p) => { media.setGazeProfile(p); setCalibrating(false); }}
          onCancel={() => setCalibrating(false)}
        />
      )}
      <h1 className="font-display text-3xl font-bold tracking-tight">Before you start</h1>
      <p className="mt-2 text-muted">
        {state.role} ({state.level}) - {state.total} multiple-choice questions, {state.limitSeconds} seconds each. The timer starts only when you press Start below.
      </p>

      <div className="mt-8 grid gap-8 md:grid-cols-[1fr_20rem]">
        <div className="space-y-5">
          <Step n={1} title="Read and agree" done={ticked}>
            <p className="font-medium">What is recorded</p>
            <ul className="list-disc space-y-1 pl-5 text-muted">{text.recorded.map((t) => <li key={t}>{t}</li>)}</ul>
            <p><strong>Who can see it:</strong> <span className="text-muted">{text.who}</span></p>
            <p><strong>How long it is kept:</strong> <span className="text-muted">{text.retention}</span></p>
            <p><strong>If something is noticed:</strong> <span className="text-muted">{text.evidence}</span></p>
            <p><strong>Stopping:</strong> <span className="text-muted">{text.stop}</span></p>
            <p className="font-medium">Rules</p>
            <ul className="list-disc space-y-1 pl-5 text-muted">{RULES.map((r) => <li key={r}>{r}</li>)}</ul>
            <label className="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand">
              <input type="checkbox" data-testid="consent-checkbox" className="mt-1 h-4 w-4" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              <span>I have read this, I agree to be recorded and checked as described, and I will follow the rules.</span>
            </label>
          </Step>

          <Step n={2} title="Camera and microphone" done={cameraOn}>
            {!cameraOn ? (
              <button onClick={camera.start} disabled={camera.status === "asking"} data-testid="camera-start" className={primaryBtn + " w-auto px-6"}>
                {camera.status === "asking" ? "Waiting for permission..." : "Turn on camera and microphone"}
              </button>
            ) : (
              <p className="text-muted">Camera and microphone are on. Sit so your face is clearly in view.</p>
            )}
            {cameraOn && audio && (
              <div data-testid="mic-meter">
                <div role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(audio.level * 100)} className="h-2 w-full max-w-xs overflow-hidden rounded-full border border-line">
                  <div className="h-full bg-brand transition-[width] duration-100" style={{ width: `${Math.round(audio.level * 100)}%` }} />
                </div>
                {audio.muted || audio.status === "unavailable" ? (
                  <p role="alert" className="mt-1 text-signal" data-testid="mic-muted">No sound is reaching the microphone. Check that it is not muted, or the sound check will not work.</p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Say something to see the bar move. Stay quiet during the multiple-choice round.</p>
                )}
              </div>
            )}
            {camera.status === "denied" && <p role="alert" className="text-danger">Camera or microphone access was blocked. Click the lock icon in the address bar, allow both, then try again.</p>}
            {camera.status === "error" && <p role="alert" className="text-danger">No camera or microphone could be opened. Check that they are connected and not used by another app.</p>}
            {camera.status === "ended" && <p role="alert" className="text-danger">Your camera turned off. <button onClick={camera.start} className="underline">Turn it on again</button></p>}
          </Step>

          <Step n={3} title={screenRequired ? "Share your whole screen (required)" : "Share your screen (optional)"} done={screenOn}>
            <p className="text-muted">
              A single screenshot is taken whenever something is noticed. It is never a screen recording.{screenRequired ? " Sharing is required for this interview." : " You can skip this."}
            </p>
            {screen.status === "unsupported" ? (
              <p role="alert" className={screenRequired ? "text-danger" : "text-muted"} data-testid="screen-unsupported">
                Screen sharing is not available in this browser or device.{screenRequired ? " This interview needs it: please use Chrome or Edge on a computer." : " You can continue without it."}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                {!screenOn && (
                  <button onClick={screen.start} disabled={screen.status === "asking"} data-testid="screen-share-start" className={secondaryBtn}>
                    {screen.status === "asking" ? "Choose what to share..." : "Share my whole screen"}
                  </button>
                )}
                {screen.status === "on" && <button onClick={screen.stop} className={secondaryBtn}>Stop sharing</button>}
                {screen.status === "wrong_surface" && !screenRequired && <button onClick={screen.stop} className="text-sm underline">Continue without sharing</button>}
              </div>
            )}
            {screen.status === "wrong_surface" && <p role="alert" data-testid="screen-wrong" className="text-danger">You shared a window or a tab. Please share your <strong>entire screen</strong>{screenRequired ? "." : ", or continue without sharing."}</p>}
            {screen.status === "on" && screenCheck === "ok" && <p className="text-muted" data-testid="screen-ok">Screen sharing works.{screen.verified ? "" : " Your browser did not say whether this is the whole screen, so please make sure it is."}</p>}
            {screen.status === "on" && screenCheck === "failed" && <p role="alert" className="text-danger">Sharing started, but a screenshot could not be taken, so screen pictures will not be taken. <button onClick={screen.start} className="underline">Try again</button></p>}
            {screen.status === "ended" && <p role="alert" className="text-danger">Screen sharing stopped. {screenRequired ? "Please share again." : "You can share again or continue without it."}</p>}
            {screen.status === "denied" && <p role="alert" className={screenRequired ? "text-danger" : "text-muted"}>Screen sharing was not allowed.{screenRequired ? " It is required: click the button again and choose \"Entire screen\"." : " You can continue without it."}</p>}
            {screen.status === "error" && <p role="alert" className={screenRequired ? "text-danger" : "text-muted"}>Screen sharing could not start.{screenRequired ? " Please try again." : " You can continue without it."}</p>}
          </Step>

          <Step n={4} title="Reference photo" done={photo.status === "done"}>
            <p className="text-muted">A photo of your face now, so a person can compare it with the camera pictures later. No face recognition is used.</p>
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={takePhoto} disabled={!cameraOn || photo.status === "uploading"} data-testid="photo-take" className={secondaryBtn}>
                {photo.status === "uploading" ? "Saving..." : photo.status === "done" ? "Retake photo" : "Take photo"}
              </button>
              {photo.url && <img src={photo.url} alt="Your reference photo" className="h-16 rounded-md border border-line" />}
              {photo.status === "done" && !photo.url && <span className="text-muted">Photo saved.</span>}
            </div>
            {!cameraOn && <p className="text-muted">Turn on the camera first.</p>}
          </Step>

          <Step n={5} title="Calibrate the face check" done={!!media.gazeProfile}>
            <p className="text-muted">Look at five dots on the screen (middle, left, right, top, bottom). The face check learns how your head and eyes move when you read your screen, so it does not mistake that for looking away. It takes about 10 seconds.</p>
            {gaze.status === "unavailable" ? (
              <p className="text-muted" data-testid="calibration-skipped">The face check is not available on this computer, so this step is skipped.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setCalibrating(true)} disabled={!cameraOn || gaze.status !== "on"} data-testid="calibrate-start" className={secondaryBtn}>
                  {media.gazeProfile ? "Calibrate again" : gaze.status === "loading" ? "Face model is loading..." : "Start calibration"}
                </button>
                {media.gazeProfile && (
                  <span className="text-muted" data-testid="calibration-done">
                    Done. Limits for looking away: head turn {Math.round(media.gazeProfile.limits.yawDeg)}°, tilt {Math.round(media.gazeProfile.limits.pitchDeg)}°.
                  </span>
                )}
              </div>
            )}
            {!cameraOn && <p className="text-muted">Turn on the camera first.</p>}
          </Step>

          <Step n={6} title="Start" done={false}>
            <p className="text-muted">Sit the way you will during the test and look at the screen, then press Start. The page goes fullscreen, the first question appears and the timer begins.</p>
            {env?.info.secondMonitor && <p role="note" className="text-signal" data-testid="second-monitor-note">A second screen is connected. Please disconnect it or turn it off. This will be noted in your results.</p>}
            {env?.info.virtualCamera && <p role="note" className="text-signal" data-testid="virtual-camera-note">Your camera looks like virtual camera software ("{env.info.virtualCamera}"). This will be noted in your results.</p>}
            {ready.messages.length > 0 && (
              <ul className="list-disc pl-5 text-muted" data-testid="missing-list">{ready.messages.map((m) => <li key={m}>{m}</li>)}</ul>
            )}
            <button onClick={start} disabled={!ready.ready || starting} data-testid="start-button" className={primaryBtn + " w-auto px-8"}>
              {starting ? "Starting..." : "Start the multiple-choice round"}
            </button>
            {error && <p role="alert" className="text-danger">{error}</p>}
            <Link to="/candidate" className="inline-block text-sm text-brand underline">Back to dashboard</Link>
          </Step>
        </div>

        <div className="md:sticky md:top-6 md:self-start">
          <CameraPreview stream={camera.stream} status={camera.status} />
          <ChecksStatus gaze={gaze} objects={objects} health={health} audio={audio} />
        </div>
      </div>
    </main>
  );
}
