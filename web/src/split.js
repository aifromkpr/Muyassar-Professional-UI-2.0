/* ---------------------------------------------------------------------------
   Muyassar · 1.6 split
   ---------------------------------------------------------------------------
   Three additive behaviours, none of which touch the approved v1.3 design:

     1. Two apps from one codebase.  ?app=users  (customer + rider, with a
        startup chooser)  ·  ?app=admin  (dispatch only)  ·  ?app=all keeps the
        old three-tab workspace for the offline demo and the test suite.

     2. Rider onboarding by application: a person applies from their own phone,
        dispatch approves / suspends / rejects, a workshop bike can be taken
        out of service from the same screen.

     3. Practice mode: five sample jobs on the real board, purged in one tap.

   Everything here calls existing RPCs; no new client-side authority.
--------------------------------------------------------------------------- */
(() => {
  "use strict";

  /* ------------------------------------------------------------- surface --- */
  const SURFACE = (() => {
    const q = (new URLSearchParams(location.search).get("app") || "").toLowerCase();
    const named = { admin: "admin", command: "admin", users: "users", user: "users", all: "all", unified: "all" };
    if (named[q]) return named[q];
    const built = String(window.MUYASSAR_SURFACE || "all").toLowerCase();
    return ["users", "admin", "all"].includes(built) ? built : "all";
  })();
  const ALLOWED = SURFACE === "admin" ? [2] : SURFACE === "users" ? [0, 1] : [0, 1, 2];
  const START_KEY = "muyassar.app.start.1";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (a) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[a]));

  const liveApi = () => window.MuyassarSupabase || null;
  const me = () => {
    const api = liveApi();
    return api && api.state ? api.state.me : null;
  };
  const isLive = () => !!(liveApi() && liveApi().configured && me());
  const call = (fn, args) => {
    const api = liveApi();
    if (!api) return Promise.reject(new Error("This screen needs the live service."));
    return api.rpc(fn, args);
  };
  const refresh = async () => {
    const api = liveApi();
    if (!api) return;
    try {
      await api.pull(true);
    } catch (e) {
      /* paint stays on the last good snapshot */
    }
  };
  const say = (t) => {
    try {
      toast(t);
    } catch (e) {
      console.log("[muyassar]", t);
    }
  };
  const stored = () => {
    try {
      return localStorage.getItem(START_KEY) || "";
    } catch (e) {
      return "";
    }
  };
  const remember = (v) => {
    try {
      if (v) localStorage.setItem(START_KEY, v);
      else localStorage.removeItem(START_KEY);
    } catch (e) {
      /* private mode: the chooser simply asks again next time */
    }
  };

  /* my rider row, if this account has one */
  const myRider = () => {
    const m = me();
    if (!m || m.riderId == null || typeof db === "undefined") return null;
    return (db.riders || []).find((r) => r.dbId === m.riderId) || null;
  };
  const myStatus = () => {
    const m = me();
    if (!m || m.riderId == null) return "none";
    const r = myRider();
    /* If the database has not had 0007 applied yet there is no status column.
       A signed-in rider is then assumed active, so a missing migration can
       never lock a working rider out of their own dashboard. */
    return (r && r.status) || m.riderStatus || (m.role === "rider" ? "active" : "pending");
  };
  const approved = () => myStatus() === "active";
  const ridersOf = (status) => (typeof db === "undefined" ? [] : (db.riders || []).filter((r) => (r.status || "active") === status));

  let applying = false;

  /* ------------------------------------------------------------------ css --- */
  const css = `
  .muGate{position:fixed;inset:0;z-index:60;display:grid;place-items:center;padding:22px;
    background:radial-gradient(120% 90% at 20% 0%,#173a2c 0%,#10251F 55%,#0a1a15 100%)}
  .muCard{width:min(420px,100%);background:#12291f;border:1px solid #1f4a37;border-radius:22px;
    padding:26px 22px;color:#e8f3e6;box-shadow:0 30px 80px rgba(0,0,0,.45)}
  .muCard h1{margin:0 0 6px;font-size:20px;letter-spacing:-.2px}
  .muCard p{margin:0 0 16px;font-size:13.5px;line-height:1.5;color:#9dbfa9}
  .muPick{display:grid;gap:10px}
  .muPick button{display:flex;align-items:center;gap:12px;width:100%;text-align:left;
    background:#173a2c;border:1px solid #245941;color:#e8f3e6;border-radius:16px;padding:14px 16px;
    font:inherit;font-size:15px;font-weight:600;cursor:pointer;transition:.15s}
  .muPick button:hover{border-color:#c9ef83;background:#1c4534}
  .muPick button span{display:block;font-weight:400;font-size:12px;color:#8fb39d;margin-top:2px}
  .muPick b{width:38px;height:38px;display:grid;place-items:center;border-radius:12px;
    background:#c9ef83;color:#10251F;font-size:18px;flex:none}
  .muFine{margin-top:14px;font-size:11.5px;color:#6f957f;text-align:center}
  .muLink{background:none;border:0;color:#c9ef83;font:inherit;font-size:12.5px;
    text-decoration:underline;cursor:pointer;padding:4px}
  .muOk{border-left:3px solid #c9ef83;background:#16332680;border-radius:10px;padding:10px 12px;
    font-size:12.5px;margin:0 0 10px;color:#cfe6d5}
  .muWarn{border-left:3px solid #f2b45c;background:#33291280}
  .muBad{border-left:3px solid #e2705f;background:#331a1680}
  .muQueue{margin:0 0 14px;padding:14px;border:1px solid #1f4a37;border-radius:16px;background:#12291f}
  .muQueue h3{margin:0 0 2px;font-size:14px}
  .muQueue small{display:block;color:#8fb39d;margin-bottom:10px;font-size:11.5px}
  .muRow{display:flex;align-items:center;gap:10px;justify-content:space-between;
    padding:9px 0;border-top:1px solid #1b3e2e}
  .muRow:first-of-type{border-top:0}
  .muWho{font-size:13px;line-height:1.35}
  .muWho b{display:block;font-weight:600}
  .muWho small{color:#8fb39d;font-size:11px}
  .muActs{display:flex;gap:6px;flex:none}
  .muActs button{font:inherit;font-size:11.5px;font-weight:600;border-radius:9px;padding:7px 10px;
    border:1px solid #2a5c45;background:#173a2c;color:#d8ecdb;cursor:pointer}
  .muActs button.go{border-color:#c9ef83;background:#c9ef83;color:#10251F}
  .muActs button.no{border-color:#7a3a30;background:#33201c;color:#f0b3a8}
  .muField{display:grid;gap:8px;margin:10px 0}
  .muField label{display:grid;gap:4px;font-size:11.5px;font-weight:600;color:#a9c9b4}
  .muField input,.muField select{width:100%;font:inherit;font-size:14px;padding:10px 12px;
    border-radius:11px;border:1px solid #245941;background:#0e2318;color:#e8f3e6}
  .muField .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .muWide{width:100%;font:inherit;font-size:14px;font-weight:700;padding:12px;border-radius:12px;
    border:0;background:#c9ef83;color:#10251F;cursor:pointer;margin-top:6px}
  .muVehicles{display:grid;gap:2px}
  .muVehicles .muRow b{font-weight:600}
  .muNow{display:inline-block;font-size:10.5px;font-weight:700;letter-spacing:.4px;
    text-transform:uppercase;padding:3px 7px;border-radius:999px;background:#1f4a37;color:#c9ef83}
  .muNow.off{background:#332912;color:#f2b45c}
  .muNow.bad{background:#33201c;color:#e2705f}
  .muAlt{padding:14px 0 4px;text-align:center}
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  /* ------------------------------------------------------- overlay pieces --- */
  function overlay(html, id) {
    const old = document.getElementById(id || "muOverlay");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.className = "muGate";
    wrap.id = id || "muOverlay";
    wrap.innerHTML = html;
    document.body.appendChild(wrap);
    return wrap;
  }
  const killOverlay = () => {
    const o = document.getElementById("muOverlay");
    if (o) o.remove();
  };

  const SURFACE_ICON = { users: "🧍", admin: "🗂" };

  function chooserHTML() {
    return `<div class="muCard" role="dialog" aria-modal="true" aria-labelledby="muPickTitle">
      <h1 id="muPickTitle">How will you use Muyassar?</h1>
      <p>Rahim Yar Khan · rides and parcels. You can change this any time from your profile.</p>
      <div class="muPick">
        <button type="button" data-mu="start:customer"><b>🧍</b><div>Book a ride or parcel<small>Customers · bookings, fares, history</small></div></button>
        <button type="button" data-mu="start:rider"><b>🛵</b><div>Ride with Muyassar<small>Riders · jobs, duty, earnings</small></div></button>
      </div>
      <div class="muFine">Dispatch uses a separate admin app — not this screen.</div>
    </div>`;
  }

  function gateHTML(title, body, link, linkText) {
    return `<div class="muCard" role="dialog" aria-modal="true">
      <h1>${esc(title)}</h1>
      <p>${body}</p>
      ${link ? `<div class="muPick"><button type="button" data-mu="open:${esc(link)}"><b>${SURFACE_ICON.users}</b><div>${esc(linkText)}</div></button></div>` : ""}
      <div class="muFine"><button class="muLink" data-mu="signout">Sign out</button></div>
    </div>`;
  }

  /* --------------------------------------------------------------- painting --- */
  function paintSurface() {
    /* No live session means the offline demo is running: it keeps the full
       three-tab workspace on every address, so the demo can never be gated. */
    if (!me()) {
      killOverlay();
      $$("#roles [data-do^='role:']").forEach((b) => (b.hidden = false));
      return;
    }

    /* role tabs: only the ones this app is for */
    $$("#roles [data-do^='role:']").forEach((b) => {
      const idx = Number(String(b.getAttribute("data-do")).split(":")[1]);
      b.hidden = !ALLOWED.includes(idx);
    });

    if (SURFACE === "admin" && role !== 2) {
      overlay(gateHTML(
        "That is the dispatch app",
        "This address is the operations command center. You are signed in as a customer or rider — open the Muyassar app for bookings and jobs.",
        "index.html", "Open the customer & rider app",
      ));
      return;
    }
    if (SURFACE === "users" && role === 2) {
      overlay(gateHTML(
        "That is the customer app",
        "This address is the Muyassar app for customers and riders. Dispatch has its own app.",
        "admin.html", "Open the dispatch app",
      ));
      return;
    }

    /* users app: ask once, then stay */
    if (SURFACE === "users" && role !== 2 && !stored() && !applying) {
      overlay(chooserHTML());
    } else if (!(SURFACE === "users" && !stored() && !applying)) {
      killOverlay();
    }
  }

  function statusNote() {
    const st = myStatus();
    if (role !== 1 && !applying) return "";
    if (st === "pending")
      return `<div class="muOk muWarn">Your rider application is with dispatch. You can book rides as a customer meanwhile.</div>`;
    if (st === "suspended")
      return `<div class="muOk muBad">Your rider account is suspended. Call dispatch on the support line to sort it out.</div>`;
    if (st === "rejected")
      return `<div class="muOk muBad">Your application was not accepted. Talk to dispatch if you think that is wrong.</div>`;
    return "";
  }

  function applyHTML() {
    const m = me();
    const stops = typeof BASES !== "undefined" && Array.isArray(BASES) ? BASES : [];
    const stopOpts = stops.length
      ? stops.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join("")
      : Array.from({ length: 17 }, (_, i) => `<option value="${i}">Stop ${i}</option>`).join("");
    const st = myStatus();
    return `<div class="stack">
      <div class="between"><h1>Become a rider</h1></div>
      <div class="muOk ${st === "pending" ? "muWarn" : st === "suspended" || st === "rejected" ? "muBad" : ""}">
        ${st === "pending" ? "Application sent — dispatch will review it." :
          st === "suspended" ? "Your account is suspended. Send the form again to ask for a review." :
          st === "rejected" ? "You can apply again with different details." :
          "Send your details to dispatch. You start taking jobs once they approve."}
      </div>
      <div class="muField">
        <label>Full name<input id="muName" type="text" maxlength="45" autocomplete="name" value="${esc((m && m.name) || "")}" placeholder="Your name"></label>
        <label>Mobile number<input id="muPhone" type="tel" inputmode="tel" maxlength="17" value="${esc((m && m.phone) || "")}" placeholder="03XXXXXXXXX"></label>
        <div class="two">
          <label>Vehicle
            <select id="muVeh"><option value="0">Bike</option><option value="1">Car</option><option value="2">Rickshaw</option></select>
          </label>
          <label>Plate<input id="muPlate" type="text" maxlength="16" placeholder="RYK 301"></label>
        </div>
        <label>Base stop<select id="muBase">${stopOpts}</select></label>
      </div>
      <button class="muWide" data-mu="apply">Send application</button>
      <div class="hint">Dispatch checks your plate and vehicle before approving. Your number stays private to dispatch and to the customer whose job you take.</div>
      <button class="muLink" data-mu="start:customer">Back to bookings</button>
    </div>`;
  }

  function paintPanel() {
    if (SURFACE !== "users" || role === 2) return;
    const panel = $("#panel");
    if (!panel) return;

    if (applying || (role === 1 && !approved() && myStatus() !== "none")) {
      /* A customer who chose "Ride with Muyassar", or a rider whose account is
         not active yet, sees the application instead of a dashboard. */
      panel.innerHTML = '<div class="grip"></div>' + applyHTML();
      return;
    }
    if (role === 1 && approved()) {
      const note = statusNote();
      if (note && !panel.querySelector(".muOk")) panel.insertAdjacentHTML("afterbegin", note);
      return;
    }
    /* A customer needs one quiet way back to the application after they have
       chosen "customer" once. It disappears the moment they have applied. */
    if (role === 0 && !applying && (myStatus() === "none" || myStatus() === "rejected")
        && !panel.querySelector("[data-mu='start:rider']")) {
      panel.insertAdjacentHTML("beforeend",
        `<div class="muAlt"><button class="muLink" data-mu="start:rider">Ride with Muyassar · become a rider</button></div>`);
    }
  }

  function queueHTML() {
    const upgraded = typeof db !== "undefined" && Array.isArray(db.vehicles) && db.vehicles.length > 0;
    if (!upgraded) {
      return `<div class="muQueue" id="muQueue"><h3>Rider applications</h3>
        <small>Run upgrade-0007-split.sql in the Supabase SQL editor to switch this on.</small></div>`;
    }
    const pending = ridersOf("pending");
    const suspended = ridersOf("suspended");
    const vehicles = (typeof db !== "undefined" && db.vehicles) || [];
    const row = (r, kind) => `<div class="muRow">
      <div class="muWho"><b>${esc(r.name)}</b>
        <small>${esc(r.plate || "")} · ${["Bike", "Car", "Rickshaw"][r.v] || "Vehicle"}${r.online ? " · on duty" : ""}</small></div>
      <div class="muActs">
        ${kind !== "active" ? `<button class="go" data-mu="rider:ok:${r.dbId}">Approve</button>` : ""}
        ${kind !== "suspended" ? `<button class="no" data-mu="rider:susp:${r.dbId}">Suspend</button>` : `<button data-mu="rider:pend:${r.dbId}">Un-suspend</button>`}
      </div></div>`;

    return `<div class="muQueue" id="muQueue">
      <h3>Rider applications</h3>
      <small>${pending.length ? pending.length + " waiting for you" : "Nobody waiting"}${
        suspended.length ? " · " + suspended.length + " suspended" : ""
      }</small>
      ${pending.map((r) => row(r, "pending")).join("") || '<div class="muWho"><small>New applications appear here the moment a rider sends one from their phone.</small></div>'}
      ${suspended.length ? `<div class="muWho" style="margin-top:10px"><small>Suspended</small></div>` + suspended.map((r) => row(r, "suspended")).join("") : ""}
    </div>
    ${vehicles.length ? `<div class="muQueue" id="muFleet">
      <h3>Vehicles</h3>
      <small>A vehicle in the workshop or retired is never offered a job.</small>
      <div class="muVehicles">${vehicles.map((v) => `<div class="muRow">
        <div class="muWho"><b>${esc(v.plate)}</b><small>${["Bike", "Car", "Rickshaw"][v.v] || ""}${v.color ? " · " + esc(v.color) : ""}</small></div>
        <div class="muActs">
          <span class="muNow ${v.state === "active" ? "" : v.state === "maintenance" ? "off" : "bad"}">${esc(v.state || "active")}</span>
          <select data-mu="veh:${v.id}" aria-label="Vehicle state">
            ${["active", "maintenance", "retired"].map((s) => `<option value="${s}" ${(v.state || "active") === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
        </div></div>`).join("")}</div>
    </div>` : ""}`;
  }

  function practiceHTML() {
    const samples = typeof db !== "undefined" ? (db.jobs || []).filter((j) => j.sample) : [];
    return `<div class="muQueue" id="muPractice">
      <h3>Practice mode</h3>
      <small>${samples.length
        ? samples.length + " practice bookings on the board — real screens, fake orders."
        : "Puts five sample bookings on the real board so a new rider can be trained or a customer shown the app."}</small>
      <div class="muActs">
        ${samples.length
          ? `<button class="no" data-mu="samples:off">Clear practice data</button>`
          : `<button class="go" data-mu="samples:on">Start practice</button>`}
      </div>
    </div>`;
  }

  function paintCommand() {
    if (typeof ops === "undefined") return;
    const content = $("#command .opContent");
    if (!content) return;
    const page = ops.page;
    const want = page === 3 ? queueHTML() : page === 7 ? practiceHTML() : "";
    const old = document.getElementById("muExtra");
    if (!want) {
      if (old) old.remove();
      return;
    }
    if (old) old.outerHTML = `<div id="muExtra">${want}</div>`;
    else content.insertAdjacentHTML("afterbegin", `<div id="muExtra">${want}</div>`);
  }

  /* ------------------------------------------------------------ delegation --- */
  document.addEventListener("click", async (e) => {
    /* a non-rider tapping the Rider tab goes to the application, not a crash */
    const tabBtn = e.target.closest("[data-do^='role:']");
    if (tabBtn && SURFACE === "users") {
      const idx = Number(String(tabBtn.getAttribute("data-do")).split(":")[1]);
      if (idx === 1 && myStatus() !== "active") {
        e.preventDefault();
        e.stopPropagation();
        applying = true;
        render(true);
        return;
      }
    }

    const el = e.target.closest("[data-mu]");
    if (!el) return;
    const act = String(el.getAttribute("data-mu"));
    try {
      if (act === "start:customer") {
        remember("customer");
        applying = false;
        if (role !== 0) role = 0;
        killOverlay();
        render(true);
        return;
      }
      if (act === "start:rider") {
        remember("rider");
        applying = !approved();
        killOverlay();
        render(true);
        return;
      }
      if (act.startsWith("open:")) {
        location.href = act.slice(5);
        return;
      }
      if (act === "signout") {
        const api = liveApi();
        if (api && api.signOut) await api.signOut();
        location.reload();
        return;
      }
      if (act === "apply") {
        const name = ($("#muName") || {}).value || "";
        const phone = ($("#muPhone") || {}).value || "";
        const plate = ($("#muPlate") || {}).value || "";
        const veh = Number((($("#muVeh") || {}).value) || 0);
        const base = Number((($("#muBase") || {}).value) || 0);
        el.disabled = true;
        try {
          const out = await call("app_apply_rider", {
            p_name: name, p_phone: phone, p_plate: plate, p_vehicle: veh, p_base: base,
          });
          applying = false;
          await refresh();
          say((out && out.message) || "Application sent.");
          render(true);
        } catch (err) {
          say(String(err.message || err));
        } finally {
          el.disabled = false;
        }
        return;
      }
      if (act.startsWith("rider:")) {
        const [, verb, id] = act.split(":");
        const to = verb === "ok" ? "active" : verb === "susp" ? "suspended" : "pending";
        el.disabled = true;
        await call("app_rider_decide", { p_rider_id: Number(id), p_status: to });
        await refresh();
        say(`Rider ${to}.`);
        if (typeof showCommand === "function") showCommand();
        return;
      }
      if (act === "samples:on") {
        el.disabled = true;
        const out = await call("app_sample_jobs", {});
        await refresh();
        say(`${(out && out.created) || 5} practice bookings added.`);
        if (typeof showCommand === "function") showCommand();
        return;
      }
      if (act === "samples:off") {
        el.disabled = true;
        const out = await call("app_purge_samples", {});
        await refresh();
        say(`${(out && out.deleted) || 0} practice bookings cleared.`);
        if (typeof showCommand === "function") showCommand();
        return;
      }
    } catch (err) {
      el.disabled = false;
      say(String(err.message || err));
    }
  }, true);

  document.addEventListener("change", async (e) => {
    const sel = e.target.closest("select[data-mu^='veh:']");
    if (!sel) return;
    const id = Number(String(sel.getAttribute("data-mu")).split(":")[1]);
    try {
      await call("app_vehicle_set", { p_vehicle_id: id, p_state: sel.value });
      await refresh();
      say(`Vehicle marked ${sel.value}.`);
      if (typeof showCommand === "function") showCommand();
    } catch (err) {
      say(String(err.message || err));
    }
  });

  /* ------------------------------------------------------------- wrappers --- */
  const baseRender = typeof render === "function" ? render : null;
  if (baseRender) {
    render = function (reset) {
      const out = baseRender.call(this, reset);
      try {
        paintSurface();
        paintPanel();
      } catch (e) {
        console.log("[muyassar] paint", e);
      }
      return out;
    };
  }

  const baseCommand = typeof showCommand === "function" ? showCommand : null;
  if (baseCommand) {
    showCommand = function () {
      const out = baseCommand.apply(this, arguments);
      try {
        paintSurface();
        paintCommand();
      } catch (e) {
        console.log("[muyassar] command", e);
      }
      return out;
    };
  }

  /* tell the shell which app it is (document title + manifest scope stay put) */
  document.documentElement.setAttribute("data-surface", SURFACE);
  if (SURFACE === "admin") document.title = "Muyassar Dispatch — Operations";
  if (SURFACE === "users") document.title = "Muyassar — Rides & parcels, Rahim Yar Khan";

  window.MuyassarSplit = {
    surface: SURFACE,
    allowed: ALLOWED,
    status: myStatus,
    approved,
    apply: (name, phone, plate, vehicle, base) =>
      call("app_apply_rider", { p_name: name, p_phone: phone, p_plate: plate, p_vehicle: vehicle, p_base: base }),
    decide: (riderId, status) => call("app_rider_decide", { p_rider_id: riderId, p_status: status }),
    vehicle: (id, state, color) => call("app_vehicle_set", { p_vehicle_id: id, p_state: state, p_color: color || null }),
    samplesOn: () => call("app_sample_jobs", {}),
    samplesOff: () => call("app_purge_samples", {}),
    reset: () => {
      remember("");
      applying = false;
      render(true);
    },
  };
})();
