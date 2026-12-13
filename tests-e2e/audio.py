"""Browser tests for Step 9B (sound check). One scenario per run, each with its own fake microphone file:
  python3 tests-e2e/make_audio.py /tmp        (once)
  python3 tests-e2e/audio.py muted|speech|voice_closed|voice_open
Needs the e2e backend (node tests-e2e/server.mjs) and `vite preview --port 4173`. The 'speech' is a synthetic stand-in
(a voice-like tone with syllable rhythm), and MediaPipe is a stand-in, so this tests the wiring and the thresholds on a
clean signal. It does NOT show how real people, real rooms or real speech behave."""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB, API = "http://localhost:4173", "http://localhost:5000"
UPLOADS = os.environ.get("E2E_UPLOADS", "/tmp/e2e-uploads")
SHOTS = os.environ.get("E2E_SHOTS", "/tmp/e2e-shots")
os.makedirs(SHOTS, exist_ok=True)
scenario = sys.argv[1] if len(sys.argv) > 1 else "speech"
fails = []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: fails.append(msg)

def call(method, path, token=None, body=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")

def row(iid): return call("GET", f"/__debug/interview/{iid}")[1]
def jpeg_ok(path):
    if not os.path.exists(path): return False
    d = open(path, "rb").read()
    return d[:3] == b"\xff\xd8\xff" and d[-2:] == b"\xff\xd9" and len(d) > 500

INIT = """
window.__surface = 'monitor';
navigator.mediaDevices.getDisplayMedia = async () => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  const g = c.getContext('2d'); let n = 0;
  setInterval(() => { g.fillStyle = '#123'; g.fillRect(0,0,1280,720); g.fillStyle = '#fff'; g.font = '48px sans-serif'; g.fillText('fake screen ' + (n++), 50, 100); }, 100);
  const s = c.captureStream(10); const t = s.getVideoTracks()[0]; const orig = t.getSettings.bind(t);
  t.getSettings = () => ({ ...orig(), displaySurface: window.__surface });
  window.__lastScreenTrack = t;
  return s;
};
window.__jaw = %JAW%;
const ok = () => ({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0 }, { categoryName: 'jawOpen', score: window.__jaw }] }],
  facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] });
window.__fakeVision = `export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const FaceLandmarker = { createFromOptions: async () => ({ detectForVideo: () => (${ok.toString()})() }) };
export const ObjectDetector = { createFromOptions: async () => ({ detectForVideo: () => ({ detections: [] }) }) };`;
window.SpeechRecognition = class { start() {} stop() {} abort() {} };
window.webkitSpeechRecognition = window.SpeechRecognition;
if (window.speechSynthesis) { window.speechSynthesis.speak = (u) => setTimeout(() => u.onend && u.onend(new Event('end')), 1200); window.speechSynthesis.cancel = () => {}; }
"""

AUDIO = {"muted": "muted.wav", "speech": "speech.wav", "voice_closed": "speech.wav", "voice_open": "speech.wav"}
JAW = {"voice_closed": 0.01, "voice_open": 0.4}

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-audio-capture=/tmp/{AUDIO[scenario]}"])
    status, body = call("POST", "/api/auth/register", body={"name": scenario, "email": f"{scenario}@example.com", "password": "Passw0rdOK", "role": "candidate"})
    token = body["token"]
    iid = call("POST", "/api/interview/start", token, {"role": "Backend Developer", "level": "mid", "count": 5})[1]["id"]
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, permissions=["camera", "microphone"])
    ctx.add_init_script(INIT.replace("%JAW%", str(JAW.get(scenario, 0.3))))
    ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', 'light');")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("**/cdn.jsdelivr.net/**vision_bundle.mjs", lambda r: r.fulfill(status=200, content_type="text/javascript", headers={"access-control-allow-origin": "*"}, body=pg.evaluate("window.__fakeVision")))
    pg.route("**/storage.googleapis.com/**", lambda r: r.abort())

    def answer_all():
        for i in range(5):
            pg.locator("fieldset label").filter(has_text=f"{'ABCD'[i % 4]} option {i + 1}").click()
            pg.get_by_role("button", name="Finish" if i == 4 else "Next").click()
            if i < 4: expect(pg.get_by_text(f"Question {i + 2} of 5")).to_be_visible()

    pg.goto(f"{WEB}/interview/{iid}/mcq")
    pg.get_by_test_id("consent-checkbox").check()
    pg.get_by_test_id("camera-start").click()
    expect(pg.get_by_text("Camera and microphone are on")).to_be_visible()
    pg.get_by_test_id("photo-take").click()
    expect(pg.get_by_role("img", name="Your reference photo")).to_be_visible()
    expect(pg.get_by_test_id("calibrate-start")).to_be_enabled(timeout=15000)   # the face model must be running first
    pg.get_by_test_id("calibrate-start").click()
    expect(pg.get_by_test_id("calibration")).to_be_visible()
    pass
    expect(pg.get_by_test_id("calibration-done")).to_be_visible(timeout=30000)
    expect(pg.get_by_test_id("calibration")).to_have_count(0)
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-ok")).to_be_visible()   # sharing is required: Start stays disabled without it

    if scenario == "muted":
        expect(pg.get_by_test_id("mic-muted")).to_be_visible(timeout=15000)
        check(True, "ready screen warns that no sound reaches the microphone (muted file)")
        pg.screenshot(path=f"{SHOTS}/ready_mic_muted.png", full_page=True)
    else:
        meter = pg.get_by_test_id("mic-meter")
        expect(meter).to_be_visible()
        check(pg.get_by_test_id("mic-muted").count() == 0, "ready screen shows the microphone meter, no muted warning")

    pg.get_by_test_id("start-button").click()
    expect(pg.get_by_role("timer")).to_be_visible()

    if scenario == "speech":
        found = None
        for _ in range(40):
            ev = [e for e in row(iid).get("events", []) if e["type"] == "speech_detected"]
            if ev: found = ev[0]; break
            time.sleep(1)
        check(found is not None, "MCQ round: sustained speech from the microphone became a speech_detected event")
        if found:
            check(found["source"] == "audio" and found["phase"] == "mcq" and found["severity"] == "warning", f"event is source audio, phase mcq, warning: {found['source']}/{found['phase']}/{found['severity']}")
            check(found["evidenceAllowed"] is True, "a camera picture is allowed for it")
            time.sleep(3)
            check(jpeg_ok(os.path.join(UPLOADS, "interviews", iid, "evidence", f"{found['seq']}-snapshot.jpg")), "the camera snapshot of that moment is saved")
            expect(pg.get_by_test_id("integrity-notice")).to_contain_text("Speech was heard") if pg.get_by_test_id("integrity-notice").count() else None
        pg.screenshot(path=f"{SHOTS}/mcq_speech_notice.png", full_page=True)
        answer_all()
    elif scenario == "muted":
        time.sleep(4)
        answer_all()
    else:
        answer_all()

    if scenario in ("speech", "muted"):
        expect(pg.get_by_test_id("evidence-view")).to_be_visible()
        time.sleep(3)
        r = row(iid)
        cov = (r.get("coverage") or {}).get("mcq", {}).get("audio")
        types = [e["type"] for e in r.get("events", [])]
        if scenario == "muted":
            check(cov and cov["status"] == "unavailable" and cov["samples"] == 0, f"muted microphone: the sound check reports 'unavailable': {cov}")
            check("speech_detected" not in types, f"no speech events from silence: {types}")
            expect(pg.get_by_test_id("integrity-level")).to_contain_text("The sound check was not available")
            check("not everything was checked" in pg.get_by_test_id("coverage-warning").inner_text().lower() or "not everything was checked" in pg.get_by_test_id("coverage-warning").inner_text(), "results warn that not everything was checked, so 'clean' is not misleading")
            check("Clean" in pg.get_by_test_id("integrity-level").inner_text(), "level is Clean (nothing noticed) but the warning is shown next to it")
        else:
            check(cov and cov["status"] == "on" and cov["samples"] > 50, f"coverage of the sound check reported as on: {cov}")
            expect(pg.get_by_test_id("integrity-level")).to_contain_text("The sound check ran for the whole round")
            check("Speech was heard during the multiple-choice round" in pg.get_by_test_id("evidence-view").inner_text(), "results list the speech event in plain words")
        expect(pg.get_by_test_id("recording-mcq")).to_contain_text("Recording complete", timeout=40000)
        check("No recording was saved" not in pg.get_by_test_id("recording-mcq").inner_text(), "a very short round still ends with its recording shown as complete (the page looks again for the last chunk)")
        pg.screenshot(path=f"{SHOTS}/results_audio_{scenario}.png", full_page=True)
    else:
        expect(pg.get_by_text("You passed the multiple-choice round")).to_be_visible()
        pg.get_by_role("link", name="Start the voice interview").click()
        expect(pg.get_by_text("are recorded during the interview")).to_be_visible()
        pg.get_by_role("button", name="Start the interview").click()
        expect(pg.get_by_text("Opening question for Backend Developer?")).to_be_visible(timeout=15000)
        check(True, "voice interview started")
        t_end = time.time() + 55
        closed = []
        while time.time() < t_end:
            closed = [e for e in row(iid).get("events", []) if e["type"] == "speech_mouth_closed"]
            if closed and scenario == "voice_closed": break
            time.sleep(1.5)
        r = row(iid)
        cov = (r.get("coverage") or {}).get("voice", {}).get("audio")
        if scenario == "voice_closed":
            check(len(closed) >= 1, "voice interview: speech while the (stand-in) mouth was closed became a speech_mouth_closed event")
            if closed:
                e = closed[0]
                check(e["source"] == "audio" and e["phase"] == "voice", f"event is source audio, phase voice")
                time.sleep(3)
                check(jpeg_ok(os.path.join(UPLOADS, "interviews", iid, "evidence", f"{e['seq']}-snapshot.jpg")), "the camera snapshot of that moment is saved")
        else:
            check(len(closed) == 0, f"voice interview: the same speech with the mouth OPEN gives no speech_mouth_closed event (jaw 0.4) ({len(closed)} found)")
            check(not any(e["type"] == "speech_detected" and e["phase"] == "voice" for e in r.get("events", [])), "speech_detected is never recorded in the voice phase")
        pg.screenshot(path=f"{SHOTS}/voice_{scenario}.png", full_page=True)
    check(not errors, "no page errors: " + "; ".join(errors))
    ctx.close(); browser.close()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
