# Smart Interview AI (FYP)

Local-only development. No cloud resources until the final deployment phase.

## Run
1. `docker compose up -d`            (MongoDB on :27017)
2. backend:     `cd backend && cp .env.example .env && npm i && npm run dev`   (Node 20.6+)
3. ai-service:  `cd ai-service && python -m venv venv && venv\Scripts\activate` (Linux/Mac: `source venv/bin/activate`)
                `pip install -r requirements.txt && cp .env.example .env && uvicorn app.main:app --reload --port 8000`
4. frontend:    `cd frontend && cp .env.example .env && npm i && npm run dev`

Edit `backend/.env`: set JWT_SECRET to 32+ random chars.
AI runs in `LLM_MODE=mock` by default (zero quota). Switch to `groq` only when testing real output.

## Auth (Step 2)
- `POST /api/auth/register` `{name,email,password,role}` role = candidate | recruiter
- `POST /api/auth/login` `{email,password}`
- `GET /api/auth/me` (Bearer token)
- Backend tests: `cd backend && npm test` (no MongoDB needed)

## AI service endpoints (Step 4)
All run in mock mode by default (`LLM_MODE=mock`): no API calls, no quota. Level is `junior`, `mid` or `senior`.
- `POST /generate-mcq` `{role, level, count=10, exclude=[]}` -> `{questions:[{question, options[4], correct_index, explanation}]}`.
  The backend must strip `correct_index` and `explanation` before sending questions to the candidate.
- `POST /generate-question` `{role, level, question_number, previous_question, previous_answer, resume_summary}` -> `{question, type}`.
  `type` is `opening`, `follow_up` or `clarify` (answer under 5 words; no AI call). After question 1, send `previous_answer` (empty string for silence).
- `POST /evaluate-answer` `{role, level, question, answer, pauses:{initial_pause_s, mid_pauses_s[]}}` -> `{technical, communication, confidence, overall, feedback}` (0-10). An empty answer scores 0 with no AI call.
- `POST /generate-from-resume` `{role, level, resume_text, count=5}` -> `{questions:[{question, focus}]}`
- `POST /generate-roadmap` `{role, level, scores, mcq_percent, weak_areas, feedback}` -> `{summary, weeks:[4 x {week, focus, goals[], practice[]}]}`

Errors: `422` invalid input, `502 bad_ai_output` (AI reply failed validation twice), `503 ai_busy` (rate limit or outage; has `retry_after`).
Tests: `cd ai-service && python -m pytest`

## MCQ phase (Step 5)
Candidate-only endpoints (Bearer token). The server keeps the clock and the answer key; the browser only gets questions without answers.
- `POST /api/interview/start` `{role, level, count}` (count 3-15) -> first question. Calls the AI service. One unfinished interview per candidate (409 with `interviewId`).
- `GET /api/interview/:id` -> current question with `remainingMs`, or the result once finished. Refreshing never gives extra time.
- `POST /api/interview/:id/mcq/answer` `{questionIndex, selectedIndex | null}` -> next question or the result. `null` means no answer.
- `GET /api/interview/history` -> the candidate's interviews.
Rules: 30 seconds per question (`MCQ_SECONDS`, 5-120, default 30) plus 2 seconds network grace; an unanswered question is marked timed out by the server. 60% or more passes (`mcq_passed`, next phase = voice interview). Below 60% the interview ends with verdict `Reject` (`rejected`).
Practice interviews show the answer key only after the round ends.
Errors: `409 stale_question` (old or repeated answer, includes the current state), `502 ai_bad_response`, `503 ai_unavailable`.
Tests: `cd backend && npm test`

## Voice interview (Step 6, backend)
Phase 2 of an interview. Candidate-only. Only available after the MCQ round was passed (60% or more).
- `POST /api/interview/:id/voice/start` -> asks the AI service for question 1. Calling it again resumes without another AI call.
- `POST /api/interview/:id/voice/answer` `{turnIndex, answer, pauses:{initialPauseMs, midPausesMs[]}}` -> scores the answer and writes the next question from it (both AI calls run together). The last answer finishes the interview.
- `GET /api/interview/:id` and `GET /api/interview/history` now cover both phases.
Statuses: `mcq_in_progress`, `mcq_passed`, `rejected`, `interview_in_progress`, `completed`, `abandoned` (no activity for `INTERVIEW_IDLE_MINUTES`, default 30).
Settings: `INTERVIEW_QUESTIONS` (3-10, default 5), `INTERVIEW_IDLE_MINUTES` (5-240, default 30).
Pause rules: initial pause is "long" above 5 s; mid-answer pauses of 3 s or more are logged. The server caps pause data by the time that really passed. If the AI fails nothing is stored, so the same answer can be sent again.
Errors: `409 mcq_not_passed | stale_turn | interview_abandoned | already_completed | interview_in_progress`, `502 ai_bad_response`, `503 ai_unavailable`.

