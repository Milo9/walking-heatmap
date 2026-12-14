// Saved data: one IndexedDB key-value store, plus the pure merge/export logic (tested in node).
(function (root) {
  "use strict";

  const DB = "walks", STORE = "kv";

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
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  }
  const get = (k) => tx("readonly", (s) => s.get(k));
  const put = (k, v) => tx("readwrite", (s) => s.put(v, k));

  // Walk: { id, date (ISO), edges: [stable keys], source: "seed"|"plan"|"walk", savedAt, track?: [[t, lat, lon, acc]], deleted? }
  // Merge two walk lists by id; the copy saved later wins (so a deletion travels too).
  function mergeWalks(a, b) {
    const by = new Map();
    for (const w of [...a, ...b]) {
      const cur = by.get(w.id);
      if (!cur || (w.savedAt || "") > (cur.savedAt || "")) by.set(w.id, w);
    }
    return [...by.values()].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  }

  function seedWalks(seed) {
    return seed.walks.map((w, i) => ({
      id: `seed-${i}-${w.d}`, date: `${w.d}T19:00:00`, edges: w.e.map((id) => seed.keys[id]), source: "seed",
      savedAt: "",
    }));
  }

  function exportFile(walks, pins, now) {
    return { kind: "walks-export", v: 1, exportedAt: now, walks: walks.filter((w) => w.source !== "seed"), pins: pins || [] };
  }

  // What kind of file was imported: "seed", "export", "imagery" or null.
  function fileKind(obj) {
    if (obj && obj.kind === "walks-imagery" && obj.v === 1 && obj.tiles) return "imagery";
    if (obj && obj.kind === "walks-seed" && obj.v === 1 && Array.isArray(obj.edges)) return "seed";
    if (obj && obj.kind === "walks-export" && obj.v === 1 && Array.isArray(obj.walks)) return "export";
    return null;
  }

  const api = { get, put, mergeWalks, seedWalks, exportFile, fileKind };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Store = api;
})(this);
