-- ============================================================================
-- Muyassar · 0005 · Live GPS tracking, offer expiry, auto-dispatch
-- ----------------------------------------------------------------------------
-- Sprint 1 of the gap analysis. Three things, one file:
--
--   1. LIVE POSITIONS  riders stream real GPS into rider_positions (one row per
--                      rider, easy to subscribe to) and rider_locations keeps a
--                      30-second trail for later route replay.
--   2. OFFER EXPIRY    an offer now carries expires_at. app_sweep() clears the
--                      ones nobody answered and puts the job back on the board.
--                      No cron needed: the app calls it on every poll, and the
--                      call is cheap, locked and time-gated.
--   3. AUTO-DISPATCH   app_auto_assign() offers the job to the nearest on-duty
--                      rider with a matching vehicle, using real metres.
--
-- Functions that already exist are re-defined here because their bodies change
-- (app_assign, app_job_json, app_snapshot, app_rider_respond). Migrations stay
-- append-only; apply-all.sql is regenerated from this folder in order.
--
-- Safe to run twice.
-- ============================================================================

-- ------------------------------------------------------------------ columns --
alter table public.jobs add column if not exists expires_at  bigint;
alter table public.jobs add column if not exists declined_by bigint[] not null default '{}';

create index if not exists jobs_offers on public.jobs (status, expires_at)
  where status in ('Offered', 'Counteroffer');

-- ---------------------------------------------------------------- positions --
-- One row per rider: the latest known fix. Subscribed to by Realtime, so the
-- table is deliberately small and updated in place instead of appended to.
create table if not exists public.rider_positions (
  rider_id  bigint primary key references public.riders (id) on delete cascade,
  lat       double precision not null check (lat between -90 and 90),
  lng       double precision not null check (lng between -180 and 180),
  accuracy  double precision,
  heading   double precision,
  speed     double precision,
  job_id    bigint references public.jobs (id) on delete set null,
  at        bigint not null default (extract(epoch from now()) * 1000)::bigint
);

alter table public.rider_positions enable row level security;

-- Read-only for clients. Writes happen only inside app_set_location (definer).
drop policy if exists positions_read on public.rider_positions;
create policy positions_read on public.rider_positions
  for select to authenticated
  using (
    public.app_is_admin()
    or rider_id = public.app_rider_id()
    or exists (
      select 1 from public.jobs j
       where j.rider_id = public.rider_positions.rider_id
         and j.customer_id = auth.uid()
         and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')
    )
    or exists (
      -- ten minutes of live view after the trip ends: long enough to watch the
      -- rider leave after a handover, not long enough to follow them home.
      select 1 from public.jobs j
       where j.rider_id = public.rider_positions.rider_id
         and j.customer_id = auth.uid()
         and j.completed_at > (extract(epoch from now()) * 1000 - 600000)::bigint
    )
  );

revoke all on public.rider_positions from anon, public;
grant select on public.rider_positions to authenticated;

-- ------------------------------------------------------------- map geometry --
-- The map in the app is a schematic city drawn in "map units" (150 units = 1 km).
-- These are the same 17 points, converted once to real latitude/longitude around
-- Sadiq Bazaar, so a phone's GPS lands in the right place on that drawing and
-- dispatch can measure real metres between a rider and a pickup.
insert into public.settings (key, value)
values ('zone_geo', '[[28.426434,70.281464], [28.430656,70.294402], [28.428002,70.309314], [28.424685,70.324976], [28.431741,70.338867], [28.415458,70.283439], [28.419800,70.295900], [28.414191,70.304752], [28.418051,70.315715], [28.415036,70.334169], [28.399415,70.279421], [28.403758,70.293449], [28.407436,70.306999], [28.405265,70.321299], [28.401285,70.336961], [28.392781,70.302369], [28.393565,70.326951]]'::jsonb)
on conflict (key) do nothing;

insert into public.settings (key, value)
values ('units_per_km', '150'::jsonb),
       ('offer_ttl_sec', '45'::jsonb),
       ('auto_dispatch', 'false'::jsonb)
on conflict (key) do nothing;

