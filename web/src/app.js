const mapURL =
  "https://www.google.com/maps/embed?pb=!1m14!1m12!1m3!1d112280.59348585263!2d70.3066774772461!3d28.426240000000007!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!5e0!3m2!1sen!2s!4v1797229545542!5m2!1sen!2s";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (a) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        a
      ],
  );
const store = "muyassar.web.1",
  roles = ["Customer", "Rider", "Admin"],
  services = ["Ride", "Parcel"];
const initial = () => ({
  riders: [
    "Hamza Ali",
    "Ayesha Khan",
    "Bilal Ahmed",
    "Omar Malik",
    "Sana Noor",
  ].map((name, id) => ({
    name,
    id,
    v: [0, 1, 2, 0, 1][id],
    base: [10, 5, 15, 9, 13][id],
    online: true,
    plate: ["RYK 301", "RYK 502", "RYK 214", "RYK 405", "RYK 157"][id],
  })),
  jobs: [],
  seq: 1000,
});
let db = initial(),
  persist = true,
  role = 2,
  rider = 0,
  active = null,
  tab = 0,
  filter = 0,
  draft = { a: 11, b: 3, s: 0, v: 0, fare: null },
  custom = "",
  timer,
  playing = false,
  progress = 0,
  trackKey = "",
  msgTimer,
  status = "Not checked",
  netBusy = false,
  /* Hooks the Supabase engine fills in. Null everywhere else, so the offline
     demo and the self-hosted build behave exactly as before.
       liveFixHook(job)  → { p: [x, y, angle], km } | null   the real rider
       liveRidersHook()  → [[x, y, angle], …] | null         every on-duty rider */
  liveFixHook = null,
  liveRidersHook = null;
try {
  let saved = localStorage.getItem(store);
  if (saved) db = JSON.parse(saved);
  if (!db.jobs.length && !db.demoInitialized && db.riders.length === 5)
    seedFleet();
  localStorage.setItem(store, JSON.stringify(db));
} catch {
  persist = false;
  if (!db.demoInitialized && !db.jobs.length) seedFleet();
}
function save() {
  try {
    localStorage.setItem(store, JSON.stringify(db));
  } catch {
    persist = false;
    toast("Session only: local storage is unavailable.");
  }
}
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").classList.remove("hide");
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => $("toast").classList.add("hide"), 3300);
}
const btn = (a, t, c = "secondary", more = "") =>
    `<button type="button" data-do="${a}" class="${c}" ${more}>${t}</button>`,
  ico = (a, k, t) => btn(a, I(k), "icon", `title="${t}" aria-label="${t}"`),
  vehicle = (v) => `<img class="thumb" src="${pics[vnames[v]]}" alt="">`,
  pname = (i) => points[i][2],
  money = (n) => "Rs " + Number(n).toLocaleString("en-US"),
  date = (t) =>
    new Date(t).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
  job = () => db.jobs.find((j) => j.id === active),
  closed = (j) =>
    ["Cancelled", "Delivered", "Completed", "Returned"].includes(j.status),
  free = (r) => r.online && !db.jobs.some((j) => !closed(j) && j.r === r.id),
  candidates = (j, v = j.v) =>
    db.riders
      .filter((r) => r.v === v && free(r))
      .map((r) => ({ ...r, min: j.geo ? null : eta(route(r.base, j.a).km, v) }))
      .sort((a, b) => a.min - b.min),
  who = (r) =>
    `<div class="row">${vehicle(r.v)}<div><b>${esc(r.name)}</b><div class="sub">${vnames[r.v]} · ${esc(r.plate)}</div></div></div>`,
  badge = (t) => `<span class="badge">${esc(t)}</span>`,
  modal = $("modal");
