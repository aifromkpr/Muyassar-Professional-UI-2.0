"""
Browser test for the Muyassar Phase 2 service.

Three independent browser contexts stand in for three phones:
  · customer books a ride
  · dispatch sees it and assigns a rider
  · the rider accepts, drives and completes it
  · the customer's screen updates by itself

Run:  python3 tests/browser.py
Screenshots land in docs/shots/.
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8098
BASE = os.environ.get("BASE") or f"http://127.0.0.1:{PORT}"
EXTERNAL = bool(os.environ.get("BASE"))
SHOTS = ROOT / "docs" / "shots"
SHOTS.mkdir(parents=True, exist_ok=True)

passed, failed = [], []


def check(name, cond, detail=""):
    (passed if cond else failed).append(name)
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else f"  -> {detail}"))


def start_server(data_dir):
    env = dict(os.environ, PORT=str(PORT), DATA_DIR=data_dir, TEST_MODE="1", ADMIN_PHONES="03000000000")
    p = subprocess.Popen([shutil.which("node") or "node", "server/server.js"],
                         cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    for _ in range(100):
        try:
            import urllib.request
            urllib.request.urlopen(BASE + "/api/health", timeout=1)
            return p
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("server did not start")


def sign_in(page, phone):
    page.goto(BASE, wait_until="load")
    page.wait_for_selector("#authPhone", state="visible", timeout=10000)
    page.fill("#authPhone", phone)
    page.click("#authSend")
    page.wait_for_selector("#authCodeStep:not([hidden])", timeout=10000)
    page.click("#authVerify")
    page.wait_for_selector("#auth", state="hidden", timeout=10000)
    page.wait_for_timeout(400)


def main():
    data_dir = tempfile.mkdtemp(prefix="muyassar-browser-")
    server = None if EXTERNAL else start_server(data_dir)
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            def phone(name, viewport):
                ctx = browser.new_context(viewport=viewport, device_scale_factor=2,
                                          is_mobile=viewport["width"] < 500, has_touch=viewport["width"] < 500)
                page = ctx.new_page()
                page.on("console", lambda m: errors.append(f"{name}: {m.text}") if m.type == "error" else None)
                page.on("pageerror", lambda e: errors.append(f"{name}: {e}"))
                return ctx, page

            desk = {"width": 1440, "height": 900}
            mob = {"width": 400, "height": 860}

            print("\nCustomer signs in")
            c_ctx, cust = phone("customer", mob)
            cust.goto(BASE)
            cust.wait_for_selector("#authPhone", state="visible", timeout=10000)
            cust.screenshot(path=str(SHOTS / "01-sign-in.png"))
            check("sign-in screen appears", cust.is_visible("#authPhone"))

            sign_in(cust, "03009998877")
            check("customer lands on the booking screen", cust.is_visible("text=Book a ride"), "")
            cust.screenshot(path=str(SHOTS / "02-customer-book.png"))

            print("\nCustomer books Railway Station -> City Park")
            cust.click("[data-do='vehicle:0']")
            cust.click("[data-do='review']")
            cust.wait_for_selector("#book", timeout=5000)
            cust.fill("#book input[name='name']", "Test Passenger")
            cust.fill("#book input[name='fromDetail']", "Gate 2, Railway Station")
            cust.click("#book button.primary")
            cust.wait_for_timeout(1200)
            check("booking became active on the customer screen", "Booking #" in cust.inner_text("#panel"),
                  cust.inner_text("#panel")[:200])
            cust.screenshot(path=str(SHOTS / "03-customer-booking.png"))

            print("\nDispatch signs in and assigns")
            a_ctx, adm = phone("dispatch", desk)
            sign_in(adm, "03000000000")
            adm.wait_for_timeout(900)
            check("dispatch sees the Operations Command Center", adm.is_visible("#command"))
            body = adm.inner_text("#command")
            check("dispatch queue shows the new job waiting for a rider",
                  ("City Park" in body) and ("Awaiting rider" in body or "Needs attention" in body), body[:400])
            link = adm.query_selector("[data-do^='open:']")
            job_id = link.get_attribute("data-do").split(":")[1] if link else "1"
            check("dispatch can open the booking", link is not None)
            adm.screenshot(path=str(SHOTS / "04-dispatch-command.png"), full_page=True)

            # Open the booking and assign the bike rider.
            adm.click(f"[data-do='open:{job_id}']")
            adm.wait_for_selector("[data-do^='assign:']", timeout=8000)
            assign_target = adm.get_attribute("[data-do^='assign:']", "data-do")
            check("assign rider shows a free bike rider", assign_target is not None, assign_target)
            adm.click("[data-do^='assign:']")
            adm.wait_for_timeout(1200)

            print("\nRider answers the offer")
            r_ctx, rid = phone("rider", mob)
            sign_in(rid, "03000000001")
            rid.wait_for_timeout(900)
            panel = rid.inner_text("#panel")
            check("rider sees the assigned job", job_id in panel or "Offered" in panel, panel[:200])
            rid.screenshot(path=str(SHOTS / "05-rider-offer.png"))
            rid.click(f"[data-do='open:{job_id}']")
            rid.wait_for_selector("[data-do='accept']", timeout=8000)
            rid.click("[data-do='accept']")
            rid.wait_for_timeout(1200)
            check("rider accepted", "Accepted" in rid.inner_text("#panel"), rid.inner_text("#panel")[:200])

            print("\nRider completes the trip")
            for label in ["on the way", "at pickup", "on trip", "completed"]:
                rid.wait_for_selector("[data-do='next']", timeout=8000)
                rid.click("[data-do='next']")
                rid.wait_for_timeout(900)
            final = rid.inner_text("#panel")
            check("trip reached Completed", "Completed" in final, final[:300])
            rid.screenshot(path=str(SHOTS / "06-rider-complete.png"))

            print("\nCustomer screen updates by itself")
            cust.wait_for_timeout(6500)
            check("customer sees Completed without reloading", "Completed" in cust.inner_text("#panel"),
                  cust.inner_text("#panel")[:300])
            cust.screenshot(path=str(SHOTS / "07-customer-complete.png"))

            print("\nRole switching is replaced by the account")
            check("demo role switcher is gone", cust.query_selector("[data-do='role:2']") is None)
            check("signed-in role is shown instead", "Customer" in cust.inner_text("#roles"),
                  cust.inner_text("#roles"))

            print("\nNo JavaScript errors")
            real = [e for e in errors if "favicon" not in e.lower()]
            check("console is clean", not real, real[:5])

            browser.close()
    finally:
        if server:
            server.terminate()
            try:
                server.wait(timeout=5)
            except Exception:
                server.kill()
        shutil.rmtree(data_dir, ignore_errors=True)

    print("\n" + "-" * 52)
    print(f"{len(passed)} checks passed, {len(failed)} failed")
    if failed:
        print("failed: " + " | ".join(failed))
        sys.exit(1)


if __name__ == "__main__":
    main()
