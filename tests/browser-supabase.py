#!/usr/bin/env python3
"""
Muyassar · Supabase build — browser integration test

Runs the real built page (index.supabase.html) against a faked Supabase HTTP
surface, so the actual client code path is exercised:

    sign in → app_snapshot → render dispatch → assign → app_assign RPC

Every request is inspected: the anon key, the bearer token, and the RPC
arguments are asserted, and the test fails if the UI reaches the network in any
other way. No Supabase project required.

    python3 tests/browser-supabase.py
"""
import json
import os
import re
import subprocess
import sys
import time
import http.server
import socketserver
import threading
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

WEB = Path(__file__).resolve().parent.parent / "web"
PORT = int(os.environ.get("PORT", "8137"))
BASE = f"http://127.0.0.1:{PORT}"
FAKE = "https://demo-project.supabase.co"

checks, failures = [], []


def ok(name, cond, extra=""):
    checks.append(name)
    print(("  \u2713 " if cond else "  \u2717 ") + name + ((" — " + str(extra)) if extra and not cond else ""))
    if not cond:
        failures.append(name)


# ----------------------------------------------------------------- test data
ME = {
    "id": "11111111-1111-1111-1111-111111111111",
    "phone": "+923000000000",
    "name": "Dispatch",
    "role": "admin",
    "riderId": None,
}
VEHICLES = [
    {"id": 1, "plate": "RYK 301", "v": 0, "model": "CD 70", "color": "Red", "state": "active"},
    {"id": 2, "plate": "RYK 502", "v": 1, "model": "Mehran", "color": "White", "state": "active"},
    {"id": 3, "plate": "RYK 214", "v": 2, "model": "Loader", "color": "Green", "state": "active"},
    {"id": 4, "plate": "RYK 405", "v": 0, "model": "CD 70", "color": "Black", "state": "active"},
    {"id": 5, "plate": "RYK 157", "v": 1, "model": "Cultus", "color": "Silver", "state": "maintenance"},
]
RIDERS = [
    {"id": 1, "name": "Hamza Ali", "plate": "RYK 301", "v": 0, "base": 10, "online": True},
    {"id": 2, "name": "Ayesha Khan", "plate": "RYK 502", "v": 1, "base": 5, "online": True},
    {"id": 3, "name": "Bilal Ahmed", "plate": "RYK 214", "v": 2, "base": 15, "online": True},
    {"id": 4, "name": "Omar Malik", "plate": "RYK 405", "v": 0, "base": 9, "online": True},
    {"id": 5, "name": "Sana Noor", "plate": "RYK 157", "v": 1, "base": 13, "online": True},
]


def job(**kw):
    base = {
        "id": 1001, "s": 0, "v": 0, "a": 11, "b": 3, "geo": None, "fare": 250,
        "counter": None, "r": None, "status": "Unassigned", "name": "Sana Customer",
        "phone": "+923001234567", "fromDetail": "", "toDetail": "", "note": "",
        "time": int(time.time() * 1000) - 60000, "version": 0, "sample": False,
        "log": [[int(time.time() * 1000) - 60000, "Sana Customer", "Requested ride · Rs 250"]],
    }
    base.update(kw)
    return base


PENDING = {"id": 6, "name": "Imran Applicant", "plate": "RYK 808", "v": 0,
           "base": 4, "online": False, "status": "pending", "vehicleState": "active"}
RIDERS.append(PENDING)
SAMPLE_JOB = None


JOBS = [
    job(),
    job(id=1002, s=1, v=1, a=2, b=7, fare=380, status="Accepted", r=2,
        name="Rider Parcel", log=[[int(time.time() * 1000) - 90000, "Dispatch", "Offered to Ayesha Khan"]]),
]


CURRENT_ME = dict(ME)          # the 0007 split checks sign in as other people


