"""Browser test for Step 10: resume upload on the dashboard. Run after: node tests-e2e/make_pdf.mjs /tmp"""
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

WEB, API = "http://localhost:4173", "http://localhost:5000"
SHOTS = os.environ.get("E2E_SHOTS", "/tmp/e2e-shots"); os.makedirs(SHOTS, exist_ok=True)
fails = []
def check(c, m):
    print(("PASS " if c else "FAIL ") + m)
    if not c: fails.append(m)
def call(method, path, body=None, token=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})})
    with urllib.request.urlopen(req) as r: return json.loads(r.read() or b"{}")

with sync_playwright() as p:
    browser = p.chromium.launch()
    token = call("POST", "/api/auth/register", {"name": "rita", "email": "rita@example.com", "password": "Passw0rdOK", "role": "candidate"})["token"]
    ctx = browser.new_context(viewport={"width": 1100, "height": 1000})
    ctx.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', 'light');")
    pg = ctx.new_page(); errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(f"{WEB}/candidate")
    expect(pg.get_by_test_id("resume-card")).to_be_visible()
    check(pg.get_by_test_id("use-resume").count() == 0, "no 'use my resume' option before a resume exists")

    pg.get_by_test_id("resume-input").set_input_files("/tmp/notes.txt")
    expect(pg.get_by_test_id("resume-error")).to_contain_text("PDF")
    check(True, "a .txt file is refused in the browser with a clear message")

    pg.get_by_test_id("resume-input").set_input_files("/tmp/scan.pdf")
    expect(pg.get_by_test_id("resume-error")).to_contain_text("scanned PDF", timeout=15000)
    check(True, "a scanned PDF (no text): the server's refusal is explained in words")

    pg.get_by_test_id("resume-input").set_input_files("/tmp/resume.pdf")
    expect(pg.get_by_test_id("resume-summary")).to_be_visible(timeout=15000)
    t = pg.get_by_test_id("resume-summary").inner_text()
    check("resume.pdf" in t and "1 page" in t, "the file name and page count are shown")
    check("Node.js" in t and "Python" in t and "FastAPI" in t, "skills found are listed: " + t.split("Skills found:")[1].split("\n")[0][:90])
    pg.get_by_text("What the AI will see").click()
    summary = pg.locator("pre").inner_text()
    check("jane.doe@example.com" not in summary and "1234567" not in summary and "[email]" in summary, "the summary the AI sees has the email and phone removed")
    check(pg.get_by_test_id("use-resume").is_visible(), "a 'use my resume' option appears and is on by default")
    check(pg.get_by_test_id("use-resume").locator("input").is_checked(), "it is checked by default")
    pg.screenshot(path=f"{SHOTS}/resume_card_light.png", full_page=True)

    # start an interview that uses the resume: the ready screen's consent says so
    pg.get_by_label("Role you are practising for").fill("Backend Developer")
    pg.get_by_role("button", name="Start").first.click()
    expect(pg.get_by_test_id("ready-screen")).to_be_visible(timeout=15000)
    check("summary of your resume" in pg.get_by_test_id("ready-screen").inner_text(), "the consent on the ready screen says the resume summary goes to the AI service")
    state = call("GET", f"/api/interview/{pg.url.split('/')[-2]}", token=token)
    check(state.get("resumeUsed") is True, "the interview knows it uses the resume")

    # after that the same page without ticking: a new interview is not possible while one is open, so go back and delete
    pg.goto(f"{WEB}/candidate")
    pg.get_by_test_id("resume-delete").click()
    expect(pg.get_by_test_id("resume-summary")).to_have_count(0)
    check(call("GET", "/api/interview/resume", token=token)["resume"] is None, "Delete removes the resume on the server")
    pg.close()
    # dark and phone
    for name, theme, size in [("dark", "dark", (1100, 1000)), ("mobile", "dark", (390, 844))]:
        c2 = browser.new_context(viewport={"width": size[0], "height": size[1]})
        c2.add_init_script(f"localStorage.setItem('si_token', '{token}'); localStorage.setItem('si_theme', '{theme}');")
        p2 = c2.new_page(); p2.goto(f"{WEB}/candidate")
        p2.get_by_test_id("resume-input").set_input_files("/tmp/resume.pdf")
        expect(p2.get_by_test_id("resume-summary")).to_be_visible(timeout=15000)
        check(p2.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"no sideways scrolling ({name})")
        p2.screenshot(path=f"{SHOTS}/resume_card_{name}.png", full_page=True); c2.close()
    check(not errors, "no page errors: " + "; ".join(errors))
    browser.close()
print("\nFAILED:" if fails else "\nALL PASSED", fails if fails else ""); sys.exit(1 if fails else 0)
