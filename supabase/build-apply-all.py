#!/usr/bin/env python3
"""Concatenate the migrations into the two one-paste install files.

    python3 build-apply-all.py

apply-all.sql          full, with comments — the one to keep in the repo
apply-all-compact.sql  comments stripped — the one to paste in a browser tab
"""
from pathlib import Path

BASE = Path(__file__).resolve().parent
FILES = [
    "migrations/0001_schema.sql",
    "migrations/0002_rls.sql",
    "migrations/0003_functions.sql",
    "migrations/0004_realtime.sql",
    "migrations/0005_live.sql",
    "migrations/0006_support.sql",
    "migrations/0007_split.sql",
    "seed.sql",
]

full, compact = [], []
full.append(
    "-- ===========================================================================\n"
    "-- Muyassar · one-paste install\n"
    "-- Paste this whole file into Supabase → SQL Editor → Run.\n"
    "-- It applies 0001 schema, 0002 RLS, 0003 functions, 0004 realtime,\n"
    "-- 0005 live tracking, then seed.  Safe to run twice: every statement is\n"
    "-- idempotent.\n"
    "-- ===========================================================================\n"
)
for f in FILES:
    text = (BASE / f).read_text(encoding="utf-8")
    full.append(f"\n-- ####################  {f}  ####################\n\n" + text)
    compact.append(f"-- {f}")
    for line in text.splitlines():
        t = line.strip()
        if not t or t.startswith("--"):
            continue
        compact.append(line)

(BASE / "apply-all.sql").write_text("\n".join(full), encoding="utf-8")
(BASE / "apply-all-compact.sql").write_text("\n".join(compact), encoding="utf-8")
print(f"apply-all.sql         {len(open(BASE/'apply-all.sql').read())} bytes")
print(f"apply-all-compact.sql {len(open(BASE/'apply-all-compact.sql').read())} bytes")