## Voice interview (Step 6, frontend)
Page: `/interview/:id/voice` (candidates only). The MCQ result page links to it after a pass.
- Needs Google Chrome or Microsoft Edge (Web Speech API), a camera and a microphone. Speech recognition needs an internet connection.
- Flow: turn on camera and microphone -> start -> each question is shown (and read aloud if switched on) -> the microphone listens -> "Done answering" or "Skip this question".
- There is no text box: an answer can only come from the microphone. The camera is shown during the interview but is not recorded yet (Step 9).
- Pause tracking (`src/utils/pauseTracker.js`): a message appears after 5 s of silence before answering, and after 3 s of silence mid-answer. All pauses are sent with the answer and shown in the results.
- Refreshing during an interview asks the candidate to continue; the same question comes back and the answer starts again.
- An answer ends by itself after 3 minutes or 3800 characters.
- Tests: `cd frontend && npm test` (pause tracker). `cd backend && npm test` covers the server side.

## Gaze tracking (Step 7)
The camera that is already on for the voice interview is also used to notice when the candidate looks away.
- MediaPipe Face Landmarker (`@mediapipe/tasks-vision` 1.2.2, Apache-2.0) is loaded **from a CDN in the browser** (`src/utils/mediapipe.js`). Nothing is installed. The model runs on the candidate's computer: no camera pictures are uploaded, only a note of when something was noticed.
- About every 2 seconds the image is checked (`src/hooks/useGazeTracker.js`). The decision logic is plain arithmetic in `src/utils/gaze.js` (tested with `npm test`).
- Events: `looking_away` (head turned more than 30 degrees, tilted more than 25, or eyes pointing far to a side or up/down), `no_face` (nobody in view), `multiple_faces` (more than one face in view). An event needs **two checks in a row**, so a glance or a blink is ignored.
- The ready screen learns how the candidate normally sits (their last few normal checks), so a slightly turned posture is not punished.
- Each answer carries the events from its question: `gaze: {status, samples, faceSamples, events:[{type, atMs, durationMs}]}`. The server caps them by the time that really passed, stores a timestamp and the question, and summarises at the end (`on`, `partial` or `unavailable`).
- **If MediaPipe cannot load or stops working, the interview carries on.** The data then says `unavailable` (with a reason), so "nothing was checked" is never mistaken for "nothing was noticed".
- The limits (30 / 25 / 0.45 / 0.5) are starting values and have **not been tuned on real people**. Change them in `CONFIG` in `src/utils/gaze.js` if honest candidates are flagged or obvious look-aways are missed.
- To check the real model on your computer: open the interview in Chrome, turn the camera on, and the line under the camera should say "Gaze check: on". Look to the side for about 6 seconds, finish the answer, and the results should list "Looked away from the screen".

## Anti-cheating, layer 1 (Step 8)
Rule-based checks in the browser, active only while a question is on screen (MCQ round and voice interview, not the ready screen or the results).
- **Watched:** tab switch (`visibilitychange`), window blur (held back 200 ms, so a quick focus flicker is ignored), copy, cut, paste and right-click. Copy, cut, paste and right-click are blocked.
- A tab switch also blurs the window; that is **one** incident (`src/utils/guard.js`), and the server also merges reports less than 1.5 s apart.
- **Counts as a warning:** tab switch, window blur, copy, cut, paste. **Right-click** is blocked and logged but does not count (people do it by habit). To change this, edit `COUNTED_VIOLATION_TYPES` in `backend/src/constants.js`.
- **Changed in Step 9A:** automatic submission is now OFF by default (`AUTO_SUBMIT_AFTER_VIOLATIONS=0`). Set 1-10 to turn this old rule back on. Violations are kept as evidence instead (see below). With the rule on: after that many warnings ( counted over the whole interview, both phases) the server **submits the interview automatically**: an MCQ round becomes `rejected`, a voice interview becomes `completed` with what was answered so far scored. Both get verdict `Reject`, reason `auto_submitted`, and `autoSubmitted: true`.
- The candidate sees "Warning 2 of 3" before the last one, and the full log (type, question number, whether it counted) in the results.
- `POST /api/interview/:id/violations` `{type, agoMs?}` -> `{recorded, counted, count, limit, autoSubmitted, state?}`. The server works out the phase and question number itself and records its own timestamp. Reports that fail because of the network are retried by the browser.
- `GET /api/interview/:id` and `/history` now include `autoSubmitted` and `violations`.
- Limits: this is a deterrent, not a lock. Someone who knows how can disable browser scripts, use a second device, or look at a phone. The camera checks (Step 7) and the recording (Step 9) cover some of that.

