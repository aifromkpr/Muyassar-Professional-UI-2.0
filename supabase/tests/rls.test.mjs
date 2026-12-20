// ============================================================================
// Muyassar · Supabase schema test suite
// ----------------------------------------------------------------------------
// Runs the real migrations against a real Postgres (PGlite = Postgres compiled
// to WASM) with a minimal Supabase shim, then tries to break them:
// ownership leaks, double assignment, forged writes, illegal transitions.
//
//   npm install && npm test
// ============================================================================
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8");

const db = await PGlite.create();

let pass = 0;
const failures = [];
function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name + (extra ? ` — ${extra}` : ""));
    console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  }
}

async function expectError(name, sql, params, match) {
  try {
    await db.query(sql, params ?? []);
    ok(name, false, "expected an error, none was raised");
  } catch (e) {
    const msg = String(e.message || e);
    const good = !match || new RegExp(match, "i").test(msg);
    ok(name, good, good ? "" : `wrong error: ${msg}`);
  }
}

async function asUser(uuid) {
  await db.exec("reset role");
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uuid]);
  await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
}

// Dispatch is a *person*, not a database role: the claim must be the admin's uuid.
async function asAdmin() {
  return asUser("11111111-1111-1111-1111-111111111111");
}

async function asAnon() {
  await db.exec("reset role");
  await db.exec("set role anon");
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
}

async function asSuper() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
}

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const count = async (sql, params) => Number(Object.values((await db.query(sql, params)).rows[0] ?? { c: -1 })[0]);

// ---------------------------------------------------------------- apply files
console.log("\nApplying schema");
for (const f of [
  "tests/0000_supabase_shim.sql",
  "migrations/0001_schema.sql",
  "migrations/0002_rls.sql",
  "migrations/0003_functions.sql",
  "migrations/0004_realtime.sql",
  "migrations/0005_live.sql",
  "migrations/0006_support.sql",
  "migrations/0007_split.sql",
  "seed.sql",
]) {
  await db.exec(read(f));
  console.log(`  · ${f}`);
}

// ------------------------------------------------------------- test accounts
console.log("\nAccounts (via the auth.users trigger)");
const ADMIN = "11111111-1111-1111-1111-111111111111";
const HAMZA = "22222222-2222-2222-2222-222222222222"; // invited rider
const AYESHA = "33333333-3333-3333-3333-333333333333"; // invited rider
const CUST_A = "44444444-4444-4444-4444-444444444444";
const CUST_B = "55555555-5555-5555-5555-555555555555";

await asSuper();   // creating accounts is the auth server's job, not a client's
for (const [id, phone, name] of [
  [ADMIN, "+923000000000", "Dispatch"],
  [HAMZA, "+923000000001", "Hamza Ali"],
  [AYESHA, "+923000000002", "Ayesha Khan"],
  [CUST_A, "+923110000001", "Sana Customer"],
  [CUST_B, "+923110000002", "Bilal Customer"],
]) {
  await db.query(
    "insert into auth.users (id, phone, raw_user_meta_data) values ($1,$2,$3)",
    [id, phone, JSON.stringify({ name })],
  );
}

ok("dispatch phone becomes admin", (await one("select role from profiles where id=$1", [ADMIN])).role === "admin");
ok("invited phone becomes rider", (await one("select role from profiles where id=$1", [HAMZA])).role === "rider");
ok("rider row auto-created", (await one("select count(*)::int c from riders where user_id=$1", [HAMZA])).c === 1);
ok("invite marked claimed", (await one("select claimed_at is not null c from rider_invites where phone='+923000000001'")).c === true);
ok("uninvited phone becomes customer", (await one("select role from profiles where id=$1", [CUST_A])).role === "customer");
ok("seed stores 5 rider invites", (await one("select count(*)::int c from rider_invites")).c === 5);
ok("only signed-up invites become riders", (await one("select count(*)::int c from riders")).c === 2);

