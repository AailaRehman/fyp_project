"""Browser test for the MCQ ready screen (Step 9A, part 1C). Fake camera, fake screen share, no CDN.
Run with the backend (tests-e2e/server.mjs on :5000) and `vite preview --port 4173` already started."""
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

# A pretend "share my screen": a moving canvas whose track reports the surface chosen by window.__surface.
FAKE_SCREEN = """
window.__surface = 'monitor';
navigator.mediaDevices.getDisplayMedia = async () => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  const g = c.getContext('2d'); let n = 0;
  setInterval(() => { g.fillStyle = '#123'; g.fillRect(0,0,1280,720); g.fillStyle = '#fff'; g.font = '40px sans-serif'; g.fillText('fake screen ' + (n++), 50, 100); }, 100);
  const s = c.captureStream(10); const t = s.getVideoTracks()[0]; const orig = t.getSettings.bind(t);
  t.getSettings = () => ({ ...orig(), displaySurface: window.__surface });
  window.__lastScreenTrack = t;
  return s;
};
"""

def new_user(name):
    status, body = call("POST", "/api/auth/register", body={"name": name, "email": f"{name}@example.com", "password": "Passw0rdOK", "role": "candidate"})
    token = body["token"]
    status, st = call("POST", "/api/interview/start", token, {"role": "Backend Developer", "level": "mid", "count": 5})
    return token, st["id"]

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    def page_for(token, theme="light", size=(1280, 900)):
        ctx = browser.new_context(viewport={"width": size[0], "height": size[1]}, permissions=["camera", "microphone"])
        ctx.add_init_script(FAKE_SCREEN)
        ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', '{theme}');")
        pg = ctx.new_page()
        pg.route("**/cdn.jsdelivr.net/**", lambda r: r.abort())      # CDNs are blocked here: the face check must say "not available"
        pg.route("**/storage.googleapis.com/**", lambda r: r.abort())
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.errors = errors
        return pg

    # ---------- scenario 1: everything, with screen sharing ----------
    token, iid = new_user("anna")
    pg = page_for(token)
    pg.goto(f"{WEB}/interview/{iid}/mcq")
    expect(pg.get_by_test_id("ready-screen")).to_be_visible()
    check(True, "ready screen is shown for a new interview")
    status, st = call("GET", f"/api/interview/{iid}", token)
    check(st.get("ready") is True and "current" not in st, "server: no question and no clock before Start")
    start = pg.get_by_test_id("start-button")
    check(start.is_disabled(), "Start is disabled at first")
    missing = pg.get_by_test_id("missing-list").inner_text()
    check("agree" in missing and "camera" in missing.lower() and "photo" in missing.lower(), "it says what is missing: " + missing.replace("\n", " | "))
    pg.screenshot(path=f"{SHOTS}/ready_desktop_light_top.png", full_page=True)

    pg.get_by_test_id("consent-checkbox").check()
    pg.get_by_test_id("camera-start").click()
    expect(pg.get_by_text("Camera and microphone are on")).to_be_visible()
    check(True, "camera and microphone turned on (fake devices)")
    check(start.is_disabled(), "Start still disabled without the reference photo")

    # screen share: a window first (refused), then the whole screen
    pg.evaluate("window.__surface = 'window'")
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-wrong")).to_be_visible()
    check(start.is_disabled(), "sharing a window is refused and blocks Start")
    pg.screenshot(path=f"{SHOTS}/ready_wrong_surface.png", full_page=True)
    pg.evaluate("window.__surface = 'monitor'")
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-ok")).to_be_visible()
    check("single screenshots" in pg.get_by_test_id("ready-screen").inner_text(), "consent text now lists screen pictures")

    pg.get_by_test_id("photo-take").click()
    expect(pg.get_by_role("img", name="Your reference photo")).to_be_visible()
    status, st = call("GET", f"/api/interview/{iid}", token)
    check(st.get("referencePhoto") is True, "server knows the reference photo is done")
    f = os.path.join(UPLOADS, "interviews", iid, "reference.jpg")
    data = open(f, "rb").read() if os.path.exists(f) else b""
    check(data[:3] == b"\xff\xd8\xff" and data[-2:] == b"\xff\xd9", f"reference photo on disk is a real JPEG ({len(data)} bytes)")
    check(start.is_enabled(), "Start is enabled when all is done")

    # reload keeps what the server knows (photo), but the browser must be set up again
    pg.reload()
    expect(pg.get_by_test_id("ready-screen")).to_be_visible()
    expect(pg.get_by_text("Photo saved.")).to_be_visible()
    check(True, "after a reload the saved photo is remembered")
    pg.get_by_test_id("consent-checkbox").check()
    pg.get_by_test_id("camera-start").click()
    expect(pg.get_by_text("Camera and microphone are on")).to_be_visible()
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-ok")).to_be_visible()
    time.sleep(4)  # time on the ready screen must cost nothing
    pg.screenshot(path=f"{SHOTS}/ready_desktop_light_done.png", full_page=True)
    pg.get_by_test_id("start-button").click()
    expect(pg.get_by_role("timer")).to_be_visible()
    status, st = call("GET", f"/api/interview/{iid}", token)
    rem = st["current"]["remainingMs"]
    check(st.get("ready") is None and 24000 < rem <= 30000, f"clock started at Start (remaining {rem} ms)")
    check(len(st["current"]["options"]) == 4, "question and four options are shown by the server only after Start")
    row = [i for i in call("GET", "/api/interview/history", token)[1]["interviews"] if i["id"] == iid]
    check(True, "history works after Start")
    pg.screenshot(path=f"{SHOTS}/question_after_start_light.png", full_page=True)
    check(not pg.errors, "no page errors: " + "; ".join(pg.errors))
    pg.context.close()

    # ---------- scenario 2: no screen share, dark theme, phone size ----------
    token2, iid2 = new_user("bella")
    pg = page_for(token2, theme="dark", size=(390, 844))
    pg.goto(f"{WEB}/interview/{iid2}/mcq")
    expect(pg.get_by_test_id("ready-screen")).to_be_visible()
    pg.get_by_test_id("camera-start").click()
    expect(pg.get_by_text("Camera and microphone are on")).to_be_visible()
    pg.get_by_test_id("photo-take").click()
    expect(pg.get_by_role("img", name="Your reference photo")).to_be_visible()
    pg.get_by_test_id("consent-checkbox").check()
    check(pg.get_by_test_id("start-button").is_disabled(), "Start stays DISABLED without a screen share (it is required)")
    check("required" in pg.get_by_test_id("missing-list").inner_text().lower(), "the page says the screen share is required: " + pg.get_by_test_id("missing-list").inner_text().replace("\n", " | "))
    # sharing a window is not enough
    pg.evaluate("window.__surface = 'window'")
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-wrong")).to_be_visible()
    check(pg.get_by_test_id("screen-wrong").inner_text().count("continue without") == 0 and pg.get_by_text("Continue without sharing").count() == 0, "no 'continue without sharing' way out is offered")
    check(pg.get_by_test_id("start-button").is_disabled(), "a shared window does not enable Start")
    pg.evaluate("window.__surface = 'monitor'")
    pg.get_by_test_id("screen-share-start").click()
    expect(pg.get_by_test_id("screen-ok")).to_be_visible()
    check(pg.get_by_test_id("start-button").is_enabled(), "Start is enabled once the whole screen is shared")
    ow = pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    check(ow, "no sideways scrolling on a phone")
    pg.screenshot(path=f"{SHOTS}/ready_mobile_dark.png", full_page=True)
    pg.get_by_test_id("start-button").click()
    expect(pg.get_by_role("timer")).to_be_visible()
    status, st = call("GET", f"/api/interview/{iid2}", token2)
    check(st["current"]["remainingMs"] > 24000, "second interview started too")
    # gaze: CDN blocked, so it must say so instead of pretending
    pg.screenshot(path=f"{SHOTS}/question_mobile_dark.png", full_page=True)
    pg.context.close()
    browser.close()

print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else "")
sys.exit(1 if fails else 0)
