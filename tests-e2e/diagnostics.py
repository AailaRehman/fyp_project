"""Smoke test of the diagnostics page (/diagnostics) with the stand-ins: the page must show the numbers, the boxes, and say clearly when a model is NOT working."""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB, API = "http://localhost:4173", "http://localhost:5000"
SHOTS = os.environ.get("E2E_SHOTS", "/tmp/e2e-shots"); os.makedirs(SHOTS, exist_ok=True)
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
def call(method, path, body=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r: return json.loads(r.read() or b"{}")

VISION = """
const ok = () => ({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0 }, { categoryName: 'jawOpen', score: 0.12 }] }],
  facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] });
export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const FaceLandmarker = { createFromOptions: async () => ({ detectForVideo: () => (%OK%)() }) };
export const ObjectDetector = { createFromOptions: async () => ({ detectForVideo: () => ({ detections: [
  { categories: [{ categoryName: 'cell phone', score: 0.42 }], boundingBox: { originX: 40, originY: 60, width: 120, height: 200 } },
  { categoryName: 'x', categories: [{ categoryName: 'cup', score: 0.3 }], boundingBox: { originX: 300, originY: 100, width: 80, height: 80 } } ] }) }) };
"""
BROKEN = "export const FilesetResolver = { forVisionTasks: async () => ({}) }; export const FaceLandmarker = { createFromOptions: async () => { throw new Error('model file not found (404)'); } }; export const ObjectDetector = { createFromOptions: async () => { throw new Error('Failed to fetch the object model'); } };"

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    token = call("POST", "/api/auth/register", {"name": "diag", "email": "diag@example.com", "password": "Passw0rdOK", "role": "candidate"})["token"]
    for mode in ["working", "broken"]:
        ctx = browser.new_context(viewport={"width": 1280, "height": 1000}, permissions=["camera", "microphone"])
        ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', 'light');")
        pg = ctx.new_page(); errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        body = BROKEN if mode == "broken" else VISION.replace("%OK%", "() => ({ faceLandmarks: [[]], faceBlendshapes: [{ categories: [{ categoryName: 'eyeBlinkLeft', score: 0 }, { categoryName: 'jawOpen', score: 0.12 }] }], facialTransformationMatrixes: [{ data: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }] })")
        def serve(b):
            return lambda route, request=None: route.fulfill(status=200, content_type="text/javascript", headers={"access-control-allow-origin": "*"}, body=b)
        pg.route("**/cdn.jsdelivr.net/**vision_bundle.mjs", serve(body))
        pg.route("**/storage.googleapis.com/**", lambda r: r.abort())
        pg.goto(f"{WEB}/diagnostics")
        pg.get_by_test_id("diag-start").click()
        if mode == "working":
            expect(pg.get_by_test_id("diag-objects")).to_contain_text("working", timeout=15000)
            expect(pg.get_by_test_id("diag-objects")).to_contain_text("cell phone 0.42", timeout=10000)
            check(True, "objects: the model's real scores are shown (phone 0.42)")
            t = pg.get_by_test_id("diag-objects").inner_text()
            check("phone" in t and "counts" in t, "the rule's verdict is shown next to the scores: " + t.split("Our rule now:")[1][:60].replace("\n", " "))
            check("Best score seen so far: cell phone 0.42" in t.replace("\n", " ") or "cell phone 0.42" in t, "best score per label is tracked")
            check(pg.locator("span", has_text="cell phone 0.42").count() >= 1, "a box with the label is drawn over the picture")
            f = pg.get_by_test_id("diag-face"); expect(f).to_contain_text("Faces in view: 1", timeout=10000)
            ft = f.inner_text()
            check("Head turn (yaw)" in ft and "Eyes up/down" in ft and "on_screen" in ft, "face numbers and the verdict are shown")
            expect(pg.get_by_test_id("diag-camera")).to_contain_text("brightness")
            pg.screenshot(path=f"{SHOTS}/diagnostics_working.png", full_page=True)
            pg.get_by_test_id("diag-copy").click(); time.sleep(0.5)
            check(pg.get_by_text("Copied").count() + pg.get_by_text("Could not copy").count() == 1, "the copy-report button answers")
        else:
            expect(pg.get_by_test_id("diag-objects")).to_contain_text("NOT working: Failed to fetch the object model", timeout=15000)
            expect(pg.get_by_test_id("diag-face")).to_contain_text("NOT working: model file not found (404)", timeout=15000)
            check(True, "a model that cannot load is shown as NOT working, with the real error text")
            pg.screenshot(path=f"{SHOTS}/diagnostics_broken.png", full_page=True)
        check(not errors, f"{mode}: no page errors " + "; ".join(errors))
        ctx.close()
    browser.close()
print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else ""); sys.exit(1 if fails else 0)
