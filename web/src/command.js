// Operations uses the same DB, dispatch rules, maps and event log as both other workspaces.
const ops = {
  page: 0,
  scope: 0,
  search: "",
  vehicle: -1,
  selected: 0,
  zoom: 1,
  x: 0,
  y: 0,
  heat: true,
  lines: true,
  labels: true,
  observer: null,
  markers: [],
  quickAssign: false,
};
const menu = [
  "Overview",
  "Live map",
  "Bookings",
  "Riders",
  "Customers",
  "Parcels",
  "Reports",
  "Settings",
];
const symbols = [
  "layout-dashboard",
  "map-pin",
  "calendar-days",
  "bike",
  "users-round",
  "package",
  "chart-no-axes-combined",
  "settings",
];
const opBtn = (a, t, c = "", extra = "") => btn("op-" + a, t, c, extra);
const liveJobs = () => db.jobs.filter((j) => !closed(j)),
  waiting = () => liveJobs().filter((j) => j.r == null),
  workFor = (r) => liveJobs().find((j) => j.r === r.id),
  statusOf = (r) =>
    !r.online ? "Offline" : free(r) ? "Available" : workFor(r)?.status;
const aged = (t) => {
  let n = Math.max(0, Math.floor((Date.now() - t) / 60000));
  return n < 1
    ? "Just now"
    : n < 60
      ? n + " min ago"
      : n < 1440
        ? Math.floor(n / 60) + " hr ago"
        : date(t);
};
const pkDay = (t) => new Date(t + 18000000).toISOString().slice(0, 10),
  stamp = (j) => j.log[0]?.[0] || j.time;
