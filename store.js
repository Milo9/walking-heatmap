// Saved data: one IndexedDB key-value store, plus the pure merge/export logic (tested in node).
(function (root) {
  "use strict";

  const STORE = "kv";
  let DB = "walks";
  // Another page of the app on the same device keeps its own data: two open pages would save over each other.
  const use = (name) => { DB = name; };

  function open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function tx(mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => { d.close(); res(req && req.result); };
      t.onabort = () => { d.close(); rej(t.error || new Error("not saved")); };     // a full disk aborts without an error event
    });
  }
  const get = (k) => tx("readonly", (s) => s.get(k));
  const put = (k, v) => tx("readwrite", (s) => s.put(v, k));

  // Walk: { id, date (ISO), edges: [stable keys], source: "seed"|"plan"|"walk", savedAt, track?: [[t, lat, lon, acc]], m?, s? (metres and seconds, from the map file), deleted? }
  // Merge two walk lists by id; the copy saved later wins (so a deletion travels too).
  function mergeWalks(a, b) {
    const by = new Map();
    for (const w of [...a, ...b]) {
      const cur = by.get(w.id);
      if (!cur || (w.savedAt || "") > (cur.savedAt || "")) by.set(w.id, w);
    }
    return [...by.values()].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  }

  // A GPS trail as it is kept: a place every THIN_M or so and to about a metre, which draws the same line in a fifth of the
  // space (every backup carries every trail). Ends stay, and so do both sides of a pause.
  const THIN_M = 4, PAUSE_MS = 10000;
  function thinTrack(track) {
    const r5 = (v) => Math.round(v * 1e5) / 1e5, out = [];
    track.forEach((p, i) => {
      const q = out[out.length - 1], next = track[i + 1];
      const far = q && Math.hypot((p[1] - q[1]) * 110540, (p[2] - q[2]) * 111320 * Math.cos(p[1] * Math.PI / 180)) >= THIN_M;
      if (!q || !next || far || next[0] - p[0] > PAUSE_MS || p[0] - track[i - 1][0] > PAUSE_MS) out.push([Math.round(p[0]), r5(p[1]), r5(p[2]), p[3]]);
    });
    return out;
  }

  // Lights seasons run from July to June and go by the year they start in. A display belongs to the last season it was seen in.
  function season(ms) { const d = new Date(ms); return d.getFullYear() - (d.getMonth() < 6 ? 1 : 0); }
  function thisSeason(pin, now) {
    const t = Date.parse(typeof pin.seen === "string" ? pin.seen : pin.date);
    return Number.isNaN(t) || season(t) >= season(now);
  }

  function seedWalks(seed) {
    return seed.walks.map((w, i) => ({
      id: `seed-${i}-${w.d}`, date: `${w.d}T19:00:00`, edges: w.e.map((id) => seed.keys[id]), source: "seed",
      savedAt: "", ...(w.m > 0 && w.s > 0 ? { m: w.m, s: w.s } : {}),
    }));
  }

  // The settings a backup carries, each with its check (an imported file isn't trusted). The home sync address and
  // passcode are left out on purpose.
  const SETTINGS = {
    home: (v) => !!v && Number.isFinite(v.lat) && Number.isFinite(v.lon),
    gates: (v) => Array.isArray(v) && v.length > 0 && v.length <= 9 && v.every((p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lon)),
    walkMin: (v) => Number.isFinite(v) && v >= 20 && v <= 90,
    trailColour: (v) => /^#[0-9a-f]{6}$/i.test(v),
    turnSound: (v) => typeof v === "boolean",
    facingUp: (v) => typeof v === "boolean",
    layer: (v) => ["map", "satellite", "plain"].includes(v),
    heatRange: (v) => ["7", "90", "all"].includes(v),
    allPins: (v) => typeof v === "boolean",
  };
  function pickSettings(from) {
    const out = {};
    for (const k of Object.keys(SETTINGS)) if (from && from[k] !== undefined && SETTINGS[k](from[k])) out[k] = from[k];
    return out;
  }
  // Settings from a backup that this phone hasn't set itself: a restore never replaces a choice made here.
  function missingSettings(meta, from) {
    return Object.fromEntries(Object.entries(pickSettings(from)).filter(([k]) => meta[k] === undefined));
  }

  // Blocked: streets marked "can't walk here", [{ id: street key, date, savedAt, deleted? }], merged like walks.
  const cleanBlocked = (list) => (Array.isArray(list) ? list.filter((b) => b && typeof b.id === "string" && typeof b.savedAt === "string") : []);

  // A pinned display's name ("" without one). It may come from an imported file, so it is checked on every use.
  const pinName = (pin) => (typeof pin.name === "string" ? pin.name.replace(/\s+/g, " ").trim().slice(0, 40) : "");

  function exportFile(walks, pins, now, meta, blocked) {
    return { kind: "walks-export", v: 1, exportedAt: now, walks: walks.filter((w) => w.source !== "seed"), pins: pins || [],
      settings: pickSettings(meta), blocked: blocked || [] };
  }

  // What kind of file was imported: "seed", "export", "imagery" or null.
  function fileKind(obj) {
    if (obj && obj.kind === "walks-imagery" && obj.v === 1 && obj.tiles) return "imagery";
    if (obj && obj.kind === "walks-seed" && obj.v === 1 && Array.isArray(obj.edges)) return "seed";
    if (obj && obj.kind === "walks-export" && obj.v === 1 && Array.isArray(obj.walks)) return "export";
    return null;
  }

  const api = { use, get, put, mergeWalks, seedWalks, thinTrack, season, thisSeason, exportFile, cleanBlocked, pinName, pickSettings, missingSettings, fileKind };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Store = api;
})(this);