function show(title, html) {
  modal.innerHTML = `<div class="stack"><div class="between"><h2>${title}</h2>${ico("close", "x", "Close")}</div>${html}</div>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
function closeModal() {
  modal.close();
}
modal.addEventListener("click", (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      closeModal();
  }
});
function tabs(labels, s, key, ii = []) {
  return `<div class="tabs">${labels.map((l, i) => btn(key + ":" + i, (ii[i] ? I(ii[i]) : "") + l, s === i ? "on" : "", `aria-pressed="${s === i}"`)).join("")}</div>`;
}
function offer() {
  const km = kmFor(draft);
  return draft.fare ?? (km ? fee(km, draft.v) : 0);
}
function booking() {
  let j = draft,
    f = offer(),
    km = kmFor(j),
    ready = !j.geo || (j.geo.a && j.geo.b);
  let jobs = db.jobs.filter((j) => !closed(j) && !j.sample);
  return `<div class="stack form"><div class="between"><h1>${j.s ? "Send a parcel" : "Book a ride"}</h1>${jobs.length ? btn("history", jobs.length + " active " + I("chevron-right"), "text") : ico("history", "history", "Booking history")}</div>
${tabs(["Ride", "Parcel"], j.s, "service", ["car-front", "package"])}
<div class="places ${j.geo ? "live" : ""}">${btn("pick:a", `<i class="dot"></i><span><small>Pickup</small><b>${labelFor(j, "a")}</b></span>`, "place")}<hr>${btn("pick:b", `<i class="dot end"></i><span><small>Drop-off</small><b>${labelFor(j, "b")}</b></span>`, "place")}${btn("swap", I("arrow-up-down"), "swap", 'aria-label="Swap locations"')}</div>
<div><div class="between"><h3>Choose a vehicle</h3><span class="mini">${j.geo ? "Local availability" : I("clock-3") + " Pickup time"}</span></div><div class="vehicles">${vnames
    .map((name, v) => {
      let r = candidates(j, v)[0];
      return btn(
        "vehicle:" + v,
        `${v === j.v ? `<span class="tick">${I("check")}</span>` : ""}${vehicle(v)}<b>${name}</b><small>${r && j.geo ? "Available" : r ? (r.min ? r.min + " min away" : "At pickup") : "None free"}</small><strong>${km ? money(fee(km, v)) : "—"}</strong>`,
        "vehicle" + (v === j.v ? " selected" : ""),
        `aria-pressed="${v === j.v}"`,
      );
    })
    .join("")}</div></div>
<div><div class="between"><h3>Your offer</h3>${!km ? `<span class="geoTag">Manual fare</span>` : j.fare == null ? `<span class="sum">${I("sparkles")} Suggested fare</span>` : btn("suggest", "Reset to " + money(fee(km, j.v)), "text")}</div><div class="fare">${ico("less", "minus", "Decrease by Rs 10")}<label>Rs <input id="fare" aria-label="Fare in rupees" inputmode="numeric" maxlength="6" style="width:${String(f).length + 0.25}ch" placeholder="0" value="${f || ""}"></label>${ico("more", "plus", "Increase by Rs 10")}</div></div>
${j.geo ? `<div class="hint">${quote(j) ? `Driving estimate: ${km.toFixed(1)} km · ${quote(j).minutes} min. Rates are illustrative for all vehicles.` : ready ? "Get a driving route for suggested prices, or enter your own fare." : "Tap the map to set A and B. Your selected coordinates will be saved with this local booking."}</div>` : ""}
${btn("review", `${j.s ? "Request delivery" : "Request ride"} ${I("arrow-right")}`, "primary", ready ? "" : "disabled")}${spotCard(0)}</div>`;
}
function picker(k) {
  show(
    k === "a" ? "Choose pickup" : "Choose drop-off",
    `<input class="input" id="search" placeholder="Search demo stops" aria-label="Search stops" autofocus><div class="stack tight" id="stops">${points.map((p, i) => btn("stop:" + k + ":" + i, `${I("map-pin")} ${p[2]}${draft[k] === i ? I("check") : ""}`, "secondary", i === draft[k === "a" ? "b" : "a"] ? "disabled" : "")).join("")}</div>`,
  );
  $("search").oninput = (e) => {
    for (let b of $("stops").children)
      b.hidden = !b.innerText
        .toLowerCase()
        .includes(e.target.value.trim().toLowerCase());
  };
}
function selectStop(i) {
  show(
    pname(i),
    `<p class="sub">Set this simulated stop as:</p>` +
      btn(
        "stop:a:" + i,
        "Pickup",
        "secondary",
        draft.b === i ? "disabled" : "",
      ) +
      btn(
        "stop:b:" + i,
        "Drop-off",
        "secondary",
        draft.a === i ? "disabled" : "",
      ),
  );
}
function field(l, n, placeholder = "", opts = "") {
  return `<label class="field">${l}<input name="${n}" placeholder="${placeholder}" ${opts}></label>`;
}
function summary(j) {
  let km = kmFor(j);
  return `<div class="box stack"><h3>${labelFor(j, "a")} → ${labelFor(j, "b")}</h3><div class="between"><div class="row">${vehicle(j.v)}<div>${vnames[j.v]} · ${services[j.s]}<div class="sub">${j.geo ? (quote(j) ? `${km.toFixed(1)} km · ${quote(j).minutes} min drive` : "Google Maps pins") : `${km.toFixed(1)} km · ${eta(km, j.v)} min trip`}</div></div></div><h3>${money(j.fare)}</h3></div></div>`;
}
function review() {
  let j = draft;
  if (draft.geo && (!draft.geo.a || !draft.geo.b))
    return toast("Set both map pins first.");
  if (!offer()) return toast("Enter a positive fare or calculate a route.");
  show(
    j.s ? "Review parcel" : "Review ride",
    `${summary({ ...j, fare: offer() })}<form class="stack" id="book">${field(j.s ? "Recipient name" : "Passenger name", "name", "Use a sample name", 'required minlength="2" maxlength="45" pattern=".*\\S.*\\S.*"')}${field("Mobile number", "phone", "03000000000", 'type="tel" required pattern="(03[0-9]{9}|[+]923[0-9]{9})" title="Use 03XXXXXXXXX or +923XXXXXXXXX"')}${field("Pickup details (optional)", "fromDetail", "Gate or nearby landmark", 'maxlength="90"')}${field("Drop-off details (optional)", "toDetail", "Street, building or gate", 'maxlength="90"')}${field(j.s ? "Parcel contents and size" : "Message for rider (optional)", "note", j.s ? "Books, small bag" : "Any special instructions?", 'maxlength="100" ' + (j.s ? 'required pattern=".*\\S.*"' : ""))}<div class="hint">${candidates(j).length ? "Admin can assign a rider on this device." : "No free matching rider. Admin must add or free one."} Test details only. No calls or payments.</div><button class="primary">Confirm booking ${I("check")}</button></form>`,
  );
  $("book").onsubmit = (e) => {
    e.preventDefault();
    let data = Object.fromEntries(new FormData(e.target));
    let x = {
      ...j,
      ...data,
      id: ++db.seq,
      fare: offer(),
      r: null,
      status: "Unassigned",
      time: Date.now(),
      log: [],
    };
    db.jobs.unshift(x);
    active = x.id;
    draft.fare = null;
    record(
      x,
      "Requested " + services[x.s].toLowerCase() + " · " + money(x.fare),
    );
    closeModal();
    render(true);
  };
}
function record(j, t) {
  j.log.unshift([
    Date.now(),
    role === 1 ? db.riders[rider].name : roles[role],
    t,
  ]);
  save();
}
function tile(j) {
  return btn(
    "open:" + j.id,
    `<div class="between"><small>#${j.id} · ${services[j.s]}${j.sample ? " · Sample" : ""}</small>${badge(j.status)}</div><b>${labelFor(j, "a")} → ${labelFor(j, "b")}</b><div class="between"><small>${date(j.time)} · ${vnames[j.v]}</small><b>${money(j.fare)}</b></div>`,
    "tile",
  );
}
function list(arr) {
  return arr.length
    ? arr.map(tile).join("")
    : '<p class="box sub">No bookings here yet.</p>';
}
function profile() {
  show(
    "My workspace",
    `<div class="row"><div class="avatar row" style="justify-content:center">${I("user-round")}</div><div><h3>${role === 1 ? esc(db.riders[rider].name) : roles[role]}</h3><small>Rahim Yar Khan · Local demo</small></div></div>${tabs(roles, role, "role")}<div class="hint">${persist ? "Your data is stored in this browser." : "Storage blocked. Changes last only for this session."} Roles share one workspace without sign-in. Use test details only.</div>${btn("history", I("history") + " Booking history")}${btn("network", I("wifi") + " Internet & maps")}${btn("export", I("download") + " Export local data")}${role === 2 ? btn("erase", "Reset demo data", "text danger") : ""}`,
  );
}
const settled = (j) => ["Completed", "Delivered"].includes(j.status),
  total = (a) => money(a.filter(settled).reduce((b, j) => b + j.fare, 0));
