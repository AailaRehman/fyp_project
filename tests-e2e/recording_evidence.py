"""Browser test for Step 9A part 1D: recording, evidence pictures at events, live face events, coverage, playback.
Fake camera (Chromium flags), fake screen share, and a stand-in for MediaPipe (the CDN is blocked here), so the
face-check WIRING is tested, not MediaPipe's accuracy.
Run with: node tests-e2e/server.mjs (port 5000) and vite preview --port 4173 already started."""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB, API = "http://localhost:4173", "http://localhost:5000"
UPLOADS = os.environ.get("E2E_UPLOADS", "/tmp/e2e-uploads")
SHOTS = os.environ.get("E2E_SHOTS", "/tmp/e2e-shots")
os.makedirs(SHOTS, exist_ok=True)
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

def raw(path):
    try:
        with urllib.request.urlopen(API + path) as r: return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read()

def jpeg_ok(path):
    if not os.path.exists(path): return False
    d = open(path, "rb").read()
    return d[:3] == b"\xff\xd8\xff" and d[-2:] == b"\xff\xd9" and len(d) > 500

FAKE_SCREEN = """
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
window.__gaze = 'ok';
"""
# Stand-in for MediaPipe's vision bundle: one face looking at the screen, or none, or two, as set by window.__gaze.
FAKE_VISION = """
const ok = () => ({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0 }] }],
  facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] });
export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const ObjectDetector = { createFromOptions: async () => ({ detectForVideo: () => ({ detections: [] }) }) };
export const FaceLandmarker = { createFromOptions: async () => ({ detectForVideo: () => {
  const g = window.__gaze; if (g === 'none') return { faceLandmarks: [] };
  if (g === 'two') { const r = ok(); r.faceLandmarks = [[], []]; return r; } return ok(); } }) };
"""

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    status, body = call("POST", "/api/auth/register", body={"name": "carla", "email": "carla@example.com", "password": "Passw0rdOK", "role": "candidate"})
    token = body["token"]
    status, st = call("POST", "/api/interview/start", token, {"role": "Backend Developer", "level": "mid", "count": 5})
    iid = st["id"]

    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, permissions=["camera", "microphone"])
    ctx.add_init_script(FAKE_SCREEN)
    ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', 'light');")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("**/cdn.jsdelivr.net/**vision_bundle.mjs", lambda r: r.fulfill(status=200, content_type="text/javascript", headers={"access-control-allow-origin": "*"}, body=FAKE_VISION))
    pg.route("**/storage.googleapis.com/**", lambda r: r.abort())

    pg.goto(f"{WEB}/interview/{iid}/mcq")
    pg.get_by_test_id("consent-checkbox").check()
    pg.get_by_test_id("camera-start").click()
    expect(pg.get_by_text("Camera and microphone are on")).to_be_visible()
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-ok")).to_be_visible()
    pg.get_by_test_id("photo-take").click()
    expect(pg.get_by_role("img", name="Your reference photo")).to_be_visible()
    expect(pg.get_by_test_id("calibrate-start")).to_be_enabled(timeout=15000)   # the face model must be running first
    pg.get_by_test_id("calibrate-start").click()
    expect(pg.get_by_test_id("calibration")).to_be_visible()
    pg.screenshot(path=f"{SHOTS}/calibration_dots.png")
    expect(pg.get_by_test_id("calibration-done")).to_be_visible(timeout=30000)
    expect(pg.get_by_test_id("calibration")).to_have_count(0)
    expect(pg.get_by_test_id("gaze-status")).to_contain_text("on")
    check(True, "ready screen done; the (stand-in) face check is on")
    pg.get_by_test_id("start-button").click()
    expect(pg.get_by_role("timer")).to_be_visible()
    t0 = time.time()
    expect(pg.get_by_test_id("recording-badge")).to_contain_text("Recording")
    check(True, "recording badge shows 'Recording' after Start")

    def hide(h):
        pg.evaluate("(h) => { Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }", h)

    time.sleep(2.0); hide(True)                                   # event 1: tab_switch (evidence allowed)
    expect(pg.get_by_test_id("integrity-notice")).to_contain_text("left the interview page")
    check(True, "tab switch: the candidate sees a notice")
    time.sleep(1.5); hide(False)
    time.sleep(1.0); pg.evaluate("document.dispatchEvent(new ClipboardEvent('copy', {cancelable: true}))")   # event 2: copy
    time.sleep(3.0); hide(True); time.sleep(0.5); hide(False)    # event 3: tab_switch again within 10 s -> no picture allowed
    time.sleep(1.5)
    pg.screenshot(path=f"{SHOTS}/question_with_notice.png", full_page=True)
    pg.evaluate("window.__gaze = 'none'")                          # event 4: no_face, confirmed after 2 checks
    time.sleep(7.0)
    pg.evaluate("window.__gaze = 'ok'")
    time.sleep(1.0)
    expect(pg.get_by_test_id("integrity-notice")).to_contain_text("face was not in view")  # still shown (10 s)
    pg.evaluate("window.__lastScreenTrack.dispatchEvent(new Event('ended'))")                # event 5: screen_share_stopped
    time.sleep(1.5)
    pg.screenshot(path=f"{SHOTS}/question_screen_stopped.png", full_page=True)

    # answer all five questions through the page
    for i in range(5):
        pg.locator("fieldset label").filter(has_text=f"{'ABCD'[i % 4]} option {i + 1}").click()  # the right answer (the options are shuffled)
        pg.get_by_role("button", name="Finish" if i == 4 else "Next").click()
        if i < 4: expect(pg.get_by_text(f"Question {i + 2} of 5")).to_be_visible()
    expect(pg.get_by_text("Multiple-choice round finished").or_(pg.get_by_text("You passed the multiple-choice round"))).to_be_visible()
    check(True, "round finished through the page")

    # ---- the evidence view in the results (what the candidate sees) ----
    ev = pg.get_by_test_id("evidence-view")
    expect(ev).to_be_visible()
    expect(pg.get_by_test_id("integrity-level")).to_contain_text("High concern")
    expect(pg.get_by_test_id("integrity-level")).to_contain_text("not a verdict")
    expect(pg.get_by_test_id("integrity-level")).to_contain_text("The face check ran for the whole round")
    check(pg.get_by_test_id("coverage-warning").count() == 0, "full coverage: no 'not everything was checked' warning")
    items = pg.get_by_test_id("event-item")
    expect(items).to_have_count(5)
    check("left the interview page" in items.nth(0).inner_text() and "Warning" in items.nth(0).inner_text(), "event list: first item is the tab switch, marked Warning")
    check("Serious" in items.nth(4).inner_text() and "screen sharing stopped" in items.nth(4).inner_text(), "event list: last item is the stopped screen share, marked Serious")
    check("another picture of this kind was taken a few seconds earlier" in items.nth(2).inner_text(), "event 3 explains why it has no picture")
    pg.wait_for_function("() => [...document.querySelectorAll('[data-testid=event-item] img')].length >= 7 && [...document.querySelectorAll('[data-testid=event-item] img')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
    n_img = pg.evaluate("document.querySelectorAll('[data-testid=event-item] img').length")
    check(n_img == 7, f"all event pictures load in the page ({n_img}: events 1, 2, 4 have two, event 5 one)")
    expect(pg.get_by_test_id("recording-mcq")).to_contain_text("Recording complete", timeout=40000)
    check(True, "recording status turned to 'complete' by itself (the page looks again until the recorder has finished)")
    pg.wait_for_function("() => { const v = document.querySelector('[data-testid=recording-mcq] video'); return v && v.readyState >= 2 && v.videoWidth === 640; }", timeout=15000)
    check(True, "the recording plays inside the results page (640 px wide)")
    pg.get_by_role("button", name="Jump to this moment in the video").first.click()
    time.sleep(1)
    pg.get_by_test_id("evidence-view").scroll_into_view_if_needed()
    pg.screenshot(path=f"{SHOTS}/results_evidence_desktop_light.png", full_page=True)
    result_url = pg.url

    # ---- the server's view ----
    st = call("GET", f"/api/interview/{iid}", token)[1]
    tl = st["integrity"]["timeline"]
    types = [e["type"] for e in tl]
    check(types == ["tab_switch", "copy", "tab_switch", "no_face", "screen_share_stopped"], f"timeline types in order: {types}")
    by = {e["seq"]: e for e in tl}
    check(all(e["source"] in ("browser", "gaze") for e in tl) and by[4]["source"] == "gaze" and by[4]["severity"] == "warning", "gaze event arrived live from the face check, source gaze")
    d = lambda seq, kind: os.path.join(UPLOADS, "interviews", iid, "evidence", f"{seq}-{kind}.jpg")
    check(jpeg_ok(d(1, "snapshot")) and jpeg_ok(d(1, "screen")), "event 1 (tab switch): camera snapshot AND screenshot are real JPEGs")
    check(jpeg_ok(d(2, "snapshot")) and jpeg_ok(d(2, "screen")), "event 2 (copy): camera snapshot and screenshot saved")
    check(not os.path.exists(d(3, "snapshot")) and not os.path.exists(d(3, "screen")) and by[3]["evidenceNote"] == "rate_limited", "event 3 (same type within 10 s): logged WITHOUT pictures (rate limited)")
    check(jpeg_ok(d(4, "snapshot")) and jpeg_ok(d(4, "screen")), "event 4 (no_face): pictures taken at the moment it was confirmed")
    check(jpeg_ok(d(5, "snapshot")) and not os.path.exists(d(5, "screen")), "event 5 (screen share stopped): camera snapshot only, no screen to capture")
    check(by[1]["evidence"] == {"snapshot": True, "screen": True} and by[3]["evidence"] == {"snapshot": False, "screen": False}, "timeline flags match the files")
    offs = [e["videoOffsetMs"] for e in tl]
    check(all(isinstance(o, int) for o in offs) and offs == sorted(offs) and 1000 <= offs[0] <= 15000, f"videoOffsetMs is set and increasing: {offs}")
    check(st["integrity"]["level"] == "high_concern", f"integrity level {st['integrity']['level']} (points {st['integrity']['points']})")
    cov = st["integrity"]["coverage"]["mcq"]
    check(cov["status"] == "on" and cov["samples"] > 3, f"face-check coverage reported per question: {cov}")
    check(st["autoSubmitted"] is False and st["status"] == "mcq_passed", "nothing ended the interview automatically; all five right, so the round is passed")

    # ---- recording ----
    info = {}
    for _ in range(30):
        info = call("GET", f"/api/interview/{iid}/recording/mcq", token)[1]
        if info.get("status") == "complete": break
        time.sleep(1)
    check(info.get("status") == "complete" and info.get("gaps") == [] and info.get("chunks", 0) >= 3, f"recording complete, no gaps: {info.get('status')}, {info.get('chunks')} chunks, {info.get('bytes')} bytes, {info.get('mime')}")
    elapsed_ms = (time.time() - t0) * 1000
    check(info.get("durationMs") and abs(info["durationMs"] - elapsed_ms) < 25000, f"duration {info.get('durationMs')} ms is plausible")
    ft = call("GET", f"/api/interview/{iid}/files-token", token)[1]["token"]
    code, data = raw(f"/api/interview/{iid}/recording/mcq/video?ft={ft}")
    check(code == 200 and data[:4] == b"\x1a\x45\xdf\xa3" and len(data) == info["bytes"], f"video file starts with a WebM header and has all {len(data)} bytes")
    open("/tmp/e2e-mcq.webm", "wb").write(data)
    pg2 = ctx.new_page()
    pg2.goto(f"{WEB}/")
    res = pg2.evaluate("""async (url) => { const v = document.createElement('video'); v.muted = true; v.src = url; document.body.appendChild(v);
      const out = await new Promise((r) => { v.onloadeddata = () => r({ ok: true, w: v.videoWidth, h: v.videoHeight }); v.onerror = () => r({ ok: false, code: v.error && v.error.code }); setTimeout(() => r({ ok: false, code: 'timeout' }), 10000); });
      return out; }""", f"{API}/api/interview/{iid}/recording/mcq/video?ft={ft}")
    check(res.get("ok") and res.get("w") == 640, f"Chrome can play the joined recording: {res}")
    # ---- hand-over to the voice page: it must reuse the camera that is already on, and say what is recorded ----
    pg.get_by_role("link", name="Start the voice interview").click()
    expect(pg.get_by_text("are recorded during the interview")).to_be_visible()
    expect(pg.get_by_text("Camera on", exact=True)).to_be_visible()
    check(True, "voice page opens after the MCQ round, camera still on (no new permission step), recording rule shown")
    pg.screenshot(path=f"{SHOTS}/voice_ready.png", full_page=True)
    check(not errors, "no page errors: " + "; ".join(errors))
    ctx.close()

    # ---- the same results in dark mode and on a phone ----
    for name, theme, size in [("desktop_dark", "dark", (1280, 900)), ("mobile_dark", "dark", (390, 844)), ("mobile_light", "light", (390, 844))]:
        c2 = browser.new_context(viewport={"width": size[0], "height": size[1]})
        c2.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', '{theme}');")
        p2 = c2.new_page()
        p2.goto(result_url)
        expect(p2.get_by_test_id("event-item").first).to_be_visible()
        p2.wait_for_function("() => [...document.querySelectorAll('[data-testid=event-item] img')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
        check(p2.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"results fit the screen without sideways scrolling ({name})")
        p2.screenshot(path=f"{SHOTS}/results_evidence_{name}.png", full_page=True)
        c2.close()
    browser.close()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
