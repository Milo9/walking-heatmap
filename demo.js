// Invented data for ?demo: nothing here is a real place, and nothing is saved.
"use strict";

// ?demo: an invented street grid with a few past walks, kept in memory only (nothing is saved).
function demoSeed() {
  const n = 15, block = 110, nodes = [], edges = [], keys = [], names = [""];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) nodes.push([(c - 7) * block + (r % 2) * 12, (r - 7) * block]);
  const id = (r, c) => r * n + c;
  const add = (a, b, cls, name) => {
    if (!names.includes(name)) names.push(name);
    edges.push([a, b, block, cls, cls === "side" ? 8 : 2, names.indexOf(name), [...nodes[a], ...nodes[b]]]);
    keys.push(`${a}-${b}`);
  };
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (c + 1 < n) add(id(r, c), id(r, c + 1), r === 3 ? "main" : "side", r === 3 ? "Long Road" : `Street ${r + 1}`);
    if (r + 1 < n) add(id(r, c), id(r + 1, c), c === 11 ? "path" : "side", c === 11 ? "" : `Avenue ${c + 1}`);
  }
  const loop = [];
  for (let c = 7; c < 10; c++) loop.push(keys.indexOf(`${id(7, c)}-${id(7, c + 1)}`), keys.indexOf(`${id(9, c)}-${id(9, c + 1)}`));
  for (let r = 7; r < 9; r++) loop.push(keys.indexOf(`${id(r, 7)}-${id(r + 1, 7)}`), keys.indexOf(`${id(r, 10)}-${id(r + 1, 10)}`));
  const walks = Array.from({ length: 12 }, (_, i) => ({ d: `2026-11-${String(i + 1).padStart(2, "0")}`, e: loop }));
  return { v: 1, kind: "walks-seed", origin: [0.05, 0.05], radius_m: 900, target_m: 2400, home: id(7, 7),
    nodes, names, edges, keys, walks, base: demoBase(block) };
}

// Invented background for the demo grid: houses round each block, a park with a pond, a wood, a school,
// a stream and a railway. Same packed form as a real seed (decimetre ints, first point then deltas).
function demoBase(block) {
  const enc = (pts) => pts.flatMap(([x, y], i) => i ? [Math.round((x - pts[i - 1][0]) * 10), Math.round((y - pts[i - 1][1]) * 10)]
    : [Math.round(x * 10), Math.round(y * 10)]);
  const rect = (x0, y0, x1, y1) => enc([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const X = (c) => (c - 7) * block, Y = (r) => (r - 7) * block;
  const special = { "9,3": 4, "9,4": 4, "10,3": 4, "10,4": 4, "5,9": 1, "11,1": 6, "11,2": 6, "12,1": 6, "12,2": 6 };
  const buildings = [], areas = [];
  for (let r = 0; r < 14; r++) for (let c = 0; c < 14; c++) {
    const x0 = X(c) + 22, x1 = X(c + 1) - 8, y0 = Y(r) + 9, y1 = Y(r + 1) - 9;
    if (special[`${r},${c}`] !== undefined) continue;
    for (let k = 0; k < 4; k++) {
      const hx = x0 + 4 + k * 20 + (k % 2) * 2;
      buildings.push(rect(hx, y0, hx + 13, y0 + 11 + (k % 3)), rect(hx, y1 - 12 - (k % 2), hx + 13, y1));
    }
  }
  areas.push([1, rect(X(9) + 10, Y(5) + 10, X(10) - 10, Y(6) - 10)]);                       // school
  areas.push([4, rect(X(3) + 6, Y(9) + 6, X(5) + 6, Y(11) - 6)]);                           // park
  areas.push([6, enc([[X(1) + 6, Y(11) + 6], [X(3) - 6, Y(11) + 6], [X(3) - 6, Y(13) - 6], [X(2), Y(13) - 30], [X(1) + 6, Y(13) - 6]])]);
  areas.push([7, enc([[X(3) + 20, Y(10) - 25], [X(3) + 60, Y(10) - 38], [X(3) + 85, Y(10) - 5], [X(3) + 55, Y(10) + 28], [X(3) + 22, Y(10) + 12]])]);
  const lines = [[0, enc([[X(0) - 50, Y(12) + 40], [X(1), Y(11) - 30], [X(3) - 40, Y(10)], [X(3) + 22, Y(10) - 5]])],
    [2, enc([[X(0) - 60, Y(14) + 30], [X(14) + 60, Y(14) + 30]])]];
  return { areas, area_kinds: ["commercial", "school", "parking", "cemetery", "green", "sport", "wood", "water"],
    lines, line_kinds: ["stream", "river", "rail"], buildings };
}

// ?demo photos: invented, drawn from the demo grid itself (grass, trees, roads, roofs, a pond).
async function demoImagery(seed) {
  const size = 1024, half = 900, mpp = (2 * half) / size;
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d");
  const ring = (xy) => { x.beginPath(); for (let i = 0; i < xy.length; i += 2) x.lineTo((xy[i] + half) / mpp, (half - xy[i + 1]) / mpp); x.closePath(); };
  x.fillStyle = "#56603f"; x.fillRect(0, 0, size, size);
  let r = 7; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2500; i++) {
    x.fillStyle = rnd() < 0.5 ? "rgba(34, 52, 28, 0.55)" : "rgba(120, 126, 88, 0.35)";
    x.beginPath(); x.arc(rnd() * size, rnd() * size, 1.5 + rnd() * 6, 0, 7); x.fill();
  }
  const b = Basemap.decode(seed.base);
  x.fillStyle = "#2f4a55";
  for (const a of b.areas) if (a.kind === "water") for (const rg of a.rings) { ring(rg); x.fill(); }
  x.strokeStyle = "#8b8a84"; x.lineWidth = 9 / mpp; x.lineCap = "round";
  for (const e of seed.edges) {
    const xy = e[6]; x.beginPath();
    for (let i = 0; i < xy.length; i += 2) x.lineTo((xy[i] + half) / mpp, (half - xy[i + 1]) / mpp);
    x.stroke();
  }
  x.fillStyle = "#9d8f80";
  for (const rg of b.buildings) { ring(rg.xy); x.fill(); }
  const blob = (cv) => new Promise((res) => cv.toBlob(res, "image/jpeg", 0.8));
  const cut = (sx, sy, sw, out) => {
    const t = document.createElement("canvas"); t.width = t.height = 512;
    t.getContext("2d").drawImage(c, sx, sy, sw, sw, 0, 0, 512, 512);
    return blob(t).then((bl) => { tiles[out] = bl; });
  };
  const tiles = {};
  await Promise.all([cut(0, 0, 512, "0/0/0"), cut(512, 0, 512, "0/1/0"), cut(0, 512, 512, "0/0/1"), cut(512, 512, 512, "0/1/1"),
    cut(0, 0, 1024, "1/0/0")]);
  return { v: 1, kind: "walks-imagery", origin: seed.origin, x0: -half, y1: half, tile: 512, credit: "Demo: invented photos",
    levels: [{ w: 1024, h: 1024, mx: mpp, my: mpp }, { w: 512, h: 512, mx: 2 * mpp, my: 2 * mpp }], tiles };
}
