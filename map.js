// Canvas map drawn from the street graph (works offline; photo tiles come only from an imported file). Pan with one finger, pinch to zoom.
// Never colour alone: walked = brighter and thicker with use, tonight = white casing with dark dashes,
// not walked = thin grey; paths are dashed thin lines. Mid-walk, tonight's walked part is a thin faint line.
// Under the streets, a quiet background from the seed (buildings, parks, water) and street names on top.
// Layers: "map" (that background), "satellite" (imported aerial photos, dimmed) or "plain" (streets only).
(function (root) {
  "use strict";

  const BG = "#14171e";
  const BUILDINGS_FROM = 0.2;
  const PIN_FONT = "bold 13px system-ui, sans-serif";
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

  const AIM_SLACK = 6;          // degrees
  const HOLD_MS = 500;
  const angleTo = (from, to) => ((to - from + 540) % 360) - 180;   // the short way round

  class MapView {
    constructor(canvas, onTap) {
      this.c = canvas;
      this.ctx = canvas.getContext("2d");
      this.onTap = onTap;
      this.g = null;
      this.heat = new Map();
      this.heatAlpha = 1;             // below 1: faded, under walks being compared
      this.overlays = [];             // walks being compared: [{ edges: [ids], colour, dash, letter }], side by side on a shared street
      this.plan = null;
      this.done = null;               // while walking: { step, m: metres into it } of the walker on the plan
      this.track = [];
      this.trailColour = "#4da3ff";
      this.pos = null;
      this.heading = null;            // degrees clockwise from north the walker faces, or null
      this.highlight = new Set();
      this.skipped = new Set();       // planned streets that were not walked (walk review): thin white dots
      this.onPaint = null;            // (x, y, first): Shift + drag with a mouse, instead of moving the map
      this.onGrab = null;             // (x, y): a press on something that can be dragged returns { move(dx, dy), drop(), cancel() }, else null
      this.blocked = new Set();       // streets marked as not walkable: drawn with crosses
      this.pins = [];
      this.pinOn = -1;                // the pin whose name box is open: ringed
      this.gates = [];                // [x, y, "S" | "E" | "S/E" | ""]: where walks start and end, white squares
      this.spots = [];                // spots tonight's walk must pass: white diamonds
      this.avoided = [];              // streets to keep off tonight: a no-entry sign where each was held
      this.oldPins = new Set();       // indexes of pins from earlier seasons: hollow stars
      this.onHold = null;             // (x, y): a finger held still on the map (or a right click), instead of a tap
      this.view = { cx: 0, cy: 0, scale: 0.3 };
      this.rot = 0;                   // the bearing at the top of the screen: 0 = north up
      this.aimAt = null;              // the bearing the map is turning to, or null
      this.onTurn = null;             // called with the bearing whenever it changes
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

    get rot() { return this._rot; }
    set rot(deg) {
      this._rot = deg;
      this._cos = Math.cos(deg * Math.PI / 180); this._sin = Math.sin(deg * Math.PI / 180);
      if (this.onTurn) this.onTurn(deg);
    }

    toScreen(x, y) {
      const { cx, cy, scale } = this.view, dx = (x - cx) * scale, dy = (cy - y) * scale;
      return [this.c.clientWidth / 2 + dx * this._cos + dy * this._sin, this.c.clientHeight / 2 - dx * this._sin + dy * this._cos];
    }
    toWorld(sx, sy) {
      const { cx, cy, scale } = this.view, [dx, dy] = this._unturn(sx - this.c.clientWidth / 2, sy - this.c.clientHeight / 2);
      return [cx + dx / scale, cy - dy / scale];
    }
    _unturn(u, v) { return [u * this._cos - v * this._sin, u * this._sin + v * this._cos]; }   // screen offset → north-up offset

    // Turns the map smoothly until bearing `deg` is at the top. Small changes are ignored (a phone in the hand sways)
    // unless exact is set.
    aim(deg, exact) {
      if (!exact && this.aimAt !== null && Math.abs(angleTo(this.aimAt, deg)) < AIM_SLACK) return;
      this.aimAt = deg;
      this._spin();
    }
    level() { this.aimAt = null; this.rot = 0; }        // north up at once
    _spin() {
      if (this._spinning) return;
      this._spinning = true;
      const step = () => {
        this._spinning = false;
        if (this.aimAt === null || this.pointers.size) return;       // a finger is moving the map: go on when it lifts
        const d = angleTo(this.rot, this.aimAt), last = Math.abs(d) < 0.5;
        this._turnTo(last ? this.aimAt : (this.rot + d * 0.18 + 360) % 360);
        this.requestDraw();
        if (!last) this._spin();
      };
      requestAnimationFrame(step);
    }
    // Turns about the walker's dot when it's on screen, else about the middle.
    _turnTo(deg) {
      const W = this.c.clientWidth, H = this.c.clientHeight;
      let p = this.pos ? this.toScreen(this.pos.x, this.pos.y) : [W / 2, H / 2];
      if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) p = [W / 2, H / 2];
      const [x0, y0] = this.toWorld(...p);
      this.rot = deg;
      const [x1, y1] = this.toWorld(...p);
      this.view.cx += x0 - x1; this.view.cy += y0 - y1;
    }

    // The world box around the screen grown by `pad` px (all four corners: the map may be turned).
    _worldBox(pad) {
      const W = this.c.clientWidth + pad, H = this.c.clientHeight + pad;
      const c = [[-pad, -pad], [W, -pad], [-pad, H], [W, H]].map((p) => this.toWorld(...p)), xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }

    _path(xy) {
      const ctx = this.ctx;
      ctx.beginPath();
      for (let i = 0; i < xy.length; i += 2) {
        const [sx, sy] = this.toScreen(xy[i], xy[i + 1]);
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
    }

    // Walks being compared: one lane each, next to one another where they share a street. Each has its own dash pattern
    // and letter besides its colour.
    _lanes() {
      const by = new Map();
      this.overlays.forEach((o, i) => { for (const id of new Set(o.edges)) { if (!by.has(id)) by.set(id, []); by.get(id).push(i); } });
      return by;
    }
    // A street's line on screen, moved `off` px to one side: the same side whichever way the street was drawn.
    _lane(xy, off) {
      const p = [], n = xy.length, dx = xy[n - 2] - xy[0], dy = xy[n - 1] - xy[1];
      for (let i = 0; i < n; i += 2) p.push(this.toScreen(xy[i], xy[i + 1]));
      const side = (Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy < 0) ? -off : off;
      return p.map(([x, y], i) => {
        const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [x - (b[1] - a[1]) / len * side, y + (b[0] - a[0]) / len * side];
      });
    }
    _drawOverlays(zoom, vis) {
      const ctx = this.ctx, w = Math.max(3, 4 * zoom), by = this._lanes();
      const stroke = (pts) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); };
      ctx.strokeStyle = "#101318";
      for (const [id, who] of by) if (vis(this.g.edges[id].box)) { ctx.lineWidth = who.length * w + 4; stroke(this._lane(this.g.edges[id].xy, 0)); }
      ctx.lineCap = "butt";
      for (const [id, who] of by) {
        if (!vis(this.g.edges[id].box)) continue;
        who.forEach((i, k) => {
          const o = this.overlays[i];
          ctx.strokeStyle = o.colour; ctx.lineWidth = w - 0.8; ctx.setLineDash(o.dash.map((d) => d * w / 3));
          stroke(this._lane(this.g.edges[id].xy, (k - (who.length - 1) / 2) * w));
        });
      }
      ctx.setLineDash([]); ctx.lineCap = "round";
    }
    // Up to three letters along each walk, on its own lane, clear of one another, home and the stars.
    _overlayTags(zoom) {
      if (!this.overlays.length) return [];
      const out = [], by = this._lanes(), w = Math.max(3, 4 * zoom), W = this.c.clientWidth, H = this.c.clientHeight;
      const taken = [...this.pins.map((p) => this.toScreen(p[0], p[1])), this.toScreen(...this.g.nodes[this.g.homeNode])];
      this.overlays.forEach((o, i) => {
        const n = o.edges.length;
        for (let part = 0; part < 3; part++) for (let j = 0; j < Math.ceil(n / 3); j++) {
          const id = o.edges[Math.floor(part * n / 3) + j];
          if (id === undefined) break;
          const who = by.get(id), pts = this._lane(this.g.edges[id].xy, (who.indexOf(i) - (who.length - 1) / 2) * w);
          const k = Math.floor((pts.length - 1) / 2), q = pts[Math.min(k + 1, pts.length - 1)], x = (pts[k][0] + q[0]) / 2, y = (pts[k][1] + q[1]) / 2;
          if (x < 12 || y < 12 || x > W - 12 || y > H - 12 || taken.some((t) => Math.hypot(t[0] - x, t[1] - y) < 25)) continue;
          taken.push([x, y]); out.push({ x, y, w: 11, text: o.letter });
          break;
        }
      });
      return out;
    }

    // Streets that can't be walked: a dark band with light crosses along it (a shape, not a colour).
    _drawBlocked(zoom, vis) {
      const ctx = this.ctx, gap = 16 * zoom, r = 3.2 * zoom;
      for (const id of this.blocked) {
        const e = this.g.edges[id];
        if (!e || !vis(e.box)) continue;
        ctx.strokeStyle = "rgba(16, 19, 24, 0.85)"; ctx.lineWidth = 7 * zoom;
        this._path(e.xy); ctx.stroke();
        ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.6 * zoom;
        let due = gap / 2, [px, py] = this.toScreen(e.xy[0], e.xy[1]);
        ctx.beginPath();
        for (let i = 2; i < e.xy.length; i += 2) {
          const [qx, qy] = this.toScreen(e.xy[i], e.xy[i + 1]), len = Math.hypot(qx - px, qy - py);
          for (; due <= len; due += gap) {
            const x = px + (qx - px) * due / len, y = py + (qy - py) * due / len;
            ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x - r, y + r); ctx.lineTo(x + r, y - r);
          }
          due -= len; px = qx; py = qy;
        }
        ctx.stroke();
      }
    }

    draw() {
      if (this._frame) { cancelAnimationFrame(this._frame); this._frame = 0; }      // this drawing is the one that was asked for
      const ctx = this.ctx, g = this.g;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, this.c.clientWidth, this.c.clientHeight);
      if (!g) return;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const zoom = Math.max(0.6, Math.min(2, this.view.scale / 0.35)), marks = this._marks();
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
        ctx.strokeStyle = `rgba(255, 196, 110, ${(0.6 + 0.4 * t) * this.heatAlpha})`;
        ctx.lineWidth = (3 + 4 * t) * zoom;
        this._path(g.edges[id].xy); ctx.stroke();
      }
      if (this.overlays.length) this._drawOverlays(zoom, vis);
      for (const id of this.highlight) {   // streets toggled on the summary map
        ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 6 * zoom;
        this._path(g.edges[id].xy); ctx.stroke();
      }
      for (const [style, width, dash] of [["rgba(16, 19, 24, 0.8)", 5.5, []], ["#ffffff", 2.4, [1, 6]]]) {   // planned, not walked
        ctx.strokeStyle = style; ctx.lineWidth = width * zoom; ctx.setLineDash(dash.map((d) => d * zoom));
        for (const id of this.skipped) if (g.edges[id] && vis(g.edges[id].box)) { this._path(g.edges[id].xy); ctx.stroke(); }
      }
      ctx.setLineDash([]);
      this._drawBlocked(zoom, vis);
      this._drawLabels();
      if (this.plan) {                     // tonight: white casing, dark dashes inside
        // While walking, the part already walked dims to a thin faint line and passed turns go.
        const k = this.done ? this.done.step : -1, behind = [], ahead = [];
        const lastStep = this.plan.steps.length - 1, endM = this.plan.endM;      // a way to a display stops beside it, not at the corner after it
        const upTo = (s, from) => {
          const rest = from ? Planner.cutStep(g, s, from)[1] : Planner.stepPoints(g, s);
          if (endM === undefined || s !== this.plan.steps[lastStep]) return rest.flat();
          const out = [rest[0]];
          for (let i = 1, left = endM - from; i < rest.length && left > 0; i++) {
            const [ax, ay] = rest[i - 1], [bx, by] = rest[i], len = Math.hypot(bx - ax, by - ay) || 1, t = Math.min(1, left / len);
            out.push([ax + t * (bx - ax), ay + t * (by - ay)]); left -= len;
          }
          return out.flat();
        };
        this.plan.steps.forEach((s, i) => {
          if (i < k) behind.push(this.g.edges[s.e].xy);
          else if (i === k) {
            behind.push(Planner.cutStep(g, s, this.done.m)[0].flat()); ahead.push(upTo(s, this.done.m));
          } else ahead.push(upTo(s, 0));
        });
        ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 2.5 * zoom;
        ctx.beginPath();                   // one stroke, so joints don't show as brighter dots
        for (const xy of behind) this._ringPath(xy, false);
        ctx.stroke();
        for (const [style, width, dash] of [["#ffffff", 8, []], ["#101318", 3, [9, 7]]]) {
          ctx.strokeStyle = style; ctx.lineWidth = width * zoom; ctx.setLineDash(dash.map((d) => d * zoom));
          for (const xy of ahead) this._path(xy), ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const m of marks.turns) this._pill(m);
      }
      if (this.track.length > 1) {         // GPS trail (footprints): dots in the chosen colour, each on a dark rim
        ctx.setLineDash([0, 10]);           // round caps turn zero-length dashes into round dots
        for (const [colour, width] of [["#101318", 7.5], [this.trailColour, 4.5]]) {
          ctx.strokeStyle = colour; ctx.lineWidth = width; this._path(this.track.flat()); ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      this.pins.forEach(([x, y], i) => this._star(...this.toScreen(x, y), this.oldPins.has(i)));   // pinned displays: white stars
      if (this.pins[this.pinOn]) {
        const [x, y] = this.toScreen(...this.pins[this.pinOn]);
        for (const [colour, width] of [["#101318", 6], ["#ffffff", 2.5]]) { ctx.beginPath(); ctx.arc(x, y, 19, 0, 7); ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.stroke(); }
      }
      for (const [x, y] of this.spots) this._diamond(...this.toScreen(x, y));
      for (const [x, y] of this.avoided) this._noEntry(...this.toScreen(x, y));
      const [hx, hy] = this.toScreen(...g.nodes[g.homeNode]);   // home: hollow ring
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 4; ctx.fillStyle = "#14171e";
      ctx.beginPath(); ctx.arc(hx, hy, 9, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      for (const m of marks.gates) this._square(m);
      for (const m of this._pinLabels(marks)) this._name(m);
      for (const m of this._overlayTags(zoom)) this._pill(m);
      if (this.pos) {                      // you: solid dot with rings, plus accuracy circle
        const [px, py] = this.toScreen(this.pos.x, this.pos.y);
        ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(px, py, Math.max(10, this.pos.acc * this.view.scale), 0, 2 * Math.PI); ctx.stroke();
        if (this.heading !== null) this._facing(px, py, this.heading - this.rot);
        ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(px, py, 9, 0, 2 * Math.PI); ctx.fill();
        ctx.fillStyle = "#101318"; ctx.beginPath(); ctx.arc(px, py, 5, 0, 2 * Math.PI); ctx.fill();
      }
    }

    // Aerial photos: the smallest level under everything (always ready), the sharp level on top as tiles decode.
    _drawPhotos() {
      const ctx = this.ctx, im = this.imagery, W = this.c.clientWidth, H = this.c.clientHeight;
      const { cx, cy, scale } = this.view, box = this._worldBox(0), lap = this.rot ? 0.5 : 0;   // turned tiles overlap a little: no seams
      ctx.save();
      ctx.translate(W / 2, H / 2); ctx.rotate(-this.rot * Math.PI / 180); ctx.translate(-W / 2, -H / 2);
      const top = im.levels.length - 1, z = Imagery.levelFor(im, this.view.scale * (window.devicePixelRatio || 1));
      for (const lv of z === top ? [top] : [top, z]) {
        for (const t of Imagery.tilesIn(im, lv, box)) {
          const bmp = this._photo(t.key, lv === top);
          if (!bmp) continue;
          const px = (x) => (x - cx) * scale + W / 2, py = (y) => (cy - y) * scale + H / 2;     // north-up; the canvas is turned
          const l = Math.floor(px(t.rect[0])) - lap, tp = Math.floor(py(t.rect[3])) - lap;       // whole pixels: no hairline seams between tiles
          ctx.drawImage(bmp, l, tp, Math.ceil(px(t.rect[2])) + lap - l, Math.ceil(py(t.rect[1])) + lap - tp);
        }
      }
      ctx.restore();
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
      const [x0, y0, x1, y1] = this._worldBox(20);
      return (b) => b[2] >= x0 && b[0] <= x1 && b[3] >= y0 && b[1] <= y1;
    }

    _ringPath(xy, close) {                 // adds to the current path
      const ctx = this.ctx, { cx, cy, scale } = this.view, w2 = this.c.clientWidth / 2, h2 = this.c.clientHeight / 2;
      const c = this._cos * scale, s = this._sin * scale;      // toScreen, inlined for speed
      for (let i = 0; i < xy.length; i += 2) {
        const dx = xy[i] - cx, dy = cy - xy[i + 1], sx = w2 + dx * c + dy * s, sy = h2 - dx * s + dy * c;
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
      // Names are placed in metres from the middle of the screen, turned with the map, so they always read upright.
      const { cx, cy } = this.view, hw = (W / 2 - 8) / scale, hh = (H / 2 - 8) / scale, view = [-hw, -hh, hw, hh];
      const turned = (x, y) => [(x - cx) * this._cos - (y - cy) * this._sin, (x - cx) * this._sin + (y - cy) * this._cos];
      const busy = this._busy(W, H), h = L.size + 4;
      for (const r of runs) {
        const w = ctx.measureText(r.name).width;
        let spot = null;
        for (const whole of r.segs) {      // the first spot on screen clear of the route, footprints and other names
          const [ax, ay] = turned(whole.ax, whole.ay), [bx, by] = turned(whole.bx, whole.by);
          const seg = Basemap.clipSeg({ ax, ay, bx, by }, view);
          for (const sp of seg ? Basemap.labelSpots(seg, w, scale) : []) {
            const sx = W / 2 + sp.x * scale, sy = H / 2 - sp.y * scale;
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
      const marks = this._marks();
      const occ = new Basemap.Occupancy(W, H), zoom = Math.max(0.6, Math.min(2, this.view.scale / 0.35));
      const scr = (xy) => { const out = []; for (let i = 0; i < xy.length; i += 2) out.push(...this.toScreen(xy[i], xy[i + 1])); return out; };
      if (this.plan) {
        for (const s of this.plan.steps) occ.line(scr(this.g.edges[s.e].xy), 4 * zoom + 2);
        for (const m of marks.turns) occ.line([m.x - m.w + 11, m.y, m.x + m.w - 11, m.y], 13);
      }
      if (this.track.length > 1) occ.line(scr(this.track.flat()), 3);
      for (const [x, y] of [...this.pins, ...this.spots, ...this.avoided]) occ.circle(...this.toScreen(x, y), 13);
      for (const m of this._pinLabels(marks)) occ.line([m.x - m.w, m.y, m.x + m.w, m.y], 10);
      for (const m of marks.gates) occ.circle(m.x, m.y, m.w + 2);
      if (this.g) occ.circle(...this.toScreen(...this.g.nodes[this.g.homeNode]), 12);
      if (this.pos) occ.circle(...this.toScreen(this.pos.x, this.pos.y), this.heading !== null ? 26 : 12);
      return occ;
    }

    // Which way the walker faces: a pointed arrowhead on the dot's rim (white with a dark edge; shape, not colour).
    _facing(px, py, deg) {
      const ctx = this.ctx;
      ctx.save(); ctx.translate(px, py); ctx.rotate(deg * Math.PI / 180);   // 0° points up the screen
      ctx.beginPath(); ctx.moveTo(0, -25); ctx.lineTo(9, -7); ctx.lineTo(0, -11); ctx.lineTo(-9, -7); ctx.closePath();
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2; ctx.lineJoin = "round";
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // Where the turn numbers and the S/E labels go on screen ({ x, y, w: half width, text }). Turns at one corner share a
    // marker ("4·7"); a label that would cover a marker moves beside it, and ax, ay keep the corner it belongs to.
    _marks() {
      const turns = [], k = this.done ? this.done.step : -1;
      for (const t of this.plan ? this.plan.turns : []) {
        if (t.step <= k) continue;
        const [x, y] = this.toScreen(t.at[0], t.at[1]), same = turns.find((m) => Math.hypot(m.x - x, m.y - y) < 6);
        if (same) { same.text += "·" + t.n; same.w = 5 + 3.8 * same.text.length; } else turns.push({ x, y, w: 11, text: String(t.n) });
      }
      const at = (p, w) => { const [x, y] = this.toScreen(p[0], p[1]); return { x, y, w }; };
      const taken = [...turns, ...[...this.spots, ...this.avoided].map((p) => at(p, 13)), ...(this.g ? [at(this.g.nodes[this.g.homeNode], 11)] : [])];
      const gates = this.gates.map(([gx, gy, text]) => {
        const [ax, ay] = this.toScreen(gx, gy), w = text.length > 1 ? 17 : 11;
        const over = (x, y) => taken.reduce((sum, m) => sum + Math.max(0, w + m.w + 3 - Math.abs(m.x - x)) * Math.max(0, 25 - Math.abs(m.y - y)), 0);
        let best = { x: ax, y: ay, over: over(ax, ay) };
        if (text) for (const d of [30, 44]) for (let i = 0; i < 8 && best.over > 0; i++) {
          const x = ax + (d + w - 11) * Math.cos(i * Math.PI / 4), y = ay - d * Math.sin(i * Math.PI / 4), o = over(x, y);
          if (o < best.over) best = { x, y, over: o };
        }
        const m = { x: best.x, y: best.y, w, text, ax, ay };
        taken.push(m);
        return m;
      });
      return { turns, gates };
    }

    // Names of the pinned displays ({ x, y, w: half width, text }): under the star, or on another side when a marker or
    // another name is there. No room on any side, or zoomed far out: no name.
    _pinLabels({ turns, gates }) {
      if (this.view.scale < 0.25 || !this.pins.some((p) => p[2])) return [];
      const at = ([x, y], w) => { const s = this.toScreen(x, y); return { x: s[0], y: s[1], w }; };
      const taken = [...turns, ...gates, ...[...this.pins, ...this.spots, ...this.avoided].map((p) => at(p, 12)), at(this.g.nodes[this.g.homeNode], 11)];
      if (this.pos) taken.push(at([this.pos.x, this.pos.y], 11));
      const out = [];
      this.ctx.font = PIN_FONT;
      for (const p of this.pins) {
        if (!p[2]) continue;
        const s = at(p, 0), text = p[2].length > 24 ? p[2].slice(0, 23).trimEnd() + "…" : p[2], w = this.ctx.measureText(text).width / 2 + 3;
        const spot = [[0, 22], [0, -22], [w + 15, 0], [-w - 15, 0]].map(([dx, dy]) => ({ x: s.x + dx, y: s.y + dy, w, text }))
          .find((m) => !taken.some((t) => Math.abs(t.x - m.x) < t.w + w && Math.abs(t.y - m.y) < 20));
        if (spot) { out.push(spot); taken.push(spot); }
      }
      return out;
    }

    _name({ x, y, text }) {
      const ctx = this.ctx;
      ctx.font = PIN_FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
      ctx.lineWidth = 5; ctx.strokeStyle = "#101318"; ctx.strokeText(text, x, y + 0.5);
      ctx.fillStyle = "#ffffff"; ctx.fillText(text, x, y + 0.5);
    }

    _pill({ x, y, w, text }) {
      const ctx = this.ctx;
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x - w + 11, y, 11, Math.PI / 2, Math.PI * 1.5); ctx.arc(x + w - 11, y, 11, -Math.PI / 2, Math.PI / 2); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#101318"; ctx.font = "bold 12px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(text, x, y + 0.5);
    }

    _square({ x: cx, y: cy, w, text, ax, ay }) {
      const ctx = this.ctx;
      if (cx !== ax || cy !== ay) {          // moved aside: a line to a small square on its corner
        for (const [style, width] of [["#101318", 6], ["#ffffff", 2.5]]) {
          ctx.strokeStyle = style; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(ax, ay); ctx.stroke();
        }
        ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.rect(ax - 5, ay - 5, 10, 10); ctx.fill(); ctx.stroke();
      }
      ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.rect(cx - w, cy - 11, 2 * w, 22); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#101318";
      if (!text) return ctx.fillRect(cx - 5, cy - 5, 10, 10);
      ctx.font = "bold 14px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(text, cx, cy + 0.5);
    }

    _diamond(cx, cy) {
      const ctx = this.ctx;
      for (const [r, fill] of [[13, "#ffffff"], [5, "#101318"]]) {
        ctx.beginPath(); ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy); ctx.closePath();
        ctx.fillStyle = fill; ctx.strokeStyle = "#101318"; ctx.lineWidth = 2; ctx.fill(); ctx.stroke();
      }
    }

    _noEntry(cx, cy) {                     // a ring with a bar through it
      const ctx = this.ctx;
      ctx.beginPath(); ctx.arc(cx, cy, 11, 0, 2 * Math.PI); ctx.fillStyle = "#101318"; ctx.fill();
      for (const [colour, width] of [["#101318", 6], ["#ffffff", 3]]) {
        ctx.strokeStyle = colour; ctx.lineWidth = width;
        ctx.beginPath(); ctx.arc(cx, cy, 10, 0, 2 * Math.PI); ctx.moveTo(cx - 7, cy - 7); ctx.lineTo(cx + 7, cy + 7); ctx.stroke();
      }
    }

    _star(cx, cy, hollow) {
      const ctx = this.ctx, R = 11, r = 4.8;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, rad = i % 2 ? r : R;
        const x = cx + rad * Math.cos(a), y = cy + rad * Math.sin(a);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
      if (hollow) { ctx.strokeStyle = "#101318"; ctx.lineWidth = 5; ctx.stroke(); }
      ctx.fillStyle = hollow ? "#101318" : "#ffffff"; ctx.strokeStyle = hollow ? "#ffffff" : "#101318"; ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
    }

    _bind() {
      const c = this.c;
      let grab = null;                     // what the press took hold of: dragged instead of the map
      let start = null, moved = false, pinch = null, painting = 0;   // painting: 1 armed (Shift held at the press), 2 under way
      let holding = 0;                     // the timer of a finger held still
      const hold = (x, y) => {             // onHold returns false where a hold means nothing: lifting the finger is then a tap
        clearTimeout(holding);
        if (!moved && this.onHold && this.onHold(...this.toWorld(x, y)) !== false) moved = true;
      };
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
        clearTimeout(holding);
        if (this.onHold && !moved && !e.button) holding = setTimeout(() => hold(e.offsetX, e.offsetY), HOLD_MS);
        painting = e.shiftKey && this.onPaint && this.pointers.size === 1 ? 1 : 0;
        if (grab) grab.cancel();             // a second finger
        grab = this.onGrab && !painting && this.pointers.size === 1 ? this.onGrab(...this.toWorld(e.offsetX, e.offsetY)) : null;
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
          if (Math.hypot(dx, dy) > 6) { moved = true; clearTimeout(holding); }
          if (moved && painting) {
            if (painting === 1) { this.onPaint(...this.toWorld(start.x, start.y), true); painting = 2; }
            this.onPaint(...this.toWorld(e.offsetX, e.offsetY), false);
          } else if (moved) {
            const [east, south] = this._unturn(dx, dy);
            if (grab) return grab.move(east / this.view.scale, -south / this.view.scale);
            this.view.cx = start.cx - east / this.view.scale; this.view.cy = start.cy + south / this.view.scale;
            this.follow = false; this.requestDraw();
          }
        }
      });
      const end = (e) => {
        clearTimeout(holding);
        this.pointers.delete(e.pointerId);
        anchor();
        const held = grab;
        grab = null;
        if (held && moved) { if (e.type === "pointerup") held.drop(); else held.cancel(); }
        if (this.aimAt !== null) this._spin();
        if (!moved && this.pointers.size === 0 && this.onTap && !(this.onHold && e.button === 2)) this.onTap(...this.toWorld(e.offsetX, e.offsetY));
      };
      c.addEventListener("pointerup", end);
      c.addEventListener("pointercancel", (e) => { moved = true; end(e); });
      c.addEventListener("contextmenu", (e) => {     // a mouse's right button; a phone's own long press must not open a menu
        if (!this.onHold) return;
        e.preventDefault();
        if (e.pointerType !== "touch") { moved = false; hold(e.offsetX, e.offsetY); }
      });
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
