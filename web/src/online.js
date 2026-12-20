/* ===========================================================================
   Muyassar · online layer (Phase 2)
   ---------------------------------------------------------------------------
   The approved v1.3 interface is untouched. This file attaches it to the real
   service: sign-in, server snapshot mirroring, and one guarded path for every
   action that used to mutate localStorage directly.
   =========================================================================== */
(function () {
  "use strict";

  document.body.classList.add("booting");

  const TOKEN_KEY = "muyassar.online.token";

  // Installable app (works over HTTPS, e.g. a tunnel or the production domain).
  let installPrompt = null;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
  });
  const API = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    me: null,
    version: -1,
    timer: 0,
    busy: false,
    online: false,
  };

  /* ----------------------------------------------------------------- transport */

  async function api(path, options = {}) {
    const res = await fetch(path, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        ...(API.token ? { Authorization: "Bearer " + API.token } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status === 401 && API.token) {
      signOutLocal();
      throw new Error("Your session ended. Please sign in again.");
    }
    if (!res.ok) {
      const err = new Error(data.error || "Request failed (" + res.status + ").");
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function money2(n) {
    return "Rs " + Number(n).toLocaleString("en-US");
  }

  /* ------------------------------------------------------------------ auth UI */

  const authHTML = `
  <div class="authShell" role="dialog" aria-modal="true" aria-labelledby="authTitle">
    <div class="authCard">
      <div class="authBrand">
        <svg viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="14" fill="#065d49"/><path d="M8 30l6-16a2 2 0 0 1 4 0l4 11 5-11a2 2 0 0 1 4 0l5 16" stroke="#fff" stroke-width="4.5"/><circle cx="22" cy="30" r="3.3" fill="#c2f682"/></svg>
        <div><b>Muyassar</b><small>Rahim Yar Khan · live service</small></div>
      </div>
      <div id="authStep">
        <h1 id="authTitle">Sign in</h1>
        <p class="authSub">Enter the mobile number for this account. We send a 6-digit code.</p>
        <label class="authField">Mobile number
          <input id="authPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="03001234567" maxlength="17">
        </label>
        <p class="authErr" id="authErr" role="alert"></p>
        <button class="authBtn" id="authSend">Send code</button>
        <button class="authLink" id="authDemo">Continue without signing in (offline demo)</button>
        <p class="authFine">By continuing you agree to the pilot terms. Use real details only for genuine bookings.</p>
      </div>
      <div id="authCodeStep" hidden>
        <h1>Enter the code</h1>
        <p class="authSub" id="authSentTo"></p>
        <label class="authField">6-digit code
          <input id="authCode" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" placeholder="••••••">
        </label>
        <p class="authHint" id="authTestCode" hidden></p>
        <p class="authErr" id="authErr2" role="alert"></p>
        <button class="authBtn" id="authVerify">Verify and continue</button>
        <button class="authLink" id="authBack">Use a different number</button>
      </div>
    </div>
  </div>`;

  const auth = document.createElement("div");
  auth.id = "auth";
  auth.innerHTML = authHTML;
  auth.hidden = true;
  document.body.appendChild(auth);

  let pendingPhone = "";

  function showAuth(message) {
    auth.hidden = false;
    document.body.classList.remove("booting");
    auth.querySelector("#authStep").hidden = false;
    auth.querySelector("#authCodeStep").hidden = true;
    if (message) auth.querySelector("#authErr").textContent = message;
    setTimeout(() => auth.querySelector("#authPhone").focus(), 60);
  }

  function hideAuth() {
    auth.hidden = true;
  }

  auth.querySelector("#authSend").onclick = async (e) => {
    const btn = e.currentTarget;
    const err = auth.querySelector("#authErr");
    err.textContent = "";
    const phone = auth.querySelector("#authPhone").value.trim();
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const out = await api("/api/auth/start", { method: "POST", body: { phone } });
      pendingPhone = out.phone;
      auth.querySelector("#authStep").hidden = true;
      auth.querySelector("#authCodeStep").hidden = false;
      auth.querySelector("#authSentTo").textContent =
        "Sent to " + out.phone + (out.name ? " · " + out.name : "");
      const hint = auth.querySelector("#authTestCode");
      if (out.testMode && out.code) {
        hint.hidden = false;
        hint.innerHTML = "Test mode — no SMS is sent. Your code is <b>" + out.code + "</b>";
        auth.querySelector("#authCode").value = out.code;
      } else {
        hint.hidden = true;
      }
      auth.querySelector("#authCode").focus();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "Send code";
    }
  };

  auth.querySelector("#authCode").addEventListener("keydown", (e) => {
    if (e.key === "Enter") auth.querySelector("#authVerify").click();
  });

  auth.querySelector("#authVerify").onclick = async (e) => {
    const btn = e.currentTarget;
    const err = auth.querySelector("#authErr2");
    err.textContent = "";
    const code = auth.querySelector("#authCode").value.trim();
    if (!/^\d{6}$/.test(code)) return (err.textContent = "Enter the 6-digit code.");
    btn.disabled = true;
    btn.textContent = "Checking…";
    try {
      const out = await api("/api/auth/verify", {
        method: "POST",
        body: { phone: pendingPhone, code },
      });
      API.token = out.token;
      localStorage.setItem(TOKEN_KEY, out.token);
      API.me = out.me;
      hideAuth();
      await boot(true);
      toast("Signed in as " + out.me.name);
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "Verify and continue";
    }
  };

  auth.querySelector("#authBack").onclick = () => {
    auth.querySelector("#authErr2").textContent = "";
    auth.querySelector("#authCodeStep").hidden = true;
    auth.querySelector("#authStep").hidden = false;
    auth.querySelector("#authPhone").focus();
  };

  auth.querySelector("#authDemo").onclick = () => {
    hideAuth();
    document.body.classList.remove("booting");
    toast("Offline demo · bookings stay in this browser");
  };

  /* -------------------------------------------------------------- mirror state */

  const ROLE_INDEX = { customer: 0, rider: 1, admin: 2 };

  function applySnapshot(snap) {
    API.me = snap.me;
    API.version = snap.version;
    db = {
      riders: snap.riders,
      jobs: snap.jobs,
      seq: snap.seq,
      demoInitialized: true,
    };
    role = ROLE_INDEX[snap.me.role];
    rider = snap.me.role === "rider"
      ? Math.max(0, snap.riders.findIndex((r) => r.id === snap.me.riderId))
      : 0;
    spot = { ...spotDefault, ...snap.spotlight, hidden: (spot && spot.hidden) || [] };
    if (active != null && !db.jobs.some((j) => j.id === active)) active = null;
    const pill = document.querySelector("#net span");
    if (pill) pill.textContent = role === 1 ? "Rider · live" : role === 2 ? "Dispatch · live" : "Live";
    document.querySelector("#net").classList.add("live");
    const city = document.querySelector(".city");
    if (city) city.innerHTML = I("map-pin") + "Rahim Yar Khan";
  }

  function repaint() {
    if (modal && modal.open) return;
    const panel = document.getElementById("panel");
    const top = panel ? panel.scrollTop : 0;
    render();
    if (panel) panel.scrollTop = top;
  }

  async function pull(force) {
    if (!API.online || API.busy) return;
    if (document.hidden && !force) return;
    try {
      const q = force ? "?force=1" : "?version=" + API.version;
      const snap = await api("/api/snapshot" + q);
      if (snap.unchanged) return;
      applySnapshot(snap);
      repaint();
    } catch (e) {
      if (/session ended/i.test(e.message)) showAuth(e.message);
    }
  }

  function startPolling() {
    clearInterval(API.timer);
    API.timer = setInterval(() => pull(false), 5000);
  }

  function signOutLocal() {
    API.online = false;
    API.token = "";
    API.me = null;
    localStorage.removeItem(TOKEN_KEY);
    clearInterval(API.timer);
  }

  async function signOut() {
    try {
      if (API.token) await api("/api/auth/signout", { method: "POST" });
    } catch {}
    signOutLocal();
    location.reload();
  }

  /* ------------------------------------------------------------ server actions */

  async function run(path, body, successMessage) {
    if (API.busy) return null;
    API.busy = true;
    try {
      const out = await api(path, { method: "POST", body });
      const snap = await api("/api/snapshot?force=1");
      applySnapshot(snap);
      if (successMessage) toast(successMessage);
      repaint();
      return out || true;
    } catch (e) {
      toast(e.message);
      // A rejected action usually means the workspace moved on; refresh quietly.
      pull(true);
      return false;
    } finally {
      API.busy = false;
    }
  }

  /* ---------------------------------------------------------------- UI patches */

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
        <label class="field">${j.s ? "Recipient name" : "Passenger name"}<input name="name" required minlength="2" maxlength="45" pattern=".*\\S.*" value="${esc(me.name && me.name !== "Passenger" ? me.name : "")}" placeholder="Use a sample name"></label>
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
        "/api/bookings",
        { ...j, ...data, fare: offer(), geo: j.geo || null },
        "Request sent to dispatch",
      );
      if (created) {
        draft.fare = null;
        closeModal();
        active = created.job ? created.job.id : null;
        repaint();
      }
    };
  };

  const baseChange = change;
  const ACTION_MAP = {
    assign: "assign",
    accept: "accept",
    decline: "decline",
    agree: "agree",
    reject: "reject",
    next: "next",
    return: "return",
    cancel: "cancel",
  };

  change = function (a, id) {
    if (!API.online) return baseChange(a, id);
    const j = job();
    if (!j) return;
    if (ACTION_MAP[a]) {
      const body = { action: ACTION_MAP[a] };
      if (a === "assign") body.riderId = Number(id);
      closeModal();
      run("/api/jobs/" + j.id + "/action", body, ACTION_MAP[a] === "assign" ? "Offer sent" : "");
      return;
    }
    if (a === "propose") {
      const amount = Number(id);
      if (!Number.isInteger(amount) || amount < 1 || amount > 999999)
        return toast("Enter a fare between Rs 1 and Rs 999999.");
      closeModal();
      run("/api/jobs/" + j.id + "/action", { action: "propose", amount }, "Counteroffer sent");
      return;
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
        <small class="sub">The rider signs in with this number. Give them the number you register here.</small>
        <button class="primary">Add to team</button>
      </form>`,
    );
    document.getElementById("newr").onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      const done = await run("/api/riders", { ...data, v: +data.v, base: +data.base }, "Rider added");
      if (done) closeModal();
    };
  };

  const baseProfile = profile;
  profile = function () {
    if (!API.online) return baseProfile();
    const me = API.me;
    const roleName = roles[role];
    const extra =
      role === 2
        ? btn("spot-edit", I("sparkles") + " Edit Spotlight")
        : "";
    show(
      "My account",
      `<div class="row"><div class="avatar row" style="justify-content:center">${I(role === 1 ? "bike" : role === 2 ? "layout-dashboard" : "user-round")}</div><div><h3>${esc(me.name)}</h3><small>${esc(me.phone)} · ${roleName} · live service</small></div></div>
       <div class="hint">${role === 0 ? "You see only your own bookings." : role === 1 ? "You see jobs assigned to you. Dispatch assigns work." : "Dispatch controls assignments, fares and the Spotlight."}</div>
       <div class="box between"><div><b>${db.jobs.filter((j) => !closed(j)).length}</b><div class="sub">open now</div></div><div><b>${db.jobs.filter((j) => ["Completed", "Delivered"].includes(j.status)).length}</b><div class="sub">completed</div></div><div><b>${db.riders.filter((r) => r.online).length}</b><div class="sub">on duty</div></div></div>
       ${installPrompt ? btn("install", I("download") + " Add to home screen") : ""}
       ${extra}
       ${btn("export", I("download") + " Export my data")}
       ${btn("signout", I("log-out") + " Sign out", "text danger")}`,
    );
  };

  const baseKeepSpot = keepSpot;
  keepSpot = function (s) {
    if (!API.online) return baseKeepSpot(s);
    spot = { ...s };
    run(
      "/api/spotlight",
      { title: s.title, body: s.body, picture: s.picture, sponsored: s.sponsored, enabled: s.enabled },
      s.enabled ? "Spotlight published to all apps" : "Spotlight hidden",
    );
    return true;
  };

  dismissSpot = function () {
    spot = { ...spot, hidden: [...spot.hidden, spotId(role)] };
    document.querySelector("#panel .spotTile")?.remove();
  };

  const baseNetwork = network;
  network = function () {
    if (!API.online) return baseNetwork();
    show(
      "Live service",
      `<div class="stack">
        <div class="box between"><div>Server</div><b class="okLive">Connected</b></div>
        <div class="box between"><div>Signed in</div><b>${esc(API.me.phone)}</b></div>
        <div class="box between"><div>Updates</div><b>Every 5 seconds</b></div>
        <p class="hint">Bookings are stored on the Muyassar server, so the customer, rider and dispatch apps stay in step. Rider positions on the map are still simulated in this pilot; route estimates are illustrative.</p>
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
    if (live) live.innerHTML = "<i></i>Live <em>dispatch</em>";
    const av = document.querySelector(".opAvatar img");
    if (av) av.alt = "Account";
  };

  const baseClick = click;
  click = function (a, x, y) {
    if (!API.online) return baseClick(a, x, y);
    if (a === "signout" || a === "op-switch") { closeModal(); return signOut(); }
    if (a === "install") {
      if (!installPrompt) return toast("Use Chrome's ⋮ menu → Add to home screen.");
      installPrompt.prompt();
      installPrompt = null;
      closeModal();
      return;
    }
    if (a === "role" || a === "rider" || a === "riderList") {
      return toast("Roles come from the signed-in account. Sign out to switch.");
    }
    if (a === "duty") {
      const r = db.riders[+x];
      if (!r) return;
      if (r.online && !free(r)) return toast("Finish or hand back the current job first.");
      closeModal();
      return run("/api/riders/" + r.id + "/duty", { online: !r.online },
        !r.online ? "You are on duty" : "You are off duty");
    }
    if (a === "erase") return toast("Reset is disabled on the live service.");
    if (a === "op-seed") return toast("The live workspace does not load sample bookings.");
    if (a === "op-remove") { closeModal(); return run("/api/samples/remove", {}, "Samples removed"); }
    if (a === "yes" && x === "erase") return;
    return baseClick(a, x, y);
  };

  /* --------------------------------------------------------------------- boot */

  async function boot(fromSignIn) {
    API.online = true;
    if (!fromSignIn) {
      // First paint after a reload with a stored session.
      document.body.classList.add("booting");
    }
    try {
      const snap = await api("/api/snapshot?force=1");
      applySnapshot(snap);
      render(true);
      document.body.classList.remove("booting");
      startPolling();
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) pull(false);
      });
      toast(role === 1 ? "On duty as " + API.me.name : role === 2 ? "Signed in as dispatch" : "Signed in");
    } catch (e) {
      signOutLocal();
      document.body.classList.remove("booting");
      if (!fromSignIn) showAuth(/session ended/i.test(e.message) ? "Please sign in again." : "");
    }
  }

  if (API.token) {
    boot(false);
  } else {
    document.body.classList.remove("booting");
    showAuth();
  }

  // Expose a tiny surface for testing and future native shells.
  window.MuyassarOnline = { pull, signOut, state: API, api };
})();
