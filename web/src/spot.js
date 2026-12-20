const spotKey = "muyassar.spot.1",
  spotDefault = {
    title: "Every journey matters.",
    body: "Ride safe, arrive happy.",
    picture: "",
    enabled: true,
    sponsored: false,
    hidden: [],
  };
let spot = { ...spotDefault };
try {
  const s = JSON.parse(localStorage.getItem(spotKey));
  if (
    s &&
    typeof s.title === "string" &&
    typeof s.body === "string" &&
    Array.isArray(s.hidden) &&
    (!s.picture || /^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(s.picture))
  )
    spot = s;
} catch {}
function spotId(r) {
  return r === 0 ? "customer" : "rider" + rider;
}
function spotCard(r, s = spot) {
  const preview = r === -1;
  if (!preview && (!s.enabled || s.hidden.includes(spotId(r)))) return "";
  return `<section class="spotTile" aria-label="Muyassar Spotlight"><div class="spotCap">${I("sparkles")} ${s.sponsored ? "Sponsored" : "Muyassar Spotlight"}</div>${preview ? "" : ico("spot-hide", "x", "Dismiss Spotlight")}<div class="spotRow"><div class="spotCopy"><div dir="auto">${esc(s.title)}</div><p dir="auto">${esc(s.body)}</p></div><img alt="" class="${s.picture ? "spotPhoto" : ""}" src="${s.picture || "@sunset@"}"></div></section>`;
}
function keepSpot(s) {
  let saved = true;
  try {
    localStorage.setItem(spotKey, JSON.stringify(s));
  } catch {
    saved = false;
  }
  spot = s;
  return saved;
}
function dismissSpot() {
  keepSpot({ ...spot, hidden: [...spot.hidden, spotId(role)] });
  document.querySelector("#panel .spotTile")?.remove();
}
function editSpot() {
  if (role !== 2) return;
  const d = { ...spot, hidden: [] };
  show(
    "Edit Spotlight",
    `<div id="spotLook"></div><div class="spotTools"><button type="button" id="spotPick" class="secondary">Choose picture</button><button type="button" id="spotReset" class="text">Use original</button><input type="file" hidden id="spotFile" accept="image/jpeg,image/webp,image/png"></div><small id="spotInfo" role="status">JPG, PNG or WebP · Up to 8 MB. Square photos work best.</small><label class="field">Headline<input id="spotTitle" maxlength="55" dir="auto" value="${esc(d.title)}"></label><label class="field">Message<textarea id="spotBody" rows="2" dir="auto" maxlength="130">${esc(d.body)}</textarea></label><div class="spotFlags"><label><input type="checkbox" id="spotOn" ${d.enabled ? "checked" : ""}>Show on both screens</label><label><input type="checkbox" id="spotAd" ${d.sponsored ? "checked" : ""}>Sponsored</label></div><small>For Customer and idle Rider profiles on this device. Publishing shows the card again after dismissal.</small><button type="button" class="primary" id="spotPublish">Publish Spotlight</button>`,
  );
  const get = (id) => document.getElementById("spot" + id),
    pub = get("Publish"),
    file = get("File"),
    info = get("Info"),
    pick = get("Pick");
  let busy = false;
  function preview() {
    d.title = get("Title").value.trim();
    d.body = get("Body").value.trim();
    d.sponsored = get("Ad").checked;
    d.enabled = get("On").checked;
    get("Look").innerHTML = spotCard(-1, d);
    pub.textContent = d.enabled ? "Publish Spotlight" : "Hide Spotlight";
    pub.disabled = busy || (d.enabled && !d.title && !d.body);
  }
  for (const k of ["Title", "Body", "Ad", "On"]) get(k).oninput = preview;
  get("Reset").onclick = () => {
    d.picture = "";
    info.textContent = "Original artwork selected.";
    preview();
  };
  pick.onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files[0];
    file.value = "";
    if (!f) return;
    if (f.size > 8388608 || !/^image\/(png|jpeg|webp)$/.test(f.type)) {
      info.textContent = "Choose a valid JPG, PNG or WebP up to 8 MB.";
      return;
    }
    busy = true;
    get("Reset").disabled = pick.disabled = true;
    preview();
    info.textContent = "Preparing picture…";
    try {
      const data = await new Promise((ok, no) => {
        let reader = new FileReader();
        reader.onload = () => ok(reader.result);
        reader.onerror = no;
        reader.readAsDataURL(f);
      });
      const im = new Image();
      im.src = data;
      await im.decode();
      const scale = Math.min(
        1,
        640 / Math.max(im.naturalWidth, im.naturalHeight),
      );
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(im.naturalWidth * scale));
      c.height = Math.max(1, Math.round(im.naturalHeight * scale));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#f7f4e6";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(im, 0, 0, c.width, c.height);
      const out = c.toDataURL("image/jpeg", 0.86);
      if (!out.startsWith("data:image/jpeg;")) throw Error();
      d.picture = out;
      info.textContent = "Picture ready. Publish to apply your changes.";
    } catch {
      info.textContent = "Cannot read this picture. Try a smaller JPG or PNG.";
    } finally {
      if (file.isConnected) {
        busy = false;
        get("Reset").disabled = pick.disabled = false;
        preview();
      }
    }
  };
  pub.onclick = () => {
    if (pub.disabled) return;
    const saved = keepSpot(d);
    closeModal();
    render();
    toast(
      !saved
        ? "Session only: storage unavailable"
        : d.enabled
          ? "Spotlight published on this device"
          : "Spotlight hidden on both screens",
    );
  };
  preview();
}