function dashboard() {
  let admin = role === 2,
    r = db.riders[rider],
    arr = db.jobs.filter((j) => admin || j.r === rider),
    live = arr.filter((j) => !closed(j));
  return `<div class="stack"><div class="between"><h1>${admin ? "Dispatch desk" : "Rider dashboard"}</h1>${ico("history", "history", "History")}</div>${admin ? "" : `<div class="between">${who(r)}${btn("riderList", "Switch " + I("chevron-down"), "text")}</div>${btn("duty:" + rider, r.online ? '<span class="pulse"></span> On duty · Go offline' : "Off duty · Go online", "secondary")}`}
<div class="job between"><div><small>Completed fares</small><h2>${total(arr)}</h2></div><div><small>Active</small><h2>${live.length}</h2></div><div><small>${admin ? "Free riders" : "Finished"}</small><h2>${admin ? db.riders.filter(free).length : arr.filter(settled).length}</h2></div></div>
${!admin && !live.length && !tab ? spotCard(1) : ""}
${tabs(admin ? ["Bookings", "Team"] : ["Jobs", "History"], tab, "tab")}
${admin && tab ? btn("add", I("plus") + " Add rider", "primary") + db.riders.map((r) => `<div class="box between">${who(r)}${btn("duty:" + r.id, r.online ? (free(r) ? "On duty" : "Busy") : "Off duty", "badge")}</div>`).join("") : admin ? `<div class="chips">${["Active", "Unassigned", "Rides", "Parcels", "Closed"].map((s, i) => btn("filter:" + i, s, i === filter ? "on" : "")).join("")}</div>` + list([live, live.filter((j) => j.r == null), live.filter((j) => !j.s), live.filter((j) => j.s), arr.filter(closed)][filter]) : list(tab ? arr.filter(closed) : live)}
${!tab && !live.length ? `<div class="hint">${admin ? "Create a request as Customer, then come back here to dispatch it." : "Ask Admin to assign an available job to this profile. The map shows a sample route."}</div>${btn("role:" + (admin ? 0 : 2), admin ? "Go to Customer" : "Go to Admin")}` : ""}</div>`;
}
function riderList() {
  show(
    "Choose rider",
    db.riders
      .map((r) =>
        btn(
          "rider:" + r.id,
          `<div class="between" style="width:100%">${who(r)}${badge(r.online ? (free(r) ? "Available" : "Busy") : "Off duty")}</div>`,
          "tile",
        ),
      )
      .join(""),
  );
}
function addRider() {
  show(
    "Add rider",
    `<form class="stack" id="newr">${field("Display name", "name", "Test rider", 'required minlength="2" maxlength="32" pattern=".*\\S.*\\S.*"')}${field("Vehicle plate", "plate", "RYK 100", 'required minlength="3" maxlength="16" pattern=".*\\S.*"')}<label class="field">Vehicle<select name="v">${vnames.map((v, i) => `<option value="${i}">${v}</option>`).join("")}</select></label><label class="field">Starting location<select name="base">${points.map((p, i) => `<option value="${i}">${p[2]}</option>`).join("")}</select></label><small class="danger" id="error"></small><button class="primary">Add to team</button></form>`,
  );
  $("newr").onsubmit = (e) => {
    e.preventDefault();
    let r = Object.fromEntries(new FormData(e.target));
    r.plate = r.plate.trim().toUpperCase();
    if (db.riders.some((x) => x.plate === r.plate))
      return ($("error").textContent = "Plate already registered");
    db.riders.push({
      ...r,
      base: +r.base,
      v: +r.v,
      id: db.riders.length,
      online: true,
    });
    save();
    closeModal();
    render();
  };
}
const steps = [
  ["Accepted", "On the way", "At pickup", "On trip", "Completed"],
  [
    "Accepted",
    "At pickup",
    "Picked up",
    "In transit",
    "Out for delivery",
    "Delivered",
  ],
];
function details(j) {
  let r = db.riders[j.r],
    live = !closed(j),
    st = steps[j.s],
    s = st.indexOf(j.status),
    actions = "",
    offers = ["Unassigned", "Offered"].includes(j.status);
  if (live) {
    if (role === 0 && j.status === "Counteroffer")
      actions +=
        `<div class="hint">Rider proposes <b>${money(j.counter)}</b></div>` +
        btn("agree", "Agree to " + money(j.counter), "primary") +
        btn("reject", "Decline & reassign");
    if (role === 2 && offers) {
      const rs = candidates(j);
      actions +=
        `<h3>${r ? "Reassign" : "Assign"} rider</h3><small>Free ${vnames[j.v].toLowerCase()} riders · ${j.geo ? "local profiles only" : "nearest first"}</small>` +
        rs
          .map((x) =>
            btn(
              "assign:" + x.id,
              `<div class="between" style="width:100%">${who(x)}${badge(j.geo ? "Available" : x.min + " min")} ${I("chevron-right")}</div>`,
              "tile",
            ),
          )
          .join("") +
        (!rs.length ? btn("team", "No other rider free · Manage team") : "");
    }
    if (role === 1 && j.status === "Offered")
      actions +=
        btn("accept", "Accept " + money(j.fare), "primary") +
        btn("counter", "Propose another fare") +
        btn("decline", "Decline job", "text danger");
    if (role === 1 && s >= 0)
      actions +=
        btn("next", "Mark as " + st[s + 1].toLowerCase(), "primary") +
        (j.s && s >= 2 ? btn("return", "Return parcel", "text danger") : "");
    if (!actions) {
      let next =
        j.status === "Unassigned" ? 2 : j.status === "Counteroffer" ? 0 : 1;
      actions +=
        `<p class="hint">${["Customer must respond to the fare.", "Waiting for the assigned rider.", "Admin can now assign a rider."][next]}</p>` +
        btn(
          next === 1 ? "rider:" + j.r : "role:" + next,
          "Switch to " +
            (next === 1 ? esc(r.name) : roles[next]) +
            " " +
            I("arrow-right"),
        );
    }
    if (
      role !== 1 &&
      !["On trip", "Picked up", "In transit", "Out for delivery"].includes(
        j.status,
      )
    )
      actions += btn("cancel", "Cancel booking", "text danger");
  }
  return `<div class="stack"><div class="between">${ico("back", "arrow-left", "Back")}<h2>Booking #${j.id}</h2>${badge(j.status)}</div>${summary(j)}${j.geo ? `<div class="hint stack">${onlineView && geoUI.connected ? "GPS tracking is off. Pins show the booked locations." : btn("google", "View pins on Google Maps", "text")}<a class="geoLink" href="https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(coord(j.geo.a))}&destination=${encodeURIComponent(coord(j.geo.b))}&travelmode=driving" target="_blank" rel="noopener noreferrer">${I("navigation")} Open driving directions ↗</a></div>` : ""}${j.fromDetail ? `<p><b>Pickup:</b> ${esc(j.fromDetail)}</p>` : ""}${j.toDetail ? `<p><b>Drop-off:</b> ${esc(j.toDetail)}</p>` : ""}<p class="sub">${esc(j.name)} · ${esc(j.phone)} ${j.note ? " · " + esc(j.note) : ""}</p>${r ? who(r) : ""}${view.driver ? `<div class="hint between"><span>${view.approach ? "To pickup" : "To drop-off"} · <b id="timeleft"></b></span>${btn("play", I(playing ? "pause" : "play") + (playing ? "Pause" : "Preview"), "text", 'id="playbtn"')}</div>` : ""}${actions}<h3>Activity</h3>${j.log.map(([t, a, v]) => `<div class="event"><b>${esc(v)}</b><small>${esc(a)} · ${date(t)}</small></div>`).join("")}</div>`;
}
function change(a, id) {
  let j = job();
  if (!j || closed(j)) return;
  let log = "",
    r = db.riders[id],
    st = steps[j.s],
    s = st.indexOf(j.status);
  if (role === 1 && rider !== j.r) return;
  const end = (status) => {
    j.status = status;
    log = status;
  };
  switch (a) {
    case "assign":
      if (
        role !== 2 ||
        !r ||
        !free(r) ||
        r.v !== j.v ||
        !["Unassigned", "Offered"].includes(j.status)
      )
        return;
      j.r = id;
      j.status = "Offered";
      log = "Offered to " + r.name;
      break;
    case "accept":
    case "decline":
    case "propose":
      if (role !== 1 || j.status !== "Offered") return;
      if (a === "accept") end("Accepted");
      else if (a === "decline") {
        j.r = null;
        end("Unassigned");
        log = "Declined job";
        active = null;
      } else {
        if (!Number.isInteger(id) || id <= 0 || id > 999999 || id === j.fare)
          return;
        j.counter = id;
        end("Counteroffer");
        log = "Proposed " + money(id);
      }
      break;
    case "agree":
    case "reject":
      if (role || j.status !== "Counteroffer") return;
      if (a === "agree") {
        j.fare = j.counter;
        end("Accepted");
        log = "Agreed to " + money(j.fare);
      } else {
        j.r = null;
        end("Unassigned");
        log = "Counteroffer rejected";
      }
      delete j.counter;
      break;
    case "next":
      if (role !== 1 || s < 0) return;
      end(st[s + 1]);
      if (!j.geo && settled(j)) db.riders[j.r].base = j.b;
      break;
    case "return":
      if (role !== 1 || !j.s || s < 2) return;
      end("Returned");
      if (!j.geo) db.riders[j.r].base = j.a;
      break;
    case "cancel":
      if (
        role === 1 ||
        ["On trip", "Picked up", "In transit", "Out for delivery"].includes(
          j.status,
        )
      )
        return;
      end("Cancelled");
      break;
    default:
      return;
  }
  record(j, log);
  if (ops.quickAssign) {
    ops.quickAssign = false;
    active = null;
    ops.selected = j.r;
    ops.vehicle = -1;
    toast("Assigned to " + db.riders[j.r].name);
  }
  closeModal();
  render(true);
}
function stopPlay() {
  clearInterval(timer);
  playing = false;
}
function syncMap() {
  let j =
    job() ||
    (!active &&
      role === 1 &&
      db.jobs.find((j) => j.r === rider && !closed(j))) ||
    draft;
  if (j.geo && !onlineView) {
    paths = route(11, 3);
    view = { a: 11, b: 3 };
    $("stats").innerHTML = "Demo only · Open booking to see pins";
    if (W) redraw();
    return;
  }
  paths = route(j.a, j.b);
  view = { a: j.a, b: j.b };
  if (liveRidersHook) view.live = liveRidersHook();
  let key = j.id + ":" + j.status;
  if (trackKey !== key) {
    trackKey = key;
    progress = 0;
    stopPlay();
  }
  /* A real GPS fix beats the simulation: if the rider's phone has reported in,
     that is where the bike is drawn, and the distance shown is measured from
     it. Otherwise fall back to the v1.3 behaviour, untouched. */
  let fix = liveFixHook ? liveFixHook(j) : null;
  if (fix && (closed(j) || !steps[j.s].includes(j.status))) fix = null;

  if (fix) {
    view.driver = fix.p;
    view.approach = null;
    j.riderKm = fix.km;
  } else if (!j.geo && j.id && !closed(j) && steps[j.s].includes(j.status)) {
    let at = j.status === "At pickup";
    if (["Accepted", "On the way"].includes(j.status))
      view.approach = route(db.riders[j.r].base, j.a);
    view.driver = along((view.approach || paths).p, progress);
    if (at) view.driver = null;
  } else {
    j.riderKm = null;
  }
  if (!fix) j.riderKm = null;
  const toPickup = j.riderKm != null;
  const showKm = toPickup ? j.riderKm : paths.km;
  $("stats").innerHTML =
    `<div class="row">${I("route")}<div><small>${toPickup ? "Rider is" : "Distance"}</small><b>${showKm.toFixed(1)} km</b></div></div><i class="vr"></i><div class="row">${I("clock-3")}<div><small>${toPickup ? "Arriving in" : "Trip time"}</small><b>${eta(showKm, j.v)} min</b></div></div><i class="vr statlast"></i><div class="row statlast">${I("navigation")}<div><small>Route</small><b>${toPickup ? "Live GPS" : "Simulated"}</b></div></div>`;
  if (j.geo && !onlineView) {
    $("stats").innerHTML = "Demo map · Not the booked route";
  }
  if (W) redraw();
}
function showETA() {
  if (!$("timeleft")) return;
  const cur = job();
  if (cur && cur.riderKm != null) {
    $("timeleft").textContent = cur.riderKm > 0.05 ? eta(cur.riderKm, cur.v) + " min" : "Arrived";
    return;
  }
  let km = (view.approach || paths).km * (1 - progress);
  $("timeleft").textContent = km > 0 ? eta(km, job().v) + " min" : "Arrived";
}
function play() {
  if (!job() || !view.driver) return;
  if (onlineView) setMap(false);
  if (playing) {
    stopPlay();
    $("playbtn").innerHTML = I("play") + " Resume";
    return;
  }
  if (progress >= 1) progress = 0;
  playing = true;
  $("playbtn").innerHTML = I("pause") + " Pause";
  const track = view.approach || paths;
  timer = setInterval(() => {
    progress = Math.min(1, progress + 0.04 / Math.max(3, track.km * 2.5));
    view.driver = along(track.p, progress);
    paint();
    showETA();
    if (progress >= 1) {
      stopPlay();
      $("playbtn").innerHTML = I("play") + " Replay";
      toast("Preview ended. Update the job status manually.");
    }
  }, 40);
}
function render(reset = false) {
  stopPlay();
  if (reset) document.body.classList.remove("bigmap");
  if (reset) {
    zoom = 1;
    dx = dy = 0;
    $("panel").scrollTop = 0;
  }
  const commandMode = role === 2 && !job();
  $("command").hidden = !commandMode;
  document.body.classList.toggle("inCommand", commandMode);
  disconnectFleet();
  if (commandMode) {
    showCommand();
    return;
  }
  $("command").replaceChildren();
  syncMap();
  $("roles").innerHTML = roles
    .map((r, i) =>
      btn(
        "role:" + i,
        I(["user-round", "bike", "layout-dashboard"][i]) + r,
        i === role ? "on" : "",
        `aria-pressed="${i === role}"`,
      ),
    )
    .join("");
  $("panel").innerHTML =
    '<div class="grip"></div>' +
    (job() ? details(job()) : role === 0 ? booking() : dashboard());
  refreshGoogle();
  showETA();
  if ($("fare")) {
    $("fare").oninput = (e) => {
      let t = e.target;
      t.value = t.value.replace(/\D/g, "");
      draft.fare = +t.value;
      t.style.width = t.value.length + 0.5 + "ch";
      let sum = document.querySelector(".sum");
      if (sum)
        sum.outerHTML = btn(
          "suggest",
          "Reset to " + money(fee(kmFor(draft), draft.v)),
          "text",
        );
    };
    $("fare").onchange = (e) => {
      draft.fare = Math.min(999999, Math.max(0, +e.target.value));
      e.target.value = draft.fare;
    };
    $("fare").onfocus = (e) => e.target.select();
  }
  if (reset && innerWidth <= 850) window.scrollTo(0, 0);
}
function setMap(g) {
  if (g) {
    document.body.classList.remove("bigmap");
    $("map").classList.remove("big");
    document.querySelector("[data-do=expand]").innerHTML = I("maximize-2");
  }
  onlineView = g;
  geoUI.generation++;
  geoUI.request = false;
  geoUI.error = "";
  const connected = g && geoUI.connected;
  if (connected && !draft.geo) {
    geoUI.demoFare = draft.fare;
    draft.fare = geoUI.liveFare;
    draft.geo = geoUI.draftPins;
  } else if (!connected && draft.geo) {
    geoUI.liveFare = draft.fare;
    draft.fare = geoUI.demoFare;
    delete draft.geo;
  }
  $("map").classList.toggle("connected", connected);
  stopPlay();
  if ($("playbtn")) $("playbtn").innerHTML = I("play") + " Preview";
  for (let k of ["stats", "tools", "mapname", "stage"])
    $(k).classList.toggle("hide", g);
  $("onlineArea").classList.toggle("hide", !g);
  $("demoBtn").classList.toggle("on", !g);
  $("googleBtn").classList.toggle("on", g);
  if (g) drawOnline();
  else {
    $("onlineArea").replaceChildren();
    requestAnimationFrame(resize);
  }
  render(true);
}
function network() {
  show(
    "Internet & maps",
    `<div id="result" class="hint">${status}</div><p class="sub">Test whether this page can retrieve a small Google icon. A blocked request can also mean a browser or preview restriction, not necessarily a lost connection.</p>${btn("test", I("wifi") + " Run internet check", "primary")}${btn("google", I("map-pin") + " Google Maps API")}<small>This test is separate from API authorization. Google Maps can be used as a keyless reference or with a browser key for interactive pins. Google receives map requests and any route coordinates you submit.</small>`,
  );
}
function test() {
  if (netBusy) return;
  netBusy = true;
  let img = new Image(),
    timeout = setTimeout(() => finish(false), 7500);
  function finish(ok) {
    clearTimeout(timeout);
    img.onload = img.onerror = null;
    netBusy = false;
    status =
      (ok
        ? "Google resource reached."
        : "Google resource unreachable or blocked.") +
      " Checked at " +
      new Date().toLocaleTimeString();
    $("net").innerHTML =
      I(ok ? "wifi" : "wifi-off") +
      "<span>" +
      (ok ? "Connected" : "Check failed") +
      "</span>";
    $("net").className = "pill " + (ok ? "good" : "offline");
    if ($("result")) $("result").textContent = status;
  }
  if ($("result")) $("result").textContent = "Checking connection…";
  img.referrerPolicy = "no-referrer";
  img.onload = () => finish(true);
  img.onerror = () => finish(false);
  img.src = "https://www.google.com/favicon.ico?check=" + Date.now();
}
function go(n, id) {
  if (n === 1) rider = id ?? rider;
  if (n === 2) {
    ops.page = 0;
    ops.scope = 0;
    ops.search = "";
  }
  role = n;
  active = null;
  tab = filter = 0;
  closeModal();
  render(true);
}
function confirmAction(a, t) {
  show(
    t,
    `<p class="sub">This action changes the local records and cannot be undone.</p>${btn("yes:" + a, "Confirm", "primary")}${btn("close", "Go back")}`,
  );
}
function click(a, x, y) {
  if (a === "spot-edit") return editSpot();
  if (a === "spot-hide") return dismissSpot();
  if (a.startsWith("op-")) return commandClick(a.slice(3), x, y);
  const i = +x;
  switch (a) {
    case "role":
      if (i === 1) return riderList();
      return go(i);
    case "rider":
      return go(1, i);
    case "riderList":
      return riderList();
    case "close":
      return closeModal();
    case "network":
      return network();
    case "test":
      return test();
    case "profile":
      return profile();
    case "google":
      closeModal();
      return mapChoice();
    case "reload":
      return location.reload();
    case "reference":
      closeModal();
      return setMap(true);
    case "calculate":
      return calculate();
    case "live":
      return editPin(x);
    case "locate":
      return locatePickup();
    case "clearPins":
      return clearPins();
    case "demo":
      closeModal();
      return setMap(false);
    case "zoomIn":
      zoom = Math.min(zoom * 1.26, 3);
      return redraw();
    case "zoomOut":
      zoom = Math.max(zoom / 1.26, 0.73);
      return redraw();
    case "center":
      zoom = 1;
      dx = dy = 0;
      return redraw();
    case "expand":
      if (W <= 850) {
        $("map").classList.toggle("big");
        window.scrollTo(0, 0);
      } else {
        document.body.classList.toggle("bigmap");
      }
      let big =
        $("map").classList.contains("big") ||
        document.body.classList.contains("bigmap");
      document.querySelector("[data-do=expand]").innerHTML = I(
        big ? "minimize-2" : "maximize-2",
      );
      requestAnimationFrame(resize);
      return;
    case "service":
      draft.s = i;
      break;
    case "vehicle":
      draft.v = i;
      break;
    case "pick":
      if (draft.geo) return editPin(x);
      return picker(x);
    case "swap":
      if (draft.geo) {
        const { a, b } = draft.geo;
        geoUI.generation++;
        geoUI.request = false;
        geoUI.error = "";
        draft.geo = geoUI.draftPins = { a: b, b: a };
        geoUI.slot = b ? "b" : "a";
        return render(true);
      }
      [draft.a, draft.b] = [draft.b, draft.a];
      return render(true);
    case "stop":
      draft[x] = +y;
      closeModal();
      setMap(false);
      return render(true);
    case "less":
    case "more":
      draft.fare = Math.min(
        999999,
        Math.max(1, offer() + (a === "more" ? 10 : -10)),
      );
      break;
    case "suggest":
      draft.fare = null;
      break;
    case "review":
      return review();
    case "play":
      return play();
    case "tab":
      tab = i;
      filter = 0;
      break;
    case "filter":
      filter = i;
      break;
    case "add":
      return addRider();
    case "team":
      if (role === 2) ops.page = 3;
      tab = 1;
      active = null;
      return render(true);
    case "duty": {
      closeModal();
      let r = db.riders[i];
      if (r.online && !free(r))
        return toast("Finish or decline the current job first.");
      r.online = !r.online;
      save();
      break;
    }
    case "history":
      return show(
        "Booking history",
        list(db.jobs.filter((j) => role !== 1 || j.r === rider)),
      );
    case "open":
      closeModal();
      active = i;
      if (job()?.geo && geoUI.connected && !onlineView) return setMap(true);
      if (!job()?.geo && onlineView) return setMap(false);
      return render(true);
    case "back":
      active = null;
      return render(true);
    case "counter":
      show(
        "Counteroffer",
        `<form id="proposal" class="stack">${field("New fare · Rs", "amount", "Enter another amount", 'inputmode="numeric" required pattern="[1-9][0-9]{0,5}"')}<small>Current offer: ${money(job().fare)}</small><p id="problem" class="danger"></p><button class="primary">Send counteroffer</button></form>`,
      );
      $("proposal").onsubmit = (e) => {
        e.preventDefault();
        let value = +e.target.amount.value;
        if (value === job().fare)
          return ($("problem").textContent = "Enter a different fare.");
        change("propose", value);
      };
      return;
    case "return":
    case "decline":
    case "cancel":
    case "erase":
      return confirmAction(
        a,
        {
          return: "Return parcel?",
          decline: "Decline job?",
          cancel: "Cancel booking?",
          erase: "Clear all local data?",
        }[a],
      );
    case "yes":
      if (x === "erase") {
        db = initial();
        db.demoInitialized = true;
        ops.selected = null;
        rider = 0;
        draft = { a: 11, b: 3, s: 0, v: 0, fare: null };
        geoUI.demoFare = geoUI.liveFare = null;
        geoUI.draftPins = { a: null, b: null };
        geoUI.quotes.clear();
        geoUI.slot = "a";
        if (onlineView && geoUI.connected) draft.geo = geoUI.draftPins;
        save();
        return go(2);
      }
      return change(x);
    case "export": {
      let link = document.createElement("a");
      link.download = "Muyassar-local.json";
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(db, null, 2)], { type: "application/json" }),
      );
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 3000);
      return;
    }
    default:
      return change(a, i);
  }
  render();
}
document.addEventListener("click", (e) => {
  let b = e.target.closest("[data-do]");
  if (b && !b.disabled) click(...b.dataset.do.split(":"));
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("bigmap"))
    click("expand");
});
render();
new ResizeObserver(resize).observe(stage);
resize();
document.fonts.ready.then(resize);
if (!persist)
  toast("Storage blocked here. Bookings last for this session only.");