## Evidence instead of auto-submit (Step 9A, backend part)
Nothing rejects a candidate automatically any more. Everything noticed goes into one timeline and the human who reads the report decides.
- **One event list** (`interview.events`): `type`, `source` (browser | gaze | audio | object | environment), `severity` (info | warning | serious), server `at`, `phase`, `questionNumber`, `videoOffsetMs` (position in the recording), and evidence ids (camera snapshot, screen capture). The server sets source, severity, phase, question and time from the type; the browser only says what it saw. Types and severities: `EVENT_TYPES` in `backend/src/constants.js`.
- `POST /api/interview/:id/events` `{type, agoMs?, videoOffsetMs?}` for `looking_away`, `no_face`, `multiple_faces`, `screen_share_stopped`. Layer 1 types still use `/violations` (which also accepts `videoOffsetMs`). Both answer with `eventSeq`, `evidenceAllowed`, `evidenceNote`. Gaze events never count as strikes.
- **Evidence limits:** one picture per event type per 10 s (`rate_limited`), at most `MAX_EVIDENCE_PER_INTERVIEW` (60) pictures per interview (`cap_reached`). Events past a limit are still logged, only without pictures. At most 200 events.
- **Integrity level** (`GET /api/interview/:id`, `/history`): `clean`, `needs_review`, `high_concern`. Points: warning 1, serious 3, info 0. `INTEGRITY_REVIEW_POINTS` (2) and `INTEGRITY_HIGH_POINTS` (6) set the levels. It is a hint for a person, not a verdict. The full `timeline` is sent once the interview is over. Old interviews (before 9A) get their Step 7 gaze events and Step 8 violations merged into the timeline.
- **Coverage:** `integrity.coverage.mcq|voice.status` is `on`, `partial`, `unavailable` or `unknown`. An empty timeline with `unknown` or `unavailable` coverage does NOT mean clean: the checks did not run.
- **Ready screen:** `POST /api/interview/start` now creates the interview in a ready state (no question is sent, no clock). `POST /:id/mcq/begin` `{consent: {version, accepted: true, choices: {video, audio, snapshots: true, screenCapture}}}` stores the consent (version, server time, choices) and only then starts the clock. Pressing Start twice changes nothing. A ready interview nobody starts is closed (`abandoned`) after `INTERVIEW_IDLE_MINUTES`. Wrong consent version: `400 consent_outdated`.
- **Option shuffle** (`SHUFFLE_MCQ_OPTIONS`, default true): the four options are shuffled once per interview, per question, and stored in that order, so the answer key always matches what the candidate sees.
- `POST /:id/mcq/answer` accepts an optional `coverage {status, samples, faceSamples}` for the camera checks during that question.
- Not done yet in 9A: the ready-screen UI, recording and snapshots in the browser, the results view (see the frontend parts).