-- ============================================================================
-- Rider streams a fix. Called by the rider's own phone; identity is the session.
-- ============================================================================
create or replace function public.app_set_location(
  p_lat      double precision,
  p_lng      double precision,
  p_accuracy double precision default null,
  p_heading  double precision default null,
  p_speed    double precision default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rider bigint := public.app_rider_id();
  v_now   bigint := (extract(epoch from now()) * 1000)::bigint;
  v_job   bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if v_rider is null then raise exception 'Only riders share their location.'; end if;
  if p_lat is null or p_lng is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'That position is not on Earth.';
  end if;

  select id into v_job from public.jobs
   where rider_id = v_rider
     and status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')
   limit 1;

  insert into public.rider_positions as rp (rider_id, lat, lng, accuracy, heading, speed, job_id, at)
  values (v_rider, p_lat, p_lng, p_accuracy, p_heading, p_speed, v_job, v_now)
  on conflict (rider_id) do update
    set lat = excluded.lat, lng = excluded.lng,
        accuracy = excluded.accuracy, heading = excluded.heading,
        speed = excluded.speed, job_id = excluded.job_id, at = excluded.at;

  -- A coarse trail, one point every 30 seconds, for the activity record.
  if not exists (
    select 1 from public.rider_locations l
     where l.rider_id = v_rider and l.at > v_now - 30000
  ) then
    insert into public.rider_locations (rider_id, at, lat, lng, accuracy, job_id)
    values (v_rider, v_now, p_lat, p_lng, p_accuracy, v_job);
  end if;

  update public.riders set last_seen_at = v_now where id = v_rider;

  return jsonb_build_object('ok', true, 'at', v_now, 'job', v_job);
end;
$$;

-- ============================================================================
-- Nearest on-duty rider for a job, in real metres. Used by dispatch and by the
-- sweep, so a job nobody answered does not sit dead on the board.
-- ============================================================================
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
     and r.user_id is not null
     and v.kind = v_job.vehicle
     and not (r.id = any (v_job.declined_by))
     and not exists (
       select 1 from public.jobs j2
        where j2.rider_id = r.id
          and j2.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned'))
   order by
     -- riders with a recent fix are ranked by real distance; the rest go last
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

create or replace function public.app_auto_assign(p_job_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job    public.jobs%rowtype;
  v_rider  bigint;
  v_name   text;
  v_plate  text;
  v_ttl    bigint;
  v_now    bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if not (public.app_is_admin()
          or v_job.customer_id = auth.uid()
          or current_setting('muyassar.system', true) = 'sweep') then
    raise exception 'Only dispatch can offer this booking.';
  end if;
  if v_job.status <> 'Unassigned' then
    raise exception 'Only an unassigned booking can be offered automatically.';
  end if;

  v_rider := public.app_pick_rider(p_job_id);
  if v_rider is null then return null; end if;

  select coalesce((value #>> '{}')::bigint, 45) into v_ttl
    from public.settings where key = 'offer_ttl_sec';
  v_ttl := coalesce(v_ttl, 45);

  select r.name, v.plate into v_name, v_plate
    from public.riders r join public.vehicles v on v.id = r.vehicle_id
   where r.id = v_rider;

  update public.jobs
     set rider_id = v_rider, status = 'Offered', expires_at = v_now + v_ttl * 1000,
         version = version + 1, updated_at = v_now
   where id = p_job_id;

  perform public.app_log(p_job_id, 'auto', v_job.status, 'Offered',
    'Auto-offered to nearest rider ' || coalesce(v_name, '?') ||
    coalesce(' (' || v_plate || ')', ''));
  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Sweep: expire dead offers, optionally re-offer. Cheap, locked, time-gated.
-- Called by the app on every poll. Returns how many offers it cleared.
-- ============================================================================
create or replace function public.app_sweep()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now      bigint := (extract(epoch from now()) * 1000)::bigint;
  v_last     bigint;
  v_auto     boolean := false;
  r          record;
  v_count    int := 0;
  v_ttl      bigint := 45;
  v_restart  bigint[] := '{}';
begin
  if auth.uid() is null then return 0; end if;

  -- One sweeper at a time; a second caller just returns.
  if not pg_try_advisory_xact_lock(918273645) then return 0; end if;

  select coalesce((value #>> '{}')::bigint, 0) into v_last
    from public.settings where key = 'last_sweep';
  if v_last is not null and v_now - v_last < 2000 then return 0; end if;

  select coalesce((value #>> '{}')::boolean, false) into v_auto
    from public.settings where key = 'auto_dispatch';
  select coalesce((value #>> '{}')::bigint, 45) into v_ttl
    from public.settings where key = 'offer_ttl_sec';

  for r in
    select id, status, rider_id from public.jobs
     where status in ('Offered', 'Counteroffer')
       and expires_at is not null
       and expires_at < v_now
     for update
  loop
    update public.jobs
       set status = 'Unassigned', rider_id = null, counter_offer = null,
           expires_at = null, version = version + 1, updated_at = v_now
     where id = r.id;

    perform public.app_log(r.id, 'expire', r.status, 'Unassigned',
      'Offer expired unanswered — back on the board');
    v_count := v_count + 1;
    v_restart := array_append(v_restart, r.id);
  end loop;

  -- Give the next nearest rider a chance, if the owner turned auto-dispatch on.
  if v_auto then
    perform set_config('muyassar.system', 'sweep', true);   -- lets app_auto_assign run for any caller
    for r in
      select id from public.jobs
       where status = 'Unassigned'
         and expires_at is null
         and updated_at > v_now - 10 * 60 * 1000     -- only recent bookings
       order by id
       limit 20
    loop
      begin
        perform public.app_auto_assign(r.id);
      exception when others then null;              -- never let one job stop the sweep
      end;
    end loop;
  end if;

  insert into public.settings (key, value) values ('last_sweep', to_jsonb(v_now))
  on conflict (key) do update set value = excluded.value;

  return v_count;
end;
$$;

-- ============================================================================
-- Re-defined: the offer now carries a deadline.
-- ============================================================================
create or replace function public.app_assign(p_job_id bigint, p_rider_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_rider public.riders%rowtype;
  v_plate text;
  v_ttl bigint := 45;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can assign jobs.'; end if;

  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if v_job.status not in ('Unassigned', 'Offered') then
    raise exception 'This booking is already %.', v_job.status;
  end if;

  select * into v_rider from public.riders where id = p_rider_id;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;
  if v_rider.duty <> 'on' then raise exception '% is off duty.', v_rider.name; end if;
  if v_rider.vehicle_id is null then raise exception 'That rider has no vehicle.'; end if;

  select v.plate into v_plate from public.vehicles v where v.id = v_rider.vehicle_id;
  if (select kind from public.vehicles where id = v_rider.vehicle_id) <> v_job.vehicle then
    raise exception 'Vehicle type does not match this booking.';
  end if;

  if exists (select 1 from public.jobs j
              where j.rider_id = p_rider_id
                and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')) then
    raise exception '% already has a live job.', v_rider.name;
  end if;

  select coalesce((value #>> '{}')::bigint, 45) into v_ttl
    from public.settings where key = 'offer_ttl_sec';

  update public.jobs
     set rider_id = p_rider_id, status = 'Offered',
         expires_at = v_now + coalesce(v_ttl, 45) * 1000,
         version = version + 1, updated_at = v_now
   where id = p_job_id;

  perform public.app_log(p_job_id, 'assign', v_job.status, 'Offered',
    'Offered to ' || v_rider.name || ' (' || coalesce(v_plate, '') || ')');

  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Re-defined: a declined rider is remembered, so auto-dispatch moves on.
-- ============================================================================
create or replace function public.app_rider_respond(
  p_job_id bigint, p_action text, p_amount int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_rider bigint := public.app_rider_id();
  v_me text;
begin
  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if v_rider is null or v_job.rider_id is distinct from v_rider then
    raise exception 'This job is not assigned to you.';
  end if;
  if v_job.status <> 'Offered' then
    raise exception 'This offer is no longer open (now %).', v_job.status;
  end if;

  select name into v_me from public.profiles where id = auth.uid();

  if p_action = 'accept' then
    update public.jobs
       set status = 'Accepted', accepted_at = (extract(epoch from now()) * 1000)::bigint,
           counter_offer = null, expires_at = null, version = version + 1,
           updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'accept', 'Offered', 'Accepted', 'Accepted the job', v_me);

  elsif p_action = 'decline' then
    update public.jobs
       set status = 'Unassigned', rider_id = null, counter_offer = null,
           expires_at = null,
           declined_by = (select coalesce(array_agg(distinct x), '{}')
                            from unnest(v_job.declined_by || v_rider) x),
           version = version + 1, updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'decline', 'Offered', 'Unassigned', 'Declined the job', v_me);

  elsif p_action = 'propose' then
    if p_amount is null or p_amount not between 1 and 999999 then
      raise exception 'Enter a fare between Rs 1 and Rs 999999.';
    end if;
    if p_amount = v_job.fare then raise exception 'That is the same as the offered fare.'; end if;
    update public.jobs
       set status = 'Counteroffer', counter_offer = p_amount,
           expires_at = (extract(epoch from now()) * 1000)::bigint + 120000,
           version = version + 1,
           updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'propose', 'Offered', 'Counteroffer',
      'Proposed Rs ' || p_amount, v_me);

  else
    raise exception 'Unknown rider action: %', p_action;
  end if;

  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Re-defined: jobs carry their deadline; helpers expose the new tables.
-- ============================================================================
create or replace function public.app_job_json(p_id bigint)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', j.id, 's', j.service, 'v', j.vehicle, 'a', j.pickup, 'b', j.dropoff,
    'geo', j.geo, 'fare', j.fare, 'counter', j.counter_offer, 'r', j.rider_id,
    'status', j.status, 'name', j.contact_name, 'phone', j.contact_phone,
    'fromDetail', j.from_detail, 'toDetail', j.to_detail, 'note', j.note,
    'time', j.created_at, 'version', j.version, 'sample', j.sample,
    'exp', j.expires_at,
    'log', coalesce((
      select jsonb_agg(jsonb_build_array(e.at, e.actor, e.text) order by e.id desc)
        from public.job_events e where e.job_id = j.id), '[]'::jsonb)
  )
  from public.jobs j where j.id = p_id;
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
    -- only rows RLS lets this caller see: their own, their rider's, or all for dispatch
    'pos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'r', p.rider_id, 'lat', p.lat, 'lng', p.lng,
        'h', p.heading, 'sp', p.speed, 'acc', p.accuracy, 'at', p.at))
        from public.rider_positions p
       where p.at > (extract(epoch from now()) * 1000 - 900000)::bigint), '[]'::jsonb),
    'seq', coalesce((select max(id) from public.jobs), 1000),
    'version', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'version'), 0),
    'spotlight', coalesce((select to_jsonb(s) from public.spotlight s where s.id = 1), '{}'::jsonb),
    'rateCard', coalesce((select value from public.settings where key = 'rate_card'), '{}'::jsonb),
    'map', jsonb_build_object(
      'zoneGeo', coalesce((select value from public.settings where key = 'zone_geo'), '[]'::jsonb),
      'unitsPerKm', coalesce((select (value #>> '{}')::double precision from public.settings where key = 'units_per_km'), 150),
      'offerTtl', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'offer_ttl_sec'), 45),
      'auto', coalesce((select (value #>> '{}')::boolean from public.settings where key = 'auto_dispatch'), false))
  );
$$;

-- ------------------------------------------------------------------- grants --
revoke all on function public.app_set_location(double precision, double precision, double precision, double precision, double precision) from anon, public;
revoke all on function public.app_pick_rider(bigint) from anon, public;
revoke all on function public.app_auto_assign(bigint) from anon, public;
revoke all on function public.app_sweep() from anon, public;

grant execute on function public.app_set_location(double precision, double precision, double precision, double precision, double precision) to authenticated;
grant execute on function public.app_sweep() to authenticated;
grant execute on function public.app_auto_assign(bigint) to authenticated;
-- app_pick_rider stays internal: it is only called from definer functions.

-- ----------------------------------------------------------------- realtime --
alter table public.rider_positions replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'no supabase_realtime publication — skipping (fine outside Supabase)';
    return;
  end if;
  begin
    execute 'alter publication supabase_realtime add table public.rider_positions';
  exception
    when duplicate_object then null;
    when others then raise notice 'realtime: could not add rider_positions (%)', sqlerrm;
  end;
end;
$$;