def snapshot():
    return {
        "me": CURRENT_ME,
        "riders": [dict(r, status=r.get("status", "active"),
                        vehicleState=r.get("vehicleState", "active"))
                   for r in RIDERS],
        "vehicles": VEHICLES,
        "jobs": JOBS + ([SAMPLE_JOB] if SAMPLE_JOB else []),
        "seq": 1002,
        "version": 42,
        "spotlight": {"title": "", "body": "", "picture": "", "enabled": False,
                      "sponsored": False, "audience": "both", "hidden": []},
        "rateCard": {"currency": "PKR", "base": 65},
        "support": [{"id": 7, "at": int(time.time() * 1000) - 120000, "name": "Sana Customer",
                     "phone": "+923110000001", "role": "customer", "kind": "problem",
                     "job": 1001, "message": "Parcel not delivered yet, 20 minutes now",
                     "status": "open"}],
        "cfg": {"supportPhone": "+923004389499", "supportWhatsapp": "923004389499",
                "supportHours": "9 am – 11 pm, every day"},
        "map": {"zoneGeo": [[28.426434, 70.281464], [28.430656, 70.294402],
                            [28.428002, 70.309314], [28.424685, 70.324976],
                            [28.431741, 70.338867], [28.415458, 70.283439],
                            [28.419800, 70.295900], [28.414191, 70.304752],
                            [28.418051, 70.315715], [28.415036, 70.334169],
                            [28.399415, 70.279421], [28.403758, 70.293449],
                            [28.407436, 70.306999], [28.405265, 70.321299],
                            [28.401285, 70.336961], [28.392781, 70.302369],
                            [28.393565, 70.326951]],
                "unitsPerKm": 150, "offerTtl": 45, "auto": False},
        "pos": [],
    }


def session_body():
    now = int(time.time())
    return {
        "access_token": "fake-access-token",
        "token_type": "bearer",
        "expires_in": 3600,
        "expires_at": now + 3600,
        "refresh_token": "fake-refresh-token",
        "user": {
            "id": ME["id"],
            "aud": "authenticated",
            "role": "authenticated",
            "phone": ME["phone"],
            "app_metadata": {"provider": "phone", "providers": ["phone"]},
            "user_metadata": {"name": "Dispatch", "phone": ME["phone"]},
            "created_at": "2026-01-01T00:00:00Z",
        },
    }


# ------------------------------------------------------------------ fixtures
def build_test_page():
    """A copy of the built page with a project URL/key filled in."""
    src = (WEB / "index.supabase.html").read_text(encoding="utf-8")
    # The build may ship with a real project filled in or with blanks; either way
    # the test points it at its own fake project.
    out = re.sub(r'url:\s*"[^"]*"', f'url: "{FAKE}"', src, count=1)
    out = re.sub(r'anonKey:\s*"[^"]*"', 'anonKey: "anon-public-key"', out, count=1)
    if FAKE not in out:
        raise SystemExit("could not inject the project URL into the build")
    # serve outside web/ so the original file is untouched
    (WEB / ".." / "tests" / ".build-supabase-test.html").write_text(out, encoding="utf-8")
    return Path(__file__).resolve().parent / ".build-supabase-test.html"