## Stored files: photos, evidence, video (Step 9A, part 1B)
Everything is saved on the local disk under `backend/uploads/` (git-ignored) through one storage layer (`services/storage`, `STORAGE_DRIVER=local`). Step 15 adds a Cloudinary driver with the same functions. Nothing is a public URL: there is no static route, and every download needs a login token or a short link token.
- **Who:** only the candidate who owns the interview can upload or open files. The rule is one function (`services/access.js`); Step 11/12 adds the recruiter of the session.
- **Checks:** files are checked by their signature, not by name or Content-Type: JPEG must start `FF D8 FF` and end `FF D9`, the first video chunk must start with the WebM header. Images up to 1 MB, video chunks up to 2 MB, a recording up to `MAX_RECORDING_MB` (200) per phase. Video chunks also carry a SHA-256 that the server recomputes.
- `PUT /api/interview/:id/reference-photo` (JPEG, only on the ready screen, a retake is allowed). When `REQUIRE_REFERENCE_PHOTO=true` (default) `mcq/begin` answers `409 reference_photo_required` without it. The photo is for a person to compare by eye; there is no face recognition.
- `PUT /api/interview/:id/events/:seq/evidence/snapshot|screen` (JPEG). Only for an event whose `evidenceAllowed` is true (see the limits above), within 5 minutes of the event, once per slot (the same bytes again is accepted as a retry, different bytes give `409 already_attached`). `screen` needs the screen-capture choice in the stored consent (`403 screen_capture_not_consented`).
- `PUT /api/interview/:id/recording/mcq|voice/chunks/:seq` raw bytes, headers `X-Recording-Mime` (`video/webm` or with codecs) and `X-Chunk-Sha256`. One recording per phase. The phase must have started. A checksum mismatch gives `400 checksum_mismatch` (send again). The same number with the same bytes is a safe retry; the same number with other bytes is `409 chunk_conflict`.
- `POST .../recording/:phase/finish` `{chunkCount, durationMs}` -> `{status, received, missing}`. Missing chunk numbers are flagged as gaps (`incomplete`); the browser may still send them and finish again. `complete` is final.
- `GET .../recording/:phase` (info), `GET .../recording/:phase/video` (the chunks joined in order, Range supported). Note: a recording is a set of MediaRecorder chunks joined together, so the player may not show a total length or allow smooth seeking.
- **Link tokens:** `<img>` and `<video>` cannot send a header, so `GET /api/interview/:id/files-token` gives a token valid 5 minutes for that one interview and user; add `?ft=TOKEN` to the file URL. It is signed with a different key than the login token, so one cannot be used as the other, and it cannot be used for uploads or for the rest of the API.
- **Retention:** files older than `EVIDENCE_RETENTION_DAYS` (30, counted from when the interview was created) are deleted by a job that runs when the server starts and then every 24 hours, or by hand with `npm run purge` (in `backend`). The events stay (type, time, question), the pictures, reference photo and video go; events then say `evidenceNote: "purged"`.
- Not tested: real MongoDB, large real recordings, and the browser side of all this (next parts).