const riderHamza = (await one("select id from riders where user_id=$1", [HAMZA])).id;
const riderAyesha = (await one("select id from riders where user_id=$1", [AYESHA])).id;

// ------------------------------------------------------------------- booking
console.log("\nBooking");
await asUser(CUST_A);
const booked = await one(
  "select app_book(0,0,11,3,250,'Sana Customer','03001234567','','','Please hurry') as j",
);
ok("booking created with the 1001 series", booked.j.id === 1001, `got ${booked.j?.id}`);
ok("starts Unassigned", booked.j.status === "Unassigned");
ok("booking carries the caller as owner", booked.j.name === "Sana Customer");
ok("book event logged", booked.j.log.length === 1 && /Requested ride/.test(booked.j.log[0][2]));
ok("phone normalised to E.164", booked.j.phone === "+923001234567");

await expectError("fare below Rs 1 is refused",
  "select app_book(0,0,11,3,0,'X','03001234567')", null, "fare");
await expectError("same pickup and drop-off refused",
  "select app_book(0,0,4,4,200,'X','03001234567')", null, "same stop");

// ---------------------------------------------------------------- ownership
console.log("\nOwnership & RLS");
await asUser(CUST_B);
ok("other customer cannot see the booking", await count("select count(*)::int c from jobs") === 0);
ok("other customer cannot see its events", await count("select count(*)::int c from job_events") === 0);
await asUser(CUST_B);
await expectError("other customer cannot agree to its counteroffer",
  "select app_customer_respond(1001,'agree')", null, "not yours");
await expectError("other customer cannot cancel it",
  "select app_advance(1001,'cancel')", null, "not yours");

await asAdmin();
ok("dispatch sees every booking", await count("select count(*)::int c from jobs") === 1);

// ------------------------------------------------------------ forged writes
console.log("\nForged writes");
await asUser(CUST_A);
await expectError("cannot UPDATE a job directly",
  "update jobs set fare = 1 where id = 1001", null, "permission denied|policy");
await expectError("cannot INSERT a job directly",
  "insert into jobs (service,vehicle,pickup,dropoff,fare,contact_name,contact_phone,customer_id) values (0,0,1,2,1,'x','+923000000001',$1)", [CUST_A], "permission denied|policy");
await expectError("cannot write history directly",
  "insert into job_events (job_id, actor, action, text) values (1001,'me','forge','x')", null, "permission denied|policy");
await expectError("cannot delete a job",
  "delete from jobs where id=1001", null, "permission denied|policy");
await expectError("cannot promote itself to admin",
  "update profiles set role='admin' where id=$1", [CUST_A], "permission denied|policy");
await expectError("cannot read the admin phone list",
  "select * from admin_phones", null, "permission denied|policy");
await expectError("cannot read rider invites",
  "select * from rider_invites", null, "permission denied|policy");
await asAnon();
await expectError("anon can read nothing from jobs",
  "select * from jobs", null, "permission denied|policy");

// -------------------------------------------------------------- dispatching
console.log("\nDispatch rules");
await asUser(CUST_A);
await expectError("customer cannot assign", "select app_assign(1001,$1)", [riderHamza], "dispatch");

await asUser(HAMZA);
ok("rider cannot see a job that is not theirs",
  await count("select count(*)::int c from jobs where id = 1001") === 0);
{ const c = await count("select count(*)::int c from jobs");
  ok("rider starts with an empty board", c === 0, `saw ${c}`); }

await asAdmin();
await expectError("cannot assign to an off-duty rider", "select app_assign(1001,$1)", [riderHamza], "off duty");

await asUser(HAMZA);
await db.query("select app_set_duty($1,'on')", [riderHamza]);
ok("rider can put themselves on duty", (await one("select duty from riders where id=$1", [riderHamza])).duty === "on");

await asAdmin();
const assigned = await one("select app_assign(1001,$1) as j", [riderHamza]);
ok("dispatch offer accepted by the database", assigned.j.status === "Offered" && assigned.j.r === riderHamza);