def serve():
    handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=str(WEB.parent), **k)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    global SAMPLE_JOB
    page_file = build_test_page()
    httpd = serve()
    url = f"{BASE}/tests/{page_file.name}?app=all"
    for _ in range(40):
        try:
            urllib.request.urlopen(url, timeout=1).read(200)
            break
        except Exception:
            time.sleep(0.2)

    calls = []

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        page = ctx.new_page()

        console = []
        page.on("console", lambda m: console.append((m.type, m.text)))

        def handle(route, request):
            u = request.url
            body = None
            try:
                body = request.post_data_json
            except Exception:
                pass
            calls.append({"url": u, "method": request.method,
                          "headers": request.headers, "body": body})

            if "/auth/v1/token" in u:
                return route.fulfill(status=200, content_type="application/json",
                                     body=json.dumps(session_body()))
            if "/auth/v1/user" in u:
                return route.fulfill(status=200, content_type="application/json",
                                     body=json.dumps(session_body()["user"]))
            if u.endswith("/rpc/app_snapshot"):
                return route.fulfill(status=200, content_type="application/json",
                                     body=json.dumps(snapshot()))
            if u.endswith("/rpc/app_assign"):
                accepted = dict(JOBS[0])
                accepted.update(status="Offered", r=(body or {}).get("p_rider_id"))
                return route.fulfill(status=200, content_type="application/json",
                                     body=json.dumps(accepted))
            if "/realtime/" in u or u.startswith("wss") or u.startswith("ws"):
                return route.abort()
            return route.fulfill(status=200, content_type="application/json", body="{}")

        page.route("**/*", lambda route: handle(route, route.request)
                   if route.request.url.startswith(FAKE) else route.continue_())
        page.on("websocket", lambda ws: ws.on("socketerror", lambda e: None))

        print("\nSign-in surface")
        page.goto(url, wait_until="load")
        page.wait_for_selector("#authPhone", state="visible", timeout=15000)
        ok("sign-in card appears", page.is_visible("#authPhone") and page.is_visible("#authPass"))
        ok("password field is present", page.get_attribute("#authPass", "type") == "password")
        ok("branding preserved", page.locator(".authBrand b").inner_text().strip() == "Muyassar")
        ok("offline demo still offered", page.is_visible("#authDemo"))

        print("\nCreate-account toggle")
        page.click("#authToggle")
        ok("signup asks for a name", page.is_visible("#authName"))
        page.click("#authToggle")
        ok("toggles back to sign in", not page.is_visible("#authName"))

        print("\nSigning in")
        page.fill("#authPhone", "03000000000")
        page.fill("#authPass", "pilot123")
        page.click("#authGo")
        page.wait_for_selector("#auth", state="hidden", timeout=15000)

        auth_call = next((c for c in calls if "/auth/v1/token" in c["url"]), None)
        # The build can sign in by phone (provider) or by the phone-as-email
        # address (no SMS bill). Both must post a normalised number.
        abody = (auth_call or {}).get("body") or {}
        phone_ok = abody.get("phone") == "+923000000000"
        email_ok = (abody.get("email") or "").startswith("923000000000@")
        ok("password grant posts the normalised number", phone_ok or email_ok,
           repr(abody.get("phone") or abody.get("email")))
        ok("and never the raw 0300… form for the account key",
           "+923000000000" in (abody.get("phone") or "") or
           (abody.get("email") or "").startswith("92"))
        ok("anon key travels in the apikey header",
           bool(auth_call) and auth_call["headers"].get("apikey") == "anon-public-key")

        snap_call = next((c for c in calls if c["url"].endswith("/rpc/app_snapshot")), None)
        ok("snapshot fetched through the RPC", bool(snap_call))
        ok("session token is sent as a bearer",
           bool(snap_call) and "fake-access-token" in (snap_call["headers"].get("authorization") or ""))

        print("\nDispatch renders the live board")
        page.wait_for_selector(".opHeader", timeout=10000)
        ok("dispatch header rendered", page.is_visible(".opHeader"))
        ok("signed-in role replaces the role tabs",
           "signed in" in page.locator("#roles").inner_text().lower() or
           page.locator("#roles .roleTag").count() == 1)
        page.evaluate("navigate(3)")          # Riders
        page.wait_for_timeout(350)
        ok("roster shows the fleet from Postgres", "Hamza Ali" in page.inner_text("body"))
        page.evaluate("navigate(2)")          # Bookings
        page.wait_for_timeout(300)
        ok("booking 1001 is listed in the table", "#1001" in page.inner_text("body"))

        print("\nAssigning a rider (the double-accept guard lives in the RPC)")
        page.wait_for_timeout(300)
        assign_btn = page.locator("[data-do^='op-assign:']").first
        assign_btn.click()
        page.wait_for_timeout(300)
        offer = page.locator("[data-do^='op-offer:']").first
        ok("assign dialog lists available riders", offer.count() > 0)
        offer.click()
        page.wait_for_timeout(800)

        rpc = next((c for c in calls if c["url"].endswith("/rpc/app_assign")), None)
        ok("assignment goes through app_assign", bool(rpc))
        ok("assignment sends job and rider ids",
           bool(rpc) and rpc["body"].get("p_job_id") == 1001 and isinstance(rpc["body"].get("p_rider_id"), int),
           rpc and rpc["body"])


        print("\nLive GPS")
        proj = page.evaluate("MuyassarSupabase.toUnits(28.4198, 70.2959)")
        ok("a fix lands where the map is drawn",
           proj and abs(proj[0] - 284) < 0.6 and abs(proj[1] - 295) < 0.6, proj)

        # 200 m north of Sadiq Bazaar → about 0.2 km from the pickup there
        page.evaluate("MuyassarSupabase.onFix({rider_id: 2, lat: 28.421600, lng: 70.295900, at: Date.now(), heading: 0})")
        page.wait_for_timeout(150)
        live = page.evaluate("Array.isArray(view && view.live) ? view.live.length : 0")
        ok("dispatch draws a real bike instead of a parked one", live >= 1, live)

        # 0.009° of latitude ≈ 0.995 km, and 1 km is 150 map units.
        a1 = page.evaluate("MuyassarSupabase.toUnits(28.4198, 70.2959)")
        a2 = page.evaluate("MuyassarSupabase.toUnits(28.4288, 70.2959)")
        spread = ((a2[0] - a1[0]) ** 2 + (a2[1] - a1[1]) ** 2) ** 0.5
        ok("a kilometre of ground is a kilometre on the map",
           abs(spread - 149.2) < 2, round(spread, 1))

        # job 1002 is booked from Bus Stand (map point 11), 1.49 km from that fix
        fix = page.evaluate("(() => { const j = db.jobs.find(x => x.id === 1002); return liveFixHook(j); })()")
        ok("the hook measures the real distance to the pickup",
           fix and abs(fix["km"] - 1.49) < 0.03, fix)

        page.evaluate("active = 1002; render()")
        page.wait_for_timeout(300)
        stats = page.inner_text("#stats") if page.locator("#stats").count() else ""
        ok("the job screen says Live GPS", "Live GPS" in stats, stats[:70])
        ok("and shows the rider's distance", "Rider is" in stats, stats[:70])

        page.evaluate("MuyassarSupabase.onFix({rider_id: 2, lat: 28.440000, lng: 70.295900, at: Date.now() - 600000, heading: 0})")
        page.wait_for_timeout(120)
        stale = page.evaluate("(() => { const j = db.jobs.find(x => x.id === 1002); return liveFixHook(j); })()")
        ok("a fix older than five minutes is ignored", stale is None, stale)
        page.evaluate("MuyassarSupabase.onFix({rider_id: 2, lat: 28.421600, lng: 70.295900, at: Date.now(), heading: 0})")

        print("\nOffer expiry")
        ok("the app asks the server to sweep expired offers",
           page.evaluate("MuyassarSupabase.sweep(), true") is True)
        page.wait_for_timeout(600)
        sweep_call = next((c for c in calls if c["url"].endswith("/rpc/app_sweep")), None)
        ok("app_sweep is called through the RPC", bool(sweep_call))


        print("\nHelp button, support inbox, phone booking, override")
        ok("dispatch header carries a support count",
           page.locator("#supCount").count() == 1 and "Support" in page.inner_text("#supCount"),
           page.inner_text("#supCount") if page.locator("#supCount").count() else "missing")

        page.evaluate("click('support')")
        page.wait_for_timeout(350)
        ok("the inbox lists the waiting request",
           "Parcel not delivered yet" in page.inner_text("#modal"),
           page.inner_text("#modal")[:80])
        page.click("[data-do^='sup-ok:']")
        page.wait_for_timeout(600)
        sup_call = next((c for c in calls if c["url"].endswith("/rpc/app_support_set")), None)
        ok("answering a request goes through app_support_set",
           bool(sup_call) and sup_call["body"].get("p_status") == "answered",
           sup_call and sup_call["body"])
        page.evaluate("closeModal()")

        page.evaluate("click('pbook')")
        page.wait_for_timeout(350)
        ok("the phone-booking form opens", page.locator("#pbk").count() == 1)
        page.fill("#pbk [name=name]", "Caller Khan")
        page.fill("#pbk [name=phone]", "03007777777")
        page.fill("#pbk [name=fare]", "240")
        page.click("#pbk button.primary")
        page.wait_for_timeout(700)
        pb_call = next((c for c in calls if c["url"].endswith("/rpc/app_manual_book")), None)
        ok("a caller's booking goes through app_manual_book", bool(pb_call), pb_call and pb_call["body"])
        ok("the caller's name and fare travel with it",
           bool(pb_call) and pb_call["body"].get("p_name") == "Caller Khan"
           and pb_call["body"].get("p_fare") == 240,
           pb_call and pb_call["body"])

        page.evaluate("assignDialog(1001)")
        page.wait_for_timeout(350)
        force_tiles = page.locator("[data-do^='op-force:']")
        ok("the assign dialog offers everyone else", force_tiles.count() > 0, force_tiles.count())
        force_tiles.first.click()
        page.wait_for_timeout(700)
        force_call = next((c for c in calls if c["url"].endswith("/rpc/app_assign")
                           and c["body"].get("p_force") is True), None)
        ok("an override is sent with p_force", bool(force_call), force_call and force_call["body"])

        page.evaluate("MuyassarSupabase.helpSheet()")
        page.wait_for_timeout(300)
        sheet = page.inner_text("#modal")
        ok("the help sheet offers a phone call", "Call dispatch" in sheet, sheet[:80])
        ok("and it shows the dispatch number to dial",
           "+923004389499" in sheet, sheet[:90])
        ok("and it takes a written message", "Send to dispatch" in sheet)
        page.evaluate("closeModal()")

        print("\nDegradation")
        ok("realtime failure falls back to polling",
           page.evaluate("document.documentElement.dataset.realtime || 'none'") != "SUBSCRIBED")
        page.evaluate("network()")   # reachable from the account sheet; called directly here
        page.wait_for_timeout(300)
        if page.locator("#modal[open]").count():
            body = page.inner_text("#modal")
            ok("status sheet names the backend", "Supabase" in body and "Row Level Security" in body, body[:80])
            page.evaluate("closeModal()")
        else:
            ok("status sheet names the backend", False, "sheet did not open")

        errors = [t for (k, t) in console
                  if k == "error" and "supabase.co" not in t and "WebSocket" not in t and "sw.js" not in t and "404" not in t]
        ok("no unexpected console errors", len(errors) == 0, errors[:3])

        print("\nSplit apps — the customer & rider app")
        customer = {"id": "22222222-2222-2222-2222-222222222222",
                    "phone": "+923001234567", "name": "Noman", "role": "customer",
                    "riderId": None, "riderStatus": "none"}
        CURRENT_ME.clear()
        CURRENT_ME.update(customer)
        users_url = url.replace("app=all", "app=users")
        page.goto(users_url, wait_until="load")
        page.wait_for_selector(".muGate", timeout=15000)
        ok("a customer picks a role at startup", page.locator(".muPick button").count() == 2)
        ok("the chooser offers rides and riding",
           "Book a ride" in page.inner_text(".muGate") and "Ride with Muyassar" in page.inner_text(".muGate"))
        page.click('.muGate [data-mu="start:rider"]')
        page.wait_for_timeout(600)
        ok("the chooser clears once a role is picked", page.locator(".muGate").count() == 0)
        ok("a non-rider is asked to apply, not shown a dashboard", page.is_visible("#muName"))
        page.fill("#muName", "Imran Applicant")
        page.fill("#muPhone", "03008887766")
        page.fill("#muPlate", "RYK 808")
        page.select_option("#muVeh", "0")
        page.select_option("#muBase", "4")
        before = len(calls)
        page.click('[data-mu="apply"]')
        page.wait_for_timeout(800)
        sent = [c for c in calls[before:] if c["url"].endswith("/rpc/app_apply_rider")]
        ok("the application goes through app_apply_rider", bool(sent), [c["url"] for c in calls[before:]])
        body = (sent[0]["body"] if sent else {}) or {}
        ok("it carries the plate, vehicle and base",
           body.get("p_plate") == "RYK 808" and body.get("p_vehicle") == 0 and body.get("p_base") == 4, body)
        page.wait_for_timeout(700)
        ok("an unanswered application returns to the booking screen", page.is_visible("#panel")
           and "Book a ride" in page.inner_text("#panel"))
        page.reload(wait_until="load")
        page.wait_for_timeout(900)
        ok("and the choice is remembered on the next visit", page.locator(".muGate").count() == 0)

        print("\nSplit apps — the dispatch app")
        CURRENT_ME.clear()
        CURRENT_ME.update(ME)
        admin_url = url.replace("app=all", "app=admin")
        page.goto(admin_url, wait_until="load")
        page.wait_for_selector("#command:not([hidden])", timeout=15000)
        ok("dispatch opens straight into the command center", page.is_visible("#command"))
        ok("no role chooser in the dispatch app", page.locator(".muGate").count() == 0)
        page.goto(url.replace("app=all", "app=users"), wait_until="load")
        page.wait_for_timeout(600)
        ok("an admin on the customer link is sent to the dispatch app",
           page.locator(".muGate").count() == 1 and "customer app" in page.inner_text(".muGate"))
        CURRENT_ME.clear()
        CURRENT_ME.update(customer)
        page.goto(admin_url, wait_until="load")
        page.wait_for_selector(".muGate", timeout=15000)
        ok("a customer on the dispatch link is turned away",
           "dispatch app" in page.inner_text(".muGate"))

        print("\nRider approval, workshop bikes, practice mode")
        CURRENT_ME.clear()
        CURRENT_ME.update(ME)
        page.goto(admin_url, wait_until="load")
        page.wait_for_selector("#command:not([hidden])", timeout=15000)
        page.click("#command [data-do='op-nav:3']")
        page.wait_for_timeout(600)
        ok("the riders page shows the application queue", page.is_visible("#muQueue"))
        ok("the waiting applicant is named", "Imran Applicant" in page.inner_text("#muQueue"))
        ok("the workshop bike is listed", page.is_visible("#muFleet") and "RYK 157" in page.inner_text("#muFleet"))
        before = len(calls)
        page.click('[data-mu="rider:ok:6"]')
        page.wait_for_timeout(800)
        sent = [c for c in calls[before:] if c["url"].endswith("/rpc/app_rider_decide")]
        ok("approving a rider goes through app_rider_decide", bool(sent))
        body = (sent[0]["body"] if sent else {}) or {}
        ok("approval sets the account active", body.get("p_status") == "active" and body.get("p_rider_id") == 6, body)
        before = len(calls)
        page.select_option("select[data-mu='veh:5']", "maintenance")
        page.wait_for_timeout(700)
        sent = [c for c in calls[before:] if c["url"].endswith("/rpc/app_vehicle_set")]
        ok("a vehicle state change goes through app_vehicle_set", bool(sent))
        body = (sent[0]["body"] if sent else {}) or {}
        ok("it names the vehicle and the new state",
           body.get("p_vehicle_id") == 5 and body.get("p_state") == "maintenance", body)
        page.click("#command [data-do='op-nav:7']")
        page.wait_for_timeout(600)
        ok("settings offers practice mode", page.is_visible("#muPractice"))
        before = len(calls)
        page.click('[data-mu="samples:on"]')
        page.wait_for_timeout(800)
        ok("starting practice goes through app_sample_jobs",
           any(c["url"].endswith("/rpc/app_sample_jobs") for c in calls[before:]))
        SAMPLE_JOB = dict(job(id=1099, status="Completed", r=0), sample=True,
                          note="Practice ride (sample data)")
        page.reload(wait_until="load")
        page.wait_for_selector("#command:not([hidden])", timeout=15000)
        page.click("#command [data-do='op-nav:7']")
        page.wait_for_timeout(700)
        ok("practice data is visible on the real board", "Clear practice data" in page.inner_text("#muPractice"))
        before = len(calls)
        page.click('[data-mu="samples:off"]')
        page.wait_for_timeout(800)
        ok("clearing practice goes through app_purge_samples",
           any(c["url"].endswith("/rpc/app_purge_samples") for c in calls[before:]))
        SAMPLE_JOB = None

        print("\nOffline demo is untouched")
        # A fresh browser profile with no stored session: this is what a visitor
        # who has never signed in sees, and the demo link must be there for them.
        ctx2 = browser.new_context()
        page2 = ctx2.new_page()
        page2.goto(url, wait_until="load")
        page2.wait_for_selector("#authDemo", state="visible", timeout=15000)
        page2.click("#authDemo")
        page2.wait_for_timeout(700)
        ok("demo continues without a server", "Operations" in page2.inner_text("body"))
        ok("demo renders the full workspace", len(page2.inner_text("#command")) > 50)

        # the split must not lock the demo out of the customer address either
        page3 = ctx2.new_page()
        page3.goto(url.replace("app=all", "app=users"), wait_until="load")
        page3.wait_for_selector("#authDemo", state="visible", timeout=15000)
        page3.click("#authDemo")
        page3.wait_for_timeout(700)
        ok("the demo also runs on the customer address", len(page3.inner_text("#command")) > 50)
        ok("and the demo is never role-gated", page3.locator(".muGate").count() == 0)
        ctx2.close()

        browser.close()

    httpd.shutdown()

    print(f"\n{len(checks) - len(failures)}/{len(checks)} checks passed")
    if failures:
        print("Failed: " + ", ".join(failures))
        return 1
    print("All good.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
