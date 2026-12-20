/* ===========================================================================
   Muyassar · Supabase engine
   ---------------------------------------------------------------------------
   Drop-in replacement for online.js. Same patch points, same UI, same
   behaviour — the only thing that changes is what sits behind it:

     localStorage  →  Postgres (Supabase) with Row Level Security
     5 s polling   →  Realtime subscription + slow poll as a safety net
     role variable →  a real session, checked by the database

   Design rule: the browser never writes business data. Reads go through
   app_snapshot() (RLS-filtered); every mutation goes through one RPC that
   re-checks identity and the state machine. Realtime payloads are treated as
   a "something changed" signal only — the app then re-reads a scoped snapshot,
   so a row you may not see can never be rendered.
   =========================================================================== */
(function () {
  "use strict";

  const CFG = window.MUYASSAR_SUPABASE || {};
  const configured = !!(CFG.url && CFG.anonKey && window.supabase);
  const ROLE_INDEX = { customer: 0, rider: 1, admin: 2 };
  const STORE = "muyassar.supabase.mode";

  document.body.classList.add("booting");

  /* ------------------------------------------------------------ install UX */
  let installPrompt = null;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
  });

  /* ---------------------------------------------------------------- state */
  const API = {
    sb: null,
    session: null,
    me: null,
    version: -1,
    online: false,
    busy: false,
    timer: 0,
    channel: null,
    lastError: "",
    pos: new Map(),      // database rider id → latest fix {lat, lng, at, h}
    map: null,           // {geo, upk, ttl, auto} from settings, null until known
    watch: null,         // geolocation watch id
    sent: null,          // last fix we sent, for throttling
    swept: 0,
  };

  function client() {
    if (!API.sb && configured) {
      API.sb = window.supabase.createClient(CFG.url, CFG.anonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      });
    }
    return API.sb;
  }

  const authMode = CFG.auth === "email" ? "email" : "phone";

  // Phone auth without an SMS bill: the phone number is the identifier and the
  // password is the credential. Add an OTP step later without touching the UI.
  function toEmail(phone) {
    // The number is the account name; the address is only an internal handle
    // Supabase needs to store a password login. No mail is ever sent: "Confirm
    // email" is switched off, so sign-up returns a session immediately.
    return phone.replace(/^\+/, "") + "@phone.muyassar.app";
  }
  function normPhone(raw) {
    let d = String(raw || "").replace(/\D/g, "");
    if (d.startsWith("0092")) d = d.slice(2);
    if (d.startsWith("92") && d.length === 12) return "+" + d;
    if (d.startsWith("0") && d.length === 11) return "+92" + d.slice(1);
    if (d.startsWith("3") && d.length === 10) return "+92" + d;
    if (raw && String(raw).startsWith("+")) return String(raw).trim();
    return "";
  }

  /* --------------------------------------------------------------- auth UI */
  const authHTML = `
  <div class="authShell" role="dialog" aria-modal="true" aria-labelledby="authTitle">
    <div class="authCard">
      <div class="authBrand">
        <svg viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="14" fill="#065d49"/><path d="M8 30l6-16a2 2 0 0 1 4 0l4 11 5-11a2 2 0 0 1 4 0l5 16" stroke="#fff" stroke-width="4.5"/><circle cx="22" cy="30" r="3.3" fill="#c2f682"/></svg>
        <div><b>Muyassar</b><small>Rahim Yar Khan · live service</small></div>
      </div>
      <div id="authStep">
        <h1 id="authTitle">Sign in</h1>
        <p class="authSub" id="authSub">Mobile number and password for this account.</p>
        <label class="authField">Mobile number
          <input id="authPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="03001234567" maxlength="17">
        </label>
        <label class="authField" id="authNameWrap" hidden>Your name
          <input id="authName" type="text" autocomplete="name" placeholder="Name shown to dispatch" maxlength="45">
        </label>
        <label class="authField">Password
          <input id="authPass" type="password" autocomplete="current-password" placeholder="At least 6 characters" minlength="6">
        </label>
        <p class="authErr" id="authErr" role="alert"></p>
        <button class="authBtn" id="authGo">Sign in</button>
        <button class="authLink" id="authToggle">New here? Create an account</button>
        <button class="authLink" id="authDemo">Continue without signing in (offline demo)</button>
        <p class="authFine">Your account is a mobile number. Dispatch assigns riders; customers see only their own bookings.</p>
      </div>
    </div>
  </div>`;

  const auth = document.createElement("div");
  auth.id = "auth";
  auth.innerHTML = authHTML;
  auth.hidden = true;
  document.body.appendChild(auth);

  let mode = "signin";
  const $a = (sel) => auth.querySelector(sel);

  function setMode(next) {
    mode = next;
    const creating = next === "signup";
    $a("#authTitle").textContent = creating ? "Create account" : "Sign in";
    $a("#authSub").textContent = creating
      ? "Choose a mobile number and password. Dispatch riders are linked automatically."
      : "Mobile number and password for this account.";
    $a("#authNameWrap").hidden = !creating;
    $a("#authGo").textContent = creating ? "Create account" : "Sign in";
    $a("#authToggle").textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
    $a("#authErr").textContent = "";
  }

  function showAuth(message) {
    auth.hidden = false;
    document.body.classList.remove("booting");
    setMode("signin");
    if (!configured) {
      $a("#authSub").textContent = "This build has no Supabase project configured. See supabase/README.md.";
      $a("#authGo").disabled = true;
      $a("#authPhone").disabled = true;
      $a("#authPass").disabled = true;
      $a("#authToggle").hidden = true;
    }
    if (message) $a("#authErr").textContent = message;
    setTimeout(() => $a("#authPhone").focus(), 60);
  }
  function hideAuth() {
    auth.hidden = true;
  }

  $a("#authToggle").onclick = () => setMode(mode === "signup" ? "signin" : "signup");

  $a("#authDemo").onclick = () => {
    hideAuth();
    document.body.classList.remove("booting");
    localStorage.setItem(STORE, "demo");
    toast("Offline demo · bookings stay in this browser");
  };

  $a("#authGo").onclick = async () => {
    const btn = $a("#authGo");
    const err = $a("#authErr");
    err.textContent = "";
    const phone = normPhone($a("#authPhone").value);
    const pass = $a("#authPass").value;
    const name = ($a("#authName").value || "").trim();
    if (!phone) return (err.textContent = "Enter a mobile number as 03001234567.");
    if (pass.length < 6) return (err.textContent = "Use a password of at least 6 characters.");
    if (mode === "signup" && name.length < 2) return (err.textContent = "Enter your name.");

    btn.disabled = true;
    btn.textContent = "Please wait…";
    try {
      const sb = client();
      const creds =
        authMode === "email"
          ? { email: toEmail(phone), password: pass }
          : { phone, password: pass, channel: "sms" };
      const out =
        mode === "signup"
          ? await sb.auth.signUp({ ...creds, options: { data: { name: name || "Member", phone } } })
          : await sb.auth.signInWithPassword(creds);

      if (out.error) throw out.error;
      if (!out.data.session) {
        throw new Error(
          "Account created, but it needs confirmation. In Supabase turn off “Confirm phone” (Authentication → Providers → Phone) or confirm the user in the dashboard.",
        );
      }
      localStorage.setItem(STORE, "live");
      API.session = out.data.session;
      hideAuth();
      await boot(true);
    } catch (e) {
      err.textContent = friendly(e);
    } finally {
      btn.disabled = false;
      btn.textContent = mode === "signup" ? "Create account" : "Sign in";
    }
  };

  $a("#authPass").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $a("#authGo").click();
  });

  function friendly(e) {
    const m = String((e && (e.message || e.error_description || e.msg)) || e || "Something went wrong.");
    if (/invalid login credentials/i.test(m)) return "That number and password do not match an account.";
    if (/phone.*(invalid|format)/i.test(m)) return "Enter a mobile number as 03001234567.";
    if (/already registered|already exists/i.test(m)) return "That number already has an account. Sign in instead.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Cannot reach the server. Check the connection.";
    return m;
  }

  /* ------------------------------------------------------------- transport */

  // One RPC call → {data, error} → throw a message the UI can show.
  async function rpc(fn, args) {
    const { data, error } = await client().rpc(fn, args || {});
    if (error) {
      const err = new Error(String(error.message || "Request failed."));
      err.code = error.code;
      throw err;
    }
    return data;
  }

  function applySnapshot(snap) {
    if (!snap || !snap.me) throw new Error("This account has no profile. Ask dispatch to add you.");
    API.me = snap.me;
    API.version = Number(snap.version || 0);

    /* Map calibration and live fixes. If 0005_live.sql has not been applied yet
       both are simply absent, and every hook below returns null — the app then
       behaves exactly like v1.3. */
    const m = snap.map;
    API.map = m && Array.isArray(m.zoneGeo) && m.zoneGeo.length > 6
      ? { geo: m.zoneGeo, upk: Number(m.unitsPerKm) || 150,
          ttl: Number(m.offerTtl) || 45, auto: !!m.auto }
      : null;
    API.cfg = snap.cfg || {};
    API.support = Array.isArray(snap.support) ? snap.support : [];
    if (Array.isArray(snap.pos)) {
      for (const p of snap.pos) {
        if (p && p.r != null) API.pos.set(p.r, { lat: p.lat, lng: p.lng, at: Number(p.at) || 0, h: p.h });
      }
    }

    /* The v1.3 UI indexes riders positionally (db.riders[riderId]) and stores
       that index in every job as `r`. Postgres ids are 1-based and need not be
       dense, so we present a dense, positional id to the UI and keep the real
       database id beside it for RPC calls. Nothing above this line changes. */
    const positions = new Map();               // database id → UI id
    const riders = (snap.riders || []).map((r, i) => {
      positions.set(r.id, i);
      return {
        id: i, dbId: r.id, name: r.name, plate: r.plate, v: r.v, base: r.base,
        online: !!r.online, duty: r.duty, userId: r.userId, sample: false,
        status: r.status || "active", vehicleId: r.vehicleId,
        vehicleState: r.vehicleState || "active", color: r.color || "",
      };
    });
    const jobs = (snap.jobs || []).map((j) => ({
      ...j,
      r: j.r == null ? null : (positions.has(j.r) ? positions.get(j.r) : null),
    }));

    db = { riders, jobs, vehicles: Array.isArray(snap.vehicles) ? snap.vehicles : [], seq: Number(snap.seq || 1000), demoInitialized: true };
    role = ROLE_INDEX[snap.me.role] ?? 0;
    rider = snap.me.riderId != null && positions.has(snap.me.riderId)
      ? positions.get(snap.me.riderId)
      : 0;
    if (typeof spot !== "undefined") {
      spot = { ...spotDefault, ...(snap.spotlight || {}), hidden: (spot && spot.hidden) || [] };
    }
    if (active != null && !db.jobs.some((j) => j.id === active)) active = null;

    const pill = document.querySelector("#net span");
    if (pill) pill.textContent = role === 1 ? "Rider · live" : role === 2 ? "Dispatch · live" : "Live";
    const net = document.querySelector("#net");
    if (net) net.classList.add("live");
  }

  function repaint() {
    if (modal && modal.open) return;
    const panel = document.getElementById("panel");
    const top = panel ? panel.scrollTop : 0;
    render();
    if (panel) panel.scrollTop = top;
  }

  async function pull(force) {
    if (!API.online || API.busy || !API.session) return;
    if (document.hidden && !force) return;
    try {
      const snap = await rpc("app_snapshot");
      if (!snap) return;
      applySnapshot(snap);
      repaint();
      API.lastError = "";
      sweep();
      syncGps();
    } catch (e) {
      API.lastError = String(e.message || e);
      if (/jwt|session|expired|not authenticated/i.test(API.lastError)) {
        await signOut(true);
        showAuth("Your session ended. Please sign in again.");
      }
    }
  }

  /* --------------------------------------------------------------- realtime */
  function subscribe() {
    const sb = client();
    if (!sb || !API.session) return;
    if (API.channel) sb.removeChannel(API.channel);
    try {
      sb.realtime.setAuth(API.session.access_token);
    } catch {}

    let pending = 0;
    const wake = () => {
      clearTimeout(pending);
      pending = setTimeout(() => pull(true), 120);   // coalesce bursts of changes
    };

    API.channel = sb
      .channel("muyassar-dispatch")
      .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, wake)
      .on("postgres_changes", { event: "*", schema: "public", table: "job_events" }, wake)
      .on("postgres_changes", { event: "*", schema: "public", table: "riders" }, wake)
      .on("postgres_changes", { event: "*", schema: "public", table: "spotlight" }, wake)
      /* A GPS fix arrives several times a minute: repaint the marker, do not
         re-read the database. */
      .on("postgres_changes", { event: "*", schema: "public", table: "rider_positions" },
        (payload) => onFix(payload && payload.new))
      .subscribe((status) => {
        document.documentElement.dataset.realtime = status;   // SUBSCRIBED / CHANNEL_ERROR / TIMED_OUT
      });
  }

  function startPolling() {
    clearInterval(API.timer);
    // Safety net only: realtime does the work when the socket is healthy.
    API.timer = setInterval(() => {
      if (document.documentElement.dataset.realtime !== "SUBSCRIBED") pull(false);
      else pull(true);   // cheap version check; renders only when something moved
    }, 20000);
  }

  async function signOut(quiet) {
    try {
      if (API.channel && client()) client().removeChannel(API.channel);
    } catch {}
    API.channel = null;
    try {
      if (client()) await client().auth.signOut();
    } catch {}
    API.session = null;
    API.online = false;
    API.me = null;
    API.version = -1;
    clearInterval(API.timer);
    stopGps();
    API.pos.clear();
    API.map = null;
    localStorage.removeItem(STORE);
    if (!quiet) location.reload();
  }

  /* ------------------------------------------------------------ run action */
  async function run(fn, args, successMessage) {
    if (API.busy) return null;
    API.busy = true;
    try {
      const out = await rpc(fn, args);
      await pull(true);
      if (successMessage) toast(successMessage);
      repaint();
      return out || true;
    } catch (e) {
      toast(e.message || "That action could not be completed.");
      pull(true);          // the board usually moved on; resync quietly
      return false;
    } finally {
      API.busy = false;
    }
  }

  /* ---------------------------------------------------------------- patches */
  const baseReview = review;
  review = function () {
    if (!API.online) return baseReview();
    const j = draft;
    if (j.geo && (!j.geo.a || !j.geo.b)) return toast("Set both map pins first.");
    if (!offer()) return toast("Enter a positive fare or calculate a route.");
    const me = API.me;
    show(
      j.s ? "Review parcel" : "Review ride",
      `${summary({ ...j, fare: offer() })}
      <form class="stack" id="book">
        <label class="field">${j.s ? "Recipient name" : "Passenger name"}<input name="name" required minlength="2" maxlength="45" pattern=".*\\S.*" value="${esc(me.name && me.name !== "Member" ? me.name : "")}" placeholder="Use a sample name"></label>
        <label class="field">Mobile number<input value="${esc(me.phone)}" disabled aria-describedby="phoneNote"></label>
        <small id="phoneNote" class="sub">Signed in on this number. It is attached to the booking.</small>
        <label class="field">Pickup details (optional)<input name="fromDetail" maxlength="90" placeholder="Gate or nearby landmark"></label>
        <label class="field">Drop-off details (optional)<input name="toDetail" maxlength="90" placeholder="Street, building or gate"></label>
        <label class="field">${j.s ? "Parcel contents and size" : "Message for rider (optional)"}<input name="note" maxlength="100" ${j.s ? 'required pattern=".*\\S.*"' : ""} placeholder="${j.s ? "Books, small bag" : "Any special instructions?"}"></label>
        <div class="hint">Dispatch sees this request immediately. Payment is handled directly between customer and rider during the pilot.</div>
        <button class="primary">Confirm booking ${I("check")}</button>
      </form>`,
    );
    document.getElementById("book").onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      const created = await run(
        "app_book",
        {
          p_service: j.s ? 1 : 0,
          p_vehicle: j.v,
          p_pickup: j.a,
          p_dropoff: j.b,
          p_fare: Math.round(offer()),
          p_name: data.name,
          p_phone: me.phone,
          p_from_detail: data.fromDetail || "",
          p_to_detail: data.toDetail || "",
          p_note: data.note || "",
          p_geo: j.geo || null,
        },
        "Request sent to dispatch",
      );
      if (created) {
        draft.fare = null;
        closeModal();
        active = created.id;
        repaint();
      }
    };
  };

  const baseChange = change;
  change = function (a, id) {
    if (!API.online) return baseChange(a, id);
    const j = job();
    if (!j) return;

    if (a === "assign") {
      const target = db.riders[Number(id)];
      if (!target || target.dbId == null) return toast("That rider is no longer available.");
      closeModal();
      return run("app_assign", { p_job_id: j.id, p_rider_id: target.dbId }, "Offer sent");
    }
    if (a === "accept" || a === "decline") {
      closeModal();
      return run("app_rider_respond", { p_job_id: j.id, p_action: a }, a === "accept" ? "Job accepted" : "Job declined");
    }
    if (a === "propose") {
      const amount = Number(id);
      if (!Number.isInteger(amount) || amount < 1 || amount > 999999)
        return toast("Enter a fare between Rs 1 and Rs 999999.");
      closeModal();
      return run("app_rider_respond", { p_job_id: j.id, p_action: "propose", p_amount: amount }, "Counteroffer sent");
    }
    if (a === "agree" || a === "reject") {
      closeModal();
      return run("app_customer_respond", { p_job_id: j.id, p_action: a }, a === "agree" ? "Fare agreed" : "Reassigned");
    }
    if (a === "next" || a === "return" || a === "cancel") {
      closeModal();
      return run("app_advance", { p_job_id: j.id, p_action: a }, "");
    }
    return baseChange(a, id);
  };

  const baseAddRider = addRider;
  addRider = function () {
    if (!API.online) return baseAddRider();
    show(
      "Add rider",
      `<form class="stack" id="newr">
        <label class="field">Display name<input name="name" required minlength="2" maxlength="32" pattern=".*\\S.*" placeholder="Rider name"></label>
        <label class="field">Mobile number<input name="phone" type="tel" required placeholder="03001234567" pattern="(03[0-9]{9}|[+]923[0-9]{9})"></label>
        <label class="field">Vehicle plate<input name="plate" required minlength="3" maxlength="16" pattern=".*\\S.*" placeholder="RYK 100"></label>
        <label class="field">Vehicle<select name="v">${vnames.map((v, i) => `<option value="${i}">${v}</option>`).join("")}</select></label>
        <label class="field">Starting location<select name="base">${points.map((p, i) => `<option value="${i}">${p[2]}</option>`).join("")}</select></label>
        <small class="sub">The rider joins automatically the first time they sign up with this number.</small>
        <button class="primary">Add to team</button>
      </form>`,
    );
    document.getElementById("newr").onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      const done = await run(
        "app_add_rider",
        { p_name: data.name, p_phone: data.phone, p_plate: data.plate, p_vehicle: +data.v, p_base: +data.base },
        "Rider added",
      );
      if (done) {
        if (done.linked === false && done.message) toast(done.message);
        closeModal();
      }
    };
  };

  const baseProfile = profile;
  profile = function () {
    if (!API.online) return baseProfile();
    const me = API.me;
    show(
      "My account",
      `<div class="row"><div class="avatar row" style="justify-content:center">${I(role === 1 ? "bike" : role === 2 ? "layout-dashboard" : "user-round")}</div><div><h3>${esc(me.name)}</h3><small>${esc(me.phone)} · ${roles[role]} · live service</small></div></div>
       <div class="hint">${role === 0 ? "You see only your own bookings." : role === 1 ? "You see jobs assigned to you. Dispatch assigns work." : "Dispatch controls assignments, fares and the Spotlight."}</div>
       <div class="box between"><div><b>${db.jobs.filter((j) => !closed(j)).length}</b><div class="sub">open now</div></div><div><b>${db.jobs.filter((j) => ["Completed", "Delivered"].includes(j.status)).length}</b><div class="sub">completed</div></div><div><b>${db.riders.filter((r) => r.online).length}</b><div class="sub">on duty</div></div></div>
       ${installPrompt ? btn("install", I("download") + " Add to home screen") : ""}
       ${role === 2 ? btn("spot-edit", I("sparkles") + " Edit Spotlight") : ""}
       ${btn("export", I("download") + " Export my data")}
       ${btn("signout", I("log-out") + " Sign out", "text danger")}`,
    );
  };

  const baseKeepSpot = keepSpot;
  keepSpot = function (s) {
    if (!API.online) return baseKeepSpot(s);
    spot = { ...s };
    run(
      "app_publish_spotlight",
      {
        p_title: s.title, p_body: s.body, p_picture: s.picture,
        p_sponsored: !!s.sponsored, p_enabled: !!s.enabled, p_audience: "both",
      },
      s.enabled ? "Spotlight published to all apps" : "Spotlight hidden",
    );
    return true;
  };

  const baseNetwork = network;
  network = function () {
    if (!API.online) return baseNetwork();
    const rt = document.documentElement.dataset.realtime || "connecting";
    show(
      "Live service",
      `<div class="stack">
        <div class="box between"><div>Database</div><b class="okLive">Supabase · secured</b></div>
        <div class="box between"><div>Signed in</div><b>${esc(API.me.phone)}</b></div>
        <div class="box between"><div>Live updates</div><b>${rt === "SUBSCRIBED" ? "Realtime" : "Polling (20 s)"}</b></div>
        <div class="box between"><div>Row Level Security</div><b>On</b></div>
        <p class="hint">Bookings live in Postgres and every device sees the same board. Rider positions on the map are still simulated in this pilot; route estimates are illustrative.</p>
        ${API.lastError ? `<p class="hint">Last message: ${esc(API.lastError)}</p>` : ""}
        ${btn("signout", "Sign out", "text danger")}
      </div>`,
    );
  };

  const baseRender = render;
  render = function (reset) {
    baseRender(reset);
    if (!API.online) return;
    document.querySelectorAll('[data-do="riderList"]').forEach((el) => el.remove());
    const nav = document.getElementById("roles");
    if (nav) {
      nav.innerHTML =
        '<div class="roleTag">' + I("user-round") + "<b>" + roles[role] + "</b><span>signed in</span></div>";
    }
    const rail = document.querySelector(".railfoot");
    if (rail) rail.innerHTML = opBtn("signout", I("log-out") + "<span>Sign out</span>", "", 'title="Sign out"');
    const live = document.querySelector(".opLive");
    if (live) live.innerHTML = "<i></i>Live <em>realtime</em>";
    const av = document.querySelector(".opAvatar img");
    if (av) av.alt = "Account";

    /* Help is one tap away for the two roles that are standing in the street:
       the customer and the rider. Dispatch gets the inbox count instead. */
    const bar = document.querySelector("header .row:last-child");
    if (bar && role !== 2 && !document.getElementById("helpBtn")) {
      const b = document.createElement("button");
      b.id = "helpBtn";
      b.className = "pill";
      b.setAttribute("data-do", "help");
      b.innerHTML = (I("circle-help")) + "<span>Help</span>";
      bar.insertBefore(b, bar.firstChild);
    }
    if (bar && role === 2) {
      const open = (API.support || []).filter((s) => s.status === "open").length;
      let a2 = document.getElementById("supCount");
      if (!a2) {
        a2 = document.createElement("button");
        a2.id = "supCount";
        a2.className = "pill";
        a2.setAttribute("data-do", "support");
        a2.innerHTML = (I("circle-help")) + "<span>Support</span>";
        bar.insertBefore(a2, bar.firstChild);
      }
      a2.querySelector("span").textContent = open ? "Support · " + open : "Support";
    }
  };

  const baseClick = click;
  click = function (a, x, y) {
    if (!API.online) return baseClick(a, x, y);
    if (a === "signout" || a === "op-switch") {
      closeModal();
      return signOut(false);
    }
    if (a === "install") {
      if (!installPrompt) return toast("Use Chrome's ⋮ menu → Add to home screen.");
      installPrompt.prompt();
      installPrompt = null;
      closeModal();
      return;
    }
    if (a === "role" || a === "rider" || a === "riderList")
      return toast("Roles come from the signed-in account. Sign out to switch.");
    if (a === "duty") {
      const r = db.riders[+x];
      if (!r) return;
      if (r.online && !free(r)) return toast("Finish or hand back the current job first.");
      closeModal();
      return run("app_set_duty", { p_rider_id: r.dbId, p_duty: r.online ? "off" : "on" },
        !r.online ? "You are on duty" : "You are off duty");
    }
    if (a === "help") { closeModal(); return helpSheet(); }
    if (a === "help-call") {
      const p = (API.cfg || {}).supportPhone;
      closeModal();
      if (p) location.href = "tel:" + p;
      return;
    }
    if (a === "help-wa") {
      const w = (API.cfg || {}).supportWhatsapp;
      closeModal();
      if (w) window.open("https://wa.me/" + w, "_blank", "noopener");
      return;
    }
    if (a === "support" || a === "op-support") { closeModal(); return supportInbox(); }
    if (a === "pbook" || a === "op-pbook") { closeModal(); return phoneBooking(); }
    if (a === "sup-ok" || a === "sup-close") {
      const wanted = a === "sup-ok" ? "answered" : "closed";
      run("app_support_set", { p_id: Number(x), p_status: wanted },
        wanted === "answered" ? "Marked answered" : "Closed").then(() => supportInbox());
      return;
    }
    if (a === "force" || a === "op-force") {
      const target = db.riders[Number(y)];
      const jid = Number(x);
      if (!target || target.dbId == null) return toast("That rider is no longer available.");
      closeModal();
      return run("app_assign", { p_job_id: jid, p_rider_id: target.dbId, p_force: true },
        "Override sent to " + target.name);
    }
    if (a === "erase") return toast("Reset is disabled on the live service.");
    if (a === "op-seed") return toast("The live workspace does not load sample bookings.");
    if (a === "op-remove") {
      closeModal();
      return toast("Sample data is not used on the live service.");
    }
    if (a === "yes" && x === "erase") return;
    return baseClick(a, x, y);
  };

  /* ---------------------------------------------------------- live tracking */
  /* The map is a drawing in "map units" (150 units = 1 km, one fixed point per
     landmark). zone_geo in settings holds the same 17 landmarks as real
     latitude/longitude, so a phone's GPS can be projected onto the drawing and
     distances stay honest. Anchor = zone 6, Sadiq Bazaar, at points[6]. */
  const ANCHOR = 6;

  function toUnits(lat, lng) {
    const M = API.map;
    if (!M || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const [alat, alng] = M.geo[ANCHOR];
    const mLat = 110540, mLng = 111320 * Math.cos((alat * Math.PI) / 180);
    const dxKm = ((lng - alng) * mLng) / 1000;
    const dyKm = -((lat - alat) * mLat) / 1000;
    return [points[ANCHOR][0] + dxKm * M.upk, points[ANCHOR][1] + dyKm * M.upk];
  }

  function bearing(from, to) {
    const dx = to[0] - from[0], dy = to[1] - from[1];
    return Math.abs(dx) + Math.abs(dy) < 0.5 ? (from.h || 0) : Math.atan2(dy, dx);
  }

  const fresh = (f) => f && Date.now() - f.at < 5 * 60 * 1000;

  function fixOf(dbRiderId) {
    const f = API.pos.get(dbRiderId);
    if (!fresh(f)) return null;
    const p = toUnits(f.lat, f.lng);
    return p ? [p[0], p[1], f.h || 0] : null;
  }

  /* app.js asks for these on every repaint. */
  liveFixHook = function (j) {
    if (!API.map || !j || j.r == null || !db.riders[j.r]) return null;
    const r = db.riders[j.r];
    const f = r.dbId != null ? API.pos.get(r.dbId) : null;
    if (!fresh(f)) return null;
    const p = toUnits(f.lat, f.lng);
    if (!p) return null;
    const target = j.a;
    const [tx, ty] = points[target];
    return { p: [p[0], p[1], f.h || 0], km: Math.hypot(tx - p[0], ty - p[1]) / API.map.upk };
  };

  liveRidersHook = function () {
    if (!API.map || role !== 2) return null;    // dispatch sees the whole fleet
    const out = [];
    for (const r of db.riders) {
      if (!r.online || r.dbId == null) continue;
      const p = fixOf(r.dbId);
      if (p) out.push(p);
    }
    return out.length ? out : null;
  };

  function onFix(row) {
    if (!row || row.rider_id == null) return;
    const prev = API.pos.get(row.rider_id);
    const h = Number.isFinite(row.heading) ? (row.heading * Math.PI) / 180
      : prev ? bearing([prev.lat, prev.lng], [row.lat, row.lng]) : 0;
    API.pos.set(row.rider_id, { lat: row.lat, lng: row.lng, at: Number(row.at) || Date.now(), h });
    liveTick();
  }

  // Repaint the bike without re-rendering the panel the person is reading.
  function liveTick() {
    const stats = document.getElementById("stats");
    if (stats && typeof syncMap === "function") {
      syncMap();
      if (typeof showETA === "function") showETA();
      return;
    }
    if (view && typeof paint === "function") {
      view.live = liveRidersHook ? liveRidersHook() : null;
      paint();
    }
  }

  /* ------------------------------------------------------- sending our own */
  function syncGps() {
    const mine = role === 1 && db.riders[rider];
    if (mine && mine.online && API.session) startGps();
    else stopGps();
  }

  function startGps() {
    if (API.watch != null || !navigator.geolocation) return;
    if (document.documentElement.dataset.gps === "denied") return;
    try {
      API.watch = navigator.geolocation.watchPosition(onGps, onGpsError, {
        enableHighAccuracy: true,
        maximumAge: 4000,
        timeout: 30000,
      });
      document.documentElement.dataset.gps = "watching";
    } catch (e) {
      onGpsError(e);
    }
  }

  function stopGps() {
    if (API.watch == null) return;
    try { navigator.geolocation.clearWatch(API.watch); } catch {}
    API.watch = null;
    API.sent = null;
    delete document.documentElement.dataset.gps;
  }

  function onGpsError(e) {
    const denied = !e || e.code === 1 || e.code === 3;
    document.documentElement.dataset.gps = denied ? "denied" : "error";
    if (e && e.code === 1)
      toast("Location is off. Turn it on so dispatch can see your bike.");
  }

  function onGps(p) {
    const c = p && p.coords;
    if (!c) return;
    const now = Date.now(), last = API.sent;
    // Throttle: 15 m of movement, or 8 s of standing still.
    if (last && now - last.t < 8000) {
      const m = (Math.abs(c.latitude - last.lat) + Math.abs(c.longitude - last.lng)) * 111000;
      if (m < 15) return;
    }
    API.sent = { lat: c.latitude, lng: c.longitude, t: now };
    if (db.riders[rider] && db.riders[rider].dbId != null)
      API.pos.set(db.riders[rider].dbId, {
        lat: c.latitude, lng: c.longitude, at: now,
        h: Number.isFinite(c.heading) ? (c.heading * Math.PI) / 180 : 0,
      });
    rpc("app_set_location", {
      p_lat: c.latitude, p_lng: c.longitude,
      p_accuracy: Number.isFinite(c.accuracy) ? c.accuracy : null,
      p_heading: Number.isFinite(c.heading) ? c.heading : null,
      p_speed: Number.isFinite(c.speed) ? c.speed : null,
    }).catch(() => {});
  }

  /* ------------------------------------------------------------- the sweep */
  /* Offers expire on the server; something has to ask. Every open app does,
     at most every 8 seconds, and only one of them wins the lock. */
  function sweep() {
    if (!API.session || Date.now() - API.swept < 8000) return;
    API.swept = Date.now();
    rpc("app_sweep").then((n) => {
      if (Number(n) > 0) setTimeout(() => pull(true), 250);
    }).catch(() => {});
  }

  /* ------------------------------------------------------- help & support */
  const since = (t) => {
    const m = Math.max(0, Math.round((Date.now() - Number(t || 0)) / 60000));
    return m < 1 ? "just now" : m < 60 ? m + " min ago" : Math.round(m / 60) + " h ago";
  };

  function helpSheet() {
    const cfg = API.cfg || {};
    const phone = cfg.supportPhone || "";
    const wa = cfg.supportWhatsapp || "";
    const mine = (API.support || []).filter((s) => s.user_id ? false : true);
    const recent = (API.support || [])[0];
    const cur = (typeof job === "function" && job()) || null;
    const typed = cur ? "About booking #" + cur.id + ": " : "";

    show(
      "Get help",
      `<div class="stack">
        <p class="sub">Fastest is a call — dispatch answers while the bikes are out.
        ${cfg.supportHours ? esc(cfg.supportHours) : ""}</p>
        ${phone ? btn("help-call", I("navigation-2") + " Call dispatch", "primary") : ""}
        ${phone ? `<small class="sub">${esc(phone)} — tap to dial, or save it for later</small>` : ""}
        ${wa ? btn("help-wa", I("users-round") + " WhatsApp dispatch") : ""}
        <hr>
        <h3>Common questions</h3>
        <div class="hint"><b>Where is my rider?</b> Open the booking: the strip shows the real distance and <i>Live GPS</i> while the rider is on the way.</div>
        <div class="hint"><b>Fare or route wrong?</b> Ask dispatch to reassign before the trip starts — nothing is charged until the job is completed.</div>
        <div class="hint"><b>Lost or damaged parcel?</b> Send the message below with the booking number; every job keeps its full history.</div>
        <div class="hint"><b>Forgot your password?</b> Only the owner can reset it in the Supabase dashboard for now — call dispatch.</div>
        <hr>
        <form class="stack" id="helpsend">
          <label class="field">What do you need?
            <select name="kind">
              <option value="help">A question</option>
              <option value="problem">Something went wrong</option>
              <option value="callback">Please call me back</option>
            </select>
          </label>
          <label class="field">Message
            <textarea name="message" rows="3" maxlength="600" required minlength="3"
              placeholder="${esc(typed)}Describe it in a line or two"></textarea>
          </label>
          <button class="primary">Send to dispatch ${I("arrow-up-right")}</button>
        </form>
        ${recent ? `<small class="sub">Your last request: <b>${esc(recent.status)}</b> · ${since(recent.at)}</small>` : ""}
      </div>`,
    );
    const form = document.getElementById("helpsend");
    if (form)
      form.onsubmit = async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget));
        const msg = (typed + (data.message || "")).trim();
        closeModal();
        await run("app_help", { p_kind: data.kind, p_message: msg, p_job_id: cur ? cur.id : null },
          "Sent — dispatch has it");
      };
  }

  function supportInbox() {
    const rows = (API.support || []).filter((s) => s.status !== "closed");
    const label = { open: "New", answered: "Answered", closed: "Closed" };
    show(
      "Support inbox",
      `<div class="stack">${
        rows.length
          ? rows.map((s) =>
              `<div class="box stack" style="gap:6px">
                 <div class="between"><b>${esc(s.name || s.phone)}</b>
                   <span class="badge">${label[s.status] || s.status}</span></div>
                 <small class="sub">${esc(s.phone)} · ${esc(s.role)} · ${esc(s.kind)} · ${since(s.at)}${
                   s.job ? " · booking #" + s.job : ""}</small>
                 <div>${esc(s.message)}</div>
                 <div class="row">
                   ${s.phone ? btn("pay:" + 0, "", "") : ""}
                   ${btn("sup-ok:" + s.id, "Answered", "badge")}
                   ${btn("sup-close:" + s.id, "Close", "badge")}
                 </div>
               </div>`).join("")
          : '<p class="hint">No requests waiting. Anything sent from the Help button lands here.</p>'
      }</div>`,
    );
  }

  function phoneBooking() {
    const opts = (n, list) => list.map((x, i) => `<option value="${i}">${esc(x)}</option>`).join("");
    show(
      "Phone booking",
      `<form class="stack" id="pbk">
        <small class="sub">Someone rang dispatch. The booking is created now and can be offered to a rider straight away.</small>
        <div class="row">
          <label class="field">Service<select name="service"><option value="0">Ride</option><option value="1">Parcel</option></select></label>
          <label class="field">Vehicle<select name="vehicle">${opts(3, vnames)}</select></label>
        </div>
        <div class="row">
          <label class="field">Pickup<select name="pickup">${opts(17, points.map((p) => p[2]))}</select></label>
          <label class="field">Drop-off<select name="dropoff">${opts(17, points.map((p) => p[2]))}</select></label>
        </div>
        <label class="field">Fare agreed (Rs)<input name="fare" type="number" min="1" max="999999" value="200" required></label>
        <label class="field">Caller's name<input name="name" required minlength="2" maxlength="45" placeholder="Who is travelling / sending"></label>
        <label class="field">Caller's mobile<input name="phone" type="tel" required placeholder="03001234567" pattern="(03[0-9]{9}|[+]923[0-9]{9})"></label>
        <label class="field">Pickup details (optional)<input name="from" maxlength="90" placeholder="Gate or landmark"></label>
        <label class="field">Drop details (optional)<input name="to" maxlength="90" placeholder="Street or building"></label>
        <label class="field">Note (optional)<input name="note" maxlength="100" placeholder="Anything the rider must know"></label>
        <button class="primary">Create booking ${I("check")}</button>
      </form>`,
    );
    document.getElementById("pbk").onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.currentTarget));
      const created = await run("app_manual_book", {
        p_service: +d.service, p_vehicle: +d.vehicle,
        p_pickup: +d.pickup, p_dropoff: +d.dropoff, p_fare: +d.fare,
        p_name: d.name, p_phone: d.phone,
        p_from: d.from || "", p_to: d.to || "", p_note: d.note || "",
      }, "Phone booking created");
      if (created && created.id) {
        closeModal();
        active = created.id;
        repaint();
      }
    };
  }

  /* Dispatch may override duty, vehicle type or a previous decline. Two taps,
     and the reason is written into the job's history. */
  const baseAssignDialog = assignDialog;
  assignDialog = function (id) {
    if (!API.online) return baseAssignDialog(id);
    const j = db.jobs.find((x) => x.id === id);
    if (!j || closed(j)) return;
    const free = candidates(j);
    const rest = db.riders.filter((r) => !free.some((f) => f.id === r.id));
    const tile = (r, action, tag) =>
      opBtn(action, `<div class="between" style="width:100%">${who(r)}${badge(tag)}${I("chevron-right")}</div>`, "tile");
    show(
      "Assign rider",
      summary(j) +
        `<small>Booking #${id} · nearest free ${vnames[j.v].toLowerCase()} first</small>` +
        free.map((r) => tile(r, "offer:" + id + ":" + r.id, r.min + " min")).join("") +
        (free.length ? "" : '<p class="hint">No matching rider is free right now.</p>') +
        (rest.length
          ? `<hr><h3>Everyone else</h3>
             <small class="sub">Off duty, busy or on another vehicle. Sending anyway is recorded as a dispatch override.</small>` +
            rest.map((r) => {
              const state = r.online ? (free ? "On duty" : "Busy") : "Off duty";
              const v = r.v !== j.v ? " · " + vnames[r.v] : "";
              return tile(r, "force:" + id + ":" + r.id, state + v);
            }).join("")
          : "") +
        opBtn("nav:3", "Manage riders", "text"),
    );
  };

  /* The admin settings page, live. Same page slot the offline build uses. */
  const baseSettingsView = settingsView;
  settingsView = function () {
    if (!API.online) return baseSettingsView();
    const open = (API.support || []).filter((s) => s.status !== "closed").length;
    const riders = db.riders;
    return `<section class="opPaper stack">
      <h2>Operations settings</h2>
      <small>Live service · changes here are saved in Postgres and reach every phone.</small>

      <div class="opEntry"><div><b>Support inbox</b><small>${open ? open + " waiting" : "Nothing waiting"}</small></div>
        ${opBtn("support", open ? "Open · " + open : "Open", open ? "assign" : "opLink")}</div>

      <div class="opEntry"><div><b>Phone booking</b><small>Take a booking for a caller without an account</small></div>
        ${opBtn("pbook", I("plus") + " New booking", "assign")}</div>

      <div class="opEntry"><div><b>Team</b><small>${riders.filter((r) => r.online).length} on duty of ${riders.length}</small></div>
        ${opBtn("nav:3", "Manage riders", "opLink")}</div>

      ${riders.map((r) => `<div class="between"><span>${who(r)}</span>${btn("duty:" + r.id, r.online ? "On duty" : "Off duty", "badge")}</div>`).join("")}

      <hr>
      <div class="opEntry"><div><b>Muyassar Spotlight</b><small>${spot.enabled ? "On" : "Off"} · customer &amp; idle rider</small></div>
        ${btn("spot-edit", I("sparkles") + " Edit", "assign")}</div>
      <div class="opEntry"><div><b>Dispatch number</b><small>${esc((API.cfg || {}).supportPhone || "not set")}</small></div>
        <span class="hint">change in SQL</span></div>
      <div class="opEntry"><div><b>Offer window</b><small>${(API.map || {}).ttl || 45} s to answer · auto-dispatch ${(API.map || {}).auto ? "on" : "off"}</small></div>
        <span class="hint">change in SQL</span></div>
      <div class="opEntry"><div><b>Map</b><small>Google Maps is optional per device</small></div>
        ${opBtn("google", "Open customer map", "opLink")}</div>
      <div class="opEntry"><div><b>My account</b><small>${esc((API.me || {}).phone || "")}</small></div>
        ${btn("signout", "Sign out", "danger")}</div>
    </section>`;
  };

  /* ------------------------------------------------------------------ boot */
  async function boot(fromSignIn) {
    API.online = true;
    if (!fromSignIn) document.body.classList.add("booting");
    try {
      const snap = await rpc("app_snapshot");
      applySnapshot(snap);
      render(true);
      document.body.classList.remove("booting");
      subscribe();
      startPolling();
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) pull(true);
      });
      // Token refresh: keep the socket and the app session in step.
      client().auth.onAuthStateChange((event, session) => {
        if (event === "TOKEN_REFRESHED" && session) {
          API.session = session;
          try { client().realtime.setAuth(session.access_token); } catch {}
        }
        if (event === "SIGNED_OUT") signOut(true);
      });
      toast(
        role === 1 ? "On duty as " + API.me.name
          : role === 2 ? "Signed in as dispatch"
          : "Signed in",
      );
    } catch (e) {
      document.body.classList.remove("booting");
      if (!fromSignIn) {
        showAuth(friendly(e));
      } else {
        toast(friendly(e));
      }
    }
  }

  async function start() {
    if (!configured) {
      showAuth();
      return;
    }
    const sb = client();
    const { data } = await sb.auth.getSession();
    if (data && data.session) {
      API.session = data.session;
      boot(false);
    } else {
      document.body.classList.remove("booting");
      showAuth();
    }
  }

  start();

  // Small surface for tests and future native shells.
  window.MuyassarSupabase = {
    state: API, pull, signOut, rpc, normPhone, configured,
    toUnits, sweep, syncGps, onFix, liveTick,
    helpSheet, supportInbox, phoneBooking,
  };
})();