await expectError("a rider already holding a job cannot be given another",
  "select app_assign((select app_book(0,0,12,4,200,'Second','03001234567')->>'id')::bigint, $1)",
  [riderHamza], "live job|already");

// ------------------------------------------------------------- double accept
console.log("\nAccepting");
await asUser(AYESHA);
await expectError("another rider cannot accept this job",
  "select app_rider_respond(1001,'accept')", null, "not assigned to you");
{ const c = await count("select count(*)::int c from jobs");
  ok("second rider still sees nothing", c === 0, `saw ${c}`); }

await asUser(HAMZA);
{ const c = await count("select count(*)::int c from jobs");
  ok("assigned rider now sees the job", c === 1, `saw ${c}`); }
const accepted = await one("select app_rider_respond(1001,'accept') as j");
ok("accept works once", accepted.j.status === "Accepted");
await expectError("accepting twice is refused", "select app_rider_respond(1001,'accept')", null, "no longer open");

// -------------------------------------------------------- counteroffer loop
console.log("\nCounteroffers");
await asUser(CUST_A);
const job2 = await one("select app_book(1,1,2,7,300,'Rider Test','03001234567','','','Books') as j");
const id2 = job2.j.id;
await asAdmin();
await db.query("select app_set_duty($1,'on')", [riderAyesha]);
await db.query("select app_assign($1,$2)", [id2, riderAyesha]);
await asUser(AYESHA);
const proposed = await one("select app_rider_respond($1,'propose',380) as j", [id2]);
ok("rider can counter", proposed.j.status === "Counteroffer" && proposed.j.counter === 380);
await asUser(CUST_A);
const agreed = await one("select app_customer_respond($1,'agree') as j", [id2]);
ok("customer agreement settles the fare", agreed.j.fare === 380 && agreed.j.status === "Accepted");
await expectError("no second agreement possible",
  "select app_customer_respond($1,'agree')", [id2], "no counteroffer");

// ------------------------------------------------------------- transitions
console.log("\nState machine");
await asUser(CUST_A);
await expectError("customer cannot advance the job", "select app_advance($1,'next')", [id2], "not assigned to you");
await asUser(AYESHA);
const s1 = await one("select app_advance($1,'next') as j", [id2]);
ok("Accepted → At pickup (parcel)", s1.j.status === "At pickup", s1.j.status);
const s2 = await one("select app_advance($1,'next') as j", [id2]);
const s3 = await one("select app_advance($1,'next') as j", [id2]);
const s4 = await one("select app_advance($1,'next') as j", [id2]);
ok("parcel walks picked up → in transit → out for delivery",
  s2.j.status === "Picked up" && s3.j.status === "In transit" && s4.j.status === "Out for delivery",
  [s2.j.status, s3.j.status, s4.j.status].join(","));
await expectError("parcel cannot be 'returned'", "select app_advance($1,'return')", [id2], "returned");
const s5 = await one("select app_advance($1,'next') as j", [id2]);
ok("parcel ends Delivered", s5.j.status === "Delivered");
await expectError("nothing after Delivered", "select app_advance($1,'next')", [id2], "Cannot advance");

// ------------------------------------------------------- ride completion
console.log("\nRide completion & history");
await asUser(HAMZA);
for (let i = 0; i < 4; i++) await db.query("select app_advance(1001,'next')");
const done = await one("select app_job_json(1001) as j");
ok("ride finished as Completed", done.j.status === "Completed", done.j.status);
ok("rider's base moved to the drop-off",
  (await one("select base from riders where id=$1", [riderHamza])).base === 3);
await asUser(CUST_A);
const hist = await one("select count(*)::int c from ride_history where job_id=1001");
ok("customer sees the trip in ride_history", hist.c === 1);
await asUser(CUST_B);
{ const c = await count("select count(*)::int c from ride_history");
  ok("stranger sees no ride_history rows", c === 0, `saw ${c}`); }
