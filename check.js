// Device check: storage, GPS, file import and share. Shows counts, accuracy and timing only,
// never positions. Every status has a symbol and a word, not just a colour.
"use strict";

const $ = (id) => document.getElementById(id);
const OK = "✔", BAD = "✖", WAIT = "…";
const results = {};

// --- tiny IndexedDB key-value store ---
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("walks-check", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction("kv", mode);
    const req = fn(tx.objectStore("kv"));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error);
  });
}
const get = (k) => kv("readonly", (s) => s.get(k));
const put = (k, v) => kv("readwrite", (s) => s.put(v, k));

function show() {
  $("out").textContent = Object.entries(results).map(([k, v]) => `${k}: ${v}`).join("\n");
}
function set(key, el, text) {
  results[key] = text;
  if (el) $(el).textContent = text;
  show();
}

// --- 1. storage ---
async function storage() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  set("mode", "mode", standalone ? "Running as: installed app (home screen)" : "Running as: browser tab");
  results.agent = navigator.userAgent.replace(/^Mozilla\/5\.0 /, "");
  try {
    let id = await get("storeId");
    if (!id) { id = Math.random().toString(36).slice(2, 8).toUpperCase(); await put("storeId", id); }
    set("storeId", "store", `Storage ID: ${id} (same ID in Safari and the app = they share saved data)`);
    const n = ((await get("launches")) || 0) + 1;
    await put("launches", n);
    set("launches", "launches", `${OK} Saved data survives: opened ${n} time(s) here`);
    const imp = await get("imported");
    if (imp) set("import", "imp", `${OK} Still saved from before: ${imp.name}, ${(imp.size / 1e6).toFixed(2)} MB`);
  } catch (e) {
    set("launches", "launches", `${BAD} Saving failed: ${e.message}`);
  }
  if (navigator.storage && navigator.storage.persist) {
    const p = await navigator.storage.persist().catch(() => false);
    const est = navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
    const quota = est && est.quota ? `, room for about ${(est.quota / 1e6).toFixed(0)} MB` : "";
    set("persist", "persist", `${p ? OK + " Protected from automatic clean-up" : WAIT + " Not protected from clean-up"}${quota}`);
  } else {
    set("persist", "persist", `${WAIT} Clean-up protection not available`);
  }
}

// --- 2. GPS ---
let watch = null, fixes = [], wakeLock = null, startedAt = 0;
function gpsSummary() {
  const n = fixes.length;
  if (!n) return;
  const gaps = fixes.slice(1).map((t, i) => (t.t - fixes[i].t) / 1000);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const longest = sorted.length ? sorted[sorted.length - 1] : 0;
  const pauses = gaps.filter((g) => g > 10).length;
  const acc = fixes[n - 1].acc;
  set("gps", "gps", `${OK} ${n} GPS fixes, latest accurate to ${Math.round(acc)} m`);
  set("gpsDetail", "gpsDetail", `Every ${median.toFixed(1)} s typically; longest gap ${longest.toFixed(0)} s; ` +
    `${pauses} pause(s) over 10 s; running ${Math.round((Date.now() - startedAt) / 1000)} s`);
}
async function gpsStart() {
  if (!navigator.geolocation) return set("gps", "gps", `${BAD} No GPS in this browser`);
  if (watch !== null) return;
  fixes = []; startedAt = Date.now();
  set("gps", "gps", `${WAIT} Waiting for the first fix (allow location if asked)`);
  watch = navigator.geolocation.watchPosition(
    (p) => { fixes.push({ t: p.timestamp || Date.now(), acc: p.coords.accuracy }); gpsSummary(); },
    (e) => set("gps", "gps", `${BAD} GPS error: ${e.message || e.code}`),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      set("wake", "wake", `${OK} Screen kept awake while GPS runs`);
    } else set("wake", "wake", `${WAIT} Can't keep the screen awake here (it may lock and pause GPS)`);
  } catch (e) { set("wake", "wake", `${BAD} Keep-awake refused: ${e.message}`); }
}
function gpsStop() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
  if (fixes.length) gpsSummary(); else set("gps", "gps", "○ Stopped");
}
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && watch !== null && "wakeLock" in navigator) {
    wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
  }
});

