/* ===========================================================================
   Muyassar · Supabase configuration
   ---------------------------------------------------------------------------
   Fill in the two values from your project:
     Supabase dashboard → Project Settings → API
       · Project URL          → url
       · anon / public  key   → anonKey

   The anon key is designed to be public: it only identifies the project. What
   a browser can actually read or write is decided by Row Level Security in the
   database (supabase/migrations/0002_rls.sql), not by this key. Never put the
   *service_role* key in this file or anywhere a phone can reach.

   auth:
     "phone" — the phone number is the account name and the password is the
               credential. No SMS bill. (recommended)
     "email" — uses <digits>@phone.muyassar.local as the login address, for
               projects where phone sign-in is disabled.
   =========================================================================== */
window.MUYASSAR_SUPABASE = {
  url: "https://nbauzubmobbnikqnkiql.supabase.co",
  anonKey: "sb_publishable_eBu8QF7gAWlW4BQjjLZ_zg_xEjcGDgS",
  auth: "email",
};
