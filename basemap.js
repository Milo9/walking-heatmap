// Background map data: pure functions, no DOM. Decodes the seed's optional `base` (buildings, areas, water
// and rail lines) and chains same-name streets into runs for labels. Geometry is metres east/north of the origin.
(function (root) {
  "use strict";

  // Flat decimetre ints, first point absolute then deltas → flat metres [x0, y0, x1, y1, ...] plus its bbox.
  function decodeRing(flat) {
    const xy = new Float64Array(flat.length);
    let x = 0, y = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < flat.length; i += 2) {
      x = i ? x + flat[i] : flat[i]; y = i ? y + flat[i + 1] : flat[i + 1];
      const mx = x / 10, my = y / 10;
      xy[i] = mx; xy[i + 1] = my;
      if (mx < x0) x0 = mx; if (mx > x1) x1 = mx; if (my < y0) y0 = my; if (my > y1) y1 = my;
    }
    return { xy, box: [x0, y0, x1, y1] };
  }

  const join = (boxes) => boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]),
    Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);

  // null when the seed has no background map (older seeds): the map then draws streets only.
  function decode(base) {
    if (!base) return null;
    const areas = (base.areas || []).map(([k, ...rings]) => {
      const rs = rings.map(decodeRing);
      return { kind: base.area_kinds[k], rings: rs.map((r) => r.xy), box: join(rs.map((r) => r.box)) };
    });
    const lines = (base.lines || []).map(([k, flat]) => {
      const r = decodeRing(flat);
      return { kind: base.line_kinds[k], xy: r.xy, box: r.box };
    });
    const buildings = (base.buildings || []).map(decodeRing);
    return { areas, lines, buildings };
  }

  // Same-name edges joined end to end into runs (a street split at every crossing becomes one line again),
  // each simplified to straight stretches so a label can sit on the longest one.
  function labelRuns(g) {
    const byName = new Map();
    for (const e of g.edges) {
      if (!e.name || e.cls === "path") continue;
      if (!byName.has(e.name)) byName.set(e.name, []);
      byName.get(e.name).push(e);
    }
    const runs = [];
    for (const [name, es] of byName) {
      const at = new Map();
      for (const e of es) for (const n of [e.a, e.b]) { if (!at.has(n)) at.set(n, []); at.get(n).push(e); }
      const used = new Set();
      const pts = (e, from) => {         // the edge's points as [x, y] pairs, starting at node `from`
        const p = [];
        for (let i = 0; i < e.xy.length; i += 2) p.push([e.xy[i], e.xy[i + 1]]);
        return from === e.a ? p : p.reverse();
      };
      // start at chain ends (nodes with one same-name edge) first, so runs are as long as possible
      const starts = [...at.keys()].sort((m, n) => (at.get(m).length === 1 ? 0 : 1) - (at.get(n).length === 1 ? 0 : 1));
      for (const s of starts) {
        for (const first of at.get(s)) {
          if (used.has(first.id)) continue;
          let node = s, e = first, line = [];
          const ids = [];
          while (e) {
            used.add(e.id); ids.push(e.id);
            const p = pts(e, node);
            line = line.length ? line.concat(p.slice(1)) : p;
            node = e.a === node ? e.b : e.a;
            const nexts = (at.get(node) || []).filter((f) => !used.has(f.id));
            e = nexts.length === 1 || (nexts.length && at.get(node).length === 2) ? nexts[0] : null;
          }
          const straight = simplify(line, 4);
          const segs = [];
          for (let i = 1; i < straight.length; i++) {
            const [ax, ay] = straight[i - 1], [bx, by] = straight[i];
            segs.push({ ax, ay, bx, by, len: Math.hypot(bx - ax, by - ay) });
          }
          segs.sort((p, q) => q.len - p.len);
          runs.push({ name, cls: first.cls, segs: segs.slice(0, 4), edges: ids });
        }
      }
    }
    return runs;
  }

  function simplify(pts, tol) {          // Douglas-Peucker on [x, y] pairs
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      const [ax, ay] = pts[i], [bx, by] = pts[j], dx = bx - ax, dy = by - ay, n = Math.hypot(dx, dy);
      let best = -1, bd = tol;
      for (let k = i + 1; k < j; k++) {
        const [px, py] = pts[k];
        const d = n ? Math.abs(dy * (px - ax) - dx * (py - ay)) / n : Math.hypot(px - ax, py - ay);
        if (d > bd) { best = k; bd = d; }
      }
      if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
    }
    return pts.filter((_, k) => keep[k]);
  }

  // Where a label of `w` px fits on a segment at `scale` px/m: centre and an upright angle, or null.
  function labelSpot(seg, w, scale) {
    return labelSpots(seg, w, scale)[0] || null;
  }

  // Every place a label fits along a segment, middle first, then sliding toward either end.
  function labelSpots(seg, w, scale) {
    const L = seg.len * scale;
    if (L < w + 16) return [];
    let ang = Math.atan2(seg.by - seg.ay, seg.bx - seg.ax);   // world angle (y up)
    if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
    const half = (w / 2 + 8) / L, out = [];
    for (const t of [0.5, 0.35, 0.65, 0.2, 0.8, 0.08, 0.92]) {
      if (t < half || t > 1 - half) continue;
      out.push({ x: seg.ax + t * (seg.bx - seg.ax), y: seg.ay + t * (seg.by - seg.ay), ang });
    }
    return out;
  }

  // Screen cells already covered by tonight's route, footprints and markers, so labels can keep off them.
  class Occupancy {
    constructor(w, h, cell = 6) {
      this.cell = cell; this.cols = Math.ceil(w / cell) + 1; this.rows = Math.ceil(h / cell) + 1;
      this.bits = new Uint8Array(this.cols * this.rows);
    }
    _mark(x, y, r) {
      const c = this.cell, c0 = Math.floor((x - r) / c), c1 = Math.floor((x + r) / c);
      const r0 = Math.floor((y - r) / c), r1 = Math.floor((y + r) / c);
      for (let j = Math.max(0, r0); j <= Math.min(this.rows - 1, r1); j++)
        for (let i = Math.max(0, c0); i <= Math.min(this.cols - 1, c1); i++) this.bits[j * this.cols + i] = 1;
    }
    circle(x, y, r) { this._mark(x, y, r); }
    // A line of half-width r through screen points [x0, y0, x1, y1, ...].
    line(pts, r) {
      for (let k = 2; k < pts.length; k += 2) {
        const ax = pts[k - 2], ay = pts[k - 1], bx = pts[k], by = pts[k + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (this.cell / 2)));
        for (let s = 0; s <= n; s++) this._mark(ax + (bx - ax) * s / n, ay + (by - ay) * s / n, r);
      }
    }
    has(x, y) {
      const i = Math.floor(x / this.cell), j = Math.floor(y / this.cell);
      return i >= 0 && j >= 0 && i < this.cols && j < this.rows && this.bits[j * this.cols + i] === 1;
    }
    // Is any part of a w x h label centred at (x, y), turned by `ang` (screen radians), on a covered cell?
    hitsBox(x, y, w, h, ang) {
      const c = Math.cos(ang), s = Math.sin(ang), step = this.cell / 2;
      for (let u = -w / 2; u <= w / 2 + 0.01; u += step)
        for (const v of [-h / 2, 0, h / 2])
          if (this.has(x + u * c - v * s, y + u * s + v * c)) return true;
      return false;
    }
  }

  // The part of a segment inside box [x0, y0, x1, y1] (Liang-Barsky), or null.
  function clipSeg(seg, box) {
    let t0 = 0, t1 = 1;
    const dx = seg.bx - seg.ax, dy = seg.by - seg.ay;
    for (const [p, q] of [[-dx, seg.ax - box[0]], [dx, box[2] - seg.ax], [-dy, seg.ay - box[1]], [dy, box[3] - seg.ay]]) {
      if (p === 0) { if (q < 0) return null; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
    const ax = seg.ax + t0 * dx, ay = seg.ay + t0 * dy, bx = seg.ax + t1 * dx, by = seg.ay + t1 * dy;
    return { ax, ay, bx, by, len: Math.hypot(bx - ax, by - ay) };
  }

  const api = { Occupancy, clipSeg, decode, decodeRing, labelRuns, labelSpot, labelSpots, simplify };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Basemap = api;
})(this);
