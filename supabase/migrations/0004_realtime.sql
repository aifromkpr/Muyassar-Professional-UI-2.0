-- ============================================================================
-- Muyassar · 0004 · Realtime
-- ----------------------------------------------------------------------------
-- Dispatch updates arrive as they happen instead of waiting for the next poll.
-- The client still polls slowly as a safety net, so a dropped socket degrades
-- to the Phase 2 behaviour rather than to a frozen screen.
--
-- Rows are delivered to a subscriber only if RLS would let them SELECT the row,
-- which is why 0002 has to be right before this file is useful.
--
-- Wrapped in exception handlers so the same migrations run on a plain Postgres
-- (e.g. the test harness) where publications may not be creatable.
-- ============================================================================

alter table public.jobs        replica identity full;
alter table public.job_events  replica identity full;
alter table public.riders      replica identity full;
alter table public.spotlight   replica identity full;

do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication not found — skipping (fine outside Supabase)';
    return;
  end if;

  foreach t in array array['public.jobs', 'public.job_events', 'public.riders', 'public.spotlight']
  loop
    begin
      execute format('alter publication supabase_realtime add table %s', t);
    exception
      when duplicate_object then null;         -- already a member
      when others then raise notice 'realtime: could not add % (%)', t, sqlerrm;
    end;
  end loop;
end;
$$;

-- Optional: keep the live-location table out of realtime. It is high volume and
-- Phase 2b will stream through Realtime Broadcast instead of Postgres Changes.
