// Route planner: pure functions, no DOM. Works in the browser (window.Planner) and in node tests.
// Graph geometry is in metres east (x) / north (y) of the seed's origin.
(function (root) {
  "use strict";

  const CLASS_COST = { side: 1.0, service: 1.3, path: 1.15, main: 2.2 };
  const CLASS_VALUE = { side: 1.0, service: 0.4, path: 0.5, main: 0.25 };
  const NEAR_HOME_M = 120;      // streets this close to home may repeat without penalty and score nothing
  const PACE_MPS = 1.39;        // about 5 km/h, until enough walks were timed (paceOf)
  const OLD_PENALTY = 1;        // score lost per metre of street walked before (away from home), most when walked lately
  const NEW_HOUSE = 8;          // score of each house on a street never walked: the loop past the most of them wins
  const MAIN_PENALTY = 0.5;     // score lost per metre of main road, so an unwalked one isn't a cheap way to a "new" loop
  const REPEAT_PENALTY = 1;     // score lost per metre the loop walks twice (away from home). Lower: more new streets, since many
                                // lie behind a single way in; higher: fewer repeats, more walked streets and main roads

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
    // home, gates: where tonight's walk starts and ends; homeNode, homeGates: the real home and its entrances (see setStart).
    const g = { nodes, edges, adj, home: seed.home, gates: [seed.home], homeNode: seed.home, homeGates: [seed.home], avoided: new Set(),
      dist: null, names: seed.names, keyIndex };
    setHome(g, seed.home);
    return g;
  }

  // Move home to a node: distances from home and the "near home" streets follow.
  function setHome(g, node) {
    g.homeNode = node;
    g.homeGates = [node];
    const [hx, hy] = g.nodes[node];
    g.dist = g.nodes.map(([x, y]) => Math.hypot(x - hx, y - hy));
    setStart(g, null);
    closeOff(g);
  }

  // A walk that starts and ends somewhere else (a parked car): `node` stands in for home in every plan, and the streets
  // around it are the ones that may repeat. Home itself, its entrances and the distances from it stay. null: from home again.
  function setStart(g, node) {
    const away = node !== null && node !== undefined;
    g.home = away ? node : g.homeNode;
    g.gates = away ? [node] : g.homeGates;
    const [x, y] = g.nodes[g.home], near = (n) => Math.hypot(g.nodes[n][0] - x, g.nodes[n][1] - y) <= NEAR_HOME_M;
    g.edges.forEach((e) => { e.nearHome = near(e.a) && near(e.b); });
  }

  // Entrances: the corners where every walk starts and ends (any of them, not always the same one), for a home with few
  // ways out. The streets between home and them stay out of every route. None: walks start and end at home.
  // Returns whether the corners close home off; if not (another way out, or too large a piece), only start and end follow.
  function setGates(g, nodes) {
    g.homeGates = nodes.length ? [...new Set(nodes)] : [g.homeNode];
    setStart(g, null);
    return closeOff(g);
  }
  const INSIDE_MAX = 60;        // corners: more than this around home is a neighbourhood, not a driveway or a complex
  function closeOff(g) {        // sets e.off (no route uses it): marked as not walkable, avoided tonight, or inside the entrances
    g.edges.forEach((e) => { e.inside = false; e.off = !!e.blocked || g.avoided.has(e.id); });
    if (g.homeGates.includes(g.homeNode)) return false;
    const gates = new Set(g.homeGates), seen = new Set([g.homeNode]), queue = [g.homeNode], inside = [];
    while (queue.length) {
      for (const [m, id] of g.adj[queue.pop()]) {
        if (g.edges[id].blocked) continue;
        inside.push(id);
        if (gates.has(m) || seen.has(m)) continue;
        seen.add(m); queue.push(m);
        if (seen.size > INSIDE_MAX) return false;
      }
    }
    for (const id of inside) g.edges[id].inside = g.edges[id].off = true;
    return true;
  }

  // Streets that can't be walked (marked by the user): no route uses them, and they don't count as crossings or coverage.
  function setBlocked(g, ids) {
    g.edges.forEach((e) => { e.blocked = false; });
    for (const id of ids) if (g.edges[id]) g.edges[id].blocked = true;
    closeOff(g);
  }
  // Streets to keep off tonight only: no route uses them, but they stay part of the map, its coverage and what GPS may find.
  function setAvoided(g, ids) { g.avoided = new Set(ids); closeOff(g); }
  const openEdges = (g, n, mark = "off") => g.adj[n].reduce((k, [, id]) => k + (g.edges[id][mark] ? 0 : 1), 0);
  const metresOf = (g) => (id) => (g.edges[id].off ? Infinity : g.edges[id].m);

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
  // dst -1: the cost from src to every node instead (Infinity where no way leads).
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
    if (dst < 0) return d;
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

  // minDegree 3: only real crossings, so a loop never has to turn back at a dead end or mid-street.
  function nearestNode(g, x, y, avoidMain, minDegree = 0, mark = "off") {
    let best = -1, bd = Infinity;
    for (let i = 0; i < g.nodes.length; i++) {
      if (g.adj[i].length < minDegree || openEdges(g, i, mark) < Math.max(minDegree, 1)) continue;
      if (avoidMain && g.adj[i].every(([, id]) => g.edges[id].cls === "main")) continue;
      const d = (g.nodes[i][0] - x) ** 2 + (g.nodes[i][1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  function scoreRoute(g, steps, fresh) {
    const seen = new Set();
    let score = 0, length = 0, newM = 0, houses = 0, newStreets = 0, repeatM = 0, oldM = 0;
    for (const s of steps) {
      const e = g.edges[s.e];
      length += e.m;
      if (seen.has(e.id)) { if (!e.nearHome) repeatM += e.m; continue; }
      seen.add(e.id);
      const f = fresh(e.id);
      score += edgeValue(e, f);
      if (e.cls === "main") score -= e.m * MAIN_PENALTY;
      if (e.nearHome) continue;
      if (f === 1) { score += e.houses * NEW_HOUSE; newM += e.m; houses += e.houses; newStreets += 1; }
      else { oldM += e.m; score -= e.m * (1 - f) * OLD_PENALTY; }   // a loop of new streets beats one with more houses on old ones
    }
    score -= repeatM * REPEAT_PENALTY;   // the same street twice in one loop is worse than an old street
    return { score, length, newM, houses, newStreets, repeatM, oldM, edgeSet: seen };
  }

  // Dead legs: places where the route walks a street and turns straight back along it (away from home).
  // Returns the step indexes where the U-turn happens.
  function uturns(g, steps) {
    const out = [];
    for (let i = 1; i < steps.length; i++) {
      if (steps[i].e === steps[i - 1].e && !g.edges[steps[i].e].nearHome) out.push(i);
    }
    return out;
  }

  // Remove walk-in-and-straight-back stretches (each U-turn and the street pairs around it), away from home.
  // keep: edge ids that stay even so (a spot on a dead-end street).
  function cutDeadLegs(g, steps, keep) {
    const out = [];
    for (const s of steps) {
      const top = out[out.length - 1];
      if (top && top.e === s.e && top.from === s.to && !g.edges[s.e].nearHome && !(keep && keep.has(s.e))) out.pop();
      else out.push(s);
    }
    return out;
  }

  function jaccard(a, b) {
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter || 1);
  }

  // Routing cost per edge: metres, weighted by street class, and cheaper the fresher the street.
  function freshCost(g, fresh) {
    return g.edges.map((e) => {
      if (e.off) return Infinity;
      const f = fresh(e.id);
      const pull = e.nearHome ? 1 : 1 - 0.45 * f * (e.houses > 0 || e.cls === "side" ? 1 : 0.5);
      return e.m * (CLASS_COST[e.cls] || 1.2) * pull;
    });
  }

  // Walking speed in metres a second: all the distance of the last PACE_WALKS timed walks over all their time, stops included.
  // A walk is timed by its GPS trail, or by the distance and seconds the map file has for it (m, s). One far off walking
  // speed (Finish forgotten for hours, a ride home) doesn't count.
  const PACE_WALKS = 30, PACE_LEAST = 10, PACE_STEP_M = 10;
  function timed(w) {
    if (!w.track || w.track.length < 2) return { m: w.m, s: w.s };
    let m = 0, q = w.track[0];               // in steps of 10 m or more: the jitter between fixes isn't distance
    for (const p of w.track) {
      const d = Math.hypot((p[1] - q[1]) * 110540, (p[2] - q[2]) * 111320 * Math.cos(p[1] * Math.PI / 180));
      if (d >= PACE_STEP_M) { m += d; q = p; }
    }
    return { m, s: (w.track[w.track.length - 1][0] - w.track[0][0]) / 1000 };
  }
  function paceOf(walks) {
    let m = 0, s = 0, n = 0;
    for (const w of [...walks].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))) {
      const t = timed(w), v = t.m / t.s;
      if (!(t.s >= 300 && v >= 0.6 && v <= 2.2)) continue;
      m += t.m; s += t.s;
      if (++n === PACE_WALKS) break;
    }
    return n >= PACE_LEAST ? m / s : PACE_MPS;
  }

  // Walk length setting, in minutes at the walking speed. stepLength: the next 5-minute mark up (dir 1) or down (-1).
  const LENGTH_MIN = 20, LENGTH_MAX = 90;
  const metresFor = (minutes, pace = PACE_MPS) => minutes * 60 * pace;
  const minutesFor = (m, pace = PACE_MPS) => Math.round(m / pace / 60);
  function stepLength(minutes, dir) {
    const next = dir > 0 ? (Math.floor(minutes / 5) + 1) * 5 : (Math.ceil(minutes / 5) - 1) * 5;
    return Math.min(LENGTH_MAX, Math.max(LENGTH_MIN, next));
  }

  // Plan a loop from home. opts: { target, tol, walks, now, seed, tries, wanders, avoid: [edgeSet] }
  // Two generators fill one list of candidates, and the best-scoring one wins: two turning points joined by cheapest
  // legs (tries), and wandering loops (wanders, see wander()).
  // Optional: stops (edge ids the loop must walk), start (a node to begin at instead of home), arrived (the edge walked
  // to get there: no turning back along it if that can be helped) and used (edge ids walked already tonight). With stops
  // or a start only wandering is used, and the shortest way is the answer when nothing else fits (direct: true).
  // Each loop runs between two of the entrances (g.gates: home itself when none are marked), or from start to one of them.
  function plan(g, opts) {
    const metres = metresOf(g), reach = opts.stops && opts.stops.length ? shortest(g, g.gates[0], -1, metres) : null;
    const stops = reach ? [...new Set(opts.stops)].filter((id) => !g.edges[id].off && isFinite(reach[g.edges[id].a])) : [];
    const special = stops.length > 0 || opts.start !== undefined || opts.arrived !== undefined;
    let pairs = opts.start !== undefined ? g.gates.map((goal) => ({ start: opts.start, goal }))
      : g.gates.flatMap((start, i) => g.gates.slice(i).map((goal) => ({ start, goal })));
    if (special) {
      for (const p of pairs) {
        p.direct = shortestVia(g, p.start, p.goal, stops);
        p.directM = p.direct ? p.direct.reduce((m, s) => m + g.edges[s.e].m, 0) : Infinity;
      }
      pairs = pairs.filter((p) => p.direct).sort((p, q) => p.directM - q.directM);
      if (!pairs.length) return null;
    }
    const directM = special ? pairs[0].directM : 0;
    const target = Math.max(opts.target, stops.length ? directM : 0), tol = opts.tol ?? 0.1;
    const now = opts.now ?? Date.now();
    const hist = history(opts.walks || []);
    const fresh = (id) => freshness(hist, id, now);
    const rand = rng(opts.seed ?? 1);
    const share = (n) => Math.ceil(n / pairs.length);
    const tries = special ? 0 : share(opts.tries ?? 250), wanders = share(opts.wanders ?? (special ? 600 : 300));
    const avoid = opts.avoid || [];
    const baseCost = freshCost(g, fresh);
    const candidates = [];
    let short = null;
    for (const { start, goal, directM: least } of pairs) {
      const [hx, hy] = g.nodes[start];
      let scale = 1;
      for (let t = 0; t < tries; t++) {
        const r = (target / 4.2) * scale * (0.75 + 0.5 * rand());
        const th = rand() * 2 * Math.PI;
        const spread = (0.7 + 1.0 * rand()) * (rand() < 0.5 ? -1 : 1);
        const w1 = nearestNode(g, hx + r * Math.sin(th), hy + r * Math.cos(th), true, 3);
        const w2 = nearestNode(g, hx + r * Math.sin(th + spread), hy + r * Math.cos(th + spread), true, 3);
        if (w1 < 0 || w2 < 0 || w1 === w2 || w1 === start || w2 === goal) continue;
        const used = new Set();
        let arrived = -1;              // a leg may not leave a waypoint along the street it arrived on
        const cost = (id) => id === arrived ? Infinity : baseCost[id] * (used.has(id) && !g.edges[id].nearHome ? 6 : 1);
        let steps = [];
        let ok = true;
        for (const [a, b] of [[start, w1], [w1, w2], [w2, goal]]) {
          const leg = shortest(g, a, b, cost);
          if (!leg) { ok = false; break; }
          leg.forEach((s) => used.add(s.e));
          steps.push(...leg);
          arrived = leg[leg.length - 1].e;
        }
        if (!ok) continue;
        steps = cutDeadLegs(g, steps);
        const s = scoreRoute(g, steps, fresh);
        scale *= Math.min(1.25, Math.max(0.8, Math.sqrt(target / s.length)));
        if (Math.abs(s.length - target) > tol * target) continue;
        candidates.push({ steps, ...s });
      }
      const w = { target, tol, fresh, rand, baseCost, tries: wanders, special, start, goal, stops,
        arrived: opts.arrived, used: opts.used, short: null };
      if (!special || least <= target * (1 + tol)) wander(g, w, candidates);
      if (w.short && (!short || w.short.length > short.length)) short = w.short;
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      if (avoid.every((set) => jaccard(set, c.edgeSet) < 0.6)) return finish(g, c);
    }
    if (!special) return candidates.length ? finish(g, candidates[0]) : null;
    if (candidates.length) return { ...finish(g, candidates[0]), direct: candidates[0].length <= directM + 1 };
    if (short && short.length > directM) return finish(g, short);
    return { ...finish(g, { steps: pairs[0].direct, ...scoreRoute(g, pairs[0].direct, fresh) }), direct: true };
  }

  // The stops in a sensible walking order from `start` to `goal`, by cheapest insertion. from(n): metres from n to every node.
  function orderStops(g, start, goal, stops, from) {
    const order = [], node = (id) => g.edges[id].a;
    const gap = (a, b) => from(b)[a];
    for (const id of stops) {
      let best = null;
      for (let i = 0; i <= order.length; i++) {
        const a = i ? node(order[i - 1]) : start, b = i < order.length ? node(order[i]) : goal;
        const add = gap(a, node(id)) + gap(node(id), b) - gap(a, b);
        if (!best || add < best.add) best = { i, add };
      }
      order.splice(best.i, 0, id);
    }
    return order;
  }
  function distances(g) {                // metres from a node to every node, each worked out once
    const known = new Map();
    return (n) => {
      if (!known.has(n)) known.set(n, shortest(g, n, -1, metresOf(g)));
      return known.get(n);
    };
  }
  // A short way from `start` along every stop's street to `goal`; null when there is none. After a stop it turns straight
  // back only in a dead end, or where going on would cost over TURN_BACK_M more.
  const TURN_BACK_M = 400;
  function shortestVia(g, start, goal, stops) {
    const from = distances(g), cost = metresOf(g);
    if (!isFinite(from(goal)[start])) return null;
    const order = orderStops(g, start, goal, stops, from), steps = [];
    let at = start;
    const metres = (way) => way.reduce((m, s) => m + g.edges[s.e].m, 0);
    const wayTo = (dst) => {
      const last = steps.length ? steps[steps.length - 1].e : -1, way = shortest(g, at, dst, cost);
      if (!way.length || way[0].e !== last) return way;
      const on = shortest(g, at, dst, (id) => (id === last ? Infinity : cost(id)));
      return on && metres(on) <= metres(way) + TURN_BACK_M ? on : way;
    };
    order.forEach((id, i) => {
      if (steps.some((s) => s.e === id)) return;
      const e = g.edges[id], next = from(i + 1 < order.length ? g.edges[order[i + 1]].a : goal);
      const aFirst = from(e.a)[at] + next[e.b] <= from(e.b)[at] + next[e.a];
      const [enter, leave] = aFirst ? [e.a, e.b] : [e.b, e.a];
      const way = wayTo(enter);
      steps.push(...way);
      at = enter;
      if (!way.some((s) => s.e === id)) { steps.push({ e: id, from: enter, to: leave }); at = leave; }
    });
    return steps.concat(wayTo(goal));
  }

  // The second way to build loops: wander from home, at each corner choosing among the streets that still leave
  // enough distance to get home, new streets first, then take the cheapest way home. Where the new streets lie in
  // patches between walked ones, this fills a loop with them better than two turning points and shortest legs do.
  // Streets that only lead to a dead end are never entered, except to reach a stop.
  // With stops, it wanders towards each in turn: part of the spare distance is spent before each one, at random.
  const WANDER_NEW = 12, WANDER_USED = 0.02, WANDER_STRAIGHT = 1.6;
  function wander(g, o, out) {
    const { target, tol, fresh, rand, baseCost, special, start, goal: end, stops } = o;
    const open = (id) => !g.edges[id].off;
    const gated = !g.gates.includes(g.home);              // entrances are on through streets: a loop may pass one on its way
    const from = distances(g), toHome = from(end), keep = new Set(stops);
    const order = stops.length ? orderStops(g, start, end, stops, from) : [];
    const deg = g.adj.map((a) => a.reduce((k, [, id]) => k + (open(id) ? 1 : 0), 0));
    const stub = new Uint8Array(g.edges.length);          // streets on a dead-end branch
    const queue = [];
    deg.forEach((k, n) => { if (k === 1 && n !== end && n !== start) queue.push(n); });
    while (queue.length) {
      const n = queue.pop();
      for (const [m, id] of g.adj[n]) {
        if (!open(id) || stub[id]) continue;
        stub[id] = 1;
        if (--deg[m] === 1 && m !== end && m !== start) queue.push(m);
      }
    }
    const worth = g.edges.map((e) => {                    // how much a corner wants to go down this street
      const f = fresh(e.id);
      if (e.nearHome || f < 1) return 0.3 + (e.nearHome ? 0 : f);
      return WANDER_NEW * (CLASS_VALUE[e.cls] || 0.5);
    });
    for (let t = 0; t < o.tries; t++) {
      let budget = target * (0.88 + 0.14 * rand());
      let goals = [], tail = [], caps = [];               // stops in order, each with the end it is entered by
      if (order.length) {
        const seq = start === end && rand() < 0.5 ? [...order].reverse() : order;
        goals = seq.map((id) => { const e = g.edges[id]; return rand() < 0.5 ? { e: id, enter: e.a, leave: e.b } : { e: id, enter: e.b, leave: e.a }; });
        for (let i = goals.length - 1; i >= 0; i--) {     // metres from entering stop i to home
          const after = i + 1 < goals.length ? from(goals[i + 1].enter)[goals[i].leave] + tail[i + 1] : toHome[goals[i].leave];
          tail[i] = g.edges[goals[i].e].m + after;
        }
        const least = from(goals[0].enter)[start] + tail[0];
        budget = Math.max(budget, least);
        caps = goals.map(() => least + (budget - least) * rand()).sort((a, b) => a - b);
      }
      const used = new Set(o.used), walked = new Set();   // used: also what was walked before this route began
      let steps = [], at = start, last = o.arrived ?? -1, length = 0, i = 0, ok = true;
      const go = (s) => { steps.push(s); used.add(s.e); walked.add(s.e); length += g.edges[s.e].m; at = s.to; last = s.e; };
      const legTo = (dst) => {
        const cost = (id) => baseCost[id] * (used.has(id) && !g.edges[id].nearHome ? 6 : 1);
        const leg = shortest(g, at, dst, (id) => (id === last ? Infinity : cost(id)));
        return leg || !special ? leg : shortest(g, at, dst, cost);      // out of a dead end: the way it came
      };
      for (;;) {
        while (i < goals.length && walked.has(goals[i].e)) i++;
        const goal = goals[i];
        if (goal && at === goal.enter) { go({ e: goal.e, from: goal.enter, to: goal.leave }); continue; }
        const left = goal ? from(goal.enter) : toHome, more = goal ? tail[i] : 0, cap = goal ? caps[i] : budget;
        let total = 0;
        const options = [];
        if (steps.length < 400) for (const [to, id] of g.adj[at]) {
          const e = g.edges[id];
          if (id === last || !open(id) || stub[id] || (!gated && to === end) || length + e.m + left[to] + more > cap) continue;
          let w = used.has(id) ? WANDER_USED : worth[id];
          if (last >= 0 && e.name && e.name === g.edges[last].name) w *= WANDER_STRAIGHT;
          options.push([w, to, id]);
          total += w;
        }
        if (options.length) {
          let pick = rand() * total, k = 0;
          while (k < options.length - 1 && (pick -= options[k][0]) > 0) k++;
          const [, to, id] = options[k];
          go({ e: id, from: at, to });
          continue;
        }
        if (!goal) break;
        const leg = legTo(goal.enter);
        if (!leg) { ok = false; break; }
        leg.forEach(go);
      }
      if (!ok || (steps.length < 2 && !special)) continue;
      const back = legTo(end);
      if (!back) continue;
      steps = cutDeadLegs(g, steps.concat(back), keep);
      const s = scoreRoute(g, steps, fresh);
      if (Math.abs(s.length - target) > tol * target) {
        if (special && s.length < target && (!o.short || s.length > o.short.length)) o.short = { steps, ...s };
        continue;
      }
      out.push({ steps, ...s });
    }
  }

  // The street a walker at (x, y) is on and which way they walk it: { e, from, to, m: metres into it }.
  // before: where they were a little earlier ([x, y]), or null.
  function standing(g, x, y, before) {
    let best = null;
    for (const e of g.edges) {
      const p = project(e, x, y), q = before ? project(e, before[0], before[1]) : null, d = p.d + (q ? q.d : 0);
      if (!best || d < best.d) best = { e, d, p, q };
    }
    const { e, p, q } = best, share = p.s / (p.len || 1);
    const ahead = q && Math.abs(p.s - q.s) > 3 ? p.s > q.s : share >= 0.5;       // standing still: the nearer end
    return ahead ? { e: e.id, from: e.a, to: e.b, m: p.s } : { e: e.id, from: e.b, to: e.a, m: p.len - p.s };
  }

  // Mid-walk: keeps what was walked and plans the rest again from where the walker is, through new streets, to be home
  // after about leftM more metres (the shortest way when that is all there is time for: direct).
  // o: { steps, at: { step, m } (last place on the route), on (on it now), begin (not on it yet: the corner they set out from), x, y, before, leftM, walked (edge ids), stops, walks, now, seed, avoid }
  // Returns a plan from home to home (so it is saved, followed and checked like any other) plus `at`, the walker's place on
  // it, `leftM`, `turnBack`, `lostStops` (no time for the stops) and `tailSet` (the new part's streets); null if no way home.
  const SAME_PLACE_M = 15;
  function replan(g, o) {
    const now = o.now ?? Date.now(), walked = new Set(o.walked), cur = o.steps[o.at.step];
    let here = standing(g, o.x, o.y, o.before), head;
    // On the route, its own street counts: just past a corner the street before it can look nearer. Walking back along it stands.
    const [px, py] = cutStep(g, cur, o.at.m)[1][0];
    if (o.begin === undefined && o.on && here.e !== cur.e && Math.hypot(px - o.x, py - o.y) <= SAME_PLACE_M) here = { ...cur, m: o.at.m };
    if (o.begin === undefined && cur.e === here.e) {
      head = o.steps.slice(0, o.at.step + 1);
      if (cur.from !== here.from) head = [...head, { e: here.e, from: here.from, to: here.to }];       // turned round on it
    } else {                                       // off the route: joined on by the likeliest way, walked streets first
      const past = o.at.m >= g.edges[cur.e].m / 2;       // nearer the end of the last street, or its start
      head = o.begin !== undefined ? [] : o.steps.slice(0, o.at.step + (past ? 1 : 0));
      const cost = (id) => g.edges[id].m * (walked.has(id) ? 0.2 : g.edges[id].off ? 5 : 1), n = o.begin ?? (past ? cur.to : cur.from);
      const join = shortest(g, n, here.from, (id) => (id === here.e ? Infinity : cost(id))) || shortest(g, n, here.from, cost);
      if (!join) return null;
      head = [...head, ...join, { e: here.e, from: here.from, to: here.to }];
    }
    walked.add(here.e);
    // In a dead end (no way on but back), the new part starts with turning round.
    const len = g.edges[here.e].m;
    const on = shortest(g, here.to, -1, (id) => (id === here.e ? Infinity : metresOf(g)(id)));
    const turnBack = !g.gates.some((n) => isFinite(on[n]));
    if (turnBack) head = [...head, { e: here.e, from: here.to, to: here.from }];
    const toCorner = turnBack ? here.m : len - here.m;
    const target = Math.max(0, o.leftM - toCorner), tol = Math.max(0.1, 120 / Math.max(target, 1));
    const walks = [...(o.walks || []), { date: new Date(now).toISOString(), edges: [...walked] }];
    const ask = (stops) => plan(g, { target, tol, walks, now, seed: o.seed, avoid: o.avoid, wanders: o.wanders, stops,
      start: turnBack ? here.from : here.to, arrived: here.e, used: walked });
    const stops = (o.stops || []).filter((id) => !walked.has(id));
    let rest = ask(stops), lostStops = false;
    if (stops.length && (!rest || rest.length > target * (1 + tol))) { rest = ask([]); lostStops = true; }
    if (!rest) return null;
    // The shortest way home may still begin by turning round.
    const back = !turnBack && rest.steps.length > 0 && rest.steps[0].e === here.e;
    const steps = [...head, ...rest.steps], hist = history(o.walks || []);
    const at = back ? { step: head.length, m: len - here.m } : { step: head.length - 1, m: turnBack ? len - here.m : here.m };
    return { ...finish(g, { steps, ...scoreRoute(g, steps, (id) => freshness(hist, id, now)) }), at, turnBack: turnBack || back, lostStops,
      direct: !!rest.direct, tailSet: rest.edgeSet, leftM: back ? rest.length - at.m : rest.length + toCorner };
  }

  // The way home from (x, y): among the ways not much longer than the shortest, the one past the most houses never passed
  // before (o.walks), nor tonight (o.walked). Found by making streets with unseen houses cheaper in steps.
  // o: { x, y, before: a place some metres back or null, walked: edge ids, walks, now, extra }. null: no way there.
  // The first step is the street underfoot, whole; at.m says how far along it the walker is.
  const WAY_EXTRA = 0.25, WAY_PULLS = [0, 1, 2, 4, 8, 15, 30, 60];      // metres a house is worth
  function wayHome(g, o) {
    const now = o.now ?? Date.now(), hist = history(o.walks || []), walked = new Set(o.walked);
    const here = standing(g, o.x, o.y, o.before), len = g.edges[here.e].m;
    const unseen = (id) => (hist.has(id) || walked.has(id) || id === here.e ? 0 : g.edges[id].houses);
    const starts = [{ step: { e: here.e, from: here.from, to: here.to }, m: here.m }, { step: { e: here.e, from: here.to, to: here.from }, m: len - here.m }];
    const search = (closed) => {             // closed: what a street that no route uses costs
      const ways = [];
      for (const pull of WAY_PULLS) for (const { step, m } of starts) {
        const cost = (id) => { const e = g.edges[id]; return e.off || id === here.e ? closed * e.m : Math.max(0.15 * e.m, e.m - pull * unseen(id)); };
        for (const gate of g.gates) {
          const rest = shortest(g, step.to, gate, cost);
          if (!rest) continue;
          const ids = new Set(rest.map((s) => s.e));
          ways.push({ steps: [step, ...rest], m, leftM: len - m + rest.reduce((sum, s) => sum + g.edges[s.e].m, 0),
            unseen: [...ids].reduce((sum, id) => sum + unseen(id), 0) });
        }
      }
      return ways;
    };
    let ways = search(Infinity);
    if (!ways.length) ways = search(5);      // standing among streets marked as not walkable: out of there first
    if (!ways.length) return null;
    const least = ways.reduce((a, b) => (b.leftM < a.leftM || (b.leftM === a.leftM && b.unseen > a.unseen) ? b : a));
    const most = least.leftM * (1 + (o.extra ?? WAY_EXTRA));
    const best = ways.filter((w) => w.leftM <= most).reduce((a, b) => (b.unseen > a.unseen || (b.unseen === a.unseen && b.leftM < a.leftM) ? b : a), least);
    return { ...finish(g, { steps: best.steps, ...scoreRoute(g, best.steps, (id) => freshness(hist, id, now)) }),
      at: { step: 0, m: best.m }, leftM: best.leftM, unseen: best.unseen, shortestM: least.leftM, shortestUnseen: least.unseen };
  }

  // The shortest way from (x, y) to a place beside a street (a display). Lanes inside the entrances may be used: walks start there.
  // The last step is the street the place is on, whole; endM says how far along it the place is. null: no way there.
  function wayTo(g, o, [tx, ty]) {
    const here = standing(g, o.x, o.y, o.before), hl = g.edges[here.e].m, frac = (p) => p.s / (p.len || 1);
    let last = null;
    for (const e of g.edges) { const p = project(e, tx, ty); if (!e.blocked && (!last || p.d < last.p.d)) last = { e, p }; }
    if (!last) return null;
    const { e } = last, L = e.m, s = frac(last.p) * L;
    const starts = [{ step: { e: here.e, from: here.from, to: here.to }, m: here.m }, { step: { e: here.e, from: here.to, to: here.from }, m: hl - here.m }];
    const ends = [{ step: { e: e.id, from: e.a, to: e.b }, m: s }, { step: { e: e.id, from: e.b, to: e.a }, m: L - s }];
    const search = (closed) => {             // closed: what a street marked as not walkable costs
      let best = null;
      const keep = (steps, m, endM, leftM) => { if (!best || leftM < best.leftM) best = { steps, at: { step: 0, m }, endM, leftM }; };
      for (const a of starts) for (const b of ends) {
        if (a.step.e === b.step.e) { if (a.step.from === b.step.from && b.m >= a.m) keep([a.step], a.m, b.m, b.m - a.m); continue; }
        const mid = shortest(g, a.step.to, b.step.from, (id) => g.edges[id].m * (g.edges[id].blocked ? closed : 1));
        if (mid) keep([a.step, ...mid, b.step], a.m, b.m, hl - a.m + mid.reduce((sum, x) => sum + g.edges[x.e].m, 0) + b.m);
      }
      return best;
    };
    const way = search(Infinity) || search(5);
    if (!way) return null;                   // turns on the lanes inside the entrances are left out: the walker knows those
    return { ...way, turns: turns(g, way.steps).filter((t) => !g.edges[way.steps[t.step].e].inside).map((t, i) => ({ ...t, n: i + 1 })) };
  }
  // Metres left to the end of such a way, from a place on it.
  function metresLeft(g, way, at) {
    const last = way.steps.length - 1;
    return at.step >= last ? Math.max(0, way.endM - at.m) : routeMetresTo(g, way.steps, at.step, at.m, last) + way.endM;
  }

  function finish(g, c) {
    return {
      steps: c.steps, length: c.length, score: c.score, newM: c.newM, houses: c.houses,
      newStreets: c.newStreets, repeatM: c.repeatM, oldM: c.oldM, edgeSet: c.edgeSet,
      turns: turns(g, c.steps),
    };
  }

  // Oriented polyline of one step, as [[x,y], ...] from its start node to its end node.
  function stepPoints(g, s) {
    const e = g.edges[s.e];
    const pts = [];
    for (let i = 0; i < e.xy.length; i += 2) pts.push([e.xy[i], e.xy[i + 1]]);
    return s.from === e.a ? pts : pts.reverse();
  }

  // A saved route's edges as steps again, chained corner to corner from home (or an entrance). Corner numbers change
  // with every new map file, so a saved route never relies on them. null when the streets don't join up, or don't end there.
  function chainSteps(g, ids) {
    for (const start of g.gates) { const steps = chainFrom(g, ids, start); if (steps) return steps; }
    return null;
  }
  function chainFrom(g, ids, start) {
    const steps = [];
    let at = start;
    for (const id of ids) {
      const e = g.edges[id];
      if (!e || (e.a !== at && e.b !== at)) return null;
      const to = e.a === at ? e.b : e.a;
      steps.push({ e: id, from: at, to });
      at = to;
    }
    return steps.length && g.gates.includes(at) ? steps : null;
  }

  // A step's polyline cut m metres from its start: [walked part, part still ahead], both oriented like the step.
  function cutStep(g, s, m) {
    const pts = stepPoints(g, s);
    let run = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], len = Math.hypot(bx - ax, by - ay);
      if (run + len >= m) {
        const t = len ? Math.max(0, (m - run) / len) : 0, at = [ax + t * (bx - ax), ay + t * (by - ay)];
        return [[...pts.slice(0, i + 1), at], [at, ...pts.slice(i + 1)]];
      }
      run += len;
    }
    const end = pts[pts.length - 1];
    return [pts, [end, end]];
  }

  // Where a walker at (x, y) is on the route, given where they were: { step, m: metres into that step }. Never goes back.
  // Looks AHEAD_M along the route for the nearest point; distance ahead costs a little, so an out-and-back stretch or
  // a crossing doesn't skip ahead. Failing that, picks the route up at the first later step within REJOIN_M.
  // null: off the route.
  const ON_ROUTE_M = 40, REJOIN_M = 25, AHEAD_M = 150, AHEAD_COST = 0.1;
  function follow(g, steps, prev, x, y) {
    const nearest = (i, from, cost) => {     // the cheapest point of step i at or after `from` metres
      const pts = stepPoints(g, steps[i]);
      let best = null, run = 0;
      for (let k = 0; k + 1 < pts.length; k++) {
        const [ax, ay] = pts[k], dx = pts[k + 1][0] - ax, dy = pts[k + 1][1] - ay, len = Math.hypot(dx, dy);
        if (len && run + len >= from - 1e-6) {
          const t = Math.min(1, Math.max(0, (from - run) / len, ((x - ax) * dx + (y - ay) * dy) / (len * len)));
          const d = Math.hypot(x - ax - t * dx, y - ay - t * dy), m = run + t * len, c = d + cost * (m - from);
          if (!best || c < best.c) best = { step: i, m, d, c };
        }
        run += len;
      }
      return { best, len: run };
    };
    let hit = null, gone = 0;
    for (let i = prev.step; i < steps.length && gone <= AHEAD_M; i++) {
      const from = i === prev.step ? prev.m : 0, { best, len } = nearest(i, from, AHEAD_COST);
      if (best && best.d < ON_ROUTE_M && (!hit || best.c + AHEAD_COST * gone < hit.c)) hit = { ...best, c: best.c + AHEAD_COST * gone };
      gone += len - from;
    }
    for (let i = prev.step + 1; !hit && i < steps.length; i++) {
      const { best } = nearest(i, 0, 0);
      if (best && best.d < REJOIN_M) hit = best;
    }
    return hit && { step: hit.step, m: hit.m };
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
      const ad = Math.abs(delta);
      const word = ad > 150 ? "Turn back" : ad >= 60 ? `Turn ${side}` : ad >= 30 ? `Bear ${side}` : "Continue";
      const dir = ad > 150 ? "back" : ad >= 60 ? side : ad >= 30 ? `bear-${side}` : "straight";
      const onto = eb.name ? ` onto ${eb.name}` : eb.cls === "path" ? " onto the path" : "";
      out.push({ n: out.length + 1, step: i, at: b[0], dir, text: word + onto });
    }
    return out;
  }
  const GLYPHS = { left: "↰", right: "↱", "bear-left": "↖", "bear-right": "↗", back: "↶", straight: "↑" };
  function turnGlyph(dir) { return GLYPHS[dir] || "↑"; }

  // Metres along the route from `into` metres into step `progress` to the start of step `toStep` (where a turn is).
  // null when the walker is off the route (into is null).
  function routeMetresTo(g, steps, progress, into, toStep) {
    if (into === null || toStep <= progress) return into === null ? null : 0;
    const ahead = cutStep(g, steps[progress], into)[1];
    let m = 0;
    for (let i = 1; i < ahead.length; i++) m += Math.hypot(ahead[i][0] - ahead[i - 1][0], ahead[i][1] - ahead[i - 1][1]);
    for (let i = progress + 1; i < toStep; i++) m += g.edges[steps[i].e].m;
    return m;
  }

  // Compass heading in degrees clockwise from north, from a deviceorientation event and the screen's rotation;
  // null when the event carries no absolute direction. iOS gives webkitCompassHeading; others an absolute alpha.
  function compassHeading(ev, screenAngle = 0) {
    let h = null;
    if (typeof ev.webkitCompassHeading === "number" && ev.webkitCompassHeading >= 0) h = ev.webkitCompassHeading;
    else if (ev.absolute && typeof ev.alpha === "number") h = 360 - ev.alpha;
    return h === null ? null : (((h + screenAngle) % 360) + 360) % 360;
  }

  // Eases a heading towards a new reading the short way round (both in degrees, 0-360).
  function easeHeading(prev, next, k = 0.35) {
    if (prev === null || prev === undefined) return next;
    const d = ((next - prev + 540) % 360) - 180;
    return (((prev + k * d) % 360) + 360) % 360;
  }

  // Nearest point of an edge's polyline to (x, y): { d: distance, s: metres along the polyline from its first point }.
  function project(e, x, y) {
    let best = Infinity, at = 0, run = 0;
    for (let i = 0; i + 3 < e.xy.length; i += 2) {
      const ax = e.xy[i], ay = e.xy[i + 1], bx = e.xy[i + 2], by = e.xy[i + 3];
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, len = Math.sqrt(L);
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d < best) { best = d; at = run + t * len; }
      run += len;
    }
    return { d: best, s: at, len: run };
  }

  // Points along an edge's polyline, at most stepM apart, ends included.
  function alongEdge(e, stepM) {
    const out = [[e.xy[0], e.xy[1]]];
    for (let i = 0; i + 3 < e.xy.length; i += 2) {
      const ax = e.xy[i], ay = e.xy[i + 1], bx = e.xy[i + 2], by = e.xy[i + 3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / stepM));
      for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]);
    }
    return out;
  }

  // The same route walked the other way.
  function reversed(g, p) {
    const steps = p.steps.map((s) => ({ e: s.e, from: s.to, to: s.from })).reverse();
    return { ...p, steps, turns: turns(g, steps) };
  }

  // The point of a street nearest to (x, y).
  function onEdge(g, id, x, y) {
    const e = g.edges[id];
    return cutStep(g, { e: id, from: e.a, to: e.b }, project(e, x, y).s)[1][0];
  }

  // Edges whose segments lie within maxM of point (x, y); nearest first.
  function edgesNear(g, x, y, maxM) {
    const out = [];
    for (const e of g.edges) {
      const d = project(e, x, y).d;
      if (d <= maxM) out.push([d, e.id]);
    }
    return out.sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  }

  // A walk without a plan has nothing to fill its holes (short streets, a pause in the GPS): where two streets walked one after
  // the other don't meet, the shortest way between them was walked, if it is hardly longer than the straight line.
  function bridge(g, visits, edges) {
    for (let i = 1; i < visits.length; i++) {
      const a = g.edges[visits[i - 1].id], b = g.edges[visits[i].id];
      if ([a.a, a.b].some((n) => n === b.a || n === b.b)) continue;
      const [px, py] = visits[i - 1].to, [qx, qy] = visits[i].from;
      let best = null;
      for (const n of [a.a, a.b]) for (const m of [b.a, b.b]) {
        const way = shortest(g, n, m, (id) => (g.edges[id].blocked ? Infinity : g.edges[id].m));
        const len = way ? way.reduce((sum, s) => sum + g.edges[s.e].m, 0) : Infinity;
        if (!best || len < best.len) best = { way, len };
      }
      if (best.way && best.len <= 1.3 * Math.hypot(qx - px, qy - py) + 40) for (const s of best.way) edges.add(s.e);
    }
  }

  // Which streets a GPS track walked, starting from the planned ones.
  // pts: [[t, x, y, acc]] in local metres. Each step between usable fixes is credited to the nearest edge, as the
  // stretch of that edge it spans (so standing still at a corner covers almost nothing). An off-route edge is added
  // when MATCH_SHARE of it is covered. A planned edge is dropped only when almost none of it is covered and no gap
  // in the track (a jump between fixes, or home to the first fix and the last fix to home) could have walked it.
  const MATCH_M = 25, MATCH_SHARE = 0.6, DROP_SHARE = 0.15, GAP_M = 30, MAX_ACC = 35, THIN_M = 4, KEEP_SHORT_M = 20;
  function matchTrack(g, pts, planned) {
    const plannedSet = new Set(planned);
    const kept = [];
    for (const p of pts) {
      if (p[3] > MAX_ACC) continue;
      const q = kept[kept.length - 1];
      if (!q || Math.hypot(p[1] - q[1], p[2] - q[2]) >= THIN_M) kept.push(p);
    }
    if (kept.length < 2) return { edges: plannedSet, added: [], dropped: [], matched: false };
    const [hx, hy] = g.nodes[g.home];
    const gaps = [[hx, hy, kept[0][1], kept[0][2]]];
    const spans = new Map();                          // edge id → [[s0, s1], ...]
    const visits = [];                                // streets in the order walked: { id, from, to } (places it was first and last matched)
    for (let i = 1; i < kept.length; i++) {
      const [, x0, y0] = kept[i - 1], [, x1, y1] = kept[i];
      if (Math.hypot(x1 - x0, y1 - y0) > GAP_M) { gaps.push([x0, y0, x1, y1]); continue; }
      let best = null;
      for (const e of g.edges) {
        const p = project(e, (x0 + x1) / 2, (y0 + y1) / 2);
        if (p.d <= MATCH_M && (!best || p.d < best.d)) best = { e, d: p.d };
      }
      if (!best) continue;
      const s0 = project(best.e, x0, y0).s, s1 = project(best.e, x1, y1).s;
      if (!spans.has(best.e.id)) spans.set(best.e.id, []);
      spans.get(best.e.id).push([Math.min(s0, s1), Math.max(s0, s1)]);
      const v = visits[visits.length - 1];
      if (v && v.id === best.e.id) v.to = [x1, y1]; else visits.push({ id: best.e.id, from: [x0, y0], to: [x1, y1] });
    }
    const last = kept[kept.length - 1];
    gaps.push([last[1], last[2], hx, hy]);
    const lens = new Map([...spans.keys(), ...plannedSet].map((id) => [id, project(g.edges[id], 0, 0).len]));
    const covered = (id) => {
      const list = (spans.get(id) || []).sort((a, b) => a[0] - b[0]);
      let total = 0, from = 0, to = -1;
      for (const [a, b] of list) {
        if (a > to) { if (to >= from) total += to - from; from = a; to = b; } else to = Math.max(to, b);
      }
      if (to >= from) total += to - from;
      return total / Math.max(lens.get(id), 1);
    };
    // A gap from A to B could have walked any edge with a point p where |Ap| + |pB| stays near the straight jump.
    const inGap = (e) => gaps.some(([ax, ay, bx, by]) => {
      const budget = 1.5 * Math.hypot(bx - ax, by - ay) + 40;
      return alongEdge(e, 10).some(([x, y]) => Math.hypot(x - ax, y - ay) + Math.hypot(x - bx, y - by) <= budget);
    });
    const edges = new Set(), added = [], dropped = [];
    for (const id of plannedSet) {
      const e = g.edges[id];
      if (e.m < KEEP_SHORT_M || covered(id) >= DROP_SHARE || inGap(e)) edges.add(id); else dropped.push(id);
    }
    for (const id of spans.keys()) {
      if (!plannedSet.has(id) && g.edges[id].m >= KEEP_SHORT_M && covered(id) >= MATCH_SHARE) { edges.add(id); added.push(id); }
    }
    if (!plannedSet.size) bridge(g, visits.filter((v) => edges.has(v.id)), edges);
    // Short edges are judged by their neighbours, not by GPS jitter: fill one that joins walked streets where the track passed over it.
    const touches = (n, self) => g.adj[n].some(([, id]) => id !== self && edges.has(id));
    for (const e of g.edges) {
      if (e.m >= KEEP_SHORT_M || edges.has(e.id) || !touches(e.a, e.id) || !touches(e.b, e.id)) continue;
      const [mx, my] = alongEdge(e, e.m / 2 + 1)[1];
      if (kept.some((p) => Math.hypot(p[1] - mx, p[2] - my) <= MATCH_M)) edges.add(e.id);   // a fill, not news: not in `added`
    }
    return { edges, added, dropped, matched: true };
  }

  // Walking simulator, part 1: points stepM apart along a route (no jitter), and the step each point is on.
  function simPoints(g, steps, stepM = 1.4) {
    const pts = [], stepOf = [];
    let carry = 0;
    steps.forEach((st, k) => {
      const poly = stepPoints(g, st);
      for (let i = 1; i < poly.length; i++) {
        const [ax, ay] = poly[i - 1], [bx, by] = poly[i], len = Math.hypot(bx - ax, by - ay);
        let d = carry;
        for (; d < len; d += stepM) { pts.push([ax + (bx - ax) * d / len, ay + (by - ay) * d / len]); stepOf.push(k); }
        carry = d - len;
      }
    });
    const last = stepPoints(g, steps[steps.length - 1]).pop();
    pts.push(last); stepOf.push(steps.length - 1);
    return { pts, stepOf };
  }

  // Walking simulator, part 2: leave the route at the end of step i by a street it doesn't use, and rejoin it a few
  // steps on, by the shortest way that keeps off the planned streets. Returns the new steps, or null if none fits.
  function detour(g, steps, i) {
    if (i < 0 || i + 1 >= steps.length) return null;
    const planned = new Set(steps.map((s) => s.e)), n = steps[i].to;
    const cost = (id) => (g.edges[id].off ? Infinity : g.edges[id].m * (planned.has(id) ? 5 : 1));
    let best = null;
    for (const [m, id] of g.adj[n]) {
      if (planned.has(id) || g.edges[id].off) continue;
      let skipped = 0;
      for (let j = i + 1; j < Math.min(steps.length, i + 8); j++) {
        skipped += g.edges[steps[j].e].m;
        const back = shortest(g, m, steps[j].to, (e) => (e === id ? Infinity : cost(e)));
        if (!back) continue;
        const extra = g.edges[id].m + back.reduce((t, s) => t + g.edges[s.e].m, 0) - skipped;
        if (!best || extra < best.extra) best = { extra, steps: [...steps.slice(0, i + 1), { e: id, from: n, to: m }, ...back, ...steps.slice(j + 1)] };
      }
    }
    return best && best.steps;
  }

  // Per walk, oldest first: metres walked and metres walked for the first time (streets no earlier walk had).
  // walks: [{ id, date, edges: [edge ids] }].
  function walkStats(g, walks) {
    const seen = new Set();
    return [...walks].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)).map((w) => {
      let m = 0, newM = 0;
      for (const id of new Set(w.edges)) {
        m += g.edges[id].m;
        if (!seen.has(id)) { newM += g.edges[id].m; seen.add(id); }
      }
      return { id: w.id, date: w.date, m, newM };
    });
  }

  // Coverage of side streets: metres walked since `sinceMs` out of all side-street metres.
  // Only streets with both ends within withinM of home count (all by default).
  function coverage(g, walks, sinceMs, withinM = Infinity) {
    const walked = new Set();
    for (const w of walks) if (Date.parse(w.date) >= sinceMs) w.edges.forEach((id) => walked.add(id));
    let total = 0, done = 0;
    for (const e of g.edges) {
      if (e.cls !== "side" || e.blocked || g.dist[e.a] > withinM || g.dist[e.b] > withinM) continue;
      total += e.m;
      if (walked.has(e.id)) done += e.m;
    }
    return { total, done, share: total ? done / total : 0 };
  }

  // Lights tour: a loop from home through as many pinned nodes as fit within maxM, by cheapest insertion.
  // pinNodes: graph node ids. Returns a plan-shaped result plus `visited` (pin node ids, in walking order).
  // With entrances marked, the pair that passes the most pins is used, then the one with the best streets.
  function tour(g, pinNodes, opts) {
    const all = g.gates.flatMap((start, i) => g.gates.slice(i).map((goal) => tourBetween(g, pinNodes, opts, start, goal))).filter(Boolean);
    return all.sort((a, b) => b.visited.length - a.visited.length || b.score - a.score)[0] || null;
  }
  function tourBetween(g, pinNodes, opts, start, goal) {
    const maxM = opts.maxM;
    const stops = [...new Set(pinNodes)].filter((n) => !g.gates.includes(n));
    if (!stops.length) return null;
    const lenCost = (id) => (g.edges[id].off ? Infinity : g.edges[id].m * (CLASS_COST[g.edges[id].cls] === 2.2 ? 1.3 : 1));
    const legs = new Map();                           // "a,b" → { m, path }
    const leg = (a, b) => {
      const k = a + "," + b;
      if (!legs.has(k)) {
        const path = shortest(g, a, b, lenCost);
        legs.set(k, path ? { m: path.reduce((s, st) => s + g.edges[st.e].m, 0), path } : { m: Infinity, path: null });
      }
      return legs.get(k);
    };
    let order = [start, goal];
    let total = leg(start, goal).m;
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
    let legsOut = [];
    for (let i = 0; i + 1 < order.length; i++) {
      const path = shortest(g, order[i], order[i + 1], cost);
      path.forEach((s) => used.add(s.e));
      legsOut.push(path);
    }
    const hist = history(opts.walks || []);
    const now = opts.now ?? Date.now();
    const fresh = (id) => freshness(hist, id, now);
    const score = (legs) => scoreRoute(g, legs.flat(), fresh);
    // The stops were fitted by shortest legs: if avoiding re-used streets overshoots the cap, walk the shortest legs.
    if (score(legsOut).length > maxM) legsOut = legsOut.map((_, i) => shortest(g, order[i], order[i + 1], lenCost));
    // A short tour is padded towards padTo with a detour through new streets: up to three extra waypoints,
    // each tried at random spots near the route, sized to the shortfall, and spliced into the leg where it costs least.
    if (opts.padTo) {
      const fc = freshCost(g, fresh), rand = rng(opts.seed ?? 1);
      const lo = 0.9 * opts.padTo, hi = Math.max(1.1 * opts.padTo, lo);
      for (let pass = 0; pass < 3 && score(legsOut).length < lo; pass++) {
        const routeEdges = new Set(legsOut.flat().map((s) => s.e));
        const have = score(legsOut).length;
        let best = null;
        for (let t = 0; t < 120; t++) {
          const flat = legsOut.flat(), [cx, cy] = g.nodes[flat[Math.floor(rand() * flat.length)].to];
          const r = ((opts.padTo - have) / 2.4) * (0.6 + 0.7 * rand()), th = rand() * 2 * Math.PI;
          const w = nearestNode(g, cx + r * Math.sin(th), cy + r * Math.cos(th), true);
          if (w < 0 || order.includes(w)) continue;
          const [wx, wy] = g.nodes[w];
          let i = 0, bd = Infinity;               // cheapest leg to break, by straight-line detour
          for (let k = 0; k + 1 < order.length; k++) {
            const [ax, ay] = g.nodes[order[k]], [bx, by] = g.nodes[order[k + 1]];
            const d = Math.hypot(wx - ax, wy - ay) + Math.hypot(wx - bx, wy - by) - Math.hypot(bx - ax, by - ay);
            if (d < bd) { bd = d; i = k; }
          }
          if (have + bd > hi) continue;
          const taken = new Set(routeEdges);
          const c = (id) => fc[id] * (taken.has(id) && !g.edges[id].nearHome ? 6 : 1);
          const l1 = shortest(g, order[i], w, c);
          if (!l1) continue;
          l1.forEach((s) => taken.add(s.e));
          const l2 = shortest(g, w, order[i + 1], c);
          if (!l2) continue;
          const legs = [...legsOut.slice(0, i), l1, l2, ...legsOut.slice(i + 1)];
          const sc = score(legs);
          if (sc.length > hi) continue;
          const fits = sc.length >= lo;
          if (!best || fits > best.fits || (fits === best.fits && (fits ? sc.score > best.sc.score : sc.length > best.sc.length))) {
            best = { legs, sc, fits, i, w };
          }
        }
        if (!best) break;
        legsOut = best.legs;
        order.splice(best.i + 1, 0, best.w);
      }
    }
    const steps = legsOut.flat();
    const stopSet = new Set(stops);
    return { ...finish(g, { steps, ...score(legsOut) }), visited: order.filter((n) => stopSet.has(n)), skipped: [...left] };
  }

  // Which pins a saved route passes, in walking order, and which it misses (to restore a tour after a reopen).
  function tourPins(g, steps, pinNodes) {
    const stops = [...new Set(pinNodes)].filter((n) => !g.gates.includes(n));
    const pos = new Map();
    steps.forEach((s, i) => { if (!pos.has(s.to)) pos.set(s.to, i); });
    const visited = stops.filter((n) => pos.has(n)).sort((a, b) => pos.get(a) - pos.get(b));
    return { visited, skipped: stops.filter((n) => !pos.has(n)) };
  }

  // Node nearest to a point (for pins).
  function nodeNear(g, x, y) { return nearestNode(g, x, y, false, 0, "blocked"); }
  // The corner nearest to a place where a walk may start: on a street that routes use.
  function startNear(g, x, y) { return nearestNode(g, x, y, false); }

  // Stored walks name edges by stable key; the planner works with this graph's edge ids.
  function walksToIds(g, walks) {
    return walks.map((w) => ({ ...w, edges: w.edges.map((k) => g.keyIndex.get(k)).filter((id) => id !== undefined) }));
  }

  const api = { turnGlyph, routeMetresTo, compassHeading, easeHeading, uturns, cutDeadLegs, buildGraph, setHome, setStart, setGates, setBlocked, setAvoided, startNear, walksToIds, tour, tourPins, nodeNear, history, freshness, edgeValue, shortest, plan, replan, wayHome, wayTo, metresLeft, reversed, standing, onEdge, turns, stepPoints, chainSteps, chainFrom, cutStep, follow, scoreRoute,
    edgesNear, matchTrack, walkStats, simPoints, detour, coverage, jaccard, rng,
    paceOf, metresFor, minutesFor, stepLength, LENGTH_MIN, LENGTH_MAX, PACE_MPS, NEAR_HOME_M };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Planner = api;
})(this);
