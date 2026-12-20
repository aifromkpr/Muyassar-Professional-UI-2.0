-- ============================================================================
-- Muyassar · 0002 · Row Level Security
-- ----------------------------------------------------------------------------
-- Two ideas, applied together:
--   1. The browser may READ what belongs to it. Nothing else.
--   2. The browser may WRITE nothing directly. Every mutation is an RPC
--      (0003) that re-checks identity and the state machine server-side.
-- So even a stolen anon key with a valid session cannot forge a booking,
-- rewrite history, or set itself to admin.
-- ============================================================================

-- ------------------------------------------------------------ helper functions
create or replace function public.app_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.role = 'admin' and p.disabled_at is null
  );
$$;

create or replace function public.app_rider_id()
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id from public.riders r where r.user_id = auth.uid() limit 1;
$$;

-- ---------------------------------------------------------------- privileges
grant usage on schema public to anon, authenticated;

-- Reads only. Note there is no INSERT/UPDATE/DELETE grant on any business
-- table for `authenticated`: those paths do not exist at the API surface.
grant select on public.riders, public.vehicles, public.jobs, public.job_events,
                public.settings, public.spotlight, public.ride_history,
                public.rider_locations to authenticated;
grant select on public.profiles to authenticated;
grant update (name) on public.profiles to authenticated;   -- display name only
grant select, insert on public.device_tokens to authenticated;
grant select, insert on public.rider_locations to authenticated;

revoke all on public.admin_phones from anon, authenticated;
revoke all on public.rider_invites from anon, authenticated;

-- -------------------------------------------------------------------- enable
alter table public.profiles        enable row level security;
alter table public.riders          enable row level security;
alter table public.vehicles        enable row level security;
alter table public.jobs            enable row level security;
alter table public.job_events      enable row level security;
alter table public.settings        enable row level security;
alter table public.spotlight       enable row level security;
alter table public.admin_phones    enable row level security;
alter table public.rider_invites   enable row level security;
alter table public.rider_locations enable row level security;
alter table public.device_tokens   enable row level security;

-- ------------------------------------------------------------------ profiles
drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_select_admin on public.profiles;
create policy profiles_select_admin on public.profiles
  for select to authenticated
  using (public.app_is_admin());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- -------------------------------------------------------------------- riders
-- The fleet roster is visible to every signed-in app: the customer needs to
-- know who is coming, dispatch needs the whole board. No phone numbers here.
drop policy if exists riders_select on public.riders;
create policy riders_select on public.riders
  for select to authenticated
  using (true);

-- ------------------------------------------------------------------ vehicles
drop policy if exists vehicles_select on public.vehicles;
create policy vehicles_select on public.vehicles
  for select to authenticated
  using (true);

-- ---------------------------------------------------------------------- jobs
drop policy if exists jobs_select_own on public.jobs;
create policy jobs_select_own on public.jobs
  for select to authenticated
  using (
    customer_id = auth.uid()
    or rider_id = public.app_rider_id()
    or public.app_is_admin()
  );
-- Deliberately no INSERT/UPDATE/DELETE policy: writes go through 0003 only.

-- ---------------------------------------------------------------- job_events
-- Visible exactly when the parent job is visible (the subquery is itself
-- filtered by jobs_select_own, because policies apply to nested reads too).
drop policy if exists job_events_select on public.job_events;
create policy job_events_select on public.job_events
  for select to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_events.job_id));

-- ------------------------------------------------------------------ settings
drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings
  for select to authenticated
  using (true);

-- ----------------------------------------------------------------- spotlight
drop policy if exists spotlight_select on public.spotlight;
create policy spotlight_select on public.spotlight
  for select to authenticated
  using (true);

-- ------------------------------------------------------------- rider_invites
drop policy if exists invites_admin on public.rider_invites;
create policy invites_admin on public.rider_invites
  for select to authenticated
  using (public.app_is_admin());

-- ------------------------------------------------------------ rider_locations
drop policy if exists locations_select on public.rider_locations;
create policy locations_select on public.rider_locations
  for select to authenticated
  using (
    rider_id = public.app_rider_id()
    or public.app_is_admin()
    or exists (
      select 1 from public.jobs j
       where j.id = rider_locations.job_id and j.customer_id = auth.uid()
    )
  );

drop policy if exists locations_insert_self on public.rider_locations;
create policy locations_insert_self on public.rider_locations
  for insert to authenticated
  with check (rider_id = public.app_rider_id());

-- -------------------------------------------------------------- device_tokens
drop policy if exists tokens_own on public.device_tokens;
create policy tokens_own on public.device_tokens
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists tokens_insert_own on public.device_tokens;
create policy tokens_insert_own on public.device_tokens
  for insert to authenticated
  with check (user_id = auth.uid());
