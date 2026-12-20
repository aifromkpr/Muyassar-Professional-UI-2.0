# Changelog

## 1.6.0 — 2026-12-18 — native + offers

**Native**
- `native/` Capacitor shell: appId `pk.muyassar.rides`, app name Muyassar, webDir `www`.
- `prepare.mjs` copies `public/` into `www`, disables the service worker inside the shell, flags native.
- `patch-manifest.mjs` adds location, network-state, vibrate and internet permissions.
- `.github/workflows/android.yml` builds an installable debug APK in the cloud and uploads it.

**Offers (migration 0008)**
- `campaigns` table: date range, percent, vehicles, services, optional job cap, on/off.
- `app_campaign_live()` / `app_campaign_list()` / `app_campaign_save()` / `app_campaign_delete()`.
- `app_book()` prices the booking itself: best live offer applied, `list_fare`, `discount`,
  `campaign_id` recorded on the job; `app_job_json` exposes all three.
- Dispatch-only writes; used offers can be switched off but never deleted; re-runnable.

**Decision**
- The native app is built from this project, not from `google-ai-muyassar` — its sign-in is a browser
  popup (unusable in a WebView) and it lacks practice mode, force-assign and manual booking.

**Unchanged**
- Web files identical to 1.5.1, so `Muyassar-1.5.1-Site.zip` is still the correct site bundle.

## 1.5.1 — 2026-12-18 — naming

- Repo and Cloudflare Worker renamed to **`muyassar-app`**, so this app can never be mistaken
  for `google-ai-muyassar` again. `wrangler.jsonc` carries the same name.
- No change to the served files or the database; `Muyassar-1.5.0-DB.sql` still applies.

## 1.5.0 — 2026-12-18 — launch

First release built for GitHub → Cloudflare continuous deployment.

**Two apps, one build**
- `/` — customers and riders, with a startup chooser that is remembered.
- `/admin` — dispatch only, installs as its own app ("Dispatch", `dispatch.webmanifest`).
- Either file accepts `?app=users` / `?app=admin`; `?app=all` restores the old three-tab workspace.

**Riders**
- Apply from their own phone (“Ride with Muyassar”) → dispatch approves, suspends or rejects.
- An unapproved or suspended rider cannot come on duty and cannot be assigned work.
- Suspension never blocks sign-in; it only removes the rider workspace.

**Fleet**
- Vehicles carry `active / maintenance / retired` plus colour. A workshop bike is never
  auto-offered and cannot be assigned without an explicit override.

**Dispatch**
- Practice mode: five sample bookings on the real board, cleared in one tap.
- Support inbox (customer + rider requests), manual phone/walk-in booking, force-assign with
  the reason written into the job trail.

**Database**
- Schema `0001`–`0007`, RLS everywhere, RPC-only mutations.
- `app_snapshot` returns `vehicles[]` and each rider's `status`.
- `setup-new-project.sql` builds a complete database from nothing, with the real dispatch
  number and rider invite.

**Verified**
- 136 database checks · 68 browser checks · 14 offline-demo checks.