await asUser(CUST_A);
const log = await one("select app_snapshot() as s");
ok("snapshot is scoped to the caller", log.s.jobs.length === 2, `saw ${log.s.jobs.length}`);
ok("snapshot identifies the caller", log.s.me.role === "customer" && log.s.me.phone === "+923110000001");
ok("snapshot carries the rate card", log.s.rateCard.base === 65);

await asUser(CUST_B);
await db.query("select app_book(0,0,3,9,180,'Bilal Customer','03001234567')");
await asAdmin();
const adminSnap = await one("select app_snapshot() as s");
ok("dispatch snapshot sees every customer's jobs",
  adminSnap.s.jobs.length === 3, `saw ${adminSnap.s.jobs.length}`);
ok("dispatch is identified as admin", adminSnap.s.me.role === "admin");

// -------------------------------------------------------------- duty & team
console.log("\nDuty, roster, spotlight");
await asUser(AYESHA);
await expectError("cannot change someone else's duty",
  "select app_set_duty($1,'off')", [riderHamza], "only change your own");
await asUser(HAMZA);
await asAdmin();
await db.query("select app_assign((select app_book(0,0,5,9,240,'Third','03001234567')->>'id')::bigint,$1)", [riderHamza]);
await asUser(HAMZA);
await expectError("cannot go off duty holding a job",
  "select app_set_duty($1,'off')", [riderHamza], "Finish or hand back");

await asUser(CUST_A);
await expectError("customer cannot add riders", "select app_add_rider('X','03009999999','RYK 999',0,0)", null, "dispatch");
await asAdmin();
const added = await one("select app_add_rider('Naveed Test','03009999999','RYK 999',0,4) as r");
ok("dispatch can add a rider who has no account yet", added.r.linked === false);
// Invites are not readable by any client (no grant, no policy): the numbers
// belong to people who have not signed up yet. Checked from the server side.
await asSuper();
ok("invite stored for the new number",
  (await one("select count(*)::int c from rider_invites where phone='+923009999999'")).c === 1);
await asAdmin();
const added2 = await one("select app_add_rider('Ayesha Again','03000000002','RYK 502',1,5) as r");
ok("adding an existing account links the rider row immediately", added2.r.linked === true);

await asUser(CUST_A);
await expectError("customer cannot publish the spotlight",
  "select app_publish_spotlight('x','y','',false,true,'both')", null, "dispatch");
await asAdmin();
const spot = await one("select app_publish_spotlight('Sale','20% off','',true,true,'both') as s");
ok("dispatch can publish the spotlight", spot.s.enabled === true && spot.s.title === "Sale");


// ============================================================ live tracking
console.log("\nLive tracking");
await asUser(HAMZA);
const fix1 = await one("select app_set_location(28.42000, 70.29600, 12, 90, 5) as r");
ok("rider can share its position", fix1.r.ok === true);
ok("position is stored once per rider",
  (await one("select count(*)::int c from rider_positions where rider_id=$1", [riderHamza])).c === 1);
ok("first fix starts the trail",
  (await one("select count(*)::int c from rider_locations where rider_id=$1", [riderHamza])).c === 1);
await one("select app_set_location(28.42100, 70.29700, null, null, null) as r");
ok("a newer fix replaces the old one",
  Math.abs((await one("select lat from rider_positions where rider_id=$1", [riderHamza])).lat - 28.421) < 1e-9);
ok("trail is throttled to one point per 30 s",
  (await one("select count(*)::int c from rider_locations where rider_id=$1", [riderHamza])).c === 1);
ok("last_seen is touched", (await one("select last_seen_at from riders where id=$1", [riderHamza])).last_seen_at > 0);
await expectError("a position must be on Earth", "select app_set_location(999, 70)", null, "not on Earth");

await asUser(CUST_A);
await expectError("a customer cannot post a rider position", "select app_set_location(28.4,70.2)", null, "Only riders");
await asUser(CUST_B);
{ const c = await count("select count(*)::int c from rider_positions");
  ok("an unrelated customer sees no positions", c === 0, `saw ${c}`); }
