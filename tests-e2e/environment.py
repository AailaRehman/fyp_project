"""Browser tests for Step 9C. One scenario per run:
  python3 tests-e2e/make_audio.py /tmp; python3 tests-e2e/make_video.py /tmp      (once)
  python3 tests-e2e/environment.py checks|covered|frozen
Needs the e2e backend (node tests-e2e/server.mjs) and `vite preview --port 4173`.
Stand-ins: MediaPipe's object detector (answers are set by the test), fullscreen, second screen and the camera's name.
So this tests the WIRING and the rules, not how well a real model sees real objects."""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB, API = "http://localhost:4173", "http://localhost:5000"
UPLOADS = os.environ.get("E2E_UPLOADS", "/tmp/e2e-uploads")
SHOTS = os.environ.get("E2E_SHOTS", "/tmp/e2e-shots")
os.makedirs(SHOTS, exist_ok=True)
scenario = sys.argv[1] if len(sys.argv) > 1 else "checks"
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

def wait_event(iid, type_, seconds):
    for _ in range(int(seconds * 2)):
        ev = [e for e in row(iid).get("events", []) if e["type"] == type_]
        if ev: return ev[0]
        time.sleep(0.5)
    return None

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
const ok = () => ({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0 }, { categoryName: 'jawOpen', score: 0.3 }] }],
  facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] });
