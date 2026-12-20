#!/usr/bin/env python3
"""Point the built Supabase app at your project without rebuilding anything.

    python3 configure.py --url https://abcd.supabase.co --key eyJhbGciOi...

Writes the values into src/config.js (for future builds) and into the already
built index.supabase.html (so the file you have is the file that ships).

The anon key is public by design: Row Level Security decides what it can reach.
Never paste the service_role key here.
"""
import argparse
import json
import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
BUILT = BASE / "index.supabase.html"
SOURCE = BASE / "src" / "config.js"

# Matches the whole object literal, comments and all.
PATTERN = re.compile(r"window\.MUYASSAR_SUPABASE\s*=\s*\{(?:[^{}]|\{[^{}]*\})*\}")


def block(url: str, key: str, auth: str) -> str:
    return (
        "window.MUYASSAR_SUPABASE = {\n"
        f'  url: {json.dumps(url)},\n'
        f'  anonKey: {json.dumps(key)},\n'
        f'  auth: {json.dumps(auth)},\n'
        "}"
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Configure the Muyassar Supabase build")
    ap.add_argument("--url", required=True, help="https://<ref>.supabase.co")
    ap.add_argument("--key", required=True, help="anon / public key")
    ap.add_argument("--auth", default="phone", choices=["phone", "email"])
    ap.add_argument("--out", default=None, help="read/write this HTML instead of index.supabase.html")
    args = ap.parse_args()

    url = args.url.strip().rstrip("/")
    if not url.startswith("https://"):
        print("The project URL must start with https://", file=sys.stderr)
        return 2
    key = args.key.strip()
    # Two generations of keys are in the wild:
    #   legacy:      eyJ… (JWT, the old "anon" key)
    #   current:     sb_publishable_…  (public, same job)
    # Both are safe in a browser. Secret keys (sb_secret_… / service_role) are not.
    if key.startswith("sb_secret"):
        print("That is a SECRET key. It bypasses every rule. Do not use it here — "
              "use the publishable (or anon) key.", file=sys.stderr)
        return 2
    if not (key.startswith("eyJ") or key.startswith("sb_publishable_")):
        print("Warning: that does not look like a publishable/anon key.", file=sys.stderr)
    if key.startswith("sb_publishable_"):
        print("publishable key detected (new-style, equivalent to the old anon key)")

    new = block(url, key, args.auth)

    src = SOURCE.read_text(encoding="utf-8")
    if not PATTERN.search(src):
        print("Could not find the config block in src/config.js", file=sys.stderr)
        return 1
    SOURCE.write_text(PATTERN.sub(new, src, count=1), encoding="utf-8")
    print(f"updated {SOURCE.relative_to(BASE)}")

    target = Path(args.out) if args.out else BUILT
    if target.exists():
        html = target.read_text(encoding="utf-8")
        if not PATTERN.search(html):
            print(f"Could not find the config block in {target}", file=sys.stderr)
            return 1
        target.write_text(PATTERN.sub(new, html, count=1), encoding="utf-8")
        print(f"updated {target} ({target.stat().st_size} bytes)")
    else:
        print(f"{target} not found — run: python3 build.py --profile supabase")

    print(f"project: {url} · auth: {args.auth}")
    print("Next: open the app, sign up each phone once, then sign in.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
