// Route planner: pure functions, no DOM. Works in the browser (window.Planner) and in node tests.
// Graph geometry is in metres east (x) / north (y) of the seed's origin.
(function (root) {
  "use strict";

  const CLASS_COST = { side: 1.0, service: 1.3, path: 1.15, main: 2.2 };
  const CLASS_VALUE = { side: 1.0, service: 0.4, path: 0.5, main: 0.25 };
  const NEAR_HOME_M = 120;      // streets this close to home may repeat without penalty and score nothing
  const PACE_MPS = 1.39;        // about 5 km/h

  function rng(seed) {          // mulberry32
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildGraph(seed) {
    const nodes = seed.nodes;
    const adj = nodes.map(() => []);
    const edges = seed.edges.map((e, i) => {
      adj[e[0]].push([e[1], i]);
      adj[e[1]].push([e[0], i]);
      const key = seed.keys ? seed.keys[i] : String(i);
      return { id: i, key, a: e[0], b: e[1], m: e[2], cls: e[3], houses: e[4], name: seed.names[e[5]] || "", xy: e[6] };
    });
    const keyIndex = new Map(edges.map((e) => [e.key, e.id]));
    const g = { nodes, edges, adj, home: seed.home, dist: null, names: seed.names, keyIndex };
    setHome(g, seed.home);
    return g;
  }

  // Move home to a node: distances from home and the "near home" streets follow.
  function setHome(g, node) {
    g.home = node;
    const [hx, hy] = g.nodes[node];
    g.dist = g.nodes.map(([x, y]) => Math.hypot(x - hx, y - hy));
    g.edges.forEach((e) => { e.nearHome = g.dist[e.a] <= NEAR_HOME_M && g.dist[e.b] <= NEAR_HOME_M; });
  }

  // history: Map edgeId → { last: ms timestamp, count }
  function history(walks) {
    const h = new Map();
    for (const w of walks) {
      const t = Date.parse(w.date);
      for (const id of w.edges) {
        const cur = h.get(id);
        if (!cur) h.set(id, { last: t, count: 1 });
        else { cur.count += 1; if (t > cur.last) cur.last = t; }
      }
    }
    return h;
  }

  // 1 for never walked; 0.05..0.5 for walked, rising with time since the last walk.
  function freshness(hist, id, now) {
    const h = hist.get(id);
    if (!h) return 1;
    const days = (now - h.last) / 86400000;
    return 0.05 + 0.45 * Math.min(Math.max(days, 0) / 180, 1);
  }

  function edgeValue(e, fresh) {
    if (e.nearHome) return 0;
    const base = e.houses > 0 ? e.houses : (e.cls === "side" ? e.m / 25 : e.m / 100);
    return base * (CLASS_VALUE[e.cls] || 0.5) * fresh;
  }

  // Dijkstra from src to dst with a cost per edge id; returns [{e, from, to}] or null.
  function shortest(g, src, dst, cost) {
    const n = g.nodes.length;
    const d = new Float64Array(n).fill(Infinity);
    const via = new Int32Array(n).fill(-1);
    const heap = [[0, src]];
    d[src] = 0;
    while (heap.length) {
      // small binary heap
      const [du, u] = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m], heap[i]];
          i = m;
        }
      }
      if (du > d[u]) continue;
      if (u === dst) break;
      for (const [v, id] of g.adj[u]) {
        const nd = du + cost(id);
        if (nd < d[v]) {
          d[v] = nd; via[v] = id;
          heap.push([nd, v]);
          for (let i = heap.length - 1; i > 0;) {
            const p = (i - 1) >> 1;
            if (heap[p][0] <= heap[i][0]) break;
            [heap[p], heap[i]] = [heap[i], heap[p]];
            i = p;
          }
        }
      }
    }
    if (!isFinite(d[dst])) return null;
    const path = [];
    for (let v = dst; v !== src;) {
      const e = g.edges[via[v]];
      const u = e.a === v ? e.b : e.a;
      path.push({ e: e.id, from: u, to: v });
      v = u;
    }
    return path.reverse();
  }

  function nearestNode(g, x, y, avoidMain) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < g.nodes.length; i++) {
      if (avoidMain && g.adj[i].every(([, id]) => g.edges[id].cls === "main")) continue;
      const d = (g.nodes[i][0] - x) ** 2 + (g.nodes[i][1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  function scoreRoute(g, steps, fresh) {
    const seen = new Set();
    let score = 0, length = 0, newM = 0, houses = 0, newStreets = 0, repeatM = 0;
    for (const s of steps) {
      const e = g.edges[s.e];
      length += e.m;
      if (seen.has(e.id)) { if (!e.nearHome) repeatM += e.m; continue; }
      seen.add(e.id);
      const f = fresh(e.id);
      score += edgeValue(e, f);
      if (f === 1 && !e.nearHome) { newM += e.m; houses += e.houses; newStreets += 1; }
    }
    score -= repeatM / 100;   // discourage there-and-back stretches
    return { score, length, newM, houses, newStreets, repeatM, edgeSet: seen };
  }

  function jaccard(a, b) {
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter || 1);
  }

  // Plan a loop from home. opts: { target, tol, walks, now, seed, tries, avoid: [edgeSet] }
  function plan(g, opts) {
    const target = opts.target, tol = opts.tol ?? 0.1;
    const now = opts.now ?? Date.now();
    const hist = history(opts.walks || []);
    const fresh = (id) => freshness(hist, id, now);
    const rand = rng(opts.seed ?? 1);
    const tries = opts.tries ?? 250;
    const avoid = opts.avoid || [];
    const [hx, hy] = g.nodes[g.home];
    const baseCost = g.edges.map((e) => {
      const f = fresh(e.id);
      const pull = e.nearHome ? 1 : 1 - 0.45 * f * (e.houses > 0 || e.cls === "side" ? 1 : 0.5);
      return e.m * (CLASS_COST[e.cls] || 1.2) * pull;
    });
    let scale = 1;
    const candidates = [];
    for (let t = 0; t < tries; t++) {
      const r = (target / 4.2) * scale * (0.75 + 0.5 * rand());
      const th = rand() * 2 * Math.PI;
      const spread = (0.7 + 1.0 * rand()) * (rand() < 0.5 ? -1 : 1);
      const w1 = nearestNode(g, hx + r * Math.sin(th), hy + r * Math.cos(th), true);
      const w2 = nearestNode(g, hx + r * Math.sin(th + spread), hy + r * Math.cos(th + spread), true);
      if (w1 < 0 || w2 < 0 || w1 === w2 || w1 === g.home || w2 === g.home) continue;
      const used = new Set();
      const cost = (id) => baseCost[id] * (used.has(id) && !g.edges[id].nearHome ? 6 : 1);
      const steps = [];
      let ok = true;
      for (const [a, b] of [[g.home, w1], [w1, w2], [w2, g.home]]) {
        const leg = shortest(g, a, b, cost);
        if (!leg) { ok = false; break; }
        leg.forEach((s) => used.add(s.e));
        steps.push(...leg);
      }
      if (!ok) continue;
      const s = scoreRoute(g, steps, fresh);
      scale *= Math.min(1.25, Math.max(0.8, Math.sqrt(target / s.length)));
      if (Math.abs(s.length - target) > tol * target) continue;
      candidates.push({ steps, ...s });
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      if (avoid.every((set) => jaccard(set, c.edgeSet) < 0.6)) return finish(g, c);
    }
    return candidates.length ? finish(g, candidates[0]) : null;
  }

  function finish(g, c) {
    return {
      steps: c.steps, length: c.length, score: c.score, newM: c.newM, houses: c.houses,
      newStreets: c.newStreets, repeatM: c.repeatM, edgeSet: c.edgeSet,
      minutes: Math.round(c.length / PACE_MPS / 60), turns: turns(g, c.steps),
    };
  }

  // Oriented polyline of one step, as [[x,y], ...] from its start node to its end node.
  function stepPoints(g, s) {
    const e = g.edges[s.e];
    const pts = [];
    for (let i = 0; i < e.xy.length; i += 2) pts.push([e.xy[i], e.xy[i + 1]]);
    return s.from === e.a ? pts : pts.reverse();
  }

  function bearing(p, q) { return Math.atan2(q[0] - p[0], q[1] - p[1]) * 180 / Math.PI; }

  // Numbered turns where the street changes or the route bends sharply.
  function turns(g, steps) {
    const out = [];
    for (let i = 1; i < steps.length; i++) {
      const a = stepPoints(g, steps[i - 1]), b = stepPoints(g, steps[i]);
      const ea = g.edges[steps[i - 1].e], eb = g.edges[steps[i].e];
      const din = bearing(a[Math.max(0, a.length - 2)], a[a.length - 1]);
      const dout = bearing(b[0], b[Math.min(1, b.length - 1)]);
      let delta = ((dout - din + 540) % 360) - 180;
      const sameName = ea.name && ea.name === eb.name;
      if (Math.abs(delta) < 30 && (sameName || !eb.name || !ea.name && !eb.name)) continue;
      if (sameName && Math.abs(delta) < 60) continue;
      const side = delta > 0 ? "right" : "left";
      const word = Math.abs(delta) > 150 ? "Turn back" : Math.abs(delta) >= 60 ? `Turn ${side}`
        : Math.abs(delta) >= 30 ? `Bear ${side}` : "Continue";
      const onto = eb.name ? ` onto ${eb.name}` : eb.cls === "path" ? " onto the path" : "";
      out.push({ n: out.length + 1, step: i, at: b[0], text: word + onto });
    }
    return out;
  }

  // Edges whose segments lie within maxM of point (x, y); nearest first.
  function edgesNear(g, x, y, maxM) {
    const out = [];
    for (const e of g.edges) {
      let best = Infinity;
      for (let i = 0; i + 3 < e.xy.length; i += 2) {
        const ax = e.xy[i], ay = e.xy[i + 1], bx = e.xy[i + 2], by = e.xy[i + 3];
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
      if (best <= maxM) out.push([best, e.id]);
    }
    return out.sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  }

  // Coverage of side streets: metres walked since `sinceMs` out of all side-street metres.
  function coverage(g, walks, sinceMs) {
    const walked = new Set();
    for (const w of walks) if (Date.parse(w.date) >= sinceMs) w.edges.forEach((id) => walked.add(id));
    let total = 0, done = 0;
    for (const e of g.edges) {
      if (e.cls !== "side") continue;
      total += e.m;
      if (walked.has(e.id)) done += e.m;
    }
    return { total, done, share: total ? done / total : 0 };
  }

  // Lights tour: a loop from home through as many pinned nodes as fit within maxM, by cheapest insertion.
  // pinNodes: graph node ids. Returns a plan-shaped result plus `visited` (pin node ids, in walking order).
  function tour(g, pinNodes, opts) {
    const maxM = opts.maxM;
    const stops = [...new Set(pinNodes)].filter((n) => n !== g.home);
    if (!stops.length) return null;
    const lenCost = (id) => g.edges[id].m * (CLASS_COST[g.edges[id].cls] === 2.2 ? 1.3 : 1);
    const pts = [g.home, ...stops];
    const legs = new Map();                           // "a,b" → { m, path }
    const leg = (a, b) => {
      const k = a + "," + b;
      if (!legs.has(k)) {
        const path = shortest(g, a, b, lenCost);
        legs.set(k, path ? { m: path.reduce((s, st) => s + g.edges[st.e].m, 0), path } : { m: Infinity, path: null });
      }
      return legs.get(k);
    };
    let order = [g.home, g.home];
    let total = 0;
    const left = new Set(stops);
    for (;;) {
      let best = null;
      for (const s of left) {
        for (let i = 0; i + 1 < order.length; i++) {
          const add = leg(order[i], s).m + leg(s, order[i + 1]).m - leg(order[i], order[i + 1]).m;
          if (!best || add < best.add) best = { s, i, add };
        }
      }
      if (!best || total + best.add > maxM) break;
      order.splice(best.i + 1, 0, best.s);
      total += best.add;
      left.delete(best.s);
    }
    if (order.length === 2) return null;
    // Walk it with a mild penalty on re-used streets, so the way back differs from the way out where it can.
    const used = new Set();
    const cost = (id) => lenCost(id) * (used.has(id) && !g.edges[id].nearHome ? 3 : 1);
    const steps = [];
    for (let i = 0; i + 1 < order.length; i++) {
      const path = shortest(g, order[i], order[i + 1], cost);
      path.forEach((s) => used.add(s.e));
      steps.push(...path);
    }
    const hist = history(opts.walks || []);
    const now = opts.now ?? Date.now();
    const s = scoreRoute(g, steps, (id) => freshness(hist, id, now));
    return { ...finish(g, { steps, ...s }), visited: order.slice(1, -1), skipped: [...left] };
  }

  // Node nearest to a point (for pins).
  function nodeNear(g, x, y) { return nearestNode(g, x, y, false); }

  // Stored walks name edges by stable key; the planner works with this graph's edge ids.
  function walksToIds(g, walks) {
    return walks.map((w) => ({ ...w, edges: w.edges.map((k) => g.keyIndex.get(k)).filter((id) => id !== undefined) }));
  }

  const api = { buildGraph, setHome, walksToIds, tour, nodeNear, history, freshness, edgeValue, shortest, plan, turns, stepPoints, scoreRoute,
    edgesNear, coverage, jaccard, rng, PACE_MPS, NEAR_HOME_M };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Planner = api;
})(this);
