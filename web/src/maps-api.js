// Google Maps is opt-in. No credential is bundled or put in booking storage.
const geoUI = {
  map: null,
  canvas: null,
  markers: [],
  line: null,
  connected: false,
  phase: "idle",
  slot: "a",
  generation: 0,
  lastKey: "",
  error: "",
  request: false,
  quotes: new Map(),
  draftPins: { a: null, b: null },
  demoFare: null,
  liveFare: null,
};
const coord = (p) =>
  p
    ? `${Number(p.lat).toFixed(5)}, ${Number(p.lng).toFixed(5)}`
    : "Choose on map";
const pairKey = (p) => JSON.stringify([p?.a, p?.b]);
function quote(j) {
  return j.geo ? geoUI.quotes.get(pairKey(j.geo)) : null;
}
function kmFor(j) {
  return j.geo ? quote(j)?.km : route(j.a, j.b).km;
}
function labelFor(j, k) {
  return j.geo ? coord(j.geo[k]) : pname(j[k]);
}
function mapChoice() {
  if (geoUI.connected) {
    setMap(true);
    return;
  }
  if (geoUI.phase === "loading") return toast("Connecting to Google Maps…");
  if (geoUI.phase === "failed")
    return show(
      "Maps unavailable",
      `<div class="hint">Check your connection, billing, website restrictions and Maps JavaScript API. Reload to use a different key. Saved bookings stay local.</div>${btn("reload", "Reload page", "primary")}${btn("reference", "Use reference map")}${btn("demo", "Demo map", "text")}`,
    );
  const site = location.protocol.startsWith("http")
    ? esc(location.origin) + "/*"
    : "Open via localhost or HTTPS for website restrictions.";
  show(
    "Connect Google Maps",
    `<p class="sub">Set pickup and drop-off pins in Rahim Yar Khan. Use Routes API for optional driving estimates.</p>
    <form class="stack" id="connect" autocomplete="off"><label class="field">Google Maps browser key<input required type="password" id="browserKey" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste a restricted browser key"></label>
    <small>Use a new key restricted to your website and enabled APIs. The browser sends it to Google. It is not saved in the app. Billing may apply.</small>
    <div class="hint">Website restriction<br><code>${site}</code></div>
    <button class="primary">${I("map-pin")} Connect for this session</button></form>
    ${btn("reference", "View reference map without key")}`,
  );
  $("connect").onsubmit = (e) => {
    e.preventDefault();
    const field = $("browserKey"),
      token = field.value.trim();
    if (!/^[a-zA-Z0-9_-]{20,128}$/.test(token)) {
      field.setCustomValidity("Check the key format.");
      field.reportValidity();
      field.oninput = () => field.setCustomValidity("");
      return;
    }
    field.value = "";
    closeModal();
    loadMaps(token);
  };
}
function loadMaps(token) {
  geoUI.phase = "loading";
  setMap(true);
  const s = document.createElement("script");
  s.async = true;
  s.referrerPolicy = "strict-origin-when-cross-origin";
  let timeout = setTimeout(failed, 22000);
  function failed() {
    clearTimeout(timeout);
    s.remove();
    geoUI.generation++;
    geoUI.request = false;
    geoUI.phase = "failed";
    geoUI.connected = false;
    if (onlineView) {
      setMap(false);
      mapChoice();
    }
  }
  window.gm_authFailure = failed;
  window.muyassarMapsReady = async () => {
    s.remove();
    if (geoUI.phase !== "loading") return;
    try {
      const maps = window.google.maps;
      const [{ Map: MapClass }, { AdvancedMarkerElement }] = await Promise.all([
        maps.importLibrary("maps"),
        maps.importLibrary("marker"),
      ]);
      if (geoUI.phase !== "loading") return;
      geoUI.Marker = AdvancedMarkerElement;
      const c = document.createElement("div");
      c.id = "liveMap";
      geoUI.canvas = c;
      if (onlineView) $("onlineArea").replaceChildren(c);
      geoUI.map = new MapClass(c, {
        mapId: "DEMO_MAP_ID",
        center: { lat: 28.42624, lng: 70.3066775 },
        zoom: 14,
        streetViewControl: false,
        mapTypeControl: false,
        fullscreenControl: true,
        clickableIcons: false,
        gestureHandling: "greedy",
      });
      geoUI.map.addListener("click", (e) => {
        if (e.latLng && onlineView && !active && role === 0)
          placePin(e.latLng.toJSON());
      });
      clearTimeout(timeout);
      if (geoUI.phase !== "loading") return;
      geoUI.phase = "ready";
      geoUI.connected = true;
      if (onlineView) setMap(true);
    } catch {
      failed();
    }
  };
  s.onerror = failed;
  const url = new URL("https://maps.googleapis.com/maps/api/js");
  url.search = new URLSearchParams({
    key: token,
    callback: "muyassarMapsReady",
    loading: "async",
    v: "weekly",
    region: "PK",
    language: "en",
  });
  s.src = url.href;
  document.head.append(s);
}
function editPin(k) {
  geoUI.slot = k;
  refreshGoogle();
  if (innerWidth <= 850) window.scrollTo(0, 0);
}
function placePin(p) {
  if (!draft.geo || active || role !== 0 || !onlineView || !geoUI.connected)
    return;
  const k = geoUI.slot,
    other = k === "a" ? "b" : "a",
    q = draft.geo[other];
  if (q && Math.hypot(q.lat - p.lat, q.lng - p.lng) < 0.0001)
    return toast("Choose two different locations.");
  geoUI.generation++;
  geoUI.request = false;
  geoUI.error = "";
  draft.geo = geoUI.draftPins = {
    ...draft.geo,
    [k]: { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) },
  };
  geoUI.slot = other;
  render();
}
function locatePickup() {
  if (!navigator.geolocation || !window.isSecureContext)
    return toast("Location requires HTTPS or localhost. Tap the map instead.");
  const old = geoUI.generation;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (
        !onlineView ||
        role !== 0 ||
        active ||
        !draft.geo ||
        old !== geoUI.generation
      )
        return;
      const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      geoUI.slot = "a";
      placePin(p);
      geoUI.map.panTo(p);
    },
    () => toast("Location unavailable. Tap the map to set pickup."),
    { timeout: 9000, maximumAge: 30000 },
  );
}
function clearPins() {
  geoUI.generation++;
  geoUI.request = false;
  geoUI.error = "";
  geoUI.slot = "a";
  draft.fare = null;
  draft.geo = geoUI.draftPins = { a: null, b: null };
  render();
}
function fitPins(p, pts) {
  const bounds = new window.google.maps.LatLngBounds();
  bounds.extend(p.a);
  bounds.extend(p.b);
  if (pts) pts.forEach((x) => bounds.extend(x));
  geoUI.map.fitBounds(bounds, 42);
}
function refreshGoogle() {
  if (!onlineView || !geoUI.connected || !$("pinBar")) return;
  const j = job() || (!role ? draft : null),
    edit = !active && !role,
    p = j?.geo;
  const bar = $("pinBar"),
    m = geoUI.map;
  const key = pairKey(p) + ":" + (j?.id || 0) + ":" + !!(j && quote(j));
  if (geoUI.lastKey !== key) {
    geoUI.lastKey = key;
    geoUI.markers.forEach((x) => (x.map = null));
    geoUI.markers = [];
    geoUI.line?.setMap(null);
    geoUI.line = null;
    for (const k of ["a", "b"])
      if (p?.[k]) {
        const dot = document.createElement("div");
        dot.className = "livePin " + k;
        dot.textContent = k.toUpperCase();
        const marker = new geoUI.Marker({
          map: m,
          position: p[k],
          title: k === "a" ? "Pickup" : "Drop-off",
          gmpDraggable: edit,
        });
        marker.append(dot);
        if (edit)
          marker.addListener("dragend", (e) => {
            geoUI.slot = k;
            placePin(e.latLng.toJSON());
            geoUI.lastKey = "";
            refreshGoogle();
          });
        geoUI.markers.push(marker);
      }
    if (p?.a && p?.b) {
      const q = quote(j);
      if (q?.path?.length)
        geoUI.line = new window.google.maps.Polyline({
          map: m,
          path: q.path,
          strokeColor: "#00674f",
          strokeWeight: 6,
        });
      fitPins(p, q?.path);
    } else if (p?.a || p?.b) m.panTo(p.a || p.b);
  }
  if (!p) {
    bar.innerHTML =
      "<small>Reference view · Open a pin booking to show its stops.</small>";
    return;
  }
  const q = quote(j),
    ready = p.a && p.b;
  bar.innerHTML = `<div class="between">${edit ? `<div class="chips">${btn("live:a", "A · Pickup", geoUI.slot === "a" ? "on" : "")}${btn("live:b", "B · Drop-off", geoUI.slot === "b" ? "on" : "")}</div>${ico("locate", "locate-fixed", "Use my location as pickup")}${btn("clearPins", "Clear", "text")}` : "<b>A · Pickup &nbsp; → &nbsp; B · Drop-off</b>"}</div>
  <div class="between"><small>${q ? `${q.km.toFixed(1)} km · ${q.minutes} min by car` : geoUI.request ? "Calculating driving route…" : geoUI.error || (!ready ? "Tap the map to set " + (geoUI.slot === "a" ? "pickup" : "drop-off") + "." : edit ? "Use road distance or offer a fare manually." : "View the driving estimate.")}</small>${ready && !q ? btn("calculate", geoUI.error ? "Retry" : "Get route", "routebtn", geoUI.request ? "disabled" : "") : ""}</div>`;
}
async function calculate() {
  const j = job() || draft,
    p = j.geo;
  if (!p?.a || !p?.b || geoUI.request || !onlineView || !geoUI.connected)
    return;
  const epoch = ++geoUI.generation;
  geoUI.request = true;
  geoUI.error = "";
  refreshGoogle();
  let watchdog;
  try {
    const request = async () => {
      const { Route } = await window.google.maps.importLibrary("routes");
      const result = await Route.computeRoutes({
        origin: p.a,
        destination: p.b,
        travelMode: "DRIVING",
        fields: ["distanceMeters", "durationMillis", "path"],
      });
      return result.routes?.[0];
    };
    const r = await Promise.race([
      request(),
      new Promise((_, reject) => {
        watchdog = setTimeout(reject, 18000);
      }),
    ]);
    if (epoch !== geoUI.generation) return;
    if (!r || !r.distanceMeters || !Number.isFinite(r.durationMillis))
      throw Error();
    geoUI.quotes.set(pairKey(p), {
      km: r.distanceMeters / 1000,
      minutes: Math.max(1, Math.ceil(r.durationMillis / 60000)),
      path: r.path,
    });
  } catch {
    if (epoch === geoUI.generation)
      geoUI.error = "Route unavailable. Check Routes API, billing or pins.";
  } finally {
    clearTimeout(watchdog);
    if (epoch === geoUI.generation) {
      geoUI.request = false;
      render();
    }
  }
}
function drawOnline() {
  const host = $("onlineArea");
  if (geoUI.connected) {
    host.replaceChildren(geoUI.canvas);
    const bar = document.createElement("div");
    bar.id = "pinBar";
    host.append(bar);
    geoUI.lastKey = "";
    refreshGoogle();
  } else if (geoUI.phase === "loading")
    host.innerHTML = '<div class="hint">Connecting to Google Maps…</div>';
  else
    host.innerHTML = `<iframe id="gframe" title="Rahim Yar Khan reference" src="${mapURL}" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe><div class="gfoot between"><span>Reference only · bookings use demo stops</span>${btn("google", "Connect API", "text")}</div>`;
}