window.__fakeVision = `export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const FaceLandmarker = { createFromOptions: async () => ({ detectForVideo: () => (${ok.toString()})() }) };
export const ObjectDetector = { createFromOptions: async () => ({ detectForVideo: () => window.__objects || { detections: [] } }) };`;
%STUBS%
"""
STUBS_CHECKS = """
let fs = null;
Object.defineProperty(document, 'fullscreenEnabled', { get: () => true });
Object.defineProperty(document, 'fullscreenElement', { get: () => fs, configurable: true });
Element.prototype.requestFullscreen = function () { fs = this; setTimeout(() => document.dispatchEvent(new Event('fullscreenchange')), 0); return Promise.resolve(); };
document.exitFullscreen = function () { fs = null; setTimeout(() => document.dispatchEvent(new Event('fullscreenchange')), 0); return Promise.resolve(); };
window.__leaveFs = () => { fs = null; document.dispatchEvent(new Event('fullscreenchange')); };
Object.defineProperty(window.screen, 'isExtended', { get: () => true, configurable: true });
Object.defineProperty(MediaStreamTrack.prototype, 'label', { get() { return this.kind === 'video' ? 'OBS Virtual Camera' : 'Fake Microphone'; }, configurable: true });
const phone = { detections: [{ categories: [{ categoryName: 'cell phone', score: 0.9 }], boundingBox: { originX: 10, originY: 10, width: 80, height: 120 } }] };
const two = { detections: [0, 1].map((i) => ({ categories: [{ categoryName: 'person', score: 0.9 }], boundingBox: { originX: i * 300, originY: 0, width: 280, height: 400 } })) };
window.__show = (what) => { window.__objects = what === 'phone' ? phone : what === 'two' ? two : { detections: [] }; };
"""
VIDEO = {"checks": None, "covered": "dark.y4m", "frozen": "still.y4m"}

with sync_playwright() as p:
    args = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-file-for-fake-audio-capture=/tmp/quiet.wav"]
    if VIDEO[scenario]: args.append(f"--use-file-for-fake-video-capture=/tmp/{VIDEO[scenario]}")
    browser = p.chromium.launch(args=args)
    token = call("POST", "/api/auth/register", body={"name": "env" + scenario, "email": f"env{scenario}@example.com", "password": "Passw0rdOK", "role": "candidate"})[1]["token"]
    iid = call("POST", "/api/interview/start", token, {"role": "Backend Developer", "level": "mid", "count": 5})[1]["id"]
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, permissions=["camera", "microphone"])
    ctx.add_init_script(INIT.replace("%STUBS%", STUBS_CHECKS if scenario == "checks" else ""))
    ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', 'light');")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("**/cdn.jsdelivr.net/**vision_bundle.mjs", lambda r: r.fulfill(status=200, content_type="text/javascript", headers={"access-control-allow-origin": "*"}, body=pg.evaluate("window.__fakeVision")))
    pg.route("**/storage.googleapis.com/**", lambda r: r.abort())

    def answer_all():
        """Answers whichever question is on screen until the results appear (some questions may already have timed out)."""
        import re
        for _ in range(8):
            if pg.get_by_test_id("evidence-view").count(): return
            m = re.search(r"Question (\d+) of 5", pg.inner_text("body"))
            if not m: time.sleep(0.5); continue
            n = int(m.group(1))
            pg.locator("fieldset label").first.click()
            pg.get_by_role("button", name="Finish" if n == 5 else "Next").click()
            time.sleep(0.6)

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

    if scenario == "checks":
        expect(pg.get_by_test_id("second-monitor-note")).to_be_visible()
        expect(pg.get_by_test_id("virtual-camera-note")).to_contain_text("OBS Virtual Camera")
        check(True, "ready screen warns about a second screen and virtual camera software before Start")
        pg.screenshot(path=f"{SHOTS}/ready_env_notes.png", full_page=True)
    pg.get_by_test_id("start-button").click()
    expect(pg.get_by_role("timer")).to_be_visible()

    if scenario == "checks":
        e1 = wait_event(iid, "virtual_camera", 15); e2 = wait_event(iid, "second_monitor", 15)
        check(e1 is not None and e1.get("detail") == "OBS Virtual Camera" and e1["source"] == "environment", f"virtual_camera event with the camera's name: {e1 and e1.get('detail')}")
        check(e2 is not None and e2["severity"] == "warning", "second_monitor event at the start of the round")
        check(pg.evaluate("!!document.fullscreenElement"), "Start put the page in fullscreen")
        check(pg.get_by_test_id("fullscreen-banner").count() == 0, "no fullscreen banner while fullscreen")
        pg.evaluate("window.__leaveFs()")
        expect(pg.get_by_test_id("fullscreen-banner")).to_be_visible()
        e3 = wait_event(iid, "fullscreen_exit", 10)
        check(e3 is not None and e3["source"] == "environment", "leaving fullscreen during the round: fullscreen_exit event and a banner")
        pg.screenshot(path=f"{SHOTS}/question_fullscreen_banner.png", full_page=True)
        pg.get_by_role("button", name="Return to fullscreen").click()
        expect(pg.get_by_test_id("fullscreen-banner")).to_have_count(0)
        check(True, "the banner button returns to fullscreen and the banner goes away")

        pg.evaluate("window.__show('phone')")
        e4 = wait_event(iid, "phone_visible", 20)
        pg.evaluate("window.__show('none')")
        check(e4 is not None and e4["source"] == "object" and e4["severity"] == "serious", "a phone in view for two looks in a row: phone_visible (object, serious)")
        pg.evaluate("window.__show('two')")
        e5 = wait_event(iid, "second_person_visible", 20)
        pg.evaluate("window.__show('none')")
        check(e5 is not None and e5["source"] == "object", "two people in view: second_person_visible")
        time.sleep(3)
        if e4: check(jpeg_ok(os.path.join(UPLOADS, "interviews", iid, "evidence", f"{e4['seq']}-snapshot.jpg")), "the camera picture of the phone moment is saved")
        # a single look must never be enough
        n_before = len([e for e in row(iid)["events"] if e["type"] == "laptop_visible"])
        pg.evaluate("window.__objects = { detections: [{ categories: [{ categoryName: 'laptop', score: 0.9 }], boundingBox: { originX: 0, originY: 0, width: 200, height: 200 } }] }")
        time.sleep(1.4); pg.evaluate("window.__show('none')"); time.sleep(6)   # looks are 2 s apart: at most ONE look sees it
        n_after = len([e for e in row(iid)["events"] if e["type"] == "laptop_visible"])
        check(n_after == n_before, f"a laptop seen for less than two looks in a row gives no event ({n_after - n_before} new)")
        time.sleep(4)
        answer_all()
        expect(pg.get_by_test_id("evidence-view")).to_be_visible()
        txt = pg.get_by_test_id("evidence-view").inner_text()
        for phrase in ["A phone was in view of the camera.", "A second person was in view of the camera.", "You left fullscreen.", "A second screen was connected.", 'virtual camera software (named "OBS Virtual Camera")']:
            check(phrase in txt, f"results say: {phrase}")
        expect(pg.get_by_test_id("integrity-level")).to_contain_text("High concern", timeout=10000)
        expect(pg.get_by_test_id("integrity-level")).to_contain_text("The object check", timeout=15000)
        lv = pg.get_by_test_id("integrity-level").inner_text()
        check("The object check (phone, laptop, book, another person) ran for the whole round" in lv and "% of the looks" in lv, "results show the object check coverage with a percentage")
        check("The camera check (covered or frozen) ran for the whole round" in lv, "results show the camera check coverage")
        pg.screenshot(path=f"{SHOTS}/results_environment.png", full_page=True)
    else:
        wanted = "camera_covered" if scenario == "covered" else "camera_frozen"
        ev = wait_event(iid, wanted, 40)
        check(ev is not None, f"{scenario} camera picture became a {wanted} event")
        if ev:
            check(ev["source"] == "environment", f"source environment, severity {ev['severity']}")
            time.sleep(3)
            check(jpeg_ok(os.path.join(UPLOADS, "interviews", iid, "evidence", f"{ev['seq']}-snapshot.jpg")), "a camera snapshot was saved")
        if scenario == "covered": check(not [e for e in row(iid)["events"] if e["type"] == "camera_frozen"], "a covered lens is not ALSO reported as frozen")
        pg.screenshot(path=f"{SHOTS}/question_{scenario}.png", full_page=True)
    check(not errors, "no page errors: " + "; ".join(errors))
    ctx.close(); browser.close()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
