"""Build the single portable HTML file with Python 3. No external packages.

Profiles:

    python3 build.py                      → index.html          (self-hosted, one demo app)
    python3 build.py --profile supabase   → index.supabase.html (the customer & rider app)
                                            admin.supabase.html (the dispatch app)

Both live files are the same code; the build only writes a different default
surface into the page. A URL can override it at any time:

    ?app=users   customer + rider, with the startup chooser
    ?app=admin   dispatch only
    ?app=all     the old three-tab workspace (used by the offline demo + tests)

Every file still opens standalone in a browser as the offline demo.
"""
from pathlib import Path
import json, base64, sys

BASE = Path(__file__).resolve().parent

PROFILE = "service"
if "--profile" in sys.argv:
    PROFILE = sys.argv[sys.argv.index("--profile") + 1]
if PROFILE not in ("service", "supabase"):
    raise SystemExit("unknown profile: " + PROFILE)


def text(name):
    return (BASE / name).read_text(encoding="utf-8")


# Keep the professional visual layer last so it can safely override both
# customer/rider and dispatch styles without changing application behaviour.
css = "\n".join(text("src/" + n) for n in (
    "style.css", "command.css", "spot.css", "online.css", "professional.css"
))
APP_JS = ("map.js", "maps-api.js", "command.js", "spot.js", "app.js")

if PROFILE == "supabase":
    # The Supabase client library ships inline so the file works from a phone,
    # from an APK asset bundle, or double-clicked from a downloads folder.
    # split.js is additive: it only runs in the live build.
    js = "\n".join(
        [text("vendor/supabase.js")]
        + [text("src/" + n) for n in APP_JS]
        + [text("src/" + n) for n in ("config.js", "supabase.js", "split.js")]
    )
    OUTPUTS = (("index.supabase.html", "users"), ("admin.supabase.html", "admin"))
else:
    js = "\n".join(text("src/" + n) for n in APP_JS + ("online.js",))
    OUTPUTS = (("index.html", "all"),)

icons = json.loads(text("assets/icons.json"))
assets = {}
for n in ("bike", "car", "rickshaw", "font", "admin", "driver", "sunset"):
    ext, mime = ("woff2", "font/woff2") if n == "font" else ("webp", "image/webp")
    data = base64.b64encode((BASE / "assets" / f"{n}.{ext}").read_bytes()).decode()
    assets[n] = "data:" + mime + ";base64," + data
licenses = text("assets/Lucide-LICENSE.txt") + "\n" + text("assets/OFL.txt")


def assemble(surface):
    s = text("src/layout.html").replace("@css@", css).replace("@js@", js)
    for name, svg in icons.items():
        s = s.replace("@i:" + name + "@", svg)
    s = s.replace("@icons@", json.dumps(icons))
    for n, data in assets.items():
        s = s.replace("@" + n + "@", data)
    s = s.replace("@surface@", surface)
    if surface == "admin":
        # the dispatch board installs as its own app
        s = s.replace('<link rel="manifest" href="/manifest.webmanifest">',
                      '<link rel="manifest" href="/dispatch.webmanifest">', 1)
    s = s.replace("</head>", "<!-- " + licenses.replace("--", "—") + " -->\n</head>")
    return s


for out, surface in OUTPUTS:
    page = assemble(surface)
    (BASE / out).write_text(page, encoding="utf-8")
    print(f"built web/{out} ({PROFILE} · surface {surface}) {len(page)} bytes")