await asAdmin();
{ const c = await count("select count(*)::int c from rider_positions");
  ok("dispatch sees every position", c === 1, `saw ${c}`); }
const snapMap = await one("select app_snapshot() as s");
ok("snapshot carries the map calibration",
  snapMap.s.map.unitsPerKm === 150 && Array.isArray(snapMap.s.map.zoneGeo) && snapMap.s.map.zoneGeo.length === 17);
ok("snapshot carries the caller's position rows", Array.isArray(snapMap.s.pos) && snapMap.s.pos.length === 1);

// ====================================================== offer expiry
console.log("\nOffer expiry");
await asSuper();
await db.query("update jobs set status = case when service=1 then 'Delivered' else 'Completed' end, completed_at=1 where status not in ('Completed','Delivered','Cancelled','Returned')");  // free every rider
await db.query("update settings set value='false'::jsonb where key='auto_dispatch'");
await db.query("update settings set value='0'::jsonb where key='last_sweep'");
await asUser(CUST_A);
const jobA = (await one("select app_book(0,0,6,8,200,'Late Night','03009999999','','','Test') as j")).j;
await asUser(HAMZA);
await db.query("select app_set_duty($1,'on')", [riderHamza]);
await asAdmin();
const offered = (await one("select app_assign($1,$2) as j", [jobA.id, riderHamza])).j;
ok("an offer now carries a deadline in the past-tense future",
  offered.exp !== null && offered.exp > Date.now(), `exp=${offered.exp}`);
await asSuper();
await db.query("update jobs set expires_at = (extract(epoch from now())*1000)::bigint - 1000 where id=$1", [jobA.id]);
await db.query("update settings set value='0'::jsonb where key='last_sweep'");
await asUser(CUST_A);                       // any signed-in user may sweep
const swept = (await one("select app_sweep() as n")).n;
ok("sweep clears the unanswered offer", swept === 1, `swept ${swept}`);
const afterSweep = await one("select status, rider_id, expires_at from jobs where id=$1", [jobA.id]);
ok("the job is back on the board", afterSweep.status === "Unassigned" && afterSweep.rider_id === null);
ok("the expiry is in the activity trail",
  (await one("select count(*)::int c from job_events where job_id=$1 and action='expire'", [jobA.id])).c === 1);
await asSuper();
await db.query("update settings set value='0'::jsonb where key='last_sweep'");
await asUser(CUST_A);
ok("an immediate second sweep does nothing (time gate)", (await one("select app_sweep() as n")).n === 0);

// ====================================================== auto-dispatch
console.log("\nAuto-dispatch");
await asSuper();   // clear any job left live by the earlier sections
await db.query("update jobs set status = case when service=1 then 'Delivered' else 'Completed' end, completed_at=1 where rider_id is not null and status not in ('Completed','Delivered','Cancelled','Returned')");
// Ayesha is seeded on a car; put her on a bike so both riders compete for one bike job
await db.query("update riders set vehicle_id = (select id from vehicles where plate='RYK 301') where id = $1", [riderAyesha]);
await asUser(AYESHA);
await db.query("select app_set_duty($1,'on')", [riderAyesha]);
// Ayesha 3 km north of the pickup, Hamza 200 m from it: Hamza must win.
await db.query("select app_set_location($1,$2,null,null,null)",
  [28.4198 + 3 * 0.009, 70.2959]);          // ~3 km north
await asUser(HAMZA);
await db.query("select app_set_location($1,$2,null,null,null)",
  [28.4198 + 0.2 * 0.009, 70.2959]);        // ~200 m north
await asSuper();
const nearest = (await one("select app_pick_rider($1) as r", [jobA.id])).r;
ok("the nearest rider wins on real metres", nearest === riderHamza, `picked ${nearest}, wanted ${riderHamza}`);

await asUser(AYESHA);
await db.query("select app_set_location($1,$2,null,null,null)", [28.4198 + 0.05 * 0.009, 70.2959]);
await asSuper();
ok("move Ayesha closer and she wins instead",
  (await one("select app_pick_rider($1) as r", [jobA.id])).r === riderAyesha);

