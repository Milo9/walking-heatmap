// Canvas map drawn from the street graph (works offline; photo tiles come only from an imported file). Pan with one finger, pinch to zoom.
// Never colour alone: walked = brighter and thicker with use, tonight = white casing with dark dashes,
// not walked = thin grey; paths are dashed thin lines. Mid-walk, tonight's walked part is a thin faint line.
// Under the streets, a quiet background from the seed (buildings, parks, water) and street names on top.
// Layers: "map" (that background), "satellite" (imported aerial photos, dimmed) or "plain" (streets only).
(function (root) {
  "use strict";

  const BG = "#14171e";
  const BUILDINGS_FROM = 0.2;
  const PHOTO_CACHE = 64;       // decoded photo tiles kept (about 1 MB each); the smallest level is always kept
  const PHOTO_VEIL = "rgba(10, 12, 18, 0.32)";   // dims the photos so the street lines stay brightest   // px per metre: below this a house is under ~2 px and buildings are skipped
  // Background look. Kinds differ by brightness, outline and texture (dots = park, hatching = wood, waves = water,
  // crosses = cemetery), never by hue alone; all stay darker than the thin grey "not yet" streets.
  const STYLE = {
    building: { fill: "#272c37", stroke: "#323845" },
    area: { commercial: { fill: "#1b1e26" }, school: { fill: "#1d2029", stroke: "#2a2e38" }, parking: { fill: "#1b1e26" },
      cemetery: { fill: "#1c221f", pattern: "cross" }, green: { fill: "#1c2a20", pattern: "dots" },
      sport: { fill: "#1f2c22", stroke: "#2c3a30", pattern: "dots" }, wood: { fill: "#1a2a1e", pattern: "hatch" },
      water: { fill: "#1a2c44", stroke: "#3d6590", pattern: "waves" } },
    line: { stream: ["#3d6590", 1.8, []], river: ["#3d6590", 3.5, []], rail: ["#454b57", 1.8, [6, 4]] },
    label: { colour: "#b3bbc9", size: 12 },
  };

  function pattern(ctx, kind, fill) {     // small repeating tiles so parks, woods and water differ by texture
    const t = document.createElement("canvas"); t.width = t.height = 12;
    const c = t.getContext("2d");
    c.fillStyle = fill; c.fillRect(0, 0, 12, 12);
    c.strokeStyle = c.fillStyle = "rgba(160, 190, 170, 0.22)"; c.lineWidth = 1;
    if (kind === "dots") { c.beginPath(); c.arc(3, 3, 1, 0, 7); c.arc(9, 9, 1, 0, 7); c.fill(); }
    if (kind === "hatch") { c.beginPath(); c.moveTo(0, 12); c.lineTo(12, 0); c.stroke(); }
    if (kind === "cross") { c.beginPath(); c.moveTo(6, 3); c.lineTo(6, 9); c.moveTo(3, 5); c.lineTo(9, 5); c.stroke(); }
    if (kind === "waves") {
      c.strokeStyle = "rgba(120, 160, 210, 0.25)";
      c.beginPath(); c.moveTo(0, 6); c.quadraticCurveTo(3, 3, 6, 6); c.quadraticCurveTo(9, 9, 12, 6); c.stroke();
    }
    return ctx.createPattern(t, "repeat");
  }

  class MapView {
    constructor(canvas, onTap) {
      this.c = canvas;
      this.ctx = canvas.getContext("2d");
      this.onTap = onTap;
      this.g = null;
      this.heat = new Map();
      this.plan = null;
      this.done = null;               // while walking: { step, at } of the walker on the plan
      this.track = [];
      this.trailColour = "#4da3ff";
      this.pos = null;
      this.heading = null;            // degrees clockwise from north the walker faces, or null
      this.highlight = new Set();
      this.pins = [];
      this.view = { cx: 0, cy: 0, scale: 0.3 };
      this.follow = false;
      this.pointers = new Map();
      this.base = null;               // decoded background map, or null
      this.runs = [];                 // street-name runs for labels
      this.style = STYLE;
      this.layer = "map";
      this.imagery = null;            // { x0, y1, tile, levels, credit, tiles: { key: Blob } } or null
      this._photos = new Map();       // key → decoded tile, oldest use first
      this._decoding = new Set();
      this._patterns = new Map();
      this._frame = 0;
      this._bind();
      new ResizeObserver(() => this.resize()).observe(canvas);
    }

    setGraph(g, base) {
      this.g = g;
      for (const e of g.edges) {          // boxes, so streets off screen are skipped when drawing
        const xs = e.xy.filter((_, i) => i % 2 === 0), ys = e.xy.filter((_, i) => i % 2);
        e.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      }
      this.base = Basemap.decode(base);
      this.runs = Basemap.labelRuns(g);
      this.fitRadius(1400);
    }

    setImagery(im) {
      for (const b of this._photos.values()) if (b.close) b.close();
      this._photos.clear();
      this.imagery = im || null;
      this.draw();
    }

    photosOn() { return this.layer === "satellite" && !!this.imagery; }

    // Coalesce redraws from pointer moves to one per frame.
    requestDraw() {
      if (this._frame) return;
      this._frame = requestAnimationFrame(() => { this._frame = 0; this.draw(); });
    }

    fitRadius(r, cx = 0, cy = 0) {
      const w = this.c.clientWidth || 1, h = this.c.clientHeight || 1;
      this.view = { cx, cy, scale: Math.min(w, h) / (2 * r) };
      this.draw();
    }

    fitPoints(pts, pad = 60) {
      if (!pts.length) return;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const w = this.c.clientWidth, h = this.c.clientHeight;
      const sx = (w - 2 * pad) / Math.max(Math.max(...xs) - Math.min(...xs), 100);
      const sy = (h - 2 * pad) / Math.max(Math.max(...ys) - Math.min(...ys), 100);
      this.view = { cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, scale: Math.min(sx, sy) };
      this.draw();
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      this.c.width = Math.round(this.c.clientWidth * dpr);
      this.c.height = Math.round(this.c.clientHeight * dpr);
      this.draw();
    }

    toScreen(x, y) {
      const { cx, cy, scale } = this.view;
      return [(x - cx) * scale + this.c.clientWidth / 2, this.c.clientHeight / 2 - (y - cy) * scale];
    }
    toWorld(sx, sy) {
      const { cx, cy, scale } = this.view;
      return [(sx - this.c.clientWidth / 2) / scale + cx, cy - (sy - this.c.clientHeight / 2) / scale];
    }

    _path(xy) {
      const ctx = this.ctx;
      ctx.beginPath();
      for (let i = 0; i < xy.length; i += 2) {
        const [sx, sy] = this.toScreen(xy[i], xy[i + 1]);
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
    }

    draw() {
      const ctx = this.ctx, g = this.g;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, this.c.clientWidth, this.c.clientHeight);
      if (!g) return;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const zoom = Math.max(0.6, Math.min(2, this.view.scale / 0.35));
      const photos = this.photosOn(), vis = this._visible();
      if (photos) this._drawPhotos();
      else if (this.base && this.layer !== "plain") this._drawBase();

      if (photos) {                       // over photos, a dark casing keeps the thin "not yet" lines readable
        ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
        for (const e of g.edges) {
          if (this.heat.has(e.id) || !vis(e.box)) continue;
          ctx.lineWidth = (e.cls === "main" ? 2.2 : e.cls === "path" ? 1 : 1.5) * zoom + 2.5;
          this._path(e.xy); ctx.stroke();
        }
      }
      for (const e of g.edges) {          // streets not walked: thin grey; paths dashed
        if (this.heat.has(e.id) || !vis(e.box)) continue;
        ctx.strokeStyle = photos ? (e.cls === "main" ? "#b9c0cc" : "#99a1ae") : e.cls === "main" ? "#6b7385" : "#4a5162";
        ctx.lineWidth = (e.cls === "main" ? 2.2 : e.cls === "path" ? 1 : 1.5) * zoom;
        ctx.setLineDash(e.cls === "path" ? [3 * zoom, 4 * zoom] : []);
        this._path(e.xy); ctx.stroke();
      }
      ctx.setLineDash([]);
      const max = Math.max(1, ...this.heat.values());
      for (const [id, n] of this.heat) {  // walked: brighter and thicker the more often
        const t = Math.log(1 + n) / Math.log(1 + max);
        ctx.strokeStyle = `rgba(255, 196, 110, ${0.6 + 0.4 * t})`;
        ctx.lineWidth = (3 + 4 * t) * zoom;
        this._path(g.edges[id].xy); ctx.stroke();
      }
      for (const id of this.highlight) {   // streets toggled on the summary map
        ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 6 * zoom;
        this._path(g.edges[id].xy); ctx.stroke();
      }
      this._drawLabels();
      if (this.plan) {                     // tonight: white casing, dark dashes inside
        // While walking, the part already walked dims to a thin faint line and passed turns go.
        const k = this.done ? this.done.step : -1, behind = [], ahead = [];
        this.plan.steps.forEach((s, i) => {
          if (i < k) behind.push(this.g.edges[s.e].xy);
          else if (i === k && this.done.at) {
            const [b, a] = Planner.splitStep(g, s, ...this.done.at);
            behind.push(b.flat()); ahead.push(a.flat());
          } else ahead.push(g.edges[s.e].xy);
        });
        ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 2.5 * zoom;
        for (const xy of behind) this._path(xy), ctx.stroke();
        for (const [style, width, dash] of [["#ffffff", 8, []], ["#101318", 3, [9, 7]]]) {
          ctx.strokeStyle = style; ctx.lineWidth = width * zoom; ctx.setLineDash(dash.map((d) => d * zoom));
          for (const xy of ahead) this._path(xy), ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const t of this.plan.turns) {
          if (t.step <= k) continue;
          const [sx, sy] = this.toScreen(t.at[0], t.at[1]);
          ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          ctx.fillStyle = "#101318"; ctx.font = "bold 12px system-ui, sans-serif";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(String(t.n), sx, sy + 0.5);
        }
      }
      if (this.track.length > 1) {         // GPS trail (footprints): thin dots in the chosen colour
        ctx.globalAlpha = 0.9; ctx.strokeStyle = this.trailColour; ctx.lineWidth = 2.2; ctx.setLineDash([1, 5]);
        this._path(this.track.flat()); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      }
      for (const [x, y] of this.pins) this._star(...this.toScreen(x, y));   // pinned displays: white stars
      const [hx, hy] = this.toScreen(...g.nodes[g.home]);   // home: hollow ring
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 4; ctx.fillStyle = "#14171e";
      ctx.beginPath(); ctx.arc(hx, hy, 9, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      if (this.pos) {                      // you: solid dot with rings, plus accuracy circle
        const [px, py] = this.toScreen(this.pos.x, this.pos.y);
        ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(px, py, Math.max(10, this.pos.acc * this.view.scale), 0, 2 * Math.PI); ctx.stroke();
        if (this.heading !== null) this._facing(px, py, this.heading);
        ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(px, py, 9, 0, 2 * Math.PI); ctx.fill();
        ctx.fillStyle = "#101318"; ctx.beginPath(); ctx.arc(px, py, 5, 0, 2 * Math.PI); ctx.fill();
      }
    }

    // Aerial photos: the smallest level under everything (always ready), the sharp level on top as tiles decode.
    _drawPhotos() {
      const ctx = this.ctx, im = this.imagery, W = this.c.clientWidth, H = this.c.clientHeight;
      const [x0, y1] = this.toWorld(0, 0), [x1, y0] = this.toWorld(W, H), box = [x0, y0, x1, y1];
      const top = im.levels.length - 1, z = Imagery.levelFor(im, this.view.scale * (window.devicePixelRatio || 1));
      for (const lv of z === top ? [top] : [top, z]) {
        for (const t of Imagery.tilesIn(im, lv, box)) {
          const bmp = this._photo(t.key, lv === top);
          if (!bmp) continue;
          const [sx0, sy0] = this.toScreen(t.rect[0], t.rect[3]), [sx1, sy1] = this.toScreen(t.rect[2], t.rect[1]);
          const l = Math.floor(sx0), tp = Math.floor(sy0);       // whole pixels: no hairline seams between tiles
          ctx.drawImage(bmp, l, tp, Math.ceil(sx1) - l, Math.ceil(sy1) - tp);
        }
      }
      ctx.fillStyle = PHOTO_VEIL;
      ctx.fillRect(0, 0, W, H);
    }

    _photo(key, keep) {
      const hit = this._photos.get(key);
      if (hit) { this._photos.delete(key); this._photos.set(key, hit); return hit; }
      if (this._decoding.has(key)) return null;
      const im = this.imagery, blob = im.tiles[key];
      this._decoding.add(key);
      createImageBitmap(blob).then((bmp) => {
        this._decoding.delete(key);
        if (this.imagery !== im) { if (bmp.close) bmp.close(); return; }
        bmp.keep = keep;
        this._photos.set(key, bmp);
        for (const [k, b] of this._photos) {
          if (this._photos.size <= PHOTO_CACHE) break;
          if (!b.keep) { if (b.close) b.close(); this._photos.delete(k); }
        }
        this.requestDraw();
      }).catch(() => { this._decoding.delete(key); });
      return null;
    }

    _visible() {                           // the world box on screen, with a margin
      const [x0, y1] = this.toWorld(-20, -20), [x1, y0] = this.toWorld(this.c.clientWidth + 20, this.c.clientHeight + 20);
      return (b) => b[2] >= x0 && b[0] <= x1 && b[3] >= y0 && b[1] <= y1;
    }

    _ringPath(xy, close) {                 // adds to the current path
      const ctx = this.ctx, { cx, cy, scale } = this.view, w2 = this.c.clientWidth / 2, h2 = this.c.clientHeight / 2;
      for (let i = 0; i < xy.length; i += 2) {
        const sx = (xy[i] - cx) * scale + w2, sy = h2 - (xy[i + 1] - cy) * scale;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      if (close) ctx.closePath();
    }

    _fill(st, kind) {
      const ctx = this.ctx;
      if (st.pattern) {
        const k = kind + st.pattern;
        if (!this._patterns.has(k)) this._patterns.set(k, pattern(ctx, st.pattern, st.fill));
        ctx.fillStyle = this._patterns.get(k);
      } else ctx.fillStyle = st.fill;
      ctx.fill("evenodd");
      if (st.stroke) { ctx.strokeStyle = st.stroke; ctx.lineWidth = 1; ctx.stroke(); }
    }

    _drawBase() {
      const ctx = this.ctx, b = this.base, S = this.style, vis = this._visible();
      let kind = null;
      for (const a of b.areas) {           // one path per run of the same kind (areas come sorted by kind)
        if (!vis(a.box)) continue;
        if (a.kind !== kind) { if (kind) this._fill(S.area[kind], kind); kind = a.kind; ctx.beginPath(); }
        for (const r of a.rings) this._ringPath(r, true);
      }
      if (kind) this._fill(S.area[kind], kind);
      for (const l of b.lines) {
        if (!vis(l.box)) continue;
        const [colour, width, dash] = S.line[l.kind];
        ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.setLineDash(dash);
        ctx.beginPath(); this._ringPath(l.xy, false); ctx.stroke();
      }
      ctx.setLineDash([]);
      if (this.view.scale >= BUILDINGS_FROM) {   // buildings, filled in batches (one huge path rasterises slowly)
        ctx.fillStyle = S.building.fill; ctx.strokeStyle = S.building.stroke || ""; ctx.lineWidth = 1;
        const edge = S.building.stroke && this.view.scale >= 0.5;
        let n = 0;
        ctx.beginPath();
        for (const r of b.buildings) {
          if (!vis(r.box)) continue;
          this._ringPath(r.xy, true);
          if (++n % 200 === 0) { ctx.fill(); if (edge) ctx.stroke(); ctx.beginPath(); }
        }
        ctx.fill(); if (edge) ctx.stroke();
      }
    }

    // Street names along the straightest stretch that fits; tonight's streets first, then main roads.
    // Labels never overlap one another; they sit under tonight's line and the turn numbers.
    _drawLabels() {
      if (this.view.scale < 0.25 || !this.runs.length) return;
      const ctx = this.ctx, L = this.style.label, scale = this.view.scale;
      const onPlan = new Set(this.plan ? this.plan.steps.map((s) => s.e) : []);
      const rank = (r) => (r.edges.some((id) => onPlan.has(id)) ? 0 : r.cls === "main" ? 1 : 2);
      const runs = [...this.runs].sort((p, q) => rank(p) - rank(q));
      ctx.font = `600 ${L.size}px system-ui, sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const placed = [], W = this.c.clientWidth, H = this.c.clientHeight;
      const [x0, y1] = this.toWorld(8, 8), [x1, y0] = this.toWorld(W - 8, H - 8), view = [x0, y0, x1, y1];
      const busy = this._busy(W, H), h = L.size + 4;
      for (const r of runs) {
        const w = ctx.measureText(r.name).width;
        let spot = null;
        for (const whole of r.segs) {      // the first spot on screen clear of the route, footprints and other names
          const seg = Basemap.clipSeg(whole, view);
          for (const sp of seg ? Basemap.labelSpots(seg, w, scale) : []) {
            const [sx, sy] = this.toScreen(sp.x, sp.y);
            if (busy.hitsBox(sx, sy, w + 4, h, -sp.ang)) continue;
            const c = Math.abs(Math.cos(sp.ang)), s = Math.abs(Math.sin(sp.ang));
            const box = [sx - (w * c + h * s) / 2, sy - (w * s + h * c) / 2, sx + (w * c + h * s) / 2, sy + (w * s + h * c) / 2];
            if (placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
            spot = { sx, sy, ang: sp.ang, box };
            break;
          }
          if (spot) break;
        }
        if (!spot) continue;               // no clear spot: this street goes unnamed on this view
        placed.push(spot.box);
        ctx.save(); ctx.translate(spot.sx, spot.sy); ctx.rotate(-spot.ang);
        ctx.lineWidth = 3.5; ctx.strokeStyle = BG; ctx.strokeText(r.name, 0, 0.5);
        ctx.fillStyle = L.colour; ctx.fillText(r.name, 0, 0.5);
        ctx.restore();
      }
    }

    // What labels must keep off: tonight's route, turn numbers, footprints, pins, home and the walker.
    _busy(W, H) {
      const occ = new Basemap.Occupancy(W, H), zoom = Math.max(0.6, Math.min(2, this.view.scale / 0.35));
      const scr = (xy) => { const out = []; for (let i = 0; i < xy.length; i += 2) out.push(...this.toScreen(xy[i], xy[i + 1])); return out; };
      if (this.plan) {
        for (const s of this.plan.steps) occ.line(scr(this.g.edges[s.e].xy), 4 * zoom + 2);
        for (const t of this.plan.turns) occ.circle(...this.toScreen(t.at[0], t.at[1]), 13);
      }
      if (this.track.length > 1) occ.line(scr(this.track.flat()), 3);
      for (const [x, y] of this.pins) occ.circle(...this.toScreen(x, y), 13);
      if (this.g) occ.circle(...this.toScreen(...this.g.nodes[this.g.home]), 12);
      if (this.pos) occ.circle(...this.toScreen(this.pos.x, this.pos.y), this.heading !== null ? 26 : 12);
      return occ;
    }

    // Which way the walker faces: a pointed arrowhead on the dot's rim (white with a dark edge; shape, not colour).
    _facing(px, py, deg) {
      const ctx = this.ctx;
      ctx.save(); ctx.translate(px, py); ctx.rotate(deg * Math.PI / 180);   // map is north-up: 0° points up the screen
      ctx.beginPath(); ctx.moveTo(0, -25); ctx.lineTo(9, -7); ctx.lineTo(0, -11); ctx.lineTo(-9, -7); ctx.closePath();
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2; ctx.lineJoin = "round";
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    _star(cx, cy) {
      const ctx = this.ctx, R = 11, r = 4.8;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, rad = i % 2 ? r : R;
        const x = cx + rad * Math.cos(a), y = cy + rad * Math.sin(a);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
    }

    _bind() {
      const c = this.c;
      let start = null, moved = false, pinch = null;
      // Whenever a finger lands or lifts, the gesture restarts from the fingers still down and the view as it is now.
      const anchor = () => {
        const p = [...this.pointers.values()];
        start = p.length === 1 ? { x: p[0][0], y: p[0][1], cx: this.view.cx, cy: this.view.cy } : null;
        pinch = p.length === 2 ? { d: Math.max(1, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1])), scale: this.view.scale,
          mid: this.toWorld((p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2) } : null;
      };
      c.addEventListener("pointerdown", (e) => {
        c.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
        moved = this.pointers.size > 1;      // two fingers are never a tap
        anchor();
      });
      c.addEventListener("pointermove", (e) => {
        if (!this.pointers.has(e.pointerId)) return;
        this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
        if (this.pointers.size === 2 && pinch) {
          const [a, b] = [...this.pointers.values()];
          const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          this.view.scale = Math.max(0.05, Math.min(6, pinch.scale * d / pinch.d));
          const [mx, my] = this.toWorld((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
          this.view.cx += pinch.mid[0] - mx; this.view.cy += pinch.mid[1] - my;
          moved = true; this.follow = false; this.requestDraw();
        } else if (start && this.pointers.size === 1) {
          const dx = e.offsetX - start.x, dy = e.offsetY - start.y;
          if (Math.hypot(dx, dy) > 6) moved = true;
          if (moved) {
            this.view.cx = start.cx - dx / this.view.scale; this.view.cy = start.cy + dy / this.view.scale;
            this.follow = false; this.requestDraw();
          }
        }
      });
      const end = (e) => {
        this.pointers.delete(e.pointerId);
        anchor();
        if (!moved && this.pointers.size === 0 && this.onTap) this.onTap(...this.toWorld(e.offsetX, e.offsetY));
      };
      c.addEventListener("pointerup", end);
      c.addEventListener("pointercancel", (e) => { moved = true; end(e); });
      c.addEventListener("wheel", (e) => {
        e.preventDefault();
        const before = this.toWorld(e.offsetX, e.offsetY);
        this.view.scale = Math.max(0.05, Math.min(6, this.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        const after = this.toWorld(e.offsetX, e.offsetY);
        this.view.cx += before[0] - after[0]; this.view.cy += before[1] - after[1];
        this.requestDraw();
      }, { passive: false });
    }
  }

  root.MapView = MapView;
})(this);