## Ready screen before the multiple-choice round (Step 9A, part 1C)
`/interview/:id/mcq` now shows a ready screen first. The question and the timer start only when the candidate presses Start (the server starts the clock, so time spent on this screen costs nothing).
1. **Read and agree:** what is recorded, who can see it (practice: only the candidate), how long it is kept (`retentionDays` from the server), what happens when something is noticed, the rules, and a required tick-box. The text and its version are in `frontend/src/utils/consent.js` (`CONSENT_TEXT_VERSION` must equal the server's `CONSENT_VERSION`; if they differ the page asks for a refresh).
2. **Camera and microphone** (required).
3. **Screen share** (optional in practice mode). Uses `getDisplayMedia` and checks `displaySurface === "monitor"`. A window or tab is refused and the candidate is asked to share the entire screen or continue without. A test screenshot is taken right away, so the consent never promises screen pictures that cannot be taken. If the browser does not report the surface, the page says it could not verify.
4. **Reference photo** (JPEG, uploaded to the server).
5. **Start**, which stays disabled and lists what is missing. The face check is calibrated at this moment.
- The camera, microphone and screen share live in `context/MediaContext.jsx`, so they stay on from the multiple-choice round into the voice interview and are switched off when the candidate leaves the interview pages or fails the round.
- Warning texts no longer promise an automatic submission unless the server has a limit above 0 (`utils/integrityText.js`).
- Browser test with a fake camera and a fake screen share: `tests-e2e/ready_screen.py` (needs `node tests-e2e/server.mjs` on port 5000 and `vite preview --port 4173`).
- Not done in this part: the face check and snapshots are not yet sent from the multiple-choice round, and nothing is recorded yet (next part).

## Recording, evidence and the face check in both rounds (Step 9A, part 1D)
`hooks/useInterviewWatch.js` puts everything that watches one round in one place; the multiple-choice page and the voice page both use it.
- **Recording** (`hooks/useRecorder.js`): MediaRecorder on the camera and microphone stream, one recording per phase, 640x480 at about 400 kbps, a chunk every 5 seconds. It tries `video/webm;codecs=vp9,opus`, then `vp8,opus`, then plain `video/webm`. If MediaRecorder or WebM is missing the badge says so and the interview goes on without a recording. Each chunk is sent with its SHA-256, one at a time and in order (`utils/uploadQueue.js`). Network errors, busy-server errors and checksum errors are retried with growing waits; a chunk the server refuses for good is dropped and counted. At most 40 chunks (about 10 MB) wait in memory; beyond that the oldest waiting chunk is dropped. When the round ends the recorder stops, the queue is emptied (up to 20 s), and the browser sends `finish` with the number of chunks it made, so the server flags every missing one. A small badge tells the candidate that recording is on and warns if the upload falls behind.
- **Evidence at every event**: the moment something is noticed the browser takes a camera snapshot (640 px wide JPEG) and, if the screen is shared, a screenshot (1280 px). It prefers `ImageCapture.grabFrame()` (works while the tab is hidden) and falls back to a hidden video and canvas. The pictures are uploaded only if the server says a picture is allowed for that event (rate limit and cap); otherwise they are thrown away. Uploads are retried a few times. The event itself is always saved first, so a failed picture never hides an event.
- **Recording position**: each event carries `videoOffsetMs`, the time since the recording of that phase began, moved back by how long ago the event started.
- **Face check live**: `GazeMonitor.onConfirm` tells the page at the check that turns a spell (looking away, no face, more than one face) into an event, not when the spell ends, so the picture shows the candidate still looking away. The event is sent to `POST /events`. The older per-answer gaze summary of the voice round is still sent and is merged without double counting.
- **Multiple-choice round**: the face check runs from the first question. After each question the browser sends `coverage` (`on` or `unavailable`, number of checks, number with a face). `unavailable` is different from "nothing noticed".
- **Screen share stopped**: if the candidate stops sharing during a round, `screen_share_stopped` (serious) is recorded with a camera snapshot.
- **Browser test with a fake camera, a fake screen share and a stand-in for MediaPipe**: `tests-e2e/recording_evidence.py` (also `ready_screen.py`). Start `E2E_UPLOADS=/tmp/e2e-uploads node tests-e2e/server.mjs` (port 5000, in-memory database) and `vite preview --port 4173` in `frontend`, then run the Python script.
- **Not tested**: the real MediaPipe models (only the wiring, with a stand-in), real people, a real screen-share picker, a real microphone, long recordings, slow or broken networks in a real browser, and the voice round's recording (only its ready page is checked in the browser). If a candidate closes the tab mid-round the recording stays `recording` (no `finish`), which the report should show as unfinished.

## Evidence view in the results (Step 9A, part 1E)
At the end of the multiple-choice round and of the voice interview the candidate (practice mode) sees `What was recorded and noticed` (`components/EvidenceView.jsx`), below the answer review:
- **Integrity level** (Clean, Needs review, High concern) with the sentence that it is not a verdict, and **how much was checked** per round (face check on, partial, unavailable, or unknown). When part of an interview was not checked, a note says that "nothing noticed" does not mean "nothing happened". An empty event list is never shown as proof.
- **Recordings** per round, with the status (complete, incomplete with the number of missing parts, not finished, none, or deleted) and a player. The status is checked again every 3 seconds while the recorder is still sending its last chunks.
- **Events** in time order: severity (Note, Warning, Serious), a plain sentence, round, question and position in the video, the camera picture and the screenshot, or the reason there is no picture (rate limit, cap, deleted, or the upload failed), and a button that jumps to a few seconds before the event in the video. Seeking may be rough because the video is saved in small parts.
- **Reference photo**.
- Pictures and video load with a short link token (renewed every 4 minutes), never from a public address. Text for the sentences and wording rules are in `utils/evidenceView.js`.
- The dashboard text now follows the real setting (no promise of automatic submission when the limit is 0) and shows `Integrity: Needs review` or `High concern` next to an interview when it applies.
- When recruiter sessions arrive (Step 11), this view stays for practice mode; in a session the candidate does not see the answer review, and the recruiter sees the same evidence in the report (Step 12).

### Browser tests for Step 9A (all with a fake camera, a fake screen share, and a stand-in for MediaPipe)
`tests-e2e/ready_screen.py` and `tests-e2e/recording_evidence.py` (see the commands in the parts above). Together they check: the ready screen, consent, the whole-screen rule, the reference photo, the clock starting at Start, recording and chunk upload, evidence pictures at 5 kinds of events, the rate limit, live face events, coverage, playback of the joined recording, the hand-over to the voice page, and the results page in light, dark and phone size (screenshots go to `E2E_SHOTS`, default `/tmp/e2e-shots`).

## Step 9A: what was NOT tested (be upfront)
Real MongoDB; the real MediaPipe models (only the wiring, with a stand-in); real people, a real screen-share picker and a real microphone; long recordings and bad networks in a real browser; the voice round's recording and results in a browser (only its ready page); accuracy and thresholds of every automatic check (untuned: expect false alarms). Detection of a second voice, a phone, other people and the camera being covered is planned for Part 2 and Part 3.

## Sound check (Step 9B, Part 2)
The microphone of the interview stream is analysed **in the browser** only as loudness and share of energy in the voice range (300-3400 Hz). No words are understood, no voice is identified, and the analysis itself stores no sound (the recording of the interview is separate and already covered by the consent). Consent text version is now `2026-12-v2` (server and `frontend/src/utils/consent.js` must match).
- **Multiple-choice round:** about 3 seconds of speech within one episode gives the event `speech_detected` (source audio, warning).
- **Voice interview:** one unbroken burst of speech of 2 seconds or more, while the candidate's **own mouth was closed**, gives `speech_mouth_closed` (source audio, warning). The mouth state comes from the face check (blendshape `jawOpen` below 0.08 at EVERY check in the window, exactly one face). While someone speaks the mouth is looked at about twice a second instead of every 2 seconds; these extra looks never feed the looking-away rules. One open mouth in the window means "the candidate may be the speaker": no event. A missing face or too few looks means "unknown": no event.
- The server refuses `speech_detected` in the voice phase and `speech_mouth_closed` in the multiple-choice phase (`409 wrong_phase`).
- **How it avoids false alarms** (`utils/voiceActivity.js`): a frame counts as speech only if it is louder than the background (3 times) AND mostly in the voice band AND the loudness varies like speech (steady noise such as a fan does not count; the background level is learned only from steady frames, so speech cannot raise it); a burst needs 300 ms to start and 500 ms of quiet to end; after an event the same kind is held back for 15 seconds; while the page reads a question aloud, and 1.5 s after, nothing is counted (the microphone would hear it). The ready screen has a microphone meter and warns when only silence arrives.
- **Coverage:** the browser reports the sound check coverage per round (`POST /api/interview/:id/coverage`, every 20 s and when the round ends). `integrity.coverage.audio.mcq|voice` is `on`, `partial` (mostly the page's own voice), `unavailable` (silence only, no microphone, or no AudioContext) or `unknown` (never reported). The results say so, and warn next to "Clean" when part was not checked.
- **What it cannot do (be upfront):** it cannot tell two voices apart or know whose voice it is (that needs a heavy model on a server); a TV or music with speech, a notification sound or a very quiet helper can fool it or be missed; a quiet speaker can be missed; thresholds in `AUDIO_CONFIG` are untuned. A MediaPipe AudioClassifier (speech vs other sounds) was NOT added: it needs the CDN and could not be tested here.
- **Browser tests** (`tests-e2e/audio.py muted|speech|voice_closed|voice_open`, with `tests-e2e/make_audio.py` writing synthetic microphone files): a muted microphone is reported as unavailable and the results warn; synthetic speech in the multiple-choice round gives one event with a camera picture; in the voice interview the same speech with a closed (stand-in) mouth gives `speech_mouth_closed`, with an open mouth it gives none. The speech is a **synthetic stand-in** and MediaPipe is a stand-in: real people and rooms are not tested.

## Objects, camera health and setup checks (Step 9C, Part 3)
Consent text version is now `2026-12-v3` (server `CONSENT_VERSION` and `frontend/src/utils/consent.js` must match). All of these run **in the browser**; nothing is sent to a server for analysis.
- **Object check** (`utils/objects.js`, `hooks/useObjectWatch.js`): MediaPipe ObjectDetector (EfficientDet-Lite0, COCO labels `cell phone`, `person`, `laptop`, `book`; loaded from the same CDN and model host as the face tracker) looks every 3 seconds. An event needs **two looks in a row**: `phone_visible` (serious), `second_person_visible` (serious; needs two people each covering at least 2% of the picture, because one person is the candidate), `laptop_visible` (warning), `book_visible` (a note with no weight, because a shelf behind the candidate triggers it). Minimum scores: phone 0.55, others 0.6. Same kind held back for 20 s after an event. A failed look says nothing either way; three failed looks in a row mark the check `unavailable`.
- **Camera health** (`utils/cameraHealth.js`, `hooks/useCameraHealth.js`): a 32x24 copy of the picture every 2 seconds. `camera_covered` (serious): dark (average below 25) or bright (above 235) AND flat (spread below 6) for 3 looks in a row. `camera_frozen` (warning): no change at all (below 0.3 per pixel) for 5 looks in a row. A covered lens is not also reported as frozen.
- **Setup checks** (`utils/environment.js`, `hooks/useEnvironment.js`): `virtual_camera` (warning) when the camera's name looks like virtual camera software (OBS, ManyCam, Snap Camera, DroidCam, NVIDIA Broadcast and others). The name is kept with the event (`detail`, at most 80 characters, only for this type). It is easy to bypass by renaming the device, so a missing hit proves nothing. `second_monitor` (warning) from `screen.isExtended` (Chrome), at the start of a round and when a second screen is connected later. `fullscreen_exit` (warning) when a round is running and the page leaves fullscreen; a banner with a "Return to fullscreen" button appears. The page asks for fullscreen when Start is pressed (a click is required); if the browser refuses, the interview goes on. The ready screen shows notes about a second screen or virtual camera before Start.
- **Coverage with percentages:** `POST /api/interview/:id/coverage` now takes `check` = `audio`, `objects` or `camera` and an optional `expected` (how many looks there should have been). `integrity.coverage.objects|camera.mcq|voice` is `{status, samples, expected}`; the results say for example "ran for the whole round (94% of the looks)". `on` needs at least 80% of the expected looks.
- **Hints** (`integrity.hints`, shown as "Patterns worth a look"; they are not events and have no weight in the level): several correct answers given within 2.5 seconds of the question appearing (3 or more), and the same event repeated 4 or more times (looking away, no face, tab switch, window blur, speech, fullscreen exit).
- **Not built:** a "looking down repeatedly" pattern (the sign of the head and eye angles was never checked against a real face, so a direction would be a guess); a "reading from a script" hint for the voice interview (weak evidence, easy to get wrong); the MediaPipe AudioClassifier (see Part 2).
- **Browser tests:** `tests-e2e/environment.py checks|covered|frozen` (with `make_video.py` and `make_audio.py` for the fake camera and microphone files). The object detector, fullscreen, the second screen and the camera name are stand-ins set by the test, so the WIRING and the rules are tested (phone and two people become events after two looks, one look does not, leaving fullscreen shows the banner, a dark file gives `camera_covered`, a still file gives `camera_frozen`). **How well the real model sees real objects, and which camera names real devices have, was not tested.**

## Required screen sharing, diagnostics and personal face-check calibration
- **Screen sharing is now required** before the multiple-choice round (`REQUIRE_SCREEN_SHARE=true`, the default; `false` only for development). The ready screen keeps Start disabled until the WHOLE screen is shared and a test screenshot worked (a window or tab is refused and there is no way around it). The server also refuses `POST /mcq/begin` without `screenCapture: true` in the consent (`409 screen_share_required`) and refuses `voice/start` for an interview whose consent lacks it. The voice screen asks for the share again if it is no longer on (for example after a page reload), and a banner with a "Share my whole screen" button appears if the share stops during a round. The server can only see the candidate's statement, but it refuses to store a screen picture without that statement.
- **Every automatic check is now visible** to the candidate: "Face check / Object check / Camera check / Sound check: on / getting ready / NOT working (reason)". A model that cannot load shows the real error text.
- **Diagnostics page** `/diagnostics` ("Check your setup" on the dashboard): live camera picture with boxes around what the object model sees and its score (not mirrored), the real face numbers (head turn, tilt, eye direction, mouth, with the limits and which one says "AWAY"), the best score ever seen per object label, camera brightness/detail/change, sound level/voice-band share/variation/background, camera name, second screen, and a "Copy report" button. Nothing is saved or sent.
- **Object thresholds were loosened** (the first values were guesses): minimum score phone 0.35, person 0.45, laptop 0.45, book 0.5 (was 0.55 / 0.6 / 0.6 / 0.6), a person needs 1% of the picture, looks every 2 seconds. Look at the diagnostics page to see real scores, then these can be tuned.
- **Personal face-check calibration** (`components/GazeCalibration.jsx`, `buildProfile` in `utils/gaze.js`): the candidate looks at five dots (centre, left, right, top, bottom) on the ready screen. The head and eye measurements taken meanwhile give personal limits for "looking away": the furthest point of the candidate's own screen times 1.35 plus a margin, never looser than the defaults (30 degrees turn, 25 tilt, 0.45 / 0.5 eyes) and never stricter than a minimum (12, 10, 0.18, 0.18). It is required when the face check is running and is skipped when it is not available. The profile is kept for both rounds.
- **Bug fixed:** something already true before the round started (a covered lens, a phone in view, someone talking) was announced on the ready screen, where nothing is recorded, and then never again. All monitors now re-announce ongoing conditions when a round starts.
- **Honest status:** the calibration, the new thresholds and the diagnostics were tested with stand-ins only. How they behave on a real face and a real room is exactly what the diagnostics page is for.

## Resume upload and parsing (Step 10)
A candidate can upload a resume (PDF) on the dashboard. It shapes the voice interview when the candidate chooses so.
- **Endpoints** (candidate only): `POST /api/interview/parse-resume` (multipart form, file field `resume`), `GET /api/interview/resume`, `DELETE /api/interview/resume`. `POST /api/interview/start` accepts `useResume: true` (`409 no_resume` if there is none). The earlier plan listed `POST /api/interview/save`: it is not needed, because every part of an interview is saved as it happens.
- **Checks on the upload:** the file must start with `%PDF-` (the name and the Content-Type say nothing), at most `MAX_RESUME_MB` (5), at most `MAX_RESUME_PAGES` (10) pages, and must contain real text (a scanned PDF has none: `422 no_text_found`). Memory only, one file, 20 uploads per hour per address. Error codes: `no_file`, `not_a_pdf`, `file_too_large`, `too_many_pages`, `no_text_found`, `unreadable_pdf`, `parse_timeout`.
- **A bad PDF cannot hurt the server.** The PDF library (an old pdf.js) can raise errors that nobody catches, and in Node that stops the whole process. So every PDF is read in a **separate process** (`services/pdfWorker.js`) with a memory limit and a 15 second limit; the process is killed when it is done or late. The first read in a fresh process sometimes failed with "bad XRef entry" on a valid file, so a failed read is tried once more. (A worker thread was tried first and behaved the same way, so a process is used.)
- **What is kept:** one resume per candidate (a new upload replaces it): a short summary (at most 1500 characters), the skills found from a fixed list of well-known ones, the page and character counts, the file name and the date. **Not kept:** the PDF file and the full text. The summary has email addresses, links, phone numbers and a first line that looks like a name replaced by `[email]`, `[link]`, `[phone]`, `[name]` (best effort: it cannot find every address or name). It is deleted by the candidate with Delete, or by the retention job after `RESUME_RETENTION_DAYS` (90).
- **Use in the interview:** when the interview was started with the resume, the first voice question comes from `/generate-from-resume` (something specific on the resume) and every follow-up question receives the summary as `resume_summary`. The consent text (version `2026-12-v4`, server and `frontend/src/utils/consent.js`) says that the summary goes to the AI service. Resume text is untrusted: the AI prompts fence it so instructions inside it are not followed.
- **Tests:** backend 191 (including real PDFs built by `backend/testing/makePdf.js`: a normal resume, several pages, no text, too many pages, garbage, HTML or a zip renamed to .pdf, oversize, wrong person, replace, delete, AI failures, retention) and frontend 136; browser test `tests-e2e/resume.py` (run `node tests-e2e/make_pdf.mjs /tmp` first).
- **Not tested:** real resumes in many layouts (two columns, tables, non-English text, fonts that give broken text), PDFs produced by Word, Google Docs or LaTeX (only simple generated PDFs were used), and the real AI service with a resume. Skill detection is a fixed word list, so skills not on it are not shown.