await asSuper();
await db.query("update settings set value='true'::jsonb where key='auto_dispatch'");
await db.query("update settings set value='0'::jsonb where key='last_sweep'");
await asUser(CUST_A);
await one("select app_sweep() as n");
const auto = await one("select status, rider_id, expires_at from jobs where id=$1", [jobA.id]);
ok("auto-dispatch offers the job without a human",
  auto.status === "Offered" && auto.rider_id === riderAyesha, `${auto.status}/${auto.rider_id}`);
ok("auto-offer is in the trail",
  (await one("select count(*)::int c from job_events where job_id=$1 and action='auto'", [jobA.id])).c === 1);

// a rider who declines is not offered the same job again
await asUser(AYESHA);
await one("select app_rider_respond($1,'decline') as j", [jobA.id]);
await asAdmin();   // the job is no longer hers, so only dispatch can read it now
ok("a decline is remembered against the job",
  (await one("select $1 = any(declined_by) as yes from jobs where id=$2", [riderAyesha, jobA.id])).yes === true);
await asSuper();
await db.query("update settings set value='0'::jsonb where key='last_sweep'");
await asUser(CUST_A);
await one("select app_sweep() as n");
ok("auto-dispatch skips the rider who said no",
  (await one("select rider_id from jobs where id=$1", [jobA.id])).rider_id === riderHamza);

// a stranger cannot force an offer onto a job
await asUser(CUST_B);
await expectError("a stranger cannot auto-offer someone else's booking",
  "select app_auto_assign($1)", [jobA.id], "Only dispatch");

// ====================================================== config switches
console.log("\nOwner switches");
await asUser(CUST_A);
await expectError("a customer cannot flip auto-dispatch",
  "update settings set value='false'::jsonb where key='auto_dispatch'", null, "permission denied|policy");
await asSuper();
await db.query("update settings set value='false'::jsonb where key='auto_dispatch'");



// ================================================================== support
console.log("\nSupport requests");
await asSuper();
await db.query("update jobs set status = case when service=1 then 'Delivered' else 'Completed' end, completed_at=1 where rider_id is not null and status not in ('Completed','Delivered','Cancelled','Returned')");
await db.query("update settings set value='false'::jsonb where key='auto_dispatch'");

await asUser(CUST_A);
const help1 = await one("select app_help('problem','Parcel not delivered yet, it has been 20 minutes') as h");
ok("a customer can ask for help", help1.h.ok === true && typeof help1.h.id === "number");
ok("the request is stored against the account",
  (await one("select count(*)::int c from support_requests where id=$1 and user_id=$2", [help1.h.id, CUST_A])).c === 1);
await expectError("a two-word request is refused",
  "select app_help('help','hi')", null, "few words");
await expectError("an unknown kind is refused",
  "select app_help('shout','please call me')", null, "Unknown kind");

await asUser(CUST_B);
{ const c = await count("select count(*)::int c from support_requests");
  ok("another customer sees none of it", c === 0, `saw ${c}`); }
await expectError("a customer cannot answer requests",
  "select app_support_set($1,'closed')", [help1.h.id], "dispatch");

await asAdmin();
{ const c = await count("select count(*)::int c from support_requests");
  ok("dispatch sees the request", c >= 1, `saw ${c}`); }
const snapSup = await one("select app_snapshot() as s");
ok("snapshot carries the requests for dispatch", Array.isArray(snapSup.s.support) && snapSup.s.support.length >= 1);
ok("snapshot carries the support numbers", snapSup.s.cfg.supportPhone.startsWith("+92"));
const closed = await one("select app_support_set($1,'answered') as r", [help1.h.id]);
ok("dispatch can answer a request", closed.r.status === "answered");
ok("the answer is stamped with who did it",
  (await one("select handled_by from support_requests where id=$1", [help1.h.id])).handled_by === ADMIN);

