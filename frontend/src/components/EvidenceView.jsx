import { useEffect, useRef, useState } from "react";
import { api, fileUrl } from "../utils/api.js";
import { useFileToken } from "../hooks/useFileToken.js";
import {
  PHASE_NAME, SEVERITY, audioCoverageInfo, checkCoverageInfo, coverageInfo, coverageWarning, eventTitle, eventWhere, hintText, levelInfo, noPictureText, recordingInfo, seekSeconds,
} from "../utils/evidenceView.js";

const TONE = { ok: "text-ink", warn: "text-signal", alert: "text-danger" };
const CHIP = { note: "text-muted", warning: "text-signal", serious: "text-danger" };

function Picture({ src, label }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="block">
      <img src={src} alt={label} loading="lazy" onError={() => setFailed(true)} className="h-20 w-auto rounded-md border border-line" />
      <span className="mt-1 block text-xs text-muted">{label}</span>
    </a>
  );
}

/* What was recorded and noticed during the interview: the integrity level, how much was actually checked, the
   recordings, and every event with its pictures. This is the same evidence a recruiter will see in Step 12. */
export default function EvidenceView({ state, id }) {
  const [fresh, setFresh] = useState(null);
  const [gaveUp, setGaveUp] = useState(false);
  const [recWait, setRecWait] = useState(true); // the first video chunk may still be on its way
  const integrity = fresh ?? state.integrity;
  const token = useFileToken(id);
  const [recs, setRecs] = useState({});
  const [videoFailed, setVideoFailed] = useState({});
  const videos = useRef({});
  const rounds = state.status === "completed" || state.result?.scores ? ["mcq", "voice"] : ["mcq"];

  useEffect(() => {
    let cancelled = false;
    for (const phase of rounds) {
      api(`/api/interview/${id}/recording/${phase}`)
        .then((r) => !cancelled && setRecs((x) => ({ ...x, [phase]: r })))
        .catch(() => !cancelled && setRecs((x) => ({ ...x, [phase]: { exists: false } })));
    }
    return () => { cancelled = true; };
  }, [id, rounds.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // The browser sends its last sound-check report just AFTER the round ends, so the data that came with the results may
  // not have it yet. Ask again a few times until every round has reported (or give up after about 10 seconds).
  const reportPending = rounds.some((r) => ["audio", "objects", "camera"].some((c) => integrity?.coverage?.[c] && integrity.coverage[c][r]?.status === "unknown"));
  useEffect(() => {
    if (!reportPending) return undefined;
    let tries = 0;
    let cancelled = false;
    const timer = setInterval(() => {
      if (++tries > 4) {
        clearInterval(timer);
        setGaveUp(true); // from now on a missing report is shown as missing
        return;
      }
      api(`/api/interview/${id}`).then((s) => !cancelled && s.integrity && setFresh(s.integrity)).catch(() => {});
    }, 2500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [reportPending, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The recorder is still sending its last chunks when the results appear: look again until it has finished.
  const stillRecording = rounds.some((p) => recs[p]?.status === "recording" || (recWait && recs[p]?.exists === false));
  useEffect(() => {
    if (!stillRecording) return undefined;
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 3) setRecWait(false); // a recording that is still missing after about 9 seconds is shown as missing
      if (tries > 15) return clearInterval(timer);
      for (const phase of rounds) api(`/api/interview/${id}/recording/${phase}`).then((r) => setRecs((x) => ({ ...x, [phase]: r }))).catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [stillRecording, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!integrity) return null;
  const level = levelInfo(integrity.level);
  const waiting = reportPending && !gaveUp; // do not warn about a report that is probably still on its way
  const warning = coverageWarning(waiting ? { ...integrity.coverage, audio: undefined, objects: undefined, camera: undefined } : integrity.coverage, rounds);
  const timeline = integrity.timeline ?? [];
  const img = (seq, kind) => (token && seq ? fileUrl(`/api/interview/${id}/events/${seq}/evidence/${kind}`, token) : null);

  function jump(phase, seconds) {
    const v = videos.current[phase];
    if (!v) return;
    v.currentTime = seconds;
    v.scrollIntoView?.({ behavior: "smooth", block: "center" });
    v.play?.().catch(() => {});
  }

  return (
    <section className="mt-10" data-testid="evidence-view" aria-labelledby="evidence-title">
      <h2 id="evidence-title" className="font-display text-2xl font-bold tracking-tight">What was recorded and noticed</h2>
      <p className="mt-2 text-sm text-muted">
        This is what a person reviewing the interview would see. Nothing was rejected automatically. Pictures and video are deleted automatically after the retention period.
      </p>

      <div className="mt-4 rounded-lg border border-line bg-surface p-4" data-testid="integrity-level">
        <p className="text-sm text-muted">Integrity level</p>
        <p className={`font-display text-2xl font-bold ${TONE[level.tone]}`}>{level.label}</p>
        <p className="mt-1 text-sm text-muted">{level.text}</p>
        <ul className="mt-3 space-y-1 text-sm">
          {rounds.map((r) => {
            const c = coverageInfo(integrity.coverage?.[r]?.status);
            const waitingLine = { text: "Waiting for the check's report...", warn: false };
            const line = (check, make) => (waiting && integrity.coverage?.[check]?.[r]?.status === "unknown" ? waitingLine : make());
            const a = line("audio", () => audioCoverageInfo(integrity.coverage?.audio?.[r]?.status));
            const o = line("objects", () => checkCoverageInfo("objects", integrity.coverage?.objects?.[r]));
            const k = line("camera", () => checkCoverageInfo("camera", integrity.coverage?.camera?.[r]));
            return (
              <li key={r} className="space-y-0.5">
                <strong className="font-medium">{PHASE_NAME[r]}:</strong>
                <span className={`block ${c.warn ? "text-signal" : "text-muted"}`}>{c.text}</span>
                {integrity.coverage?.audio && <span className={`block ${a.warn ? "text-signal" : "text-muted"}`}>{a.text}</span>}
                {integrity.coverage?.objects && <span className={`block ${o.warn ? "text-signal" : "text-muted"}`}>{o.text}</span>}
                {integrity.coverage?.camera && <span className={`block ${k.warn ? "text-signal" : "text-muted"}`}>{k.text}</span>}
              </li>
            );
          })}
        </ul>
        {warning && <p role="note" className="mt-3 text-sm text-signal" data-testid="coverage-warning">{warning}</p>}
        {integrity.hints?.length > 0 && (
          <div className="mt-3 text-sm" data-testid="hints">
            <p className="font-medium">Patterns worth a look <span className="font-normal text-muted">(not events, no weight in the level)</span></p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">{integrity.hints.map((h, i) => <li key={i}>{hintText(h)}</li>)}</ul>
          </div>
        )}
      </div>

      <h3 className="mt-8 font-display text-lg font-semibold">Recordings</h3>
      <div className="mt-3 space-y-5">
        {rounds.map((phase) => {
          const info = recWait && recs[phase]?.exists === false ? { label: "Checking for the recording...", warn: false, playable: false } : recordingInfo(recs[phase]);
          return (
            <div key={phase} data-testid={`recording-${phase}`}>
              <p className={`text-sm ${info.warn ? "text-signal" : "text-muted"}`}><strong className="font-medium">{PHASE_NAME[phase]}:</strong> {info.label}</p>
              {info.playable && token && !videoFailed[phase] && (
                <video
                  ref={(el) => { videos.current[phase] = el; }}
                  controls
                  preload="metadata"
                  src={fileUrl(`/api/interview/${id}/recording/${phase}/video`, token)}
                  onError={() => setVideoFailed((f) => ({ ...f, [phase]: true }))}
                  className="mt-2 w-full max-w-md rounded-md border border-line"
                />
              )}
              {videoFailed[phase] && <p className="mt-2 text-sm text-signal">The video could not be played in this browser.</p>}
            </div>
          );
        })}
        <p className="text-xs text-muted">Skipping around in a recording may be rough, because it is saved in small parts.</p>
      </div>

      <h3 className="mt-8 font-display text-lg font-semibold">Events</h3>
      {timeline.length === 0 ? (
        <p className="mt-2 text-sm text-muted" data-testid="no-events">Nothing was noticed.{warning ? " But see the note above: not everything was checked." : ""}</p>
      ) : (
        <ol className="mt-3 space-y-3" data-testid="event-list">
          {timeline.map((e, i) => {
            const sev = SEVERITY[e.severity] ?? SEVERITY.info;
            const none = noPictureText(e);
            const to = seekSeconds(e);
            const playable = recordingInfo(recs[e.phase]).playable;
            return (
              <li key={`${e.seq ?? "old"}-${i}`} className="rounded-lg border border-line p-4" data-testid="event-item">
                <p className="text-sm">
                  <span className={`mr-2 rounded border border-line px-1.5 py-0.5 text-xs font-medium ${CHIP[sev.tone]}`}>{sev.label}</span>
                  <span className="font-medium">{eventTitle(e)}</span>
                </p>
                <p className="mt-1 text-xs text-muted">{eventWhere(e)} · {new Date(e.at).toLocaleTimeString()}</p>
                <div className="mt-3 flex flex-wrap items-start gap-3">
                  {img(e.seq, "snapshot") && e.evidence.snapshot && <Picture src={img(e.seq, "snapshot")} label="Camera" />}
                  {img(e.seq, "screen") && e.evidence.screen && <Picture src={img(e.seq, "screen")} label="Screen" />}
                </div>
                {none && <p className="mt-2 text-xs text-muted">{none}</p>}
                {to !== null && playable && token && (
                  <button type="button" onClick={() => jump(e.phase, to)} className="mt-2 text-xs text-brand underline">Jump to this moment in the video</button>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {token && (
        <div className="mt-8">
          <h3 className="font-display text-lg font-semibold">Reference photo</h3>
          <div className="mt-2">
            <Picture src={fileUrl(`/api/interview/${id}/reference-photo`, token)} label="Taken before the interview" />
          </div>
        </div>
      )}
    </section>
  );
}
