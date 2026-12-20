-- ============================================================================
-- Muyassar · 0003 · Domain functions (the only write path)
-- ----------------------------------------------------------------------------
-- Every mutation is one transactional function. Each one:
--   1. proves who is calling (auth.uid()),
--   2. locks the row it is about (select ... for update),
--   3. re-checks the state machine against the stored row, not the browser,
--   4. writes the job + the event in the same transaction.
-- Two phones cannot both win the same job: the second call sees the new status.
-- ============================================================================

-- ------------------------------------------------------------ phone handling
create or replace function public.app_norm_phone(p text)
returns text
language plpgsql
immutable
as $$
declare d text;
begin
  d := regexp_replace(coalesce(p, ''), '\D', '', 'g');
  if d like '0092%' then d := substr(d, 3); end if;
  if d like '92%' and length(d) = 12 then return '+92' || substr(d, 3); end if;
  if length(d) = 11 and d like '03%' then return '+92' || substr(d, 2); end if;
  if length(d) = 10 and d like '3%' then return '+92' || d; end if;
  return coalesce(nullif(trim(p), ''), '');
end;
$$;

-- ------------------------------------------------------------ json helpers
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
    'log', coalesce((
      select jsonb_agg(jsonb_build_array(e.at, e.actor, e.text) order by e.id desc)
        from public.job_events e where e.job_id = j.id), '[]'::jsonb)
  )
  from public.jobs j where j.id = p_id;
$$;

create or replace function public.app_next_status(p_service int, p_current text)
returns text
language sql
immutable
as $$
  select case
    when p_service = 0 then case p_current
      when 'Accepted'  then 'On the way'
      when 'On the way' then 'At pickup'
      when 'At pickup' then 'On trip'
      when 'On trip'   then 'Completed'
      else null end
    else case p_current
      when 'Accepted'       then 'At pickup'
      when 'At pickup'      then 'Picked up'
      when 'Picked up'      then 'In transit'
      when 'In transit'     then 'Out for delivery'
      when 'Out for delivery' then 'Delivered'
      else null end
  end;
$$;

-- Every function logs through this so the trail cannot be forgotten.
create or replace function public.app_log(
  p_job bigint, p_action text, p_from text, p_to text, p_text text, p_actor text default null
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_name text;
begin
  select coalesce(p.name, p_actor, 'System') into v_name
    from public.profiles p where p.id = auth.uid();
  insert into public.job_events (job_id, actor_id, actor, action, from_status, to_status, text)
    values (p_job, auth.uid(), coalesce(p_actor, v_name, 'System'), p_action, p_from, p_to, p_text);
end;
$$;

-- ============================================================================
-- New account → profile → (admin | rider | customer)
-- Fires on the auth.users insert Supabase performs at sign-up.
-- ============================================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_phone   text;
  v_name    text;
  v_role    text := 'customer';
  v_invite  public.rider_invites%rowtype;
  v_rider   bigint;
begin
  v_phone := public.app_norm_phone(coalesce(new.phone, new.raw_user_meta_data ->> 'phone', ''));
  if v_phone = '' then
    v_phone := 'id:' || new.id::text;          -- email-only sign-up, still functional
  end if;

  v_name := coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), 'Member');

  insert into public.profiles (id, phone, name, role)
    values (new.id, v_phone, v_name, 'customer')
    on conflict (id) do nothing;

  if exists (select 1 from public.admin_phones a where a.phone = v_phone) then
    update public.profiles set role = 'admin' where id = new.id;
    return new;
  end if;

  select * into v_invite from public.rider_invites i
    where i.phone = v_phone and i.claimed_at is null;
  if found then
    update public.profiles set role = 'rider', name = v_invite.name where id = new.id;
    insert into public.riders (user_id, name, vehicle_id, base, duty)
      values (new.id, v_invite.name, v_invite.vehicle_id, v_invite.base, 'off')
      on conflict (user_id) do nothing
      returning id into v_rider;
    update public.rider_invites set claimed_at = (extract(epoch from now()) * 1000)::bigint
      where phone = v_phone;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- Snapshot: one call gives the app everything it may see.