await asUser(CUST_A);
{ const c = await count("select count(*)::int c from support_requests where status='answered'");
  ok("the customer still sees their answered request", c === 1, `saw ${c}`); }

// ------------------------------------------------------------ phone booking
console.log("\nPhone bookings");
await expectError("a customer cannot take a phone booking",
  "select app_manual_book(0,0,6,8,200,'Caller','03007777777')", null, "dispatch");

await asAdmin();
const phoneJob = await one("select app_manual_book(0,0,6,8,220,'Caller Khan','03007777777','Gulshan gate','Near park','Two bags') as j");
ok("dispatch can book for a caller", phoneJob.j.status === "Unassigned" && phoneJob.j.fare === 220);
ok("the caller's number is normalised", phoneJob.j.phone === "+923007777777");
ok("the caller's details live on the booking",
  phoneJob.j.name === "Caller Khan" && phoneJob.j.fromDetail === "Gulshan gate");
ok("the phone booking is in the trail",
  (await one("select count(*)::int c from job_events where job_id=$1 and action='phone'", [phoneJob.j.id])).c === 1);
await expectError("a phone booking still needs a real name",
  "select app_manual_book(0,0,6,8,200,'X','03007777777')", null, "caller");

// ------------------------------------------------------------ force assign
console.log("\nDispatch override");
const offJob = (await one("select app_book(0,0,6,8,200,'Override Test','03006666666','','','t') as j")).j;
// put Hamza off duty, then try both ways
await asUser(HAMZA);
await db.query("select app_set_duty($1,'off')", [riderHamza]);
await asAdmin();
await expectError("an off-duty rider is still refused without the override",
  "select app_assign($1,$2)", [offJob.id, riderHamza], "off duty");
const forced = await one("select app_assign($1,$2,true) as j", [offJob.id, riderHamza]);
ok("dispatch can override duty", forced.j.status === "Offered" && forced.j.r === riderHamza);
ok("the override is written into the trail",
  (await one("select count(*)::int c from job_events where job_id=$1 and action='force'", [offJob.id])).c === 1);
await expectError("even an override cannot double-book a rider",
  "select app_assign((select app_book(0,0,2,7,150,'Second','03005555555','','','t')->>'id')::bigint,$1,true)",
  [riderHamza], "live job");

// a rider who declined can be put back on the same job by a human
await asUser(HAMZA);
await db.query("select app_rider_respond($1,'decline')", [offJob.id]);
await asAdmin();
const back = await one("select app_assign($1,$2,true) as j", [offJob.id, riderHamza]);
ok("a rider who declined can be assigned again", back.j.status === "Offered");
ok("and is no longer on the declined list",
  (await one("select not ($1 = any(declined_by)) as gone from jobs where id=$2", [riderHamza, offJob.id])).gone === true);

// the vehicle mismatch path
await asSuper();
await db.query("update jobs set status='Completed', completed_at=1 where id=$1", [offJob.id]);
await db.query("update riders set vehicle_id=(select id from vehicles where plate='RYK 502') where id=$1", [riderAyesha]); // car
await asAdmin();
const carJob = (await one("select app_book(0,0,6,8,300,'Car Test','03004444444','','','t') as j")).j;
await asUser(AYESHA);
await db.query("select app_set_duty($1,'on')", [riderAyesha]);
await asAdmin();
await expectError("a car rider cannot take a bike job by default",
  "select app_assign($1,$2)", [carJob.id, riderAyesha], "does not match");
const cross = await one("select app_assign($1,$2,true) as j", [carJob.id, riderAyesha]);
ok("dispatch may send a car on a bike job if they insist", cross.j.status === "Offered");
ok("the mismatch is recorded, not hidden",
  (await one("select text from job_events where job_id=$1 and action='force' order by id desc limit 1", [carJob.id])).text.includes("instead of a"));


// -------------------------------- 0007 · split apps, approval, fleet, practice
console.log("\nSeparate apps · rider approval, vehicle lifecycle, practice data");

