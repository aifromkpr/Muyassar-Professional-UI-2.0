# Which project becomes the native app — and why

**18 Dec 2026 · Muyassar 1.6.0**

## The answer: Project B, Muyassar 1.5 (Supabase + Cloudflare repo `muyassar-app`)

Not because it is prettier — because it is the only one that can actually work inside an Android WebView,
and it already holds more of the product.

| | **A — Google AI** (React/Firebase) | **B — Muyassar 1.5** (HTML/Supabase) |
|---|---|---|
| Code size | 47 files, App.tsx 60 KB, CommandCenter 80 KB | 197 KB JS across 8 modules |
| Build | Vite + TS → `dist/` (good) | python build → one HTML per surface |
| **Sign-in** | **`signInWithPopup` — Google only** | **phone + password** |
| Works inside an APK? | **No, not as written** — popups are blocked in a WebView; needs `signInWithRedirect` + SHA-1 fingerprints + OAuth client, and still excludes every rider without Gmail | **Yes** — plain HTTPS calls to Supabase, session in local storage |
| Rider approval / suspend | yes | yes |
| Vehicle states (active/maintenance/retired) | yes | yes |
| Practice mode | **no** | yes |
| Force-assign with reason | **no** | yes |
| Manual phone booking | no | yes |
| Parcel service | yes | yes |
| Offers / campaigns | no (only a "promo" field in the blueprint) | **yes, as of 1.6.0** |
| Tests | 1 rules file | **136 DB · 68 browser · 14 offline** |
| Data integrity | Firestore rules (24 KB) | Postgres RLS + RPC-only writes + transactional assignment |

Two things decide it. **Auth**: A's sign-in is a browser popup — the single biggest cause of failed
Capacitor builds, and it locks out riders without a Google account, which in Rahim Yar Khan is most of
them. **Completeness**: B already has the dispatch workflows, A does not.

A is not wasted: keep it as the design reference and the place to experiment with Gemini. It just is
not the shipping app.

---

## What "native" means here — and what it honestly does not

The APK is a **Capacitor shell**: a real installable Android app (`pk.muyassar.rides`) with an icon, a
splash, real GPS and no browser chrome — the same HTML, engines and CSS you have already tested, inside
a native WebView.

**It gets you:** installable from a file, home-screen icon, real permissions, works from the moment it
opens, no address bar, no "add to home screen" ritual, GPS through the Android location service.

**It does not get you:** a Kotlin/Swift rewrite, background tracking while the app is closed, or Play
Store publishing (that needs a signing key and a store listing — separate, small job).

### What is already in place for it

- `native/prepare.mjs` copies the shipped `public/` into `native/www` and switches off the service
  worker — a cached shell only fights app updates — and flags the app as native.
- `native/patch-manifest.mjs` adds INTERNET, fine/coarse location, network state, vibrate.
- `capacitor.config.json`: appId `pk.muyassar.rides`, app name `Muyassar`, `androidScheme https`.
- The app already has the pieces a shell needs: safe-area CSS, an offline banner, geolocation with a
  permission prompt, `localStorage` caching for a cold start on a weak signal.

### How the APK is built — no Android Studio on your machine

`.github/workflows/android.yml` builds it in the cloud. On GitHub: **Actions → Android APK → Run
workflow** (or push a tag `apk-1.6.0`). It installs Node 22 + Java 21 + the Android SDK, runs the two
native scripts, then `assembleDebug`, and uploads **`muyassar-apk`** as a downloadable artifact — the
`app-debug.apk` inside installs on any Android phone (allow "install unknown apps").

Locally, if you ever want it: `cd native && npm install && npm run android:add && npm run apk`.

---

## Features — what is done, what is queued

**Done in 1.6.0** — `supabase/migrations/0008_offers.sql`, verified on a blank database:

| | |
|---|---|
| `campaigns` table | name, date range, percent, which vehicles, which services, optional job cap, on/off |
| `app_campaign_live()` | what a customer may see: only offers live today |
| `app_campaign_list()` | what dispatch sees: every offer with `used` count and `live` flag |
| `app_campaign_save()` / `app_campaign_delete()` | dispatch only; **used offers cannot be deleted, only switched off** |
| `app_book()` | now prices every booking itself: best live offer applied, `list_fare` / `discount` / `campaign_id` recorded |

Verified end to end: Rs 300 bike ride → **Rs 255** with a 15% offer; a rickshaw and a parcel are
correctly **not** discounted; a 1-job capped offer discounts once and stops; a customer cannot create or
delete offers; switching an offer off stops the discount immediately; re-running the file is safe.

**Queued, in this order** — each ships as its own version so the APK never regresses:

| # | Version | Feature | Work |
|---|---|---|---|
| 1 | 1.6.1 | Offers on screen | dispatch panel to create/switch off; customer sees the badge and the struck-through price at checkout |
| 2 | 1.6.2 | Ratings both ways | customer rates the rider after a completed job; rider's average on his card and in dispatch |
| 3 | 1.6.3 | Parcel delivery code | 4-digit code shown at pickup, entered by the receiver before "Delivered" |
| 4 | 1.6.4 | Terms & privacy + change password | two static pages; "change password" for a signed-in account (email reset is impossible for phone accounts — unchanged) |

Nothing is left behind in project A: practice mode, force-assign, manual booking and support already
live in B, and offers arrived with 1.6.0.

---

## One consequence worth stating plainly

**Once the APK is installed, the Cloudflare URL stops being the customer's door.** The app talks
straight to `nbauzubmobbnikqnkiql.supabase.co`. The web URL keeps its real job — **dispatch on a
desktop** (`/admin`) and an install-free fallback for anyone who refuses to install.

So the launch order becomes: apply `Muyassar-1.6.0-DB.sql` → build the APK → install it on Maqsood's,
Nadeem's and Noman's phones → the web admin URL is only needed for the office.