function seedFleet() {
  if (db.jobs.some((j) => j.sample)) return;
  const names = [
    "Usman Khan",
    "Hira Ali",
    "Zain Malik",
    "Imran Shah",
    "Hassan Raza",
    "Nasir Javed",
    "Noor Malik",
    "Salman Ali",
    "Saad Khan",
    "Zohaib Asif",
    "Umer Ahmed",
    "Anas Shah",
    "Abdul Bari",
    "Faraz Ahmed",
    "Maryam Ali",
    "Waqas Khan",
    "Zara Khan",
    "Ahmed Raza",
    "Adnan Khan",
    "Yasir Jamal",
    "Ali Hassan",
    "Fatima Jan",
    "Amir Iqbal",
    "Naveed Saleem",
    "Wasif Malik",
    "Sajid Ali",
  ];
  names.forEach((name, i) => {
    let plate = "RYK " + (622 + i);
    if (!db.riders.some((r) => r.plate === plate))
      db.riders.push({
        id: db.riders.length,
        name,
        plate,
        base: (i * 7 + 3) % 17,
        v: [1, 0, 2, 0, 1][i % 5],
        online: i < 23,
        sample: true,
      });
  });
  const clients = [
    "Saba Noor",
    "Ahsan Ali",
    "Faiza Khan",
    "Sana Imran",
    "Ali Raza",
    "Faisal Noor",
    "Saima Bibi",
    "Haris Javed",
    "Sara Ahmed",
    "Ahmed Riaz",
    "Komal Anwar",
    "Osama Khan",
    "Bilal Shah",
    "Mariam Asif",
    "Kamran Haq",
    "Amna Aslam",
    "Hassan Mir",
    "Waqar Ali",
  ];
  let now = Date.now(),
    id = 900;
  const used = new Set(
    db.jobs
      .filter(
        (j) =>
          !["Completed", "Returned", "Cancelled", "Delivered"].includes(
            j.status,
          ),
      )
      .map((j) => j.r),
  );
  function add(a, b, r, s, status, age, minutes, fare) {
    if (
      r !== null &&
      status !== "Completed" &&
      status !== "Delivered" &&
      (used.has(r) || !db.riders[r]?.online)
    )
      return;
    while (db.jobs.some((j) => j.id === id)) id++;
    const idx = (id - 900) % clients.length,
      v = db.riders[r]?.v ?? (s ? 0 : 1),
      time = now - age * 60000;
    db.jobs.push({
      id: id++,
      a,
      b,
      s,
      v,
      fare: fare || fee(route(a, b).km, v),
      name: clients[idx],
      phone: "0300000" + String(idx).padStart(4, "0"),
      note: s ? "Small package" : "",
      time,
      r,
      status,
      sample: true,
      log: [
        ...(r === null
          ? []
          : [
              [now - minutes * 60000, db.riders[r].name, status],
              [time + 20000, "Admin", "Offered to " + db.riders[r].name],
            ]),
        [time, "Customer", s ? "Requested parcel" : "Requested ride"],
      ],
    });
  }
  add(1, 3, 5, 0, "On the way", 10, 2);
  add(6, 16, 0, 0, "On trip", 9, 5);
  add(8, 11, 6, 1, "In transit", 16, 7);
  add(15, 14, null, 1, "Unassigned", 12, 12);
  add(1, 5, null, 0, "Unassigned", 9, 9);
  for (let k = 0; k < 11; k++)
    add(
      (k * 3 + 9) % 17,
      (k * 5 + 4) % 17 === (k * 3 + 9) % 17 ? 2 : (k * 5 + 4) % 17,
      7 + k,
      k % 3 === 0 ? 1 : 0,
      k % 3 === 0 ? "Out for delivery" : k % 2 ? "On trip" : "Accepted",
      20 + k * 3,
      8 + k * 2,
    );
  for (let k = 0; k < 24; k++)
    add(
      (k + 3) % 17,
      (k + 10) % 17,
      (k + 3) % 19,
      k % 4 ? 0 : 1,
      k % 4 ? "Completed" : "Delivered",
      40 + 18 * k,
      22 + 18 * k,
      200 + ((k * 70) % 630),
    );
  db.demoInitialized = true;
}
function staffPic(r) {
  return r.id === 0 && r.name === "Hamza Ali"
    ? `<img class="ops-face" src="${pics.driver}" alt="">`
    : `<span class="ops-face init">${esc(
        r.name
          .split(" ")
          .map((s) => s[0])
          .join("")
          .slice(0, 2),
      )}</span>`;
}
function profileMark() {
  return `<svg viewBox="0 0 90 84" aria-hidden="true"><path d="M5 79V6l40 40L85 6v73M14 79V28l31 31 31-31v51"/></svg><b>Muyassar</b>`;
}
function sideMenu() {
  return `<div class="rail"><div class="opLogo">${profileMark()}</div><div class="railnav">${menu.map((m, i) => opBtn("nav:" + i, I(symbols[i]) + "<span>" + m + "</span>", ops.page === i ? "current" : "", `title="${m}"`)).join("")}</div><div class="railfoot">${opBtn("switch", I("arrow-left-right") + "<span>Switch role</span>", "", 'title="Switch role"')}</div></div>`;
}
function opHeader() {
  return `<div class="opHeader"><div class="row">${opBtn("menu", I("menu"), "opBurger", 'aria-label="Open menu"')}<h1>${ops.page === 0 ? "Operations overview" : menu[ops.page]}</h1></div><div class="opActions">${opBtn("city", I("map-pin") + "Rahim Yar Khan" + I("chevron-down"), "opCity")}<span class="opLive" title="Live local records. Map positions are simulated."><i></i>Live <em>demo</em></span>${opBtn("alerts", I("bell") + (waiting().length ? "<i></i>" : ""), "opBell", 'aria-label="Notifications"')}${opBtn("switch", `<img alt="Admin · Switch role" src="${pics.admin}">`, "opAvatar")}</div></div>`;
}
function spark(arr) {
  let low = Math.min(...arr),
    high = Math.max(...arr);
  let coords = arr.map((v, i) => [
    (i * 106) / (arr.length - 1) + 3,
    31 - (26 * (v - low)) / Math.max(1, high - low),
  ]);
  return `<svg class="spark" viewBox="0 0 113 36" aria-hidden="true"><polyline points="${coords.join(" ")}"/>${coords.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.45"/>`).join("")}</svg>`;
}
function cards() {
  const live = liveJobs(),
    today = pkDay(Date.now()),
    completed = db.jobs.filter((j) => settled(j) && pkDay(stamp(j)) === today);
  let rides = live.filter((j) => !j.s),
    parcels = live.filter(
      (j) =>
        j.s &&
        ["Picked up", "In transit", "Out for delivery"].includes(j.status),
    ),
    online = db.riders.filter((r) => r.online);
  const trend = (arr) =>
    Array.from(
      { length: 8 },
      (_, i) =>
        arr.filter((j) => j.time <= Date.now() - (7 - i) * 6e4 * 5).length,
    );
  const byVehicle = [0, 1, 2].map(
    (v) => online.filter((r) => r.v === v).length,
  );
  let data = [
    [
      "car-front",
      "Active rides",
      rides.length,
      trend(rides),
      "list:1",
      "Current open rides by creation time",
    ],
    [
      "bike",
      "Online riders",
      online.length,
      byVehicle,
      "list:3",
      "On duty: bike, car, rickshaw",
    ],
    [
      "package",
      "Parcels in transit",
      parcels.length,
      trend(parcels),
      "list:2",
      "Open deliveries after pickup by creation time",
    ],
    [
      "banknote",
      "Today’s fares",
      total(completed),
      Array.from({ length: 8 }, (_, i) =>
        completed
          .filter((j) => stamp(j) <= Date.now() - (7 - i) * 36e5)
          .reduce((n, j) => n + j.fare, 0),
      ),
      "nav:6",
      "Today’s completed fares • Pakistan time",
    ],
  ];
  return `<div class="opCards">${data.map(([ic, title, value, arr, target, desc], i) => opBtn(target, `<div class="row"><span class="medal">${I(ic)}</span><b>${title}</b></div><strong>${value}</strong>${spark(arr)}`, `opCard color${i}`, `title="${desc}"`)).join("")}</div>`;
}
function displayStop(j, k) {
  return j.geo
    ? j[k === "a" ? "fromDetail" : "toDetail"]
      ? esc(j[k === "a" ? "fromDetail" : "toDetail"])
      : labelFor(j, k)
    : pname(j[k]);
}
function dispatchItem(j) {
  let state =
    j.status === "On trip"
      ? "In progress"
      : j.status === "On the way"
        ? "En route"
        : j.status === "In transit"
          ? "Delivering"
          : j.status;
  return btn(
    "open:" + j.id,
    `<span class="dispatchIcon v${j.s ? 3 : j.v}">${I(j.s ? "package" : j.v === 0 ? "bike" : "car-front")}</span><span class="dText"><b>${j.s ? "Parcel" : vnames[j.v]} · ${j.s ? "" : "To "}${displayStop(j, "b")}</b><small>${j.s ? "Delivery" : j.status === "On trip" ? "Dropping" : "Pickup"} · ${aged(stamp(j))}</small></span><span class="opState ${j.status === "On the way" || j.status === "Offered" ? "amber" : ""}">${state}</span>`,
    "dispatchRow",
  );
}
function attentionItem(j) {
  return `<div class="attentionRow"><div class="line"><span class="dispatchIcon ${j.s ? "v3" : "v0"}">${I(j.s ? "package" : "car-front")}</span>${btn("open:" + j.id, `${services[j.s]} · ${displayStop(j, "a")} → ${displayStop(j, "b")}`, "attentionName")}</div><div class="between"><small>Awaiting rider · ${aged(j.time)}</small>${opBtn("assign:" + j.id, "Assign rider", "assign")}</div></div>`;
}
function dispatchPanel() {
  const live = liveJobs(),
    queue = live.filter((j) => j.r != null),
    wait = waiting();
  return `<section class="dispatchPanel"><div class="between"><h2>Live dispatch</h2>${opBtn("list:4", "View all " + I("chevron-right"), "opLink")}</div><div class="dispatchList">${queue.slice(0, 3).map(dispatchItem).join("") || '<p class="muted">Assigned trips appear here.</p>'}</div><div class="attention"><div class="between"><h3>${I("circle-alert")}Needs attention</h3>${opBtn("list:5", wait.length + " " + I("chevron-right"), "attCount", 'title="See all unassigned jobs"')}</div>${wait.slice(0, 2).map(attentionItem).join("") || '<p class="muted">No unassigned bookings.</p>'}</div></section>`;
}
function mapCard() {
  return `<section id="opMap" class="opMap"><canvas id="fleet" aria-label="Map of simulated rider locations in Rahim Yar Khan"></canvas><div id="fleetFocus"></div><div class="opMapTop">${opBtn("recenter", I("locate-fixed"), "opSquare", 'title="Recenter fleet"')}${opBtn("full", I(ops.page === 1 ? "minimize-2" : "maximize-2"), "opSquare", 'title="Toggle full map"')}</div><div class="opControls"><div class="opZoom">${opBtn("in", I("plus"), "", 'aria-label="Zoom in"')}${opBtn("out", I("minus"), "", 'aria-label="Zoom out"')}</div>${opBtn("layers", I("layers-3") + "Layers", "opLayer")}<label class="opLayer"><select id="opVehicle" aria-label="Map vehicle filter">${["All vehicles", "Bikes", "Cars", "Rickshaws"].map((v, i) => `<option value="${i - 1}" ${i - 1 === ops.vehicle ? "selected" : ""}>${v}</option>`).join("")}</select>${I("chevron-down")}</label></div><div class="opLegend"><b>Status</b><div><span><i></i>Available</span><span><i></i>On job</span><span><i></i>Offline</span></div></div><div class="mapStamp">Simulated fleet</div></section>`;
}
function displayTable() {
  const p = ops.page;
  let all = p === 5 ? db.jobs.filter((j) => j.s) : db.jobs;
  let listRows = "";
  let term = ops.search.trim().toLowerCase();
  const match = (...a) => a.join(" ").toLowerCase().includes(term);
  if (p === 3) {
    let riders = db.riders.filter(
      (r) =>
        [true, r.online, free(r), !!workFor(r), !r.online][ops.scope] &&
        match(r.name, r.plate, vnames[r.v]),
    );
    listRows = riders
      .map((r) => {
        let j = workFor(r);
        return `<div class="opEntry"><div class="row">${staffPic(r)}<div><b>${esc(r.name)}</b><small>${vnames[r.v]} · ${esc(r.plate)}</small></div></div><span>${statusOf(r)}</span><div class="row">${j ? btn("open:" + j.id, "Job #" + j.id, "opLink") : btn("duty:" + r.id, r.online ? "Go offline" : "Go online", "opLink")}${opBtn("focus:" + r.id, I("map-pin"), "icon", 'title="Show on fleet map"')}</div></div>`;
      })
      .join("");
  } else if (p === 4) {
    let clients = new Map();
    for (const j of all) {
      if (!match(j.name, j.phone)) continue;
      const key = j.phone + "|" + j.name;
      clients.set(key, [...(clients.get(key) || []), j]);
    }
    listRows = [...clients.values()]
      .map(
        (jobs) =>
          `<div class="opEntry"><div><b>${esc(jobs[0].name)}</b><small>${esc(jobs[0].phone)}</small></div><span>${jobs.length} booking${jobs.length === 1 ? "" : "s"} · ${total(jobs)}</span>${opBtn("customer:" + jobs[0].id, "View history", "opLink")}</div>`,
      )
      .join("");
  } else
    listRows = all
      .filter(
        (j) =>
          [
            true,
            !closed(j),
            !closed(j) && j.r == null,
            settled(j),
            closed(j) && !settled(j),
            !closed(j) && !j.s,
            j.s &&
              ["Picked up", "In transit", "Out for delivery"].includes(
                j.status,
              ),
          ][ops.scope] &&
          match(
            j.name,
            j.id,
            j.phone,
            services[j.s],
            j.status,
            labelFor(j, "a"),
            labelFor(j, "b"),
          ),
      )
      .map(
        (j) =>
          `<div class="opEntry"><div>${btn("open:" + j.id, `#${j.id} · ${displayStop(j, "a")} → ${displayStop(j, "b")}`, "openEntry")}<small>${services[j.s]} · ${esc(j.name)} · ${date(j.time)}${j.sample ? " · Sample" : ""}</small></div><span>${badge(j.status)} ${money(j.fare)}</span>${j.r == null && !closed(j) ? opBtn("assign:" + j.id, "Assign rider", "assign") : btn("open:" + j.id, "View details " + I("chevron-right"), "opLink")}</div>`,
      )
      .join("");
  return listRows || '<div class="opsEmpty">No matching records.</div>';
}
function tableView() {
  const p = ops.page;
  let labels =
    p === 3
      ? ["All", "Online", "Available", "On job", "Offline"]
      : p === 4
        ? []
        : [
            "All",
            "Active",
            "Unassigned",
            "Completed",
            "Cancelled / returned",
            p === 5 ? null : "Active rides",
            "In transit",
          ];
  return `<section class="opPaper"><div class="between wrap"><input id="opSearch" class="input" aria-label="Search records" placeholder="Search ${menu[p].toLowerCase()}…" value="${esc(ops.search)}">${p === 3 ? btn("add", I("plus") + " Add rider", "assign") : btn("export", I("download") + " Export all data", "opLink")}</div><div class="chips">${labels.map((t, i) => (t ? opBtn("scope:" + i, t, ops.scope === i ? "on" : "") : "")).join("")}</div><div id="records">${displayTable()}</div></section>`;
}
function reportView() {
  let jobs = db.jobs.filter(settled),
    sum = jobs.reduce((a, j) => a + j.fare, 0);
  return `<section class="opPaper stack"><div class="between wrap"><h2>Completed fares</h2>${btn("export", "Export local data " + I("download"), "opLink")}</div><div class="metric"><div>Today · PKT<b>${total(jobs.filter((j) => pkDay(stamp(j)) === pkDay(Date.now())))}</b></div><div>All time<b>${total(jobs)}</b></div></div><small>Includes completed rides and delivered parcels, not payments received. Sample records are included when loaded.</small>${vnames
    .map((name, v) => {
      let a = jobs.filter((j) => j.v === v),
        pct = sum ? (100 * a.reduce((s, j) => s + j.fare, 0)) / sum : 0;
      return `<div class="between">${whoVehicle(v)}<b>${a.length} · ${total(a)}</b></div><div class="meter"><i style="width:${pct}%"></i></div>`;
    })
    .join(
      "",
    )}<hr><h3>Booking outcomes</h3>${["Completed", "Delivered", "Returned", "Cancelled"].map((x) => `<div class="between"><span>${x}</span><b>${db.jobs.filter((j) => j.status === x).length}</b></div>`).join("")}</section>`;
}
function whoVehicle(v) {
  return `<div class="row">${vehicle(v)}${vnames[v]}</div>`;
}
function settingsView() {
  let samples = db.jobs.filter((j) => j.sample);
  return `<section class="opPaper stack"><h2>Workspace settings</h2><small>Roles share this browser. No sign-in, payments or real-time GPS. Use sample details only.</small><div class="opEntry"><div><b>Muyassar Spotlight</b><small>${spot.enabled ? "On" : "Off"} · Customer &amp; idle Rider</small></div>${btn("spot-edit",I("sparkles")+" Edit Spotlight","assign")}</div><div class="opEntry"><div><b>Map preferences</b><small>Routes, place names and demand overlay</small></div>${opBtn("layers", "Customize", "opLink")}</div><div class="opEntry"><div><b>Google Maps</b><small>${geoUI.connected ? "Connected for this session" : "Optional browser API key"} · available for booking pins</small></div>${opBtn("google", "Open customer map", "opLink")}</div><div class="opEntry"><div><b>Workspace data</b><small>${persist ? "Saved in this browser" : "Session only"} · ${db.jobs.length} bookings</small></div>${btn("export", "Export JSON", "opLink")}</div><div class="opEntry"><div><b>Sample bookings</b><small>${samples.length} examples · removing them keeps rider profiles and user-created bookings</small></div>${opBtn(samples.length ? "remove" : "seed", samples.length ? "Remove samples" : "Load samples", "opLink")}</div><div class="opEntry"><div><b>Reset workspace</b><small>Deletes all bookings and restores five original test riders</small></div>${btn("erase", "Reset data", "danger")}</div></section>`;
}
function showCommand() {
  const page = ops.page;
  const area = $("command");
  area.innerHTML =
    sideMenu() +
    `<div class="opBody">${opHeader()}<div class="opContent">${page === 0 ? cards() + `<div class="opGrid">${mapCard()}${dispatchPanel()}</div>` : page === 1 ? mapCard() : page === 6 ? reportView() : page === 7 ? settingsView() : tableView()}</div></div>`;
  if ($("opSearch"))
    $("opSearch").oninput = (e) => {
      ops.search = e.target.value;
      $("records").innerHTML = displayTable();
    };
  if (page < 2) setupFleet();
}
function navigate(page, scope = 0) {
  ops.page = page;
  ops.scope = scope;
  ops.search = "";
  closeModal();
  render();
  window.scrollTo(0, 0);
}
function assignDialog(id) {
  const j = db.jobs.find((j) => j.id === id);
  if (!j || closed(j)) return;
  const riders = candidates(j);
  show(
    "Assign rider",
    summary(j) +
      `<small>Booking #${id} · ${j.geo ? "Available profiles" : "Nearest free " + vnames[j.v].toLowerCase() + " riders first"}</small>` +
      riders
        .map((r) =>
          opBtn(
            "offer:" + id + ":" + r.id,
            `<div class="between" style="width:100%">${who(r)}${badge(j.geo ? "Available" : r.min + " min")}${I("chevron-right")}</div>`,
            "tile",
          ),
        )
        .join("") +
      (riders.length
        ? ""
        : '<p class="hint">No matching riders are free.</p>') +
      opBtn("nav:3", "Manage riders", "text"),
  );
}
function layerDialog() {
  show(
    "Map layers",
    `<p class="sub">Local simulation only. Google pin bookings are listed in dispatch, not plotted on fictional streets.</p>` +
      [
        ["heat", "Pickup demand"],
        ["lines", "Selected route"],
        ["labels", "Place names"],
      ]
        .map(
          ([key, label]) =>
            `<label class="between box">${label}<input type="checkbox" data-layer="${key}" ${ops[key] ? "checked" : ""}></label>`,
        )
        .join("") +
      btn("close", "Done", "primary"),
  );
  modal.querySelectorAll("[data-layer]").forEach(
    (el) =>
      (el.onchange = () => {
        ops[el.dataset.layer] = el.checked;
        drawFleet();
      }),
  );
}
function riderDialog(n) {
  const r = db.riders[n],
    j = workFor(r),
    matches = waiting().filter((q) => q.v === r.v);
  const available =
    free(r) && matches.length
      ? `<h3>Offer a waiting job</h3><small>Choose a booking to send it to ${esc(r.name)}.</small>` +
        matches
          .map((t) =>
            opBtn(
              "offer:" + t.id + ":" + n,
              `<small>#${t.id} · ${services[t.s]} · ${money(t.fare)}</small><b>${displayStop(t, "a")} → ${displayStop(t, "b")}</b>`,
              "tile",
            ),
          )
          .join("")
      : "";
  show(
    "Rider details",
    who(r) +
      `<p>${statusOf(r)} · ${pname(r.base)}</p>` +
      (j
        ? tile(j)
        : available +
          btn("duty:" + n, r.online ? "Set off duty" : "Set on duty")) +
      btn("rider:" + n, "Open rider workspace", "primary"),
  );
}
function commandClick(k, x, y) {
  let n = Number(x);
  switch (k) {
    case "nav":
      return navigate(n);
    case "menu":
      return show(
        "Admin menu",
        menu
          .map((s, i) => opBtn("nav:" + i, I(symbols[i]) + s, "secondary"))
          .join("") + btn("spot-edit", I("sparkles")+" Edit Spotlight", "secondary") + opBtn("switch", "Switch role", "primary"),
      );
    case "switch":
      return show(
        "Switch workspace",
        `<p class="sub">All roles use the same local bookings.</p>` +
          tabs(roles, 2, "role", ["user-round", "bike", "layout-dashboard"]) +
          btn("spot-edit", I("sparkles")+" Edit Spotlight", "secondary") +
          opBtn("nav:7", I("settings") + " Settings", "secondary") +
          btn("network", I("wifi") + " Internet & maps", "secondary"),
      );
    case "city":
      return show(
        "Rahim Yar Khan",
        '<p class="hint">Punjab, Pakistan · PKR · UTC+5</p><p>The fleet map uses simulated streets and rider positions. Choose Google Maps in the customer workspace for real pickup and drop-off pins.</p>' +
          opBtn("google", "Customer map", "primary") +
          opBtn("nav:1", "View fleet map", "secondary"),
      );
    case "alerts":
      return show(
        "Needs attention",
        waiting().map(attentionItem).join("") ||
          "<p>All bookings have been handled.</p>",
      );
    case "google":
      go(0);
      return mapChoice();
    case "assign":
      return assignDialog(n);
    case "offer":
      if (
        !db.jobs.some((j) => j.id === n && !closed(j) && j.r == null) ||
        !db.riders[Number(y)] ||
        !free(db.riders[Number(y)])
      )
        return toast("No longer available");
      active = n;
      ops.quickAssign = true;
      change("assign", Number(y));
      ops.quickAssign = false;
      return;
    case "list":
      return navigate(n === 3 ? 3 : n === 2 ? 5 : 2, [0, 5, 6, 1, 1, 2][n]);
    case "scope":
      ops.scope = n;
      return render();
    case "customer": {
      let j = db.jobs.find((j) => j.id === n);
      return show(
        esc(j.name),
        list(db.jobs.filter((k) => j.name === k.name && j.phone === k.phone)),
      );
    }
    case "layers":
      return layerDialog();
    case "full":
      return navigate(ops.page === 1 ? 0 : 1);
    case "in":
    case "out":
      ops.zoom = Math.min(
        3.5,
        Math.max(0.7, ops.zoom * (k === "in" ? 1.25 : 0.8)),
      );
      return drawFleet();
    case "recenter":
      ops.zoom = 1;
      ops.x = ops.y = 0;
      return drawFleet();
    case "focus":
      if (workFor(db.riders[n])?.geo)
        return click("open", workFor(db.riders[n]).id);
      ops.vehicle = -1;
      ops.selected = n;
      ops.zoom = 1;
      ops.x = ops.y = 0;
      return navigate(1);
    case "hide":
      ops.selected = null;
      return drawFleet();
    case "riderInfo":
      return riderDialog(n);
    case "seed":
      seedFleet();
      save();
      ops.selected = 0;
      return navigate(0);
    case "remove":
      return show(
        "Remove sample bookings?",
        "<p>Only automatically generated bookings and their history will be removed. Rider profiles and your own requests stay.</p>" +
          opBtn("purge", "Remove sample bookings", "primary") +
          btn("close", "Cancel"),
      );
    case "purge":
      db.jobs = db.jobs.filter((j) => !j.sample);
      save();
      ops.selected = null;
      return navigate(0);
  }
}
function disconnectFleet() {
  ops.observer?.disconnect();
  ops.observer = null;
  cancelAnimationFrame(ops.frame);
  ops.frame = null;
  clearInterval(ops.tick);
}
function setupFleet() {
  let cv = $("fleet");
  let drag = null;
  ops.observer = new ResizeObserver(() => drawFleet());
  ops.observer.observe(cv);
  $("opVehicle").onchange = (e) => {
    ops.vehicle = Number(e.target.value);
    ops.selected = null;
    drawFleet();
  };
  cv.onpointerdown = (e) => {
    cv.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, ops.x, ops.y];
  };
  cv.onpointermove = (e) => {
    if (!drag) return;
    let { width: w, height: h } = cv.getBoundingClientRect();
    ops.x = Math.max(-w, Math.min(w, drag[2] + e.clientX - drag[0]));
    ops.y = Math.max(-h, Math.min(h, drag[3] + e.clientY - drag[1]));
    if (!ops.frame)
      ops.frame = requestAnimationFrame(() => {
        ops.frame = null;
        drawFleet();
      });
  };
  cv.onpointercancel = () => (drag = null);
  cv.onpointerup = (e) => {
    if (!drag) return;
    let click = Math.hypot(e.clientX - drag[0], e.clientY - drag[1]) < 6;
    drag = null;
    if (!click) return;
    let r = cv.getBoundingClientRect(),
      p = [e.clientX - r.left, e.clientY - r.top],
      m = ops.markers
        .map((a) => [a.id, dist(a.pos, p)])
        .sort((a, b) => a[1] - b[1])[0];
    const cluster = ops.markers.find((o) => o.id === -1 && dist(o.pos, p) < 15);
    if (cluster) {
      const newZoom = Math.min(3.5, ops.zoom * 1.65);
      ops.x = ((cv.clientWidth / 2 - p[0] + ops.x) * newZoom) / ops.zoom;
      ops.y = ((cv.clientHeight / 2 - p[1] + ops.y) * newZoom) / ops.zoom;
      ops.zoom = newZoom;
      ops.selected = null;
    } else ops.selected = m && m[1] < 23 ? m[0] : null;
    drawFleet();
  };
  ops.tick = setInterval(() => {
    if ($("fleet") && !document.hidden && !modal.open) {
      let d = document.querySelector(".dispatchPanel");
      if (d) d.outerHTML = dispatchPanel();
    }
  }, 30000);
  drawFleet();
  document.fonts.ready.then(drawFleet);
}
function drawFleet() {
  let cv = $("fleet");
  if (!cv || $("command").hidden) return;
  let w = cv.clientWidth,
    h = cv.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  cv.width = w * ratio;
  cv.height = h * ratio;
  const c = cv.getContext("2d");
  let scale = Math.min(w / 1020, h / 825) * ops.zoom,
    tx = w / 2 - 495 * scale + ops.x,
    ty = h / 2 - 434 * scale + ops.y;
  baseMap(cv, scale, tx, ty, ratio);
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.lineJoin = "round";
  c.lineCap = "round";
  c.textAlign = "center";
  c.textBaseline = "middle";
  const xy = (p) => [tx + scale * p[0], ty + scale * p[1]];
  const jobs = liveJobs().filter(
    (j) => !j.geo && (ops.vehicle < 0 || ops.vehicle === j.v),
  );
  const riders = db.riders.filter(
    (r) => (ops.vehicle < 0 || ops.vehicle === r.v) && !workFor(r)?.geo,
  );
  let selected = riders.find((r) => r.id === ops.selected),
    j = selected && workFor(selected);
  function dot(x, y, r, col, outline, th = 2) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = col;
    c.fill();
    if (outline) {
      c.strokeStyle = outline;
      c.lineWidth = th;
      c.stroke();
    }
  }
  function poly(path, color, width) {
    c.beginPath();
    path.forEach((p, i) => {
      let [x, y] = xy(p);
      if (!i) c.moveTo(x, y);
      else c.lineTo(x, y);
    });
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  if (ops.heat) {
    let heat = {};
    for (let job of jobs) heat[job.a] = (heat[job.a] || 0) + 1;
    for (let k of Object.keys(heat)) {
      let [x, y] = xy(points[k]),
        size = (heat[k] * 16 + 35) * Math.min(1.4, scale + 0.35);
      let gradient = c.createRadialGradient(x, y, 0, x, y, size);
      gradient.addColorStop(0, "#ff9c3580");
      gradient.addColorStop(0.5, "#ffb84c40");
      gradient.addColorStop(1, "#ffba4000");
      dot(x, y, size, gradient);
    }
  }
  const placed = [];
  function label(t, x, y, sz = 12, col = "#414a40") {
    c.font = `650 ${sz}px DM`;
    c.strokeStyle = "#fffffff0";
    c.lineWidth = 3.5;
    c.strokeText(t, x, y);
    c.fillStyle = col;
    c.fillText(t, x, y);
  }
  if (ops.labels) {
    for (let k of [3, 9, 11, 5, 8, 13, 1, 2, 4, 6, 7, 14, 10, 15, 16, 0, 12]) {
      const [x, y] = xy(points[k]);
      if (
        (j && (j.a === k || j.b === k)) ||
        placed.some((p) => Math.abs(x - p[0]) < 100 && Math.abs(y - p[1]) < 40)
      )
        continue;
      placed.push([x, y]);
      label(pname(k), x, y - 21, w < 550 ? 10 : 12);
    }
    label("Rahim Yar Khan", ...xy([548, 661]), w < 550 ? 13 : 16, "#2f392f");
  }
  function pin(p, t, color) {
    let [x, y] = xy(p);
    dot(x, y, 6, color, "white");
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x - 10, y - 15);
    c.lineTo(x + 10, y - 15);
    c.fillStyle = color;
    c.fill();
    dot(x, y - 21, 13, color, "white");
    c.fillStyle = "white";
    c.font = "bold 13px DM";
    c.fillText(t, x, y - 21);
  }
  if (ops.lines && j) {
    const secondary = jobs.find(
      (k) => k.r != null && k.id !== j.id && k.s !== j.s && k.r !== selected.id,
    );
    if (secondary) {
      let trace = route(secondary.a, secondary.b).p;
      poly(trace, "#ffffff", 6);
      poly(trace, "#ebaa33", 3.5);
      for (let p of [trace[0], trace.at(-1)])
        dot(...xy(p), 5, "#eba124", "white");
    }
    let road = route(j.a, j.b).p;
    let approach = route(selected.base, j.a).p;
    if (
      ["Offered", "On the way", "Accepted", "Counteroffer"].includes(j.status)
    ) {
      poly(approach, "white", 7);
      poly(approach, "#e5a524", 4);
    }
    poly(road, "#fff", 8);
    poly(road, "#008363", 4.8);
    pin(points[j.a], "A", "#00725a");
    pin(points[j.b], "B", "#e89b14");
  }
  ops.markers = [];
  function vehicleIcon(v, x, y, angle, sel, busy, off) {
    c.save();
    c.translate(x, y);
    if (sel) {
      dot(0, 0, 21, "#01764b22");
      dot(0, 0, 14, "#f9fffd", "#00805e", 2);
    }
    c.rotate(angle);
    let s = w < 500 ? 0.8 : 1;
    c.scale(s, s);
    c.shadowColor = "#0005";
    c.shadowBlur = 4;
    c.shadowOffsetY = 2;
    function rect(x, y, w, h, f, r = 1.5) {
      c.fillStyle = f;
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
    }
    if (v === 0) {
      rect(-11, -2, 22, 4, "#172928");
      rect(-6, -3.6, 10, 7.2, "#465a5c");
      c.shadowColor = "transparent";
      rect(4, -6, 1.7, 12, "#203330");
      dot(0, 0, 3.4, off ? "#8c9596" : busy ? "#e7911d" : "#0b7750", "#fff", 1);
      rect(6, -2, 3, 4, "#cedcda");
    } else {
      rect(-12, -6, 24, 12, v === 1 ? "white" : "#208047", 4);
      c.shadowColor = "transparent";
      rect(-9, -5, 15, 10, "#263534", 2);
      rect(-6, -4.6, 9, 9.2, v === 1 ? "#fafafa" : "#ffbc29", 1);
      rect(-12, -4, 2, 2, "#db7553");
      rect(-12, 2, 2, 2, "#db7553");
      if (v === 2) rect(7, -4, 5, 8, "#e7b01b");
    }
    c.restore();
    if (!sel && v !== 0)
      dot(
        x + 8,
        y - 7,
        3.8,
        off ? "#8c9596" : busy ? "#eba626" : "#199965",
        "white",
        1.3,
      );
  }
  let selectedPos = null,
    clusters = [];
  for (let r of riders.sort(
    (a, b) => Number(a.id === ops.selected) - Number(b.id === ops.selected),
  )) {
    const task = workFor(r);
    let p;
    if (task) {
      let before = [
          "Accepted",
          "Offered",
          "Counteroffer",
          "On the way",
        ].includes(task.status),
        part = before ? route(r.base, task.a) : route(task.a, task.b);
      let f =
        {
          "At pickup": 0,
          "Picked up": 0.06,
          Offered: 0,
          Counteroffer: 0,
          "On trip": 0.57,
          "In transit": 0.55,
          "Out for delivery": 0.81,
          "On the way": 0.62,
          Accepted: 0.19,
        }[task.status] ?? 0;
      p = along(part.p, f);
    } else {
      let links = roads.filter((e) => e.includes(r.base)),
        road = links[r.id % links.length];
      p = along(
        edge(r.base, road[0] === r.base ? road[1] : road[0]),
        0.08 + ((r.id * 7) % 11) * 0.065,
      );
    }
    let [x, y] = xy(p);
    if (r !== selected && !task && r.online && ops.zoom < 3.5) {
      let group = clusters.find(
        (t) => dist(t.pos, [x, y]) < (ops.zoom > 1.3 ? 18 : 44),
      );
      if (group) {
        group.count++;
        continue;
      }
      clusters.push({ pos: [x, y], count: 1 });
    }
    for (
      let i = 0;
      i < 7 && ops.markers.some((o) => dist(o.pos, [x, y]) < 21);
      i++
    ) {
      x += 15 * Math.cos(i * 1.8);
      y += 17 * Math.sin(i * 1.8);
    }
    ops.markers.push({ id: r.id, pos: [x, y] });
    vehicleIcon(r.v, x, y, p[2], r === selected, !!task, !r.online);
    if (r === selected) selectedPos = [x, y];
  }
  for (let q of clusters.filter((c) => c.count > 1 && ops.zoom < 3.5)) {
    if (selectedPos && dist(selectedPos, q.pos) < 27) continue;
    dot(...q.pos, 12, "#37985f", "white", 2);
    c.fillStyle = "white";
    c.font = "bold 12px DM";
    c.fillText(String(q.count), ...q.pos);
    ops.markers.unshift({ id: -1, pos: q.pos });
  }
  const pop = $("fleetFocus");
  pop.innerHTML = "";
  if (!selectedPos) return;
  let [x, y] = selectedPos;
  if (x < 0 || x > w || y < 0 || y > h) return;
  let before =
    j &&
    ["Accepted", "Offered", "On the way", "Counteroffer"].includes(j.status);
  let delay = j
    ? eta(
        (before ? route(selected.base, j.a) : route(j.a, j.b)).km *
          (before ? 0.38 : 0.43),
        j.v,
      )
    : 0;
  const st = j ? j.status : selected.online ? "Available" : "Offline";
  pop.innerHTML = `<div class="fleetBubble">${opBtn("hide", I("x"), "popExit", 'aria-label="Hide rider"')}${opBtn("riderInfo:" + selected.id, `${staffPic(selected)}<span><b>${esc(selected.name)}</b><small>${vnames[selected.v]} · ${esc(selected.plate)}</small></span>`, "popProfile")}${j ? btn("open:" + j.id, `<span>${st}</span> ${I("chevron-right")}`, "popStatus") : `<span class="popStatus">${st}</span>`}<small class="row">${I(j ? "clock-3" : "map-pin")}${j ? (["At pickup", "Offered", "Counteroffer"].includes(j.status) ? (j.status === "At pickup" ? "At pickup" : "Awaiting reply") : `ETA ${delay} min`) : pname(selected.base)}</small></div>`;
  const card = pop.firstChild,
    ww = card.offsetWidth,
    hh = card.offsetHeight;
  let left = Math.max(8, Math.min(w - ww - 8, x - ww * 0.3)),
    above = y > hh + 25;
  card.style.left = left + "px";
  card.style.top = (above ? y - hh - 22 : y + 22) + "px";
  card.classList.toggle("below", !above);
  card.style.setProperty(
    "--arrow",
    Math.max(14, Math.min(ww - 14, x - left)) + "px",
  );
}
