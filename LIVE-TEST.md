# Muyassar Cloudflare + Supabase live-test package

This is the existing Muyassar 1.5/1.6 HTML app with its Supabase backend configuration. It is not the three dashboard prototypes.

## What is included

- `public/` — the built customer, rider and dispatch app served by Cloudflare.
- `wrangler.jsonc` — Cloudflare Worker configuration; static assets are in `./public`.
- `web/src/config.js` and the built HTML files — the existing Supabase project URL and publishable key.
- `supabase/setup-new-project.sql` and `Muyassar-1.6.0-DB.sql` — the one-paste schema for a new or empty Supabase project.
- `supabase/migrations/` and `supabase/seed.sql` — migrations and seed data used by the local database tests.

## Supabase

1. Use the existing Supabase project configured in the app. If it is already initialized, do not rerun the setup SQL unless you intentionally want to reseed it.
2. For a new or empty project, manually paste `supabase/setup-new-project.sql` into the Supabase SQL editor and run it once.
3. Keep the existing publishable/anon configuration in `web/src/config.js`. Never put a service-role or secret key in browser code.

## Cloudflare

1. Use the existing `muyassar-app` Worker/repository.
2. Leave the build command empty; `public/` is already built.
3. Deploy with `npx wrangler deploy` from this folder.
4. Keep the assets directory set to `./public` and enable the Workers.dev route for testing.

## GitHub Actions deployment

The package includes:

- `.github/workflows/cloudflare-deploy.yml` — deploys on pushes to `main` and on manual runs.
- `.github/workflows/supabase-migrations.yml` — manual runs only; it shows migration status and a dry run by default, with an optional **Apply** step.

Add these values in **GitHub → Settings → Secrets and variables → Actions → New repository secret**:

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`
- `SUPABASE_ACCESS_TOKEN`
- `SUPABASE_PROJECT_REF`
- `SUPABASE_DB_PASSWORD`

No secret values are committed to the repository. The Cloudflare token should be limited to deploying the intended Worker. The Supabase workflow uses CLI v3 and does **not** include seed data. Before the first **Apply**, review the migration status and dry run carefully: a project initialized through the SQL editor may have a different migration history. Do not apply until that history has been reconciled.

## Verification completed

- `python3 tests/browser-supabase.py` — **68/68 checks passed** against a mocked Supabase HTTP surface.
- `cd supabase && npm install && npm test` — **136/136 checks passed** against a local PGlite database.
- `actionlint .github/workflows/*.yml` — workflow syntax checks passed.
- `npx wrangler@4.42.0 deploy --dry-run` — Cloudflare configuration validated without deploying.

No live Supabase database was modified by these tests, and no workflow was run against a hosted project.
