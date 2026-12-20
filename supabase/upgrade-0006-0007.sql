-- ===========================================================================
-- Muyassar · one-shot upgrade to 1.6   (support + split, 0006 + 0007)
--
-- Your project is at 0005. This file adds everything in 0006 (support
-- requests) and 0007 (separate apps, rider approval, vehicle status,
-- practice mode) in the right order, so nothing references a table that does
-- not exist yet.
--
-- Paste the whole file into the Supabase SQL editor and press Run ONCE.
-- It is additive and idempotent: paste it twice if you like, nothing breaks,
-- no row is deleted, no table is dropped.
--
-- Expect: "Success. No rows returned."
-- ===========================================================================


-- ##########################################################################
-- #  0006 · SUPPORT REQUESTS
-- ##########################################################################

-- ============================================================================
-- Muyassar · 0006 · Support, phone bookings, and dispatch override
-- ----------------------------------------------------------------------------
-- Sprint 2, first slice. Three things:
--
--   1. SUPPORT      a Help button on the rider and customer screens writes a
--                   request into support_requests; dispatch sees it on the board
--                   and marks it answered. Every request is kept as a record.
--   2. PHONE BOOKING dispatch can take a booking on the phone for someone who
--                   has no account (the caller's name and number live on the
--                   booking, and dispatch owns the row).
--   3. OVERRIDE     app_assign gains p_force: a human may put a job on a rider
--                   who is off duty, on the wrong vehicle, or who declined it.
--                   The database records that it was an override.
--
-- Functions already in 0005 are re-defined where their body changes
-- (app_assign, app_snapshot). Migrations stay append-only.
-- Safe to run twice.
-- ============================================================================

-- ---------------------------------------------------------------- support ----
create table if not exists public.support_requests (
  id         bigint generated always as identity primary key,
  at         bigint not null default (extract(epoch from now()) * 1000)::bigint,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name       text not null default '',
  phone      text not null default '',
  as_role    text not null default 'customer',
  kind       text not null default 'help' check (kind in ('help', 'problem', 'callback')),
  job_id     bigint references public.jobs (id) on delete set null,
  message    text not null default '',
  status     text not null default 'open' check (status in ('open', 'answered', 'closed')),
  handled_by uuid references public.profiles (id) on delete set null,
  handled_at bigint
);
create index if not exists support_open on public.support_requests (status, at desc);

alter table public.support_requests enable row level security;

drop policy if exists support_own on public.support_requests;
create policy support_own on public.support_requests
  for select to authenticated
  using (user_id = auth.uid() or public.app_is_admin());

revoke all on public.support_requests from anon, public;
grant select on public.support_requests to authenticated;

-- ----------------------------------------------------------------- settings --
insert into public.settings (key, value)
values ('support_phone',    '"+923004389499"'::jsonb),
       ('support_whatsapp', '"923004389499"'::jsonb),
       ('support_hours',    '"9 am – 11 pm, every day"'::jsonb)
on conflict (key) do nothing;

