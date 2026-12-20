-- ####################  seed.sql  ####################

-- ============================================================================
-- Muyassar · seed
-- ----------------------------------------------------------------------------
-- Safe to run more than once. Creates:
--   * the dispatch phone (03000000000 → +923000000000),
--   * the five approved rider profiles as *invites* (they become riders the
--     moment they sign up with that number),
--   * the rate card and the 17 Rahim Yar Khan landmarks.
--
-- No passwords are seeded: Supabase Auth owns credentials. Sign up each phone
-- in the app (or dashboard → Authentication → Users → Add user) once.
-- ============================================================================

insert into public.admin_phones (phone, note)
  values ('+923000000000', 'Pilot dispatch — change this before launch')
  on conflict (phone) do nothing;

insert into public.vehicles (plate, kind, model) values
  ('RYK 301', 0, 'Honda CD 70'),
  ('RYK 502', 1, 'Suzuki Alto'),
  ('RYK 214', 2, 'Loader rickshaw'),
  ('RYK 405', 0, 'United 70'),
  ('RYK 157', 1, 'Toyota Corolla')
  on conflict (plate) do nothing;

insert into public.rider_invites (phone, name, vehicle_id, base)
select x.phone, x.name, v.id, x.base
from (values
  ('+923000000001', 'Hamza Ali',   'RYK 301', 10),
  ('+923000000002', 'Ayesha Khan', 'RYK 502',  5),
  ('+923000000003', 'Bilal Ahmed', 'RYK 214', 15),
  ('+923000000004', 'Omar Malik',  'RYK 405',  9),
  ('+923000000005', 'Sana Noor',   'RYK 157', 13)
) as x(phone, name, plate, base)
join public.vehicles v on v.plate = x.plate
on conflict (phone) do nothing;

insert into public.settings (key, value) values (
  'rate_card',
  jsonb_build_object(
    'currency', 'PKR',
    'base', 65,
    'rates', jsonb_build_array(30, 65, 46),      -- bike, car, rickshaw per km
    'speeds', jsonb_build_array(24, 20, 16),     -- km/h, for ETA
    'landmarks', jsonb_build_array(
      'Abu Dhabi Road', 'College Chowk', 'City Hospital', 'City Park', 'Airport',
      'Bus Stand', 'Sadiq Bazaar', 'Shahi Road', 'Central Mall', 'Model Town',
      'Gulshan Park', 'Railway Station', 'Fawara Chowk', 'Stadium', 'University',
      'Satellite Town', 'Canal View')
  )
) on conflict (key) do update set value = excluded.value;
