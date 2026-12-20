const $ = (id) => document.getElementById(id),
  I = (k) => icons[k] || "",
  vnames = ["Bike", "Car", "Rickshaw"],
  rates = [30, 65, 46],
  speed = [24, 20, 16],
  fee = (km, v) => 10 * Math.round((65 + km * rates[v]) / 10),
  eta = (km, v) => Math.ceil((km * 60) / speed[v]);
const points = [
  [72, 185, "Abu Dhabi Road"],
  [262, 115, "College Chowk"],
  [481, 159, "City Hospital"],
  [711, 214, "City Park"],
  [915, 97, "Airport"],
  [101, 367, "Bus Stand"],
  [284, 295, "Sadiq Bazaar"],
  [414, 388, "Shahi Road"],
  [575, 324, "Central Mall"],
  [846, 374, "Model Town"],
  [42, 633, "Gulshan Park"],
  [248, 561, "Railway Station"],
  [447, 500, "Fawara Chowk"],
  [657, 536, "Stadium"],
  [887, 602, "University"],
  [379, 743, "Satellite Town"],
  [740, 730, "Canal View"],
];
const roads = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 1],
  [6, 7],
  [7, 8],
  [8, 3],
  [3, 9],
  [4, 9],
  [9, 14],
  [14, 13],
  [13, 16],
  [13, 12],
  [12, 7],
  [11, 12],
  [11, 10],
  [10, 5],
  [15, 11],
  [15, 16],
  [15, 12],
  [8, 9],
  [8, 13],
  [2, 8],
  [5, 11],
  [2, 6],
  [16, 14],
];
const bends = {
  "3-8": [
    [643, 233],
    [545, 266],
    [566, 298],
  ],
  "11-12": [
    [319, 539],
    [358, 526],
    [392, 517],
  ],
  "7-8": [
    [455, 373],
    [501, 351],
  ],
  "12-13": [
    [547, 481],
    [583, 529],
  ],
  "8-9": [
    [685, 294],
    [745, 337],
  ],
  "1-6": [
    [293, 198],
    [263, 224],
  ],
  "0-1": [[158, 164]],
  "5-10": [[23, 489]],
  "9-14": [[815, 485]],
  "8-13": [
    [602, 404],
    [629, 423],
  ],
  "13-14": [[790, 549]],
  "2-3": [
    [557, 133],
    [627, 136],
  ],
};
const edge = (i, j) => {
    const z = [
      points[i],
      ...(bends[Math.min(i, j) + "-" + Math.max(i, j)] || []),
      points[j],
    ];
    if (i > j) z.splice(1, z.length - 2, ...z.slice(1, -1).reverse());
    return z;
  },
  dist = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]),
  lengthOf = (l) => l.slice(1).reduce((s, p, i) => s + dist(l[i], p), 0);
function route(start, end) {
  const d = points.map(() => Infinity),
    prev = [],
    left = new Set(points.keys());
  d[start] = 0;
  while (left.size) {
    let a = [...left].sort((a, b) => d[a] - d[b])[0];
    left.delete(a);
    if (a === end) break;
    for (let [i, j] of roads) {
      if (i != a && j != a) continue;
      let b = i == a ? j : i,
        n = d[a] + lengthOf(edge(a, b));
      if (n < d[b]) {
        d[b] = n;
        prev[b] = a;
      }
    }
  }
  let p = [points[end]];
  while (end !== start) {
    p.unshift(...edge(prev[end], end).slice(0, -1));
    end = prev[end];
  }
  return { p, km: lengthOf(p) / 150 };
}
function along(path, f) {
  let l = lengthOf(path) * f;
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1],
      b = path[i],
      n = dist(a, b);
    if (l <= n)
      return [
        a[0] + ((b[0] - a[0]) * l) / n,
        a[1] + ((b[1] - a[1]) * l) / n,
        Math.atan2(b[1] - a[1], b[0] - a[0]),
      ];
    l -= n;
  }
  return [...path.at(-1).slice(0, 2), 0];
}
const cv = $("canvas"),
  ctx = cv.getContext("2d"),
  stage = $("stage");
let W,
  H,
  D,
  S,
  ox,
  oy,
  zoom = 1,
  dx = 0,
  dy = 0,
  view,
  paths,
  onlineView = false,
  bg = document.createElement("canvas"),
  hits = [];