-- SECURITY INVOKER on purpose — RLS does the filtering, not application code.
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
    'seq', coalesce((select max(id) from public.jobs), 1000),
    'version', coalesce((select (value #>> '{}')::bigint from public.settings where key = 'version'), 0),
    'spotlight', coalesce((select to_jsonb(s) from public.spotlight s where s.id = 1), '{}'::jsonb),
    'rateCard', coalesce((select value from public.settings where key = 'rate_card'), '{}'::jsonb)
  );
$$;

-- ============================================================================
-- Booking
-- ============================================================================
create or replace function public.app_book(
  p_service int,
  p_vehicle int,
  p_pickup int,
  p_dropoff int,
  p_fare int,
  p_name text,
  p_phone text,
  p_from_detail text default '',
  p_to_detail text default '',
  p_note text default '',
  p_geo jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles%rowtype;
  v_id bigint;
  v_phone text;
begin
  if auth.uid() is null then raise exception 'Sign in to book.'; end if;
  select * into v_me from public.profiles where id = auth.uid();
  if v_me.id is null or v_me.disabled_at is not null then
    raise exception 'This account cannot book.';
  end if;

  if p_service not in (0, 1) then raise exception 'Unknown service.'; end if;
  if p_vehicle not in (0, 1, 2) then raise exception 'Choose a vehicle.'; end if;
  if p_pickup not between 0 and 16 or p_dropoff not between 0 and 16 then
    raise exception 'Choose both stops from the map.';
  end if;
  if p_pickup = p_dropoff then raise exception 'Pickup and drop-off are the same stop.'; end if;
  if p_fare not between 1 and 999999 then raise exception 'Enter a fare between Rs 1 and Rs 999999.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the passenger or recipient name.'; end if;

  v_phone := public.app_norm_phone(p_phone);
  if v_phone not like '+92%' then raise exception 'Enter a mobile number as 03XXXXXXXXX.'; end if;

  insert into public.jobs (service, vehicle, pickup, dropoff, geo, fare,
                           contact_name, contact_phone, from_detail, to_detail, note,
                           customer_id, status)
    values (p_service, p_vehicle, p_pickup, p_dropoff, p_geo, p_fare,
            trim(p_name), v_phone, coalesce(p_from_detail, ''), coalesce(p_to_detail, ''),
            coalesce(p_note, ''), v_me.id, 'Unassigned')
    returning id into v_id;

  perform public.app_log(v_id, 'book', null, 'Unassigned',
    'Requested ' || case p_service when 0 then 'ride' else 'parcel' end
    || ' · Rs ' || p_fare, v_me.name);

  return public.app_job_json(v_id);
end;
$$;

-- ============================================================================
-- Dispatch: offer a job to a rider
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

  update public.jobs
     set rider_id = p_rider_id, status = 'Offered',
         version = version + 1,
         updated_at = (extract(epoch from now()) * 1000)::bigint
   where id = p_job_id;

  perform public.app_log(p_job_id, 'assign', v_job.status, 'Offered',
    'Offered to ' || v_rider.name || ' (' || coalesce(v_plate, '') || ')');

  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Rider: accept / decline / counter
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
           counter_offer = null, version = version + 1,
           updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'accept', 'Offered', 'Accepted', 'Accepted the job', v_me);

  elsif p_action = 'decline' then
    update public.jobs
       set status = 'Unassigned', rider_id = null, counter_offer = null,
           version = version + 1, updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'decline', 'Offered', 'Unassigned', 'Declined the job', v_me);

  elsif p_action = 'propose' then
    if p_amount is null or p_amount not between 1 and 999999 then
      raise exception 'Enter a fare between Rs 1 and Rs 999999.';
    end if;
    if p_amount = v_job.fare then raise exception 'That is the same as the offered fare.'; end if;
    update public.jobs
       set status = 'Counteroffer', counter_offer = p_amount, version = version + 1,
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
-- Customer: agree to / reject a counteroffer
-- ============================================================================
create or replace function public.app_customer_respond(p_job_id bigint, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_me text;
begin
  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  if v_job.customer_id <> auth.uid() then raise exception 'That booking is not yours.'; end if;
  if v_job.status <> 'Counteroffer' then raise exception 'There is no counteroffer to answer.'; end if;

  select name into v_me from public.profiles where id = auth.uid();

  if p_action = 'agree' then
    update public.jobs
       set fare = counter_offer, status = 'Accepted', counter_offer = null,
           accepted_at = (extract(epoch from now()) * 1000)::bigint,
           version = version + 1, updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'agree', 'Counteroffer', 'Accepted',
      'Agreed to Rs ' || v_job.counter_offer, v_me);

  elsif p_action = 'reject' then
    update public.jobs
       set status = 'Unassigned', rider_id = null, counter_offer = null,
           version = version + 1, updated_at = (extract(epoch from now()) * 1000)::bigint
     where id = p_job_id;
    perform public.app_log(p_job_id, 'reject', 'Counteroffer', 'Unassigned',
      'Counteroffer rejected', v_me);

  else
    raise exception 'Unknown customer action: %', p_action;
  end if;

  return public.app_job_json(p_job_id);
end;
$$;

-- ============================================================================
-- Advance / return / cancel — the state machine lives here
-- ============================================================================
create or replace function public.app_advance(p_job_id bigint, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job public.jobs%rowtype;
  v_next text;
  v_rider bigint := public.app_rider_id();
  v_me text;
  v_now bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  select * into v_job from public.jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'That booking no longer exists.'; end if;
  select name into v_me from public.profiles where id = auth.uid();

  -- ---------------------------------------------------------------- cancel
  if p_action = 'cancel' then
    if v_job.customer_id <> auth.uid() and not public.app_is_admin() then
      raise exception 'That booking is not yours.';
    end if;
    if v_job.status in ('On trip', 'Picked up', 'In transit', 'Out for delivery',
                        'Completed', 'Delivered', 'Cancelled', 'Returned') then
      raise exception 'A trip already under way cannot be cancelled here.';
    end if;
    update public.jobs
       set status = 'Cancelled', cancelled_at = v_now, rider_id = null,
           version = version + 1, updated_at = v_now
     where id = p_job_id;
    perform public.app_log(p_job_id, 'cancel', v_job.status, 'Cancelled', 'Cancelled', v_me);
    return public.app_job_json(p_job_id);
  end if;

  -- ---------------------------------------------------------- rider actions
  if v_rider is null or v_job.rider_id is distinct from v_rider then
    raise exception 'This job is not assigned to you.';
  end if;

  if p_action = 'next' then
    v_next := public.app_next_status(v_job.service, v_job.status);
    if v_next is null then
      raise exception 'Cannot advance from "%".', v_job.status;
    end if;

    update public.jobs
       set status = v_next,
           completed_at = case when v_next in ('Completed', 'Delivered') then v_now else completed_at end,
           version = version + 1, updated_at = v_now
     where id = p_job_id;

    -- v1.3 behaviour: a finished trip moves the rider's base to the drop-off.
    if v_next in ('Completed', 'Delivered') then
      update public.riders set base = v_job.dropoff where id = v_rider;
    end if;

    perform public.app_log(p_job_id, 'advance', v_job.status, v_next, v_next, v_me);
    return public.app_job_json(p_job_id);
  end if;

  if p_action = 'return' then
    if v_job.service <> 0 or v_job.status <> 'On trip' then
      raise exception 'Only a ride already under way can be returned.';
    end if;
    update public.jobs
       set status = 'Returned', completed_at = v_now, version = version + 1, updated_at = v_now
     where id = p_job_id;
    update public.riders set base = v_job.pickup where id = v_rider;
    perform public.app_log(p_job_id, 'return', v_job.status, 'Returned', 'Returned to pickup', v_me);
    return public.app_job_json(p_job_id);
  end if;

  raise exception 'Unknown action: %', p_action;
end;
$$;

-- ============================================================================
-- Roster: duty toggle and adding a rider
-- ============================================================================
create or replace function public.app_set_duty(p_rider_id bigint, p_duty text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rider public.riders%rowtype;
  v_me text;
begin
  if p_duty not in ('on', 'off', 'paused') then raise exception 'Unknown duty state.'; end if;

  select * into v_rider from public.riders where id = p_rider_id for update;
  if v_rider.id is null then raise exception 'Unknown rider.'; end if;
  if v_rider.user_id is distinct from auth.uid() and not public.app_is_admin() then
    raise exception 'You can only change your own duty.';
  end if;
  if p_duty <> 'on' and exists (
       select 1 from public.jobs j
        where j.rider_id = p_rider_id
          and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')) then
    raise exception 'Finish or hand back the current job first.';
  end if;

  select name into v_me from public.profiles where id = auth.uid();
  update public.riders set duty = p_duty, last_seen_at = (extract(epoch from now()) * 1000)::bigint
   where id = p_rider_id;

  -- If they were holding a job, note the duty change on it; otherwise no log row.
  if exists (select 1 from public.jobs j
              where j.rider_id = p_rider_id
                and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')) then
    perform public.app_log(
      (select j.id from public.jobs j
        where j.rider_id = p_rider_id
          and j.status not in ('Completed', 'Delivered', 'Cancelled', 'Returned')
        order by j.id desc limit 1),
      'duty', null, null, v_rider.name || ' → ' || p_duty, v_me);
  end if;

  return jsonb_build_object('riderId', p_rider_id, 'duty', p_duty);
end;
$$;

create or replace function public.app_add_rider(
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
  v_profile public.profiles%rowtype;
  v_rider bigint;
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can add riders.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the rider name.'; end if;
  if v_phone not like '+92%' then raise exception 'Enter a mobile number as 03XXXXXXXXX.'; end if;
  if p_vehicle not in (0, 1, 2) then raise exception 'Choose a vehicle.'; end if;
  if length(trim(coalesce(p_plate, ''))) < 3 then raise exception 'Enter the vehicle plate.'; end if;

  insert into public.vehicles (plate, kind) values (upper(trim(p_plate)), p_vehicle)
    on conflict (plate) do update set kind = excluded.kind
    returning id into v_vehicle;

  select * into v_profile from public.profiles where phone = v_phone;

  if v_profile.id is not null then
    -- Already a person here: promote and link now, no invite needed.
    update public.profiles set role = 'rider', name = trim(p_name) where id = v_profile.id;
    insert into public.riders (user_id, name, vehicle_id, base, duty)
      values (v_profile.id, trim(p_name), v_vehicle, p_base, 'off')
      on conflict (user_id) do update
        set name = excluded.name, vehicle_id = excluded.vehicle_id, base = excluded.base
      returning id into v_rider;
    update public.rider_invites set claimed_at = (extract(epoch from now()) * 1000)::bigint
      where phone = v_phone;
    return jsonb_build_object('linked', true, 'riderId', v_rider, 'phone', v_phone);
  end if;

  insert into public.rider_invites (phone, name, vehicle_id, base)
    values (v_phone, trim(p_name), v_vehicle, p_base)
    on conflict (phone) do update
      set name = excluded.name, vehicle_id = excluded.vehicle_id, base = excluded.base,
          claimed_at = null;

  return jsonb_build_object('linked', false, 'phone', v_phone,
    'message', 'Rider added. They join automatically when they sign up with ' || v_phone);
end;
$$;

-- ============================================================================
-- Spotlight (sponsored card)
-- ============================================================================
create or replace function public.app_publish_spotlight(
  p_title text, p_body text, p_picture text,
  p_sponsored boolean default false, p_enabled boolean default false,
  p_audience text default 'both'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.app_is_admin() then raise exception 'Only dispatch can publish the Spotlight.'; end if;
  if p_audience not in ('both', 'customer', 'rider') then raise exception 'Unknown audience.'; end if;
  if coalesce(p_picture, '') <> '' and left(p_picture, 11) <> 'data:image/' then
    raise exception 'The picture must be an uploaded image.';
  end if;
  if length(coalesce(p_picture, '')) > 1200000 then
    raise exception 'That picture is too large (max ~900 KB).';
  end if;

  insert into public.spotlight (id, title, body, picture, sponsored, enabled, audience, updated_at, updated_by)
    values (1, coalesce(p_title, ''), coalesce(p_body, ''), coalesce(p_picture, ''),
            coalesce(p_sponsored, false), coalesce(p_enabled, false), p_audience,
            (extract(epoch from now()) * 1000)::bigint, auth.uid())
    on conflict (id) do update
      set title = excluded.title, body = excluded.body, picture = excluded.picture,
          sponsored = excluded.sponsored, enabled = excluded.enabled,
          audience = excluded.audience, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by;

  return coalesce((select to_jsonb(s) from public.spotlight s where s.id = 1), '{}'::jsonb);
end;
$$;

-- ============================================================================
-- Execute grants: signed-in users only. anon can do nothing.
-- ============================================================================
revoke all on function public.app_snapshot() from anon, public;
revoke all on function public.app_book(int, int, int, int, int, text, text, text, text, text, jsonb) from anon, public;
revoke all on function public.app_assign(bigint, bigint) from anon, public;
revoke all on function public.app_rider_respond(bigint, text, int) from anon, public;
revoke all on function public.app_customer_respond(bigint, text) from anon, public;
revoke all on function public.app_advance(bigint, text) from anon, public;
revoke all on function public.app_set_duty(bigint, text) from anon, public;
revoke all on function public.app_add_rider(text, text, text, int, int) from anon, public;
revoke all on function public.app_publish_spotlight(text, text, text, boolean, boolean, text) from anon, public;

grant execute on function public.app_snapshot() to authenticated;
grant execute on function public.app_book(int, int, int, int, int, text, text, text, text, text, jsonb) to authenticated;
grant execute on function public.app_assign(bigint, bigint) to authenticated;
grant execute on function public.app_rider_respond(bigint, text, int) to authenticated;
grant execute on function public.app_customer_respond(bigint, text) to authenticated;
grant execute on function public.app_advance(bigint, text) to authenticated;
grant execute on function public.app_set_duty(bigint, text) to authenticated;
grant execute on function public.app_add_rider(text, text, text, int, int) to authenticated;
grant execute on function public.app_publish_spotlight(text, text, text, boolean, boolean, text) to authenticated;
