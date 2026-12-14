// Canvas map drawn from the street graph (no tiles, works offline). Pan with one finger, pinch to zoom.
// Never colour alone: walked = brighter and thicker with use, tonight = white casing with dark dashes,
// not walked = thin grey; paths are dashed thin lines. Mid-walk, tonight's walked part is a thin faint line.
(function (root) {
  "use strict";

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
      this.highlight = new Set();
      this.pins = [];
      this.view = { cx: 0, cy: 0, scale: 0.3 };
      this.follow = false;
      this.pointers = new Map();
      this._bind();
      new ResizeObserver(() => this.resize()).observe(canvas);
    }

    setGraph(g) { this.g = g; this.fitRadius(1400); }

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
      ctx.fillStyle = "#14171e";
      ctx.fillRect(0, 0, this.c.clientWidth, this.c.clientHeight);
      if (!g) return;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      const zoom = Math.max(0.6, Math.min(2, this.view.scale / 0.35));

      for (const e of g.edges) {          // streets not walked: thin grey; paths dashed
        if (this.heat.has(e.id)) continue;
        ctx.strokeStyle = e.cls === "main" ? "#6b7385" : "#4a5162";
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
        ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(px, py, 9, 0, 2 * Math.PI); ctx.fill();
        ctx.fillStyle = "#101318"; ctx.beginPath(); ctx.arc(px, py, 5, 0, 2 * Math.PI); ctx.fill();
      }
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
      c.addEventListener("pointerdown", (e) => {
        c.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
        moved = false;
        start = { x: e.offsetX, y: e.offsetY, cx: this.view.cx, cy: this.view.cy };
        if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()];
          pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), scale: this.view.scale,
            mid: this.toWorld((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) };
        }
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
          moved = true; this.follow = false; this.draw();
        } else if (start && this.pointers.size === 1) {
          const dx = e.offsetX - start.x, dy = e.offsetY - start.y;
          if (Math.hypot(dx, dy) > 6) moved = true;
          if (moved) {
            this.view.cx = start.cx - dx / this.view.scale; this.view.cy = start.cy + dy / this.view.scale;
            this.follow = false; this.draw();
          }
        }
      });
      const end = (e) => {
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) pinch = null;
        if (!moved && this.pointers.size === 0 && this.onTap) this.onTap(...this.toWorld(e.offsetX, e.offsetY));
        if (this.pointers.size === 0) start = null;
      };
      c.addEventListener("pointerup", end);
      c.addEventListener("pointercancel", (e) => { moved = true; end(e); });
      c.addEventListener("wheel", (e) => {
        e.preventDefault();
        const before = this.toWorld(e.offsetX, e.offsetY);
        this.view.scale = Math.max(0.05, Math.min(6, this.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        const after = this.toWorld(e.offsetX, e.offsetY);
        this.view.cx += before[0] - after[0]; this.view.cy += before[1] - after[1];
        this.draw();
      }, { passive: false });
    }
  }

  root.MapView = MapView;
})(this);
