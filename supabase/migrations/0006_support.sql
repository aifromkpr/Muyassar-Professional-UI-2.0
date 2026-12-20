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