function position() {
  let mobile = W <= 850,
    L =
      mobile || document.body.classList.contains("bigmap")
        ? 0
        : parseFloat(getComputedStyle($("panel")).width) +
          $("panel").offsetLeft * 2;
  let pts = paths.p.concat(view.approach?.p || []),
    xs = pts.map((a) => a[0]),
    ys = pts.map((a) => a[1]);
  let cx = (Math.min(...xs) + Math.max(...xs)) / 2,
    cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  let rw = Math.max(1, Math.max(...xs) - Math.min(...xs)),
    rh = Math.max(1, Math.max(...ys) - Math.min(...ys));
  S =
    Math.max(
      0.12,
      Math.min(
        (W - L - (mobile ? 110 : 188)) / rw,
        (H - (mobile ? 207 : 260)) / rh,
        Math.max((W - L) / 1120, H / 920) * 1.23,
        mobile ? 0.84 : 1.5,
      ),
    ) * zoom;
  ox = L + (W - L) / 2 - cx * S + dx - (mobile ? 8 : 0);
  oy = H * 0.51 - cy * S + dy + (mobile ? 17 : 12);
}
function resize() {
  let r = stage.getBoundingClientRect();
  W = r.width;
  H = r.height;
  D = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = bg.width = Math.round(W * D);
  cv.height = bg.height = Math.round(H * D);
  redraw();
}
function baseMap(surface = bg, S1 = S, ox1 = ox, oy1 = oy, D1 = D) {
  const c = surface.getContext("2d"),
    S = S1,
    ox = ox1,
    oy = oy1,
    D = D1;
  c.setTransform(D * S, 0, 0, D * S, ox * D, oy * D);
  c.fillStyle = "#ebece5";
  c.fillRect(-6000, -6000, 12000, 12000);
  c.lineJoin = "round";
  c.lineCap = "round";
  let seed = 3231;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function line(arr, stroke, w, fill) {
    c.beginPath();
    arr.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    if (fill) {
      c.closePath();
      c.fillStyle = fill;
      c.fill();
    }
    if (w) {
      c.lineWidth = w;
      c.strokeStyle = stroke;
      c.stroke();
    }
  }
  function blocks(x, y, angle, sx, sy) {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    for (let i = -26; i < 26; i++)
      for (let j = -27; j < 27; j++) {
        let X = i * sx,
          Y = j * sy;
        c.fillStyle = "#fafaf8";
        c.fillRect(X, Y, sx, 4 + (j % 4 == 0 ? 2 : 0));
        c.fillRect(X, Y, i % 3 ? 3 : 6, sy);
        c.fillStyle = rand() > 0.77 ? "#e3e6df" : "#e5e6de";
        for (let m = 0; m < 3; m++)
          for (let k = 0; k < 2; k++)
            if (rand() > 0.13)
              c.fillRect(
                X + 8 + (m * (sx - 10)) / 3,
                Y + 8 + (k * (sy - 10)) / 2,
                (sx - 14) / 3 - rand() * 6,
                (sy - 14) / 2 - rand() * 6,
              );
      }
    c.restore();
  }
  blocks(0, 0, -0.31, 78, 49);
  for (let [a, poly, x, y] of [
    [
      0.24,
      [
        [-1800, -1300],
        [190, -400],
        [293, 198],
        [101, 367],
        [23, 489],
        [-1800, 920],
      ],
      -370,
      30,
    ],
    [
      0.32,
      [
        [627, 136],
        [711, 214],
        [846, 374],
        [815, 485],
        [887, 602],
        [1900, 380],
        [1800, -700],
        [570, -780],
      ],
      1220,
      0,
    ],
    [
      -0.075,
      [
        [319, 539],
        [547, 481],
        [583, 529],
        [790, 549],
        [1110, 682],
        [1400, 1650],
        [390, 1300],
      ],
      800,
      905,
    ],
    [
      0.86,
      [
        [284, 295],
        [481, 159],
        [545, 266],
        [575, 324],
        [414, 388],
      ],
      360,
      210,
    ],
  ]) {
    c.save();
    line(poly, null, 0, "#ecede6");
    c.clip();
    blocks(x, y, a, 63, 44);
    c.restore();
  }
  for (let [x, y, w, h] of [
    [690, 105, 164, 95],
    [30, 547, 100, 98],
    [266, 357, 95, 56],
    [654, 557, 109, 63],
    [118, 11, 69, 103],
    [76, 206, 68, 54],
    [909, 265, 104, 68],
    [532, 657, 93, 48],
    [458, -13, 144, 65],
    [850, 631, 71, 70],
    [-140, 350, 178, 104],
    [982, 425, 59, 31],
    [344, 242, 42, 29],
  ]) {
    c.save();
    c.translate(x, y);
    c.rotate(-0.28);
    c.fillStyle = "#c6e5bc";
    c.beginPath();
    c.roundRect(0, 0, w, h, 8);
    c.fill();
    c.clip();
    for (let q = 0; q < (w * h) / 180; q++) {
      c.beginPath();
      c.arc(rand() * w, rand() * h, 2 + rand() * 4, 0, 7);
      c.fillStyle = "#90c98944";
      c.fill();
    }
    line(
      [
        [0, h * 0.6],
        [w * 0.5, h * 0.48],
        [w, 0],
      ],
      "#e9f4dc",
      3,
    );
    line(
      [
        [w * 0.5, 0],
        [w * 0.5, h],
      ],
      "#e9f4dc",
      2,
    );
    c.restore();
  }
  const canal = [
    [-1400, 1090],
    [-220, 912],
    [66, 803],
    [308, 833],
    [594, 758],
    [696, 688],
    [788, 661],
    [979, 509],
    [1095, 488],
    [1440, 215],
  ];
  line(canal, "#c2e8ba", 38);
  line(canal, "#9bd9f1", 24);
  const rail = [
    [-360, -800],
    [75, 115],
    [215, 465],
    [248, 561],
    [461, 996],
    [880, 1800],
  ];
  line(rail, "#c9c9bd", 7);
  line(rail, "#fff", 4);
  c.setLineDash([4, 5]);
  line(rail, "#a6aca3", 2);
  c.setLineDash([]);
  const ext = [
    [
      [-1400, 709],
      [101, 367],
    ],
    [
      [262, 115],
      [201, -110],
      [276, -670],
    ],
    [
      [481, 159],
      [399, -80],
      [462, -650],
    ],
    [
      [711, 214],
      [657, -34],
      [760, -560],
    ],
    [
      [915, 97],
      [1570, -70],
    ],
    [
      [846, 374],
      [1254, 217],
      [1700, 402],
    ],
    [
      [887, 602],
      [1800, 890],
    ],
    [
      [740, 730],
      [805, 1210],
    ],
    [
      [379, 743],
      [103, 1340],
    ],
    [
      [42, 633],
      [-1350, 1053],
    ],
    [
      [72, 185],
      [-1250, 66],
    ],
  ];
  const ways = [...roads.map((r) => edge(...r)), ...ext];
  for (const w of ways) line(w, "#d4d8cf", 14);
  for (const w of ways) line(w, "#fffefa", 11.5);
  for (const w of [
    [
      [72, 185],
      [158, 164],
      [262, 115],
      [481, 159],
      [557, 133],
      [627, 136],
      [711, 214],
      [915, 97],
    ],
    [
      [42, 633],
      [248, 561],
      [447, 500],
      [547, 481],
      [583, 529],
      [657, 536],
      [790, 549],
      [887, 602],
    ],
    [
      [846, 374],
      [815, 485],
      [887, 602],
    ],
  ])
    line(w, "#ffebbc", 8);
  for (let [x, y] of [
    [447, 500],
    [284, 295],
    [846, 374],
    [414, 388],
  ]) {
    c.beginPath();
    c.arc(x, y, 11, 0, 7);
    c.fillStyle = "white";
    c.fill();
    c.beginPath();
    c.arc(x, y, 6, 0, 7);
    c.fillStyle = "#bad6ac";
    c.fill();
  }
  function txt(
    t,
    x,
    y,
    size,
    color,
    angle = 0,
    weight = 600,
    halo = "#f6f7f2",
  ) {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    c.font = `${weight} ${size / S}px DM, sans-serif`;
    c.textAlign = "center";
    c.lineWidth = 3 / S;
    c.strokeStyle = halo;
    c.strokeText(t, 0, 0);
    c.fillStyle = color;
    c.fillText(t, 0, 0);
    c.restore();
  }
  if (S > 0.46)
    for (let [t, x, y, ang] of [
      ["Shahi Road", 355, 347, 0.61],
      ["Abu Dhabi Road", 373, 139, 0.195],
      ["Airport Road", 817, 156, -0.52],
      ["Canal Road", 774, 669, -0.35],
      ["College Road", 385, 230, -0.61],
      ["Model Town Road", 679, 541, 0.09],
      ["Bypass Road", 75, 498, -1.12],
      ["Hospital Road", 916, 421, -0.33],
      ["Station Road", 306, 660, 1.06],
    ])
      txt(t, x, y, Math.min(12, 9 + 2 * S), "#8c918b", ang, 550, "#fffffa");
  if (S > 0.48)
    for (let [t, x, y] of [
      ["S A D I Q   T O W N", 168, 241],
      ["G U L B E R G", 528, 578],
      ["B L O C K   B", 743, 422],
      ["S A T E L L I T E", 393, 810],
      ["C I T Y   C E N T R E", 469, 82],
      ["A B B A S I A", 100, 712],
      ["M O D E L   T O W N", 991, 200],
    ])
      txt(t, x, y, Math.min(14, 10 + 2 * S), "#929b93", 0, 650, "#eeefe9");
}
function xy(p) {
  return [ox + p[0] * S, oy + p[1] * S];
}
function redraw() {
  if (!view || !W) return;
  position();
  baseMap();
  paint();
}
function paint() {
  const c = ctx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(bg, 0, 0);
  c.setTransform(D, 0, 0, D, 0, 0);
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineJoin = "round";
  c.lineCap = "round";
  hits = [];
  let mobile = W <= 850;
  function disk(x, y, r, color, border, w = 2) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
    if (border) {
      c.lineWidth = w;
      c.strokeStyle = border;
      c.stroke();
    }
  }
  function drawPath(pts, col, w) {
    c.beginPath();
    pts.map(xy).forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.strokeStyle = col;
    c.lineWidth = w;
    c.stroke();
  }
  let path = paths.p;
  drawPath(path, "#ffffff", mobile ? 8 : 11);
  drawPath(path, "#00674f", mobile ? 5 : 7);
  drawPath(path, "#079669", mobile ? 3 : 4.5);
  if (view.approach) {
    drawPath(view.approach.p, "#fff", 8);
    c.setLineDash([8, 7]);
    drawPath(view.approach.p, "#276ec2", 5);
    c.setLineDash([]);
  }
  for (let f of [0.17, 0.47, 0.8]) {
    const p = along(path, f),
      [x, y] = xy(p);
    c.save();
    c.translate(x, y);
    c.rotate(p[2]);
    c.beginPath();
    c.moveTo(-3, -3);
    c.lineTo(1, 0);
    c.lineTo(-3, 3);
    c.strokeStyle = "white";
    c.lineWidth = 1.8;
    c.stroke();
    c.restore();
  }
  const taken = [];
  function pin(i, tag, color) {
    const [x, y] = xy(points[i]);
    const name = points[i][2];
    c.font = `750 ${mobile ? 11 : 13}px DM, sans-serif`;
    let w = c.measureText(name).width + 24,
      xx = Math.max(w / 2 + 6, Math.min(W - w / 2 - 6, x)),
      yy = y - 62;
    let left = xx - w / 2;
    hits.push([x, y, 30, 35, i], [xx, yy, w / 2, 15, i]);
    taken.push([xx, yy, w / 2 + 8, 32], [x, y, 25, 31]);
    disk(x, y, 11, color + "35");
    disk(x, y, 5, color, "white", 2.5);
    c.save();
    c.shadowColor = "#203f3335";
    c.shadowBlur = 8;
    c.shadowOffsetY = 3;
    c.beginPath();
    c.moveTo(x, y - 5);
    c.bezierCurveTo(x - 8, y - 14, x - 17, y - 19, x - 17, y - 29);
    c.arc(x, y - 29, 17, Math.PI, Math.PI * 2);
    c.bezierCurveTo(x + 17, y - 19, x + 8, y - 14, x, y - 5);
    c.closePath();
    c.fillStyle = color;
    c.fill();
    c.strokeStyle = "white";
    c.lineWidth = 2.3;
    c.stroke();
    c.beginPath();
    c.roundRect(left, yy - 15, w, 29, 10);
    c.fillStyle = "white";
    c.fill();
    c.restore();
    c.fillStyle = "#17342b";
    c.fillText(name, xx, yy);
    c.fillStyle = "white";
    c.font = "bold 16px DM";
    c.fillText(tag, x, y - 27);
  }
  pin(view.a, "A", "#008660");
  pin(view.b, "B", "#e86c31");
  function fits(x, y, w, h) {
    return !taken.some(
      ([a, b, u, v]) => Math.abs(a - x) < w + u && Math.abs(b - y) < h + v,
    );
  }
  function tinyCar(p, moving = false) {
    const [x, y] = xy(p);
    if (!moving && !fits(x, y, 13, 19)) return;
    c.save();
    c.translate(x, y);
    c.rotate(p[2]);
    if (moving) disk(0, 0, 21, "#047a5c38");
    c.shadowBlur = 5;
    c.shadowColor = "#0f221f88";
    c.shadowOffsetY = 2;
    function box(a, b, w, h, r, f) {
      c.fillStyle = f;
      c.beginPath();
      c.roundRect(a, b, w, h, r);
      c.fill();
    }
    box(-15, -7.7, 30, 15.4, 5, moving ? "#0e8867" : "#fff");
    c.shadowBlur = 0;
    c.shadowOffsetY = 0;
    box(-11, -6, 19, 12, 3, "#2c3d43");
    box(-7, -5, 10, 10, 2, moving ? "#8de197" : "#e9eceb");
    box(-15, -5, 2, 3, 1, "#ff805a");
    box(-15, 2, 2, 3, 1, "#ff805a");
    c.restore();
    taken.push([x, y, 16, 16]);
  }
  /* Real fixes, when the Supabase engine has any: one car per on-duty rider,
     drawn where the phone actually is. The decorative parked cars only appear
     when there is nothing real to show. */
  const live = Array.isArray(view.live) ? view.live : null;
  if (!live && !view.approach && !view.driver)
    for (let k of [
      [5, 6, 0.45],
      [13, 14, 0.4],
      [8, 9, 0.5],
      [12, 15, 0.62],
      [1, 2, 0.7],
      [0, 5, 0.4],
    ])
      tinyCar(along(edge(k[0], k[1]), k[2]));
  if (live) for (const p of live) tinyCar(p, true);
  if (view.driver) tinyCar(view.driver, true);
  for (let i of [2, 13, 6, 8, 5, 3, 9, 11, 14, 1, 4, 10, 16, 15, 7, 12, 0]) {
    if (i === view.a || i === view.b) continue;
    let [x, y] = xy(points[i]);
    if (x < 0 || x > W || y < 0 || y > H) continue;
    let color = [
      "#6690a2",
      "#6c85ae",
      "#d47774",
      "#50a377",
      "#7490a9",
      "#7194aa",
      "#b88246",
      "#879890",
      "#a376b0",
      "#879890",
      "#56ab73",
      "#667eb4",
      "#879890",
      "#479861",
      "#6f8daf",
      "#879890",
      "#5f9aaa",
    ][i];
    let name = points[i][2];
    c.font = `650 ${mobile ? 10 : 12}px DM`;
    let w = c.measureText(name).width / 2;
    if (!fits(x, y, 10, 10)) continue;
    disk(x, y, 6, color, "white", 2);
    disk(x, y, 2, "white");
    hits.push([x, y, 12, 12, i]);
    if (!fits(x, y + 18, w + 5, 10) || (mobile && S < 0.42 && i % 2)) continue;
    c.lineWidth = 3.6;
    c.strokeStyle = "#f8f9f3";
    c.strokeText(name, x, y + 18);
    c.fillStyle = color;
    c.fillText(name, x, y + 18);
    taken.push([x, y, w + 6, 23]);
    hits.push([x, y + 18, w, 10, i]);
  }
}
let drag;
stage.onpointerdown = (e) => {
  stage.setPointerCapture(e.pointerId);
  drag = [e.clientX, e.clientY, dx, dy];
};
stage.onpointermove = (e) => {
  if (!drag) return;
  dx = Math.max(-W, Math.min(W, drag[2] + e.clientX - drag[0]));
  dy = Math.max(-H, Math.min(H, drag[3] + e.clientY - drag[1]));
  redraw();
};
stage.onpointercancel = () => (drag = null);
stage.onpointerup = (e) => {
  if (!drag) return;
  const moved = Math.hypot(e.clientX - drag[0], e.clientY - drag[1]);
  drag = null;
  if (moved > 6 || role !== 0 || active) return;
  let r = stage.getBoundingClientRect(),
    x = e.clientX - r.left,
    y = e.clientY - r.top;
  let target = hits.find(
    ([a, b, u, v]) => Math.abs(a - x) < u && Math.abs(b - y) < v,
  );
  let i = target
    ? target[4]
    : points
        .map((p, i) => [dist(xy(p), [x, y]), i])
        .sort((a, b) => a[0] - b[0])[0][1];
  selectStop(i);
};