// --- 3. import ---
async function saveBlob(name, blob) {
  const t0 = performance.now();
  const text = await blob.text();
  const t1 = performance.now();
  await put("importedData", text);
  await put("imported", { name, size: blob.size });
  const back = await get("importedData");
  const t2 = performance.now();
  const ok = back && back.length === text.length;
  set("import", "imp", `${ok ? OK : BAD} ${name}: ${(blob.size / 1e6).toFixed(2)} MB, read ${Math.round(t1 - t0)} ms, ` +
    `saved and read back ${Math.round(t2 - t1)} ms. Close the app and reopen to check it is still there.`);
}
$("file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) saveBlob(f.name, f).catch((err) => set("import", "imp", `${BAD} Import failed: ${err.message}`));
});
$("big").addEventListener("click", () => {
  const chunk = JSON.stringify({ test: "x".repeat(1000) });
  const blob = new Blob([`[${Array(5000).fill(chunk).join(",")}]`], { type: "application/json" });
  saveBlob("5 MB test", blob).catch((err) => set("import", "imp", `${BAD} Saving 5 MB failed: ${err.message}`));
});

// --- 4. share ---
$("share").addEventListener("click", async () => {
  const file = new File([JSON.stringify({ check: "walking-heatmap", at: new Date().toISOString(), results }, null, 2)],
    "walks-check.json", { type: "application/json" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Walks check" });
      set("share", "shr", `${OK} Share sheet opened and the file was sent`);
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file); a.download = file.name; a.click();
      set("share", "shr", `${WAIT} No share sheet here; offered a download instead`);
    }
  } catch (e) {
    set("share", "shr", e.name === "AbortError" ? `${WAIT} Share sheet opened, then cancelled` : `${BAD} Share failed: ${e.message}`);
  }
});

// --- 5. screen: does the page get the whole screen? ---
function screenSize() {
  const probe = (css, prop) => {
    const d = document.createElement("div");
    d.style.cssText = `position:absolute;visibility:hidden;${css}`;
    document.body.appendChild(d);
    const v = Math.round(parseFloat(getComputedStyle(d)[prop]) || 0);
    d.remove();
    return v;
  };
  set("screen", "screen", `Screen ${screen.width}×${screen.height}, page ${window.innerWidth}×${window.innerHeight}, ` +
    `100vh ${probe("height:100vh", "height")}, 100dvh ${probe("height:100dvh", "height")}, ` +
    `top inset ${probe("padding-top:env(safe-area-inset-top)", "paddingTop")}, ` +
    `bottom inset ${probe("padding-bottom:env(safe-area-inset-bottom)", "paddingBottom")}`);
}
window.addEventListener("resize", screenSize);

// --- 6. home sync trial: a dummy file down and a few bytes up, to the one server the user typed in ---
async function sha256(buf) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function syncTest() {
  const addr = $("syncAddr").value.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, ""), code = $("syncCode").value.trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(addr) || !code) return set("sync", "sync", `${BAD} Type the address and the passcode first`);
  await put("syncTrial", { addr, code });
  set("sync", "sync", `${WAIT} Connecting…`);
  const t0 = performance.now();
  const call = async (opts) => {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
    try {
      const r = await fetch(`https://${addr}/api/test`, { cache: "no-store", signal: stop.signal, ...opts, headers: { "X-Passcode": code } });
      if (r.status === 401) throw new Error("the server answered, but the passcode is wrong");
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      return { sha: r.headers.get("X-Sha256"), body: await r.arrayBuffer() };
    } finally { clearTimeout(timer); }
  };
  try {
    const down = await call({});
    if (await sha256(down.body) !== down.sha) throw new Error("the file arrived damaged");
    const up = new TextEncoder().encode("sync test " + Date.now());
    const back = JSON.parse(new TextDecoder().decode((await call({ method: "POST", body: up })).body));
    if (back.sha256 !== await sha256(up)) throw new Error("the sent data arrived damaged");
    set("sync", "sync", `${OK} Works both ways: ${(down.body.byteLength / 1e6).toFixed(2)} MB received whole, test data sent, ` +
      `${Math.round(performance.now() - t0)} ms`);
  } catch (e) {
    set("sync", "sync", `${BAD} ${e.name === "AbortError" ? "No answer in 20 s" : e.name === "TypeError" ?
      "No connection (Wi-Fi, address, or the certificate isn't trusted yet)" : e.message}`);
  }
}
$("syncTest").addEventListener("click", syncTest);
get("syncTrial").then((s) => { if (s) { $("syncAddr").value = s.addr; $("syncCode").value = s.code; } }).catch(() => {});

$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("out").textContent); $("copied").textContent = `${OK} Copied`; }
  catch { $("copied").textContent = "Select the text above and copy it by hand."; }
});
$("gpsStart").addEventListener("click", gpsStart);
$("gpsStop").addEventListener("click", gpsStop);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
storage();
screenSize();
