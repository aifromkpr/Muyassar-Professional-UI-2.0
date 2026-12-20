#!/usr/bin/env python3
"""Build the app from web/ and publish it into public/.

    python3 publish.py

Cloudflare serves the `public/` folder exactly as it is committed, so run this
after any change and commit the result:

    python3 publish.py && git add -A && git commit -m "rebuild" && git push

Nothing here needs Node, npm or a bundler — the app is one HTML file per surface.
"""
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
PUB = ROOT / "public"

print("building…")
subprocess.run([sys.executable, "build.py", "--profile", "supabase"], cwd=WEB, check=True)

(PUB / "assets").mkdir(parents=True, exist_ok=True)

pairs = [("index.supabase.html", "index.html"), ("admin.supabase.html", "admin.html")]
for src, dst in pairs:
    text = (WEB / src).read_text(encoding="utf-8")
    if dst == "admin.html":
        # the dispatch board installs as its own app
        text = text.replace('<link rel="manifest" href="/manifest.webmanifest">',
                            '<link rel="manifest" href="/dispatch.webmanifest">', 1)
    (PUB / dst).write_text(text, encoding="utf-8")
    print(f"  public/{dst}  {len(text):,} bytes")

for extra in ("manifest.webmanifest", "dispatch.webmanifest", "sw.js"):
    src = ROOT / extra
    if not src.exists():
        src = WEB / extra
    if src.exists():
        shutil.copy2(src, PUB / extra)
        print(f"  public/{extra}")

app = (PUB / "index.html").read_text(encoding="utf-8")
m = re.search(r'url:\s*"([^"]*)"', app)
k = re.search(r'anonKey:\s*"([^"]*)"', app)
print("\n  project:", m.group(1) if m else "MISSING")
print("  key    :", (k.group(1)[:22] + "…") if k else "MISSING")
if not m or not m.group(1).startswith("https://"):
    raise SystemExit("the Supabase URL is missing — check web/src/config.js")
print("\npublish complete. Commit public/ to deploy.")