-- ============================================================================
-- A person asks for help. Identity comes from the session, never the browser.
-- ============================================================================
create or replace function public.app_help(
  p_kind    text default 'help',
  p_message text default '',
  p_job_id  bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me     public.profiles%rowtype;
  v_kind   text := coalesce(nullif(trim(p_kind), ''), 'help');
  v_msg    text := left(coalesce(p_message, ''), 600);
  v_id     bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;

  select * into v_me from public.profiles where id = auth.uid();
  if v_me.id is null then raise exception 'This account has no profile.'; end if;

  if v_kind not in ('help', 'problem', 'callback') then
    raise exception 'Unknown kind of request.';
  end if;
  if length(trim(v_msg)) < 3 then
    raise exception 'Write a few words so dispatch knows what you need.';
  end if;
  if p_job_id is not null and not exists (select 1 from public.jobs where id = p_job_id) then
    p_job_id := null;
  end if;

  insert into public.support_requests (user_id, name, phone, as_role, kind, job_id, message)
  values (v_me.id, coalesce(v_me.name, ''), coalesce(v_me.phone, ''),
          v_me.role, v_kind, p_job_id, v_msg)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- Dispatch answers / closes a request.
create or replace function public.app_support_set(p_id bigint, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_row public.support_requests%rowtype;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can answer requests.'; end if;
  if p_status not in ('open', 'answered', 'closed') then
    raise exception 'Unknown status.';
  end if;

  select * into v_row from public.support_requests where id = p_id for update;
  if v_row.id is null then raise exception 'That request no longer exists.'; end if;

  update public.support_requests
     set status = p_status, handled_by = auth.uid(),
         handled_at = (extract(epoch from now()) * 1000)::bigint
   where id = p_id;

  return jsonb_build_object('ok', true, 'id', p_id, 'status', p_status);
end;
$$;

-- ============================================================================
-- Dispatch takes a booking on the phone. The caller has no account, so dispatch
-- owns the row and the caller's details live on the booking itself.
-- ============================================================================
create or replace function public.app_manual_book(
  p_service int,
  p_vehicle int,
  p_pickup  int,
  p_dropoff int,
  p_fare    int,
  p_name    text,
  p_phone   text,
  p_from    text default '',
  p_to      text default '',
  p_note    text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id    bigint;
  v_phone text;
  v_now   bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can take a phone booking.'; end if;
  if p_service not in (0, 1) then raise exception 'Unknown service.'; end if;
  if p_vehicle not in (0, 1, 2) then raise exception 'Choose a vehicle.'; end if;
  if p_pickup not between 0 and 16 or p_dropoff not between 0 and 16 then
    raise exception 'Choose both stops.';
  end if;
  if p_pickup = p_dropoff then raise exception 'Pickup and drop-off are the same stop.'; end if;
  if p_fare not between 1 and 999999 then raise exception 'Enter a fare between Rs 1 and Rs 999999.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the caller''s name.'; end if;

  v_phone := public.app_norm_phone(p_phone);
  if v_phone not like '+92%' then raise exception 'Enter a mobile number as 03XXXXXXXXX.'; end if;

  insert into public.jobs (service, vehicle, pickup, dropoff, fare, customer_id,
                           contact_name, contact_phone, from_detail, to_detail, note, created_at, updated_at)
  values (p_service, p_vehicle, p_pickup, p_dropoff, p_fare, auth.uid(),
          trim(p_name), v_phone, coalesce(p_from, ''), coalesce(p_to, ''), coalesce(p_note, ''), v_now, v_now)
  returning id into v_id;

  perform public.app_log(v_id, 'phone', null, 'Unassigned',
    'Phone booking taken by dispatch · ' || trim(p_name) || ' · ' || v_phone);

  return public.app_job_json(v_id);
end;
$$;

-- ============================================================================
-- Re-defined: dispatch may override duty, vehicle type and a previous decline.
-- The server still refuses a rider who already holds a live job — that rule is
-- what stops two customers being promised the same bike.
-- ============================================================================
drop function if exists public.app_assign(bigint, bigint);

create or replace function public.app_assign(
  p_job_id bigint, p_rider_id bigint, p_force boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_rider public.riders%rowtype;
  v_plate text;
  v_kind int;
  v_ttl bigint := 45;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
  v_note text := '';
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can assign jobs.'; end if;

  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if v_job.status not in ('Unassigned', 'Offered') then
    raise exception 'This booking is already %.', v_job.status;
  end if;

  select * into v_rider from public.riders where id = p_rider_id;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;
  if v_rider.vehicle_id is null then raise exception 'That rider has no vehicle.'; end if;

  select v.plate, v.kind into v_plate, v_kind
    from public.vehicles v where v.id = v_rider.vehicle_id;

  if exists (select 1 from public.jobs j
              where j.rider_id = p_rider_id
                and j.id <> p_job_id
                and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')) then
    raise exception '% already has a live job.', v_rider.name;
  end if;

  if not p_force then
    if v_rider.duty <> 'on' then raise exception '% is off duty.', v_rider.name; end if;
    if v_kind <> v_job.vehicle then
      raise exception 'Vehicle type does not match this booking.';
    end if;
  else
    if v_rider.duty <> 'on' then v_note := v_note || ' · off duty'; end if;
    if v_kind <> v_job.vehicle then
      v_note := v_note || ' · vehicle ' || coalesce(v_plate, '?') || ' instead of a ' ||
                (array['bike', 'car', 'rickshaw'])[v_job.vehicle + 1];
    end if;
    if v_rider.id = any (v_job.declined_by) then v_note := v_note || ' · had declined'; end if;
  end if;

  select coalesce((value #>> '{}')::bigint, 45) into v_ttl
    from public.settings where key = 'offer_ttl_sec';

  update public.jobs
     set rider_id = p_rider_id, status = 'Offered',
         expires_at = v_now + coalesce(v_ttl, 45) * 1000,
         declined_by = array_remove(v_job.declined_by, p_rider_id),
         version = version + 1, updated_at = v_now
   where id = p_job_id;

  perform public.app_log(p_job_id, case when p_force then 'force' else 'assign' end,
    v_job.status, 'Offered',
    (case when p_force then 'Dispatch override → ' else 'Offered to ' end) ||
    v_rider.name || ' (' || coalesce(v_plate, '') || ')' || v_note);

  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Re-defined snapshot: adds support requests and the public settings.
-- ============================================================================
create or replace function public.app_snapshot()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'me', (
      select jsonb_build_object(
        'id', p.id, 'phone', p.phone, 'name', p.name, 'role', p.role,
        'riderId', (select r.id from public.riders r where r.user_id = p.id limit 1))
      from public.profiles p where p.id = auth.uid()),
    'riders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', r.name,
        'plate', v.plate, 'v', v.kind, 'base', r.base,
        'online', (r.duty = 'on'), 'duty', r.duty,
        'userId', r.user_id)
        order by r.id)
      from public.riders r join public.vehicles v on v.id = r.vehicle_id), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(public.app_job_json(j.id) order by j.id desc)
        from (select id from public.jobs order by id desc limit 500) j), '[]'::jsonb),
    'pos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'r', p.rider_id, 'lat', p.lat, 'lng', p.lng,
        'h', p.heading, 'sp', p.speed, 'acc', p.accuracy, 'at', p.at))
        from public.rider_positions p
       where p.at > (extract(epoch from now()) * 1000 - 900000)::bigint), '[]'::jsonb),
    -- RLS decides: your own requests, or all of them for dispatch
    'support', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'at', s.at, 'name', s.name, 'phone', s.phone,
        'role', s.as_role, 'kind', s.kind, 'job', s.job_id,
        'message', s.message, 'status', s.status) order by s.id desc)
        from public.support_requests s
       where s.status <> 'closed'
          or s.at > (extract(epoch from now()) * 1000 - 86400000)::bigint), '[]'::jsonb),
    'seq', coalesce((select max(id) from public.jobs), 1000),
    'version', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'version'), 0),
    'spotlight', coalesce((select to_jsonb(s) from public.spotlight s where s.id = 1), '{}'::jsonb),
    'rateCard', coalesce((select value from public.settings where key = 'rate_card'), '{}'::jsonb),
    'cfg', jsonb_build_object(
      'supportPhone', coalesce((select value #>> '{}' from public.settings where key = 'support_phone'), ''),
      'supportWhatsapp', coalesce((select value #>> '{}' from public.settings where key = 'support_whatsapp'), ''),
      'supportHours', coalesce((select value #>> '{}' from public.settings where key = 'support_hours'), '')),
    'map', jsonb_build_object(
      'zoneGeo', coalesce((select value from public.settings where key = 'zone_geo'), '[]'::jsonb),
      'unitsPerKm', coalesce((select (value #>> '{}')::double precision from public.settings where key = 'units_per_km'), 150),
      'offerTtl', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'offer_ttl_sec'), 45),
      'auto', coalesce((select (value #>> '{}')::boolean from public.settings where key = 'auto_dispatch'), false))
  );
$$;

-- ------------------------------------------------------------------- grants --
revoke all on function public.app_help(text, text, bigint) from anon, public;
revoke all on function public.app_support_set(bigint, text) from anon, public;
revoke all on function public.app_manual_book(int, int, int, int, int, text, text, text, text, text) from anon, public;
revoke all on function public.app_assign(bigint, bigint, boolean) from anon, public;

grant execute on function public.app_help(text, text, bigint) to authenticated;
grant execute on function public.app_support_set(bigint, text) to authenticated;
grant execute on function public.app_manual_book(int, int, int, int, int, text, text, text, text, text) to authenticated;
grant execute on function public.app_assign(bigint, bigint, boolean) to authenticated;

-- ----------------------------------------------------------------- realtime --
alter table public.support_requests replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'no supabase_realtime publication — skipping (fine outside Supabase)';
    return;
  end if;
  begin
    execute 'alter publication supabase_realtime add table public.support_requests';
  exception
    when duplicate_object then null;
    when others then raise notice 'realtime: could not add support_requests (%)', sqlerrm;
  end;
end;
$$;

-- ##########################################################################
-- #  0007 · SPLIT APPS, APPROVAL, PRACTICE
-- ##########################################################################

-- ---------------------------------------------------------------------------
-- 0007 · Separate apps, rider approval, vehicle lifecycle, training mode
--
--   1. riders get a status:  pending → active → suspended  (or rejected)
--      so a person can apply from their own phone and dispatch approves.
--   2. vehicles get a lifecycle: active / maintenance / retired, plus colour.
--      A bike in the workshop is never offered a job.
--   3. training mode: sample jobs that live on the real board and can be
--      purged in one tap ("sample" column already exists on jobs).
--
-- Safe to run on a live database: every change is additive, every function is
-- create-or-replace, and existing riders default to 'active' / vehicles to
-- 'active', so nothing that works today changes behaviour.
-- ---------------------------------------------------------------------------

-- ------------------------------------------------------------------ columns ---
alter table public.riders
  add column if not exists status text not null default 'active';
alter table public.riders
  add column if not exists applied_at bigint;
alter table public.riders
  add column if not exists decided_at bigint;
alter table public.riders
  add column if not exists decision_note text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'riders_status_check') then
    alter table public.riders add constraint riders_status_check
      check (status in ('pending', 'active', 'suspended', 'rejected'));
  end if;
end $$;

alter table public.vehicles
  add column if not exists state text not null default 'active';
alter table public.vehicles
  add column if not exists color text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vehicles_state_check') then
    alter table public.vehicles add constraint vehicles_state_check
      check (state in ('active', 'maintenance', 'retired'));
  end if;
end $$;

create index if not exists riders_status on public.riders (status);
create index if not exists jobs_sample on public.jobs (sample) where sample;

-- ------------------------------------------------------- rider application ---
-- A signed-in customer applies from their own phone. Nothing is approved here:
-- the row lands as 'pending', duty stays off, and dispatch decides.
create or replace function public.app_apply_rider(
  p_name text, p_phone text, p_plate text, p_vehicle int, p_base int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_phone text := public.app_norm_phone(p_phone);
  v_vehicle bigint;
  v_rider public.riders%rowtype;
  v_me public.profiles%rowtype;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter your full name.'; end if;
  if v_phone not like '+92%' then raise exception 'Enter a mobile number as 03XXXXXXXXX.'; end if;
  if p_vehicle not in (0, 1, 2) then raise exception 'Choose a vehicle.'; end if;
  if length(trim(coalesce(p_plate, ''))) < 3 then raise exception 'Enter the vehicle plate.'; end if;

  select * into v_me from public.profiles where id = auth.uid();
  if v_me.id is null then raise exception 'Profile not found.'; end if;

  select * into v_rider from public.riders where user_id = auth.uid();
  if v_rider.id is not null and v_rider.status = 'active' then
    raise exception 'You are already an approved rider.';
  end if;

  insert into public.vehicles (plate, kind) values (upper(trim(p_plate)), p_vehicle)
    on conflict (plate) do update set kind = excluded.kind
    returning id into v_vehicle;

  insert into public.riders (user_id, name, vehicle_id, base, duty, status, applied_at)
    values (auth.uid(), trim(p_name), v_vehicle, greatest(0, least(16, coalesce(p_base, 0))),
            'off', 'pending', v_now)
    on conflict (user_id) do update
      set name = excluded.name,
          vehicle_id = excluded.vehicle_id,
          base = excluded.base,
          status = case when public.riders.status = 'active'
                        then 'active' else 'pending' end,
          applied_at = v_now,
          decided_at = null
    returning id into v_rider.id;

  -- The application carries a contact number; keep the profile in step so
  -- dispatch can ring them without opening the users table.
  update public.profiles
     set phone = v_phone, name = trim(p_name)
   where id = auth.uid() and (phone is null or phone <> v_phone);

  return jsonb_build_object(
    'riderId', v_rider.id, 'status', 'pending',
    'message', 'Application sent. Dispatch will review it.');
end;
$$;

-- Dispatch approves, suspends or rejects. Approving is what makes the account
-- a rider account; suspending only stops work, it never blocks sign-in.
create or replace function public.app_rider_decide(p_rider_id bigint, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rider public.riders%rowtype;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if not public.app_is_admin() then
    raise exception 'Only dispatch can review rider applications.';
  end if;
  if p_status not in ('pending', 'active', 'suspended', 'rejected') then
    raise exception 'Unknown rider status.';
  end if;

  select * into v_rider from public.riders where id = p_rider_id for update;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;

  update public.riders
     set status = p_status,
         decided_at = v_now,
         duty = case when p_status = 'active' then duty else 'off' end
   where id = p_rider_id;

  if p_status = 'active' and v_rider.user_id is not null then
    update public.profiles set role = 'rider' where id = v_rider.user_id;
  elsif p_status in ('suspended', 'rejected') and v_rider.user_id is not null then
    -- A suspended rider keeps their login but loses the rider workspace.
    update public.profiles set role = 'customer'
      where id = v_rider.user_id and role = 'rider';
  end if;

  return jsonb_build_object('riderId', p_rider_id, 'status', p_status);
end;
$$;

-- --------------------------------------------------------- vehicle lifecycle ---
create or replace function public.app_vehicle_set(
  p_vehicle_id bigint, p_state text, p_color text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_vehicle public.vehicles%rowtype;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can edit vehicles.'; end if;
  if p_state not in ('active', 'maintenance', 'retired') then
    raise exception 'Unknown vehicle state.';
  end if;

  select * into v_vehicle from public.vehicles where id = p_vehicle_id for update;
  if v_vehicle.id is null then raise exception 'Unknown vehicle.'; end if;

  update public.vehicles
     set state = p_state,
         color = coalesce(nullif(trim(coalesce(p_color, '')), ''), color)
   where id = p_vehicle_id;

  -- A vehicle in the workshop cannot carry anyone: take its rider off duty.
  if p_state <> 'active' then
    update public.riders set duty = 'off'
      where vehicle_id = p_vehicle_id and duty = 'on';
  end if;

  return jsonb_build_object('vehicleId', p_vehicle_id, 'state', p_state);
end;
$$;

-- ------------------------------------------------------------ training mode ---
-- Five sample jobs on the real board, in the real statuses, assigned to real
-- riders — so a new rider can be drilled on the actual dispatch screen.
create or replace function public.app_sample_jobs()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
  v_me  public.profiles%rowtype;
  v_r1 bigint; v_r2 bigint;
  v_made int := 0;
  v_id bigint;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can run practice mode.'; end if;

  select * into v_me from public.profiles where id = auth.uid();

  select r.id into v_r1 from public.riders r
    join public.vehicles v on v.id = r.vehicle_id
   where r.status = 'active' and v.state = 'active'
     and not exists (select 1 from public.jobs j
                      where j.rider_id = r.id
                        and j.status not in ('Completed','Delivered','Cancelled','Returned'))
   order by r.id limit 1;

  select r.id into v_r2 from public.riders r
    join public.vehicles v on v.id = r.vehicle_id
   where r.status = 'active' and v.state = 'active' and r.id is distinct from v_r1
     and not exists (select 1 from public.jobs j
                      where j.rider_id = r.id
                        and j.status not in ('Completed','Delivered','Cancelled','Returned'))
   order by r.id limit 1;

  insert into public.jobs (service, vehicle, pickup, dropoff, fare, counter_offer, rider_id,
                           status, customer_id, contact_name, contact_phone, note,
                           sample, created_at, updated_at, accepted_at, completed_at)
    values (0, 0, 11, 3, 180, null, v_r1, 'Completed', v_me.id, 'Practice customer',
            '+923000000000', 'Practice ride · do not call', true,
            v_now - 5400000, v_now - 4800000, v_now - 5300000, v_now - 4800000)
    returning id into v_id;
  perform public.app_log(v_id, 'practice', null, 'Completed', 'Practice ride (sample data)');
  v_made := v_made + 1;

  insert into public.jobs (service, vehicle, pickup, dropoff, fare, counter_offer, rider_id,
                           status, customer_id, contact_name, contact_phone, note,
                           sample, created_at, updated_at, accepted_at, completed_at)
    values (1, 2, 7, 12, 260, null, v_r2, 'Delivered', v_me.id, 'Practice customer',
            '+923000000000', 'Small package · practice', true,
            v_now - 3600000, v_now - 3000000, v_now - 3500000, v_now - 3000000)
    returning id into v_id;
  perform public.app_log(v_id, 'practice', null, 'Delivered', 'Practice parcel (sample data)');
  v_made := v_made + 1;

  insert into public.jobs (service, vehicle, pickup, dropoff, fare, counter_offer, rider_id,
                           status, customer_id, contact_name, contact_phone, note,
                           sample, created_at, updated_at, cancelled_at, cancel_reason)
    values (0, 1, 2, 9, 320, null, null, 'Cancelled', v_me.id, 'Practice customer',
            '+923000000000', 'Cancelled practice ride', true,
            v_now - 7200000, v_now - 7000000, v_now - 7000000, 'Practice')
    returning id into v_id;
  perform public.app_log(v_id, 'practice', null, 'Cancelled', 'Practice cancellation (sample data)');
  v_made := v_made + 1;

  if v_r1 is not null then
    insert into public.jobs (service, vehicle, pickup, dropoff, fare, counter_offer, rider_id,
                             status, customer_id, contact_name, contact_phone, note,
                             sample, created_at, updated_at, accepted_at, expires_at)
      values (1, 0, 5, 15, 210, null, v_r1, 'In transit', v_me.id, 'Practice customer',
              '+923000000000', 'Documents envelope · practice', true,
              v_now - 600000, v_now - 300000, v_now - 500000, null)
      returning id into v_id;
    perform public.app_log(v_id, 'practice', null, 'In transit', 'Practice parcel in transit (sample data)');
    v_made := v_made + 1;
  end if;

  insert into public.jobs (service, vehicle, pickup, dropoff, fare, counter_offer, rider_id,
                           status, customer_id, contact_name, contact_phone, note,
                           sample, created_at, updated_at)
    values (0, 0, 1, 8, 150, null, null, 'Unassigned', v_me.id, 'Practice customer',
            '+923000000000', 'Unassigned practice ride — try dispatching this one', true,
            v_now - 120000, v_now - 120000)
    returning id into v_id;
  perform public.app_log(v_id, 'practice', null, 'Unassigned', 'Practice booking (sample data)');
  v_made := v_made + 1;

  return jsonb_build_object('created', v_made);
end;
$$;

create or replace function public.app_purge_samples()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n int;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can clear practice data.'; end if;
  delete from public.jobs where sample;
  get diagnostics v_n = row_count;
  return jsonb_build_object('deleted', v_n);
end;
$$;

-- ------------------------------------------------ status-aware dispatch rules ---
-- Maintenance bikes and unapproved riders are invisible to auto-dispatch.
create or replace function public.app_pick_rider(p_job_id bigint)
returns bigint
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_job   public.jobs%rowtype;
  v_geo   jsonb;
  v_lat   double precision;
  v_lng   double precision;
  v_id    bigint;
begin
  select * into v_job from public.jobs where id = p_job_id;
  if v_job.id is null then return null; end if;

  select value into v_geo from public.settings where key = 'zone_geo';
  if v_geo is not null and jsonb_typeof(v_geo) = 'array'
     and jsonb_array_length(v_geo) > v_job.pickup then
    v_lat := (v_geo -> v_job.pickup ->> 0)::double precision;
    v_lng := (v_geo -> v_job.pickup ->> 1)::double precision;
  end if;

  select r.id into v_id
    from public.riders r
    join public.vehicles v on v.id = r.vehicle_id
    left join public.rider_positions p on p.rider_id = r.id
   where r.duty = 'on'
     and r.status = 'active'
     and v.state = 'active'
     and r.user_id is not null
     and v.kind = v_job.vehicle
     and not (r.id = any (v_job.declined_by))
     and not exists (
       select 1 from public.jobs j2
        where j2.rider_id = r.id
          and j2.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned'))
   order by
     case when p.at is not null and p.at > (extract(epoch from now()) * 1000 - 600000)::bigint
          then 0 else 1 end,
     case when v_lat is null or p.at is null then null
          else (p.lat - v_lat) ^ 2 + ((p.lng - v_lng) * cos(radians(v_lat))) ^ 2
     end nulls last,
     r.id
   limit 1;

  return v_id;
end;
$$;

create or replace function public.app_assign(
  p_job_id bigint, p_rider_id bigint, p_force boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_rider public.riders%rowtype;
  v_plate text;
  v_kind int;
  v_state text;
  v_ttl bigint := 45;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
  v_note text := '';
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can assign jobs.'; end if;

  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if v_job.status not in ('Unassigned', 'Offered') then
    raise exception 'This booking is already %.', v_job.status;
  end if;

  select * into v_rider from public.riders where id = p_rider_id;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;
  if v_rider.vehicle_id is null then raise exception 'That rider has no vehicle.'; end if;

  select v.plate, v.kind, v.state into v_plate, v_kind, v_state
    from public.vehicles v where v.id = v_rider.vehicle_id;

  if exists (select 1 from public.jobs j
              where j.rider_id = p_rider_id
                and j.id <> p_job_id
                and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')) then
    raise exception '% already has a live job.', v_rider.name;
  end if;

  if not p_force then
    if v_rider.status = 'pending' then
      raise exception '% has not been approved yet.', v_rider.name;
    end if;
    if v_rider.status = 'suspended' then raise exception '% is suspended.', v_rider.name; end if;
    if v_state <> 'active' then
      raise exception 'Vehicle % is in % — it cannot take jobs.', coalesce(v_plate, '?'), v_state;
    end if;
    if v_rider.duty <> 'on' then raise exception '% is off duty.', v_rider.name; end if;
    if v_kind <> v_job.vehicle then
      raise exception 'Vehicle type does not match this booking.';
    end if;
  else
    if v_rider.status <> 'active' then v_note := v_note || ' · ' || v_rider.status; end if;
    if v_state <> 'active' then v_note := v_note || ' · vehicle ' || v_state; end if;
    if v_rider.duty <> 'on' then v_note := v_note || ' · off duty'; end if;
    if v_kind <> v_job.vehicle then
      v_note := v_note || ' · vehicle ' || coalesce(v_plate, '?') || ' instead of a ' ||
                (array['bike', 'car', 'rickshaw'])[v_job.vehicle + 1];
    end if;
    if v_rider.id = any (v_job.declined_by) then v_note := v_note || ' · had declined'; end if;
  end if;

  select coalesce((value #>> '{}')::bigint, 45) into v_ttl
    from public.settings where key = 'offer_ttl_sec';

  update public.jobs
     set rider_id = p_rider_id, status = 'Offered',
         expires_at = v_now + coalesce(v_ttl, 45) * 1000,
         declined_by = array_remove(v_job.declined_by, p_rider_id),
         version = version + 1, updated_at = v_now
   where id = p_job_id;

  perform public.app_log(p_job_id, case when p_force then 'force' else 'assign' end,
    v_job.status, 'Offered',
    (case when p_force then 'Dispatch override → ' else 'Offered to ' end) ||
    v_rider.name || ' (' || coalesce(v_plate, '') || ')' || v_note);

  return public.app_job_json(p_job_id);
end;
$$;

-- Duty is a rider's own switch, but a suspended rider cannot come on duty.
create or replace function public.app_set_duty(p_rider_id bigint, p_duty text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rider public.riders%rowtype;
  v_me text;
  v_live bigint;
begin
  if p_duty not in ('on', 'off', 'paused') then raise exception 'Unknown duty state.'; end if;

  select * into v_rider from public.riders where id = p_rider_id for update;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;
  if v_rider.user_id is distinct from auth.uid() and not public.app_is_admin() then
    raise exception 'You can only change your own duty.';
  end if;
  if p_duty = 'on' and v_rider.status <> 'active' then
    raise exception 'Your rider account is % — dispatch must approve it first.', v_rider.status;
  end if;

  select j.id into v_live from public.jobs j
   where j.rider_id = p_rider_id
     and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')
   order by j.id desc limit 1;

  if p_duty <> 'on' and v_live is not null then
    raise exception 'Finish or hand back the current job first.';
  end if;

  select name into v_me from public.profiles where id = auth.uid();
  update public.riders set duty = p_duty, last_seen_at = (extract(epoch from now()) * 1000)::bigint
   where id = p_rider_id;

  if v_live is not null then
    perform public.app_log(v_live, 'duty', null, null, v_rider.name || ' → ' || p_duty, v_me);
  end if;

  return public.app_rider_json(p_rider_id);
end;
$$;

-- ------------------------------------------------- append rider data to snapshot ---
drop function if exists public.app_rider_json(bigint);
create or replace function public.app_rider_json(p_rider_id bigint)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', r.id, 'name', r.name, 'plate', v.plate, 'v', v.kind, 'base', r.base,
    'online', (r.duty = 'on'), 'duty', r.duty, 'userId', r.user_id,
    'status', r.status, 'vehicleId', r.vehicle_id,
    'vehicleState', v.state, 'color', v.color, 'applied', r.applied_at)
  from public.riders r join public.vehicles v on v.id = r.vehicle_id
  where r.id = p_rider_id;
$$;

create or replace function public.app_snapshot()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'me', (
      select jsonb_build_object(
        'id', p.id, 'phone', p.phone, 'name', p.name, 'role', p.role,
        'disabled', p.disabled_at is not null,
        'riderId', (select r.id from public.riders r where r.user_id = p.id limit 1),
        'riderStatus', coalesce((select r.status from public.riders r
                                  where r.user_id = p.id limit 1), 'none'))
      from public.profiles p where p.id = auth.uid()),
    'riders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', r.name,
        'plate', v.plate, 'v', v.kind, 'base', r.base,
        'online', (r.duty = 'on'), 'duty', r.duty,
        'userId', r.user_id, 'status', r.status,
        'vehicleId', r.vehicle_id, 'vehicleState', v.state, 'color', v.color,
        'applied', r.applied_at)
        order by r.id)
      from public.riders r join public.vehicles v on v.id = r.vehicle_id
     where r.status <> 'rejected'), '[]'::jsonb),
    'vehicles', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id, 'plate', v.plate, 'v', v.kind, 'model', v.model,
        'color', v.color, 'state', v.state) order by v.id)
      from public.vehicles v), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(public.app_job_json(j.id) order by j.id desc)
        from (select id from public.jobs order by id desc limit 500) j), '[]'::jsonb),
    'pos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'r', p.rider_id, 'lat', p.lat, 'lng', p.lng,
        'h', p.heading, 'sp', p.speed, 'acc', p.accuracy, 'at', p.at))
        from public.rider_positions p
       where p.at > (extract(epoch from now()) * 1000 - 900000)::bigint), '[]'::jsonb),
    'support', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'at', s.at, 'name', s.name, 'phone', s.phone,
        'role', s.as_role, 'kind', s.kind, 'job', s.job_id,
        'message', s.message, 'status', s.status) order by s.id desc)
        from public.support_requests s
       where s.status <> 'closed'
          or s.at > (extract(epoch from now()) * 1000 - 86400000)::bigint), '[]'::jsonb),
    'seq', coalesce((select max(id) from public.jobs), 1000),
    'version', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'version'), 0),
    'spotlight', coalesce((select to_jsonb(s) from public.spotlight s where s.id = 1), '{}'::jsonb),
    'rateCard', coalesce((select value from public.settings where key = 'rate_card'), '{}'::jsonb),
    'cfg', jsonb_build_object(
      'supportPhone', coalesce((select value #>> '{}' from public.settings where key = 'support_phone'), ''),
      'supportWhatsapp', coalesce((select value #>> '{}' from public.settings where key = 'support_whatsapp'), ''),
      'supportHours', coalesce((select value #>> '{}' from public.settings where key = 'support_hours'), '')),
    'map', jsonb_build_object(
      'zoneGeo', coalesce((select value from public.settings where key = 'zone_geo'), '[]'::jsonb),
      'unitsPerKm', coalesce((select (value #>> '{}')::double precision from public.settings where key = 'units_per_km'), 150),
      'offerTtl', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'offer_ttl_sec'), 45),
      'auto', coalesce((select (value #>> '{}')::boolean from public.settings where key = 'auto_dispatch'), false))
  );
$$;

-- ------------------------------------------------------------------ grants ---
revoke all on function public.app_apply_rider(text, text, text, int, int) from anon, public;
revoke all on function public.app_rider_decide(bigint, text) from anon, public;
revoke all on function public.app_vehicle_set(bigint, text, text) from anon, public;
revoke all on function public.app_sample_jobs() from anon, public;
revoke all on function public.app_purge_samples() from anon, public;

grant execute on function public.app_apply_rider(text, text, text, int, int) to authenticated;
grant execute on function public.app_rider_decide(bigint, text) to authenticated;
grant execute on function public.app_vehicle_set(bigint, text, text) to authenticated;
grant execute on function public.app_sample_jobs() to authenticated;
grant execute on function public.app_purge_samples() to authenticated;
grant execute on function public.app_rider_json(bigint) to authenticated;
grant execute on function public.app_snapshot() to authenticated;