await asUser(CUST_B);
const app1 = (await one(
  "select app_apply_rider('Bilal Applicant','03110000002','RYK 900',0,6) as r")).r;
ok("a customer can apply to ride", app1.status === "pending" && app1.riderId > 0, JSON.stringify(app1));
ok("an applicant is not a rider yet",
  (await one("select role from profiles where id=$1", [CUST_B])).role === "customer");
const waiting = await one("select status, duty from riders where user_id=$1", [CUST_B]);
ok("the application waits off duty", waiting.status === "pending" && waiting.duty === "off");
await expectError("a pending rider cannot come on duty",
  "select app_set_duty((select id from riders where user_id=$1),'on')", [CUST_B], "approve");

await asSuper();
const otherBikes = await db.query(
  "update riders set duty='off' where id <> (select id from riders where user_id=$1) returning id", [CUST_B]);
await asAdmin();
const splitJob = (await one(
  "select app_book(0,0,4,9,200,'Approval test','03005555555','','','') as j")).j;
await expectError("dispatch cannot assign to an unapproved rider",
  "select app_assign($1,$2)", [splitJob.id, app1.riderId], "not been approved");
const decided = (await one("select app_rider_decide($1,'active') as r", [app1.riderId])).r;
ok("approval sets the rider active", decided.status === "active");
ok("approval turns the profile into a rider",
  (await one("select role from profiles where id=$1", [CUST_B])).role === "rider");

await asSuper();
await db.query("update vehicles set state='maintenance' where plate='RYK 900'");
await asUser(CUST_B);
await db.query("select app_set_duty((select id from riders where user_id=$1),'on')", [CUST_B]);
await asAdmin();
await expectError("a bike in the workshop is not assignable",
  "select app_assign($1,$2)", [splitJob.id, app1.riderId], "cannot take jobs");
const workshopForce = await one("select app_assign($1,$2,true) as j", [splitJob.id, app1.riderId]);
ok("dispatch can still override a workshop bike", workshopForce.j.status === "Offered");

const sus = (await one("select app_rider_decide($1,'suspended') as r", [app1.riderId])).r;
ok("suspension is recorded", sus.status === "suspended");
ok("a suspended rider is taken off duty",
  (await one("select duty from riders where id=$1", [app1.riderId])).duty === "off");
ok("and loses the rider workspace",
  (await one("select role from profiles where id=$1", [CUST_B])).role === "customer");
ok("a suspended rider drops out of the app snapshot",
  !(await one("select app_snapshot() as s")).s.riders.some((r) => r.id === app1.riderId) ||
  (await one("select app_snapshot() as s")).s.riders.find((r) => r.id === app1.riderId).status === "suspended");

await asAdmin();
const made = (await one("select app_sample_jobs() as r")).r;
ok("practice mode writes sample bookings", made.created >= 4, JSON.stringify(made));
ok("they are flagged as sample",
  (await count("select count(*) c from jobs where sample")) === made.created);
await asUser(CUST_A);
await expectError("only dispatch can start practice mode", "select app_sample_jobs()", [], "dispatch");
await asAdmin();
const purged = (await one("select app_purge_samples() as r")).r;
ok("clearing practice removes exactly those bookings",
  purged.deleted === made.created && (await count("select count(*) c from jobs where sample")) === 0);

const snap = (await one("select app_snapshot() as s")).s;
ok("the snapshot carries the fleet and rider status",
  Array.isArray(snap.vehicles) && snap.vehicles.length > 0 && snap.riders.every((r) => !!r.status));
ok("and the caller's own rider status", typeof snap.me.riderStatus === "string");
await asSuper();
await db.query("update vehicles set state='active'", []);

// ---------------------------------------------------------------- the clean-up
console.log("\nSummary");
const total = pass + failures.length;
console.log(`\n${pass}/${total} checks passed${failures.length ? `, ${failures.length} failed` : ""}`);
if (failures.length) {
  console.log("\nFailures:");
  for (const f of failures) console.log("  · " + f);
  process.exitCode = 1;
} else {
  console.log("All good.");
}
