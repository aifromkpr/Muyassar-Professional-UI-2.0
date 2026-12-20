# Muyassar — rides & parcels, Rahim Yar Khan

The live app. Bike, car and rickshaw rides plus parcel delivery, with a dispatch
board, rider approval and an offline demo. Supabase is the database, Cloudflare
serves the files, and this repository is the only source.

> **There are two separate projects. Keep them apart.**
>
> | | Project A — **Muyassar** (this repo) | Project B — **Google AI build** |
> |---|---|---|
> | Repo | `muyassar-app` (this one) | `google-ai-muyassar` |
> | Stack | one HTML file + Supabase Postgres | React + TypeScript + **Firebase** |
> | Deployed by | **Cloudflare**, `public/` folder | Google AI Studio / Firebase hosting |
> | Sign-in | mobile number + password | Google account |
>
> Cloudflare must be pointed at **this** repo only. If it is pointed at
> `google-ai-muyassar`, the customer URL starts serving the Firebase app instead
> of Muyassar — and that app cannot sign anyone in without a Google account.

---

## What Cloudflare should do

Cloudflare Pages (or Workers with static assets), connected to this repository:

| Setting | Value |
|---|---|
| Framework preset | **None** |
| Build command | `npm run build` |
| Build output directory | `public` |
| Node version | *irrelevant — no build step runs* |

The build command runs `python3 publish.py`, regenerating `public/` from `web/src/` before Wrangler deploys the static assets configured in `wrangler.jsonc`.

| Address | Who it is for |
|---|---|
| `/` | Customers and riders. Asks “Book a ride or parcel?” / “Ride with Muyassar?” |
| `/admin` | Dispatch only. The command centre. Never share this link. |

---

## The database

Two Supabase projects exist. The app inside `public/` points at the one printed
by `python3 publish.py` — check it there before you deploy.

| Project | Ref | Contains |
|---|---|---|
| **current — the app points here** | `nbauzubmobbnikqnkiql` | set up with `supabase/setup-new-project.sql` |
| previous live service | `xtqnnvylpjhfsfshuzhc` | the pilot data: riders, bookings, settings |
| spare | `jxpyrreqczlqluachzjc` | empty |

**Pointing the app at a different project** — edit `web/src/config.js`:

```js
window.MUYASSAR_SUPABASE = {
  url: "https://YOURPROJECT.supabase.co",
  anonKey: "sb_publishable_…",
  auth: "email",
};
```

then `python3 publish.py` and commit. The anon key is public by design: Row Level
Security decides what a browser can reach. **Never** put the `service_role` key
in this file or anywhere a phone can load.

**A brand-new project** needs the schema before the app will work:
`supabase/setup-new-project.sql` creates everything, seeds the 17 Rahim Yar Khan
stops, and registers the real dispatch number and rider. On a project already at
0005, paste `supabase/upgrade-0006-0007.sql` instead.

Accounts are created from the app itself: tap **“New here? Create an account”**.
A number listed in the `admin_phones` table becomes dispatch automatically; a
number in `rider_invites` becomes a rider. Everyone else is a customer, and can
apply to ride from the app — dispatch approves them in **Riders**.

---

## Editing the app

```bash
python3 publish.py          # build web/ → public/
git add -A && git commit -m "…" && git push
```

Never edit `public/*.html` by hand: it is generated from `web/src/`.

| Path | What lives there |
|---|---|
| `web/src/` | map, dispatch board, booking UI, Supabase layer, the split/surfaces module |
| `web/build.py` | inlines CSS, JS, icons and fonts into one HTML file per surface |
| `web/assets/` | icons, vehicle art, the Urdu scooter mark, fonts |
| `public/` | **what Cloudflare serves** — generated, committed |
| `supabase/migrations/` | `0001`–`0007`, the schema and every rule, in order |
| `supabase/tests/` | the database test suite (PGlite — no server needed) |
| `tests/` | browser tests against the real built page |

## Tests

```bash
cd supabase && npm install && npm test     # 136 database checks
python3 tests/browser-supabase.py          # 68 browser checks (mocked Supabase HTTP)
python3 tests/browser.py                   # 14 checks, offline demo
```

All three pass on every change. They run without a Supabase project and without
network access to one.
working fine
---

## Two rules that keep this safe

1. **Dispatch is a phone number, not a shared password.** `admin_phones` decides
   who is dispatch. Anyone can create an account with any number, so this table
   is the lock — keep it to real numbers only, and delete anything that looks
   like a placeholder (`+923000000000` was one, and has been removed).
2. **The browser never decides money or assignment.** Fares, accept/decline,
   dispatch and approvals are Postgres functions. A tampered page can ask, but
   it cannot grant itself anything.
