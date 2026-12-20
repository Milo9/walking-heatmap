// Offline cache, network-first: with a connection
// every launch gets the newest files; without one (or on a stalled connection) the cached copy is served.
// The cache name carries the build so a new publish replaces the old files.
const BUILD = 56;
const CACHE = `walks-${BUILD}`;
const V = `?v=${BUILD}`;
const FILES = ["./", "index.html", "app.js" + V, "shared.js" + V, "demo.js" + V, "planner.js" + V, "store.js" + V, "basemap.js" + V, "imagery.js" + V, "map.js" + V, "sync.js" + V, "style.css" + V,
  "desktop.html", "desktop.js" + V, "desktop.css" + V, "check.html", "check.js", "manifest.webmanifest",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  // cache: "reload" skips the browser's HTTP cache, so a new build never stores stale copies of the files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("walks-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// A connection that accepts the request and never answers must not hang the app: after NETWORK_WAIT_MS the
// cached copy is served while the network keeps trying in the background. Once stalled, later requests wait briefly.
const NETWORK_WAIT_MS = 4000, STALLED_WAIT_MS = 300, STALLED_FOR_MS = 30000;
let stalledUntil = 0;

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  const probe = url.searchParams.has("t");   // update probes must see the network, never the cache
  const network = fetch(req, { cache: "no-cache" }).then(async (r) => {
    stalledUntil = 0;
    if (r.ok && !probe) await (await caches.open(CACHE)).put(req, r.clone());
    return r;
  });
  if (probe) { e.respondWith(network); return; }
  e.waitUntil(network.catch(() => {}));
  e.respondWith((async () => {
    let timer;
    const wait = Date.now() < stalledUntil ? STALLED_WAIT_MS : NETWORK_WAIT_MS;
    const stalled = new Promise((_, reject) => {
      timer = setTimeout(() => { stalledUntil = Date.now() + STALLED_FOR_MS; reject(new Error("stalled")); }, wait);
    });
    try {
      return await Promise.race([network, stalled]);
    } catch {
      const c = await caches.open(CACHE);
      const hit = (await c.match(req)) || (req.mode === "navigate" ? await c.match("index.html") : undefined);
      return hit || network;
    } finally {
      clearTimeout(timer);
    }
  })());
});
