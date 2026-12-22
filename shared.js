// What the phone page (app.js) and the big-screen page (desktop.js) share: state, saving, pins and marked streets,
// backups and imports, home sync, the new-version notice. Loaded before the page's own script, which supplies
// render(), load(), map and, for a page that plans, makePlan().
"use strict";

const $ = (id) => document.getElementById(id);
const S = { seed: null, imagery: null, g: null, walks: [], pins: [], blocked: [], meta: {}, plan: null, avoid: [], mode: "start", walk: null, edit: null, tourCap: 0,
  hist: { sel: null, limit: 40 } };
const DAY = 86400000;
const COVER_M = 1800;   // coverage counts streets this near home: the map shows more than a walk reaches
const BUILD = 57;   // kept equal to version.json by ship
let map;

// ---------- helpers ----------
const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const km = (m) => (m / 1000).toFixed(2) + " km";
const todayKey = () => new Date().toLocaleDateString("en-CA");
function toLocal(lat, lon) {
  const [lat0, lon0] = S.seed.origin;
  return [(lon - lon0) * 111320 * Math.cos(lat0 * Math.PI / 180), (lat - lat0) * 110540];
}
const liveWalks = () => S.walks.filter((w) => !w.deleted);
function unbackedCount() {
  const since = S.meta.lastBackupAt || "";
  return S.walks.filter((w) => w.source !== "seed" && (w.savedAt || "") > since).length;
}
// Every write to this device. One that fails is said out loud (at most once a minute), and still fails for the caller.
let saidUnsaved = 0;
async function keep(key, value) {
  try { await Store.put(key, value); } catch (e) {
    if (Date.now() - saidUnsaved > 60000) { saidUnsaved = Date.now(); toast("✕ Not saved: this device's storage may be full"); }
    throw e;
  }
}
async function saveMeta() { await keep("meta", S.meta); }
async function saveWalks() { await keep("walks", S.walks); }
async function savePins() { await keep("pins", S.pins); }
const livePins = () => S.pins.filter((p) => !p.deleted);
// The displays in use: this season's, or all of them once asked for. Older ones stay saved.
const oldPin = (p) => !Store.thisSeason(p, Date.now());
const shownPins = () => (S.meta.allPins ? livePins() : livePins().filter((p) => !oldPin(p)));
function seasonRow() {                 // only when there is something to choose
  const old = livePins().filter(oldPin).length;
  if (!old) return "";
  const b = (all, text) => `<button data-allpins="${all ? 1 : ""}" class="${!!S.meta.allPins === all ? "" : "secondary"}">${!!S.meta.allPins === all ? "✓ " : ""}${text}</button>`;
  return `<div class="row bar">${b(false, `This season (${livePins().length - old})`)}${b(true, `All (${livePins().length})`)}</div>
    ${S.meta.allPins ? `<p class="small">Hollow ★ = from an earlier season. If it is back, tap it and say so.</p>` : ""}`;
}
function wireSeason(el) {
  el.querySelectorAll("[data-allpins]").forEach((b) => { b.onclick = () => { S.meta.allPins = !!b.dataset.allpins; saveMeta(); render(); }; });
}
// Streets marked "can't walk here" (private, closed): kept by street key, so they survive a new map file.
const blockedIds = () => S.blocked.filter((b) => !b.deleted).map((b) => S.g.keyIndex.get(b.id)).filter((id) => id !== undefined);
function applyBlocked() {
  if (!S.g) return;
  Planner.setBlocked(S.g, blockedIds());
  map.blocked = new Set(blockedIds());
}
const plannedIds = (w) => (w.planned || []).map((k) => S.g.keyIndex.get(k)).filter((id) => id !== undefined);
const planBlocked = () => !!S.plan && S.plan.steps.some((s) => S.g.edges[s.e].off);
async function toggleBlocked(id) {
  const key = S.g.edges[id].key, now = new Date().toISOString();
  const cur = S.blocked.find((b) => b.id === key);
  S.blocked = Store.mergeWalks(S.blocked, [{ id: key, date: cur ? cur.date : now, savedAt: now, deleted: !!cur && !cur.deleted }]);
  await keep("blocked", S.blocked);
  applyBlocked();
  return S.g.edges[id].blocked;
}
function pinLocal(p) { return toLocal(p.lat, p.lon); }
function toLatLon(x, y) {
  const [lat0, lon0] = S.seed.origin;
  return [lat0 + y / 110540, lon0 + x / (111320 * Math.cos(lat0 * Math.PI / 180))];
}
async function addPin(x, y) {
  const [lat, lon] = toLatLon(x, y);
  const now = new Date().toISOString();
  const pin = { id: uid("p"), date: now, savedAt: now, lat, lon };
  S.pins = Store.mergeWalks(S.pins, [pin]);
  const saving = savePins();
  nameBox(pin, true);                  // before any wait: a phone opens its keyboard only straight after a tap
  await saving;
}
async function changePin(id, change) { // looked up again: home sync may have merged a newer copy meanwhile
  const pin = livePins().find((p) => p.id === id);
  if (!pin) return;
  S.pins = Store.mergeWalks(S.pins, [{ ...pin, ...change, savedAt: new Date().toISOString() }]);
  showPins(); map.draw();
  await savePins();
}
// A display's name: asked when it is pinned, and again on a tap on its star. The pin is already saved, so the name can be
// skipped, and closing the box any way but Remove keeps what was typed. A box of its own: the sheet is rebuilt by render().
function nameBox(pin, fresh) {
  const box = $("pinBox"), input = $("pinName");
  if (box.open) { const done = box.onclose; box.close(); done(); }      // big screen: straight from one display to another
  const was = Store.pinName(pin), opened = Date.now();
  let removed = false, again = false;
  const settled = () => Date.now() - opened > 350;      // the click that follows the opening tap isn't for this box
  $("pinTitle").textContent = fresh ? "★ Display pinned" : "★ Display";
  input.value = was;
  $("pinForm").onsubmit = (e) => { e.preventDefault(); if (settled()) box.close(); };
  $("pinRemove").onclick = () => { if (settled()) { removed = true; box.close(); } };
  $("pinAgainRow").hidden = !oldPin(pin);
  $("pinAgain").onclick = () => { if (settled()) { again = true; box.close(); } };
  if ($("pinGo")) {                    // the phone page: not for one just pinned, that is where they stand
    $("pinGoRow").hidden = fresh || !!(S.walk && S.walk.sim);
    $("pinGo").onclick = () => { if (settled()) { box.close(); goToPin(pin.id); } };     // inside the tap: a phone asks for the compass only then
  }
  box.onclick = (e) => { if (!S.viewer && e.target === box && settled()) box.close(); };
  box.onclose = async () => {
    if (box.open) return;              // the late event of a box that gave way to this one
    S.pinOpen = null;
    showPins(); map.draw();
    const name = Store.pinName({ name: input.value });
    input.blur();
    if (removed) await changePin(pin.id, { deleted: true });
    else if (again || name !== was) await changePin(pin.id, { name, ...(again ? { seen: new Date().toISOString() } : {}) });
    if (S.mode === "pins" || S.mode === "plan" || S.viewer) render();
    if (removed) toast("★ Display removed"); else if (again) toast("★ Back this season"); else if (name && name !== was) toast(`★ ${name}`);
  };
  if (S.viewer) {                      // the map stays in use: the star can be dragged meanwhile
    S.pinOpen = pin.id;
    box.show();
    placeBox(pin);
    showPins(); map.draw();
  } else box.showModal();
  if (fresh) input.focus(); else $("pinSave").focus();
}
function showPins() {
  const pins = S.g ? shownPins() : [];
  map.pins = pins.map((p) => [...pinLocal(p), Store.pinName(p)]);
  map.oldPins = new Set(pins.flatMap((p, i) => (oldPin(p) ? [i] : [])));
  map.pinOn = S.pinOpen ? pins.findIndex((p) => p.id === S.pinOpen) : -1;
}
function pinAt(x, y, radiusM) {
  let best = null, bd = radiusM;
  for (const p of shownPins()) {
    const [px, py] = pinLocal(p);
    const d = Math.hypot(px - x, py - y);
    if (d <= bd) { bd = d; best = p; }
  }
  return best;
}

// ---------- fixing a saved walk, marking streets ----------
// Puts a saved walk on the edit screen (S.edit); imported ones can't be changed.
function editWalk(id) {
  const walk = S.walks.find((w) => w.id === id);
  if (!walk || walk.source === "seed") return false;
  const ids = (keys) => keys.map((k) => S.g.keyIndex.get(k)).filter((i) => i !== undefined);
  S.edit = { edges: new Set(ids(walk.edges)), track: walk.track || null, gps: null, tool: "walked", planned: new Set(plannedIds(walk)), walk };
  S.mode = "edit";
  return true;
}
// Saves it under the same id, so the newer copy wins on every device. Returns the id.
async function saveFixed() {
  const edit = S.edit, was = S.walks;
  const fixed = { ...edit.walk, edges: [...edit.edges].map((id) => S.g.edges[id].key), savedAt: new Date().toISOString() };
  S.edit = null;
  S.walks = Store.mergeWalks(S.walks, [fixed]);
  try { await saveWalks(); } catch (e) { S.walks = was; S.edit = edit; S.mode = "edit"; render(); throw e; }      // still there to save again
  return fixed.id;
}
async function removeWalk(walk) {
  S.walks = Store.mergeWalks(S.walks, [{ ...walk, deleted: true, savedAt: new Date().toISOString() }]);
  await saveWalks();
}
async function tapStreet(x, y) {       // on the edit and can't-walk screens
  const id = Planner.edgesNear(S.g, x, y, 18 / map.view.scale)[0];
  if (id === undefined) return;
  if (S.mode === "blocked" || S.edit.tool === "block") {
    if (await toggleBlocked(id) && S.edit) S.edit.edges.delete(id);
  } else if (S.g.edges[id].blocked) return toast("That street is marked ✕ can't walk here");
  else if (S.edit.edges.has(id)) S.edit.edges.delete(id); else S.edit.edges.add(id);
  render();
}

// Shift + drag with a mouse: every street the pointer passes gets what the first one got (added or removed, marked or cleared).
let paint = null;
async function onPaint(x, y, first) {
  if (S.mode !== "edit" && S.mode !== "blocked") return;
  if (first) paint = { on: null, seen: new Set(), busy: Promise.resolve() };
  const id = Planner.edgesNear(S.g, x, y, 10 / map.view.scale)[0];
  if (id === undefined || !paint || paint.seen.has(id)) return;
  paint.seen.add(id);
  const marking = S.mode === "blocked" || S.edit.tool === "block", e = S.g.edges[id];
  if (paint.on === null) paint.on = marking ? !e.blocked : !S.edit.edges.has(id);
  const on = paint.on;
  paint.busy = paint.busy.then(async () => {             // one at a time: each mark is saved before the next
    if (marking) {
      if (!!e.blocked !== on) await toggleBlocked(id);
      if (on && S.edit) S.edit.edges.delete(id);
    } else if (!e.blocked) { if (on) S.edit.edges.add(id); else S.edit.edges.delete(id); }
    render();
  });
}

// Times each street was walked, counting walks since sinceMs (all by default).
function heatMap(sinceMs = 0) {
  const h = new Map();
  if (!S.g) return h;                  // a backup can be restored before the street map
  for (const w of Planner.walksToIds(S.g, liveWalks())) {
    if (Date.parse(w.date) < sinceMs) continue;
    for (const id of w.edges) h.set(id, (h.get(id) || 0) + 1);
  }
  return h;
}

// Which walks the heatmap shows ("7", "90" or "all" days), saved; all walks until one is picked.
const heatRange = () => S.meta.heatRange || "all";
function heatSince() {
  return heatRange() === "all" ? 0 : Date.now() - Number(heatRange()) * DAY;
}

// Saved walks, newest first, each with its stats ({ w, st }); w.edges are this graph's edge ids.
function histRows() {
  const walks = Planner.walksToIds(S.g, liveWalks());
  const stats = new Map(Planner.walkStats(S.g, walks).map((st) => [st.id, st]));
  return walks.map((w) => ({ w, st: stats.get(w.id) })).reverse();
}
function walkDate(w) {
  const d = new Date(w.date);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  return w.source === "seed" ? day : `${day}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
function fitEdges(ids) {
  if (!ids.length) return map.fitRadius(1400, ...S.g.nodes[S.g.homeNode]);
  map.fitPoints(ids.flatMap((e) => { const xy = S.g.edges[e].xy; return [[xy[0], xy[1]], [xy[xy.length - 2], xy[xy.length - 1]]]; }));
}

// ---------- files ----------
const settingsMeta = () => (S.viewer ? S.meta.phone || {} : S.meta);
function placeHome() {
  const home = settingsMeta().home;
  if (home) Planner.setHome(S.g, Planner.nodeNear(S.g, ...toLocal(home.lat, home.lon)));
}
async function backup() {
  const now = new Date().toISOString();
  const data = Store.exportFile(S.walks, S.pins, now, settingsMeta(), S.blocked);
  const file = new File([JSON.stringify(data)], `walks-backup-${todayKey()}.json`, { type: "application/json" });
  try {
    if (!S.viewer && navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "Walks backup" });
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
    S.meta.lastBackupAt = now;
    await saveMeta().catch(() => {});      // the file is out, whether or not this can be noted
    toast(S.viewer ? "✓ Backup saved to your downloads" : "✓ Backup shared");
  } catch (e) {
    if (e.name !== "AbortError") toast("✕ Backup failed: " + e.message);
  }
  render();
}

async function importFile(file) {
  const text = await file.text();
  await importText(text, await Sync.sha256(text), false);
}
// synced: fetched by home sync after a tap on "Get it" (no second question, and the map layer stays as it is).
// The hash is kept so home sync knows which files this phone already has.
// Merge a backup (a file, or the newest one from home sync): walks, pins and marked streets by id, the copy saved
// later winning; settings only where this device has none, and only from a file (a restore): through home sync each
// device keeps its own, so a length or a moved home tried on one never replans the other. Returns what changed.
async function mergeExport(obj, withSettings = true) {
  const stamp = () => JSON.stringify([S.walks, S.pins, S.blocked].map((l) => l.map((x) => [x.id, x.savedAt])));
  const before = S.walks.length, was = stamp();
  S.merges = (S.merges || 0) + 1;
  S.walks = Store.mergeWalks(S.walks, obj.walks);
  S.pins = Store.mergeWalks(S.pins, obj.pins || []);
  S.blocked = Store.mergeWalks(S.blocked, Store.cleanBlocked(obj.blocked));
  await keep("blocked", S.blocked);
  applyBlocked();
  if (S.g && planBlocked()) { delete S.meta.plan; makePlan(false); }
  await saveWalks();
  await savePins();
  const more = withSettings && !S.viewer ? Store.missingSettings(S.meta, obj.settings) : {}, n = Object.keys(more).length;
  Object.assign(S.meta, more);
  // A page that only looks (S.viewer) has no settings of its own: it keeps the phone's, for where home is and so that its
  // backups still carry them.
  const theirs = S.viewer ? Store.pickSettings(obj.settings) : {};
  if (Object.keys(theirs).length) { S.meta.phone = theirs; if (S.g) placeHome(); }
  if (more.home || more.gates || more.walkMin) delete S.meta.plan;      // tonight's loop had another start or length
  await saveMeta();
  if (n) load(); else render();
  return { walks: S.walks.length - before, settings: n, changed: was !== stamp() || n > 0 };
}
async function importText(text, sha, synced) {
  let obj;
  try { obj = JSON.parse(text); } catch { return toast("✕ That isn't a walks file"); }
  const kind = Store.fileKind(obj);
  if (kind === "seed") {
    if (!synced && S.seed && !confirm("Replace the street map with this seed file? Your saved walks are kept.")) return;
    S.seed = obj;
    await keep("seed", obj);
    S.walks = Store.mergeWalks(S.walks.filter((w) => w.source !== "seed"), Store.seedWalks(obj));
    await saveWalks();
    S.meta.have = { ...S.meta.have, seed: sha };
    await saveMeta();
    load();
    toast(`✓ Street map imported: ${obj.edges.length} streets, ${obj.walks.length} past walks`);
  } else if (kind === "export") {
    const got = await mergeExport(obj);
    toast(`✓ Backup merged: ${got.walks} new walk(s)${got.settings ? `, ${got.settings} setting(s) restored` : ""}`);
  } else if (kind === "imagery") {
    if (!Imagery.check(obj)) return toast("✕ That satellite file is incomplete");
    if (!S.seed) return toast("✕ Import the street map (seed file) first");
    if (!Imagery.sameOrigin(obj, S.seed)) return toast("✕ These photos were made for a different street map");
    const tiles = {};
    for (const [k, b64] of Object.entries(obj.tiles)) tiles[k] = new Blob([Imagery.bytes(b64)], { type: "image/jpeg" });
    S.imagery = { ...obj, tiles };
    await keep("imagery", S.imagery);
    map.setImagery(S.imagery);
    if (!synced) S.meta.layer = "satellite";
    S.meta.have = { ...S.meta.have, imagery: sha };
    await saveMeta();
    render();
    toast(`✓ Satellite photos imported (${Object.keys(tiles).length} tiles)`);
  } else toast("✕ Not a walks seed, backup or satellite file");
}

// ---------- home sync ----------
// Opening the app at home (or saving a walk there) sends a backup when something changed, then looks for newer map
// files and offers them. Away from home nothing answers, and nothing is said unless "Sync now" was tapped.
const SYNC_GAP_MS = 60 * 1000;
let syncing = false, lastSync = 0, offered = null, declined = "";
const syncOn = () => !!(S.meta.sync && S.meta.sync.addr && S.meta.sync.code);
const syncBusy = () => S.mode === "walk" || S.mode === "edit";
// A computer's browser asks before a website may reach devices at home, and "no answer" is all a page sees when it may not.
async function whyAway() {
  let state = "unknown";
  try { state = (await navigator.permissions.query({ name: "local-network-access" })).state; } catch { /* Firefox asks too, but doesn't tell the page the answer */ }
  if (state === "denied") return "The browser is blocking this page from your home network. Click the icon to the left of the web address, set \"Local network access\" to Allow, reload the page and sync again.";
  if (state === "prompt") return "The browser needs your OK to reach your home network. Click Home sync, then \"Save and sync now\", and choose Allow when it asks.";
  if (state === "unknown") return "The browser may be blocking this page from your home network. Click the icons to the left of the web address, clear any block on local network access, reload the page, sync again and choose Allow. Otherwise check the address (name, a colon, then the port number).";
  return "The server didn't answer. Check the address (name, a colon, then the port number) and that this computer is on your home network.";
}
async function syncNow(asked) {
  if (!syncOn() || syncing || syncBusy() || (!asked && Date.now() - lastSync < SYNC_GAP_MS)) return;
  syncing = true;
  lastSync = Date.now();
  const conf = { ...S.meta.sync };
  let sent = false;
  try {
    // First what another device sent (a server that hands backups back lists the newest), then this one's own.
    const first = S.viewer && asked && !conf.at;       // the browser may be asking whether this page may reach the local network
    if (first) toast("… Connecting. If the browser asks to reach your local network, allow it.");
    const list = await Sync.listing(conf, first ? 60000 : undefined), theirs = list.backup;
    S.syncTrouble = "";
    let merged = false;
    if (theirs && theirs.sha256 !== conf.got && theirs.sha256 !== conf.sentSha) {
      const f = await Sync.download(conf, "backup", theirs.sha256), obj = JSON.parse(f.text);
      if (syncBusy()) return;          // a walk or a fix began meanwhile: sending now would hide their backup behind this one
      if (Store.fileKind(obj) === "export") {
        merged = (await mergeExport(obj, false)).changed;
        if (S.meta.sync) S.meta.sync.got = theirs.sha256;
        await saveMeta();
      }
    }
    const now = new Date().toISOString(), file = Store.exportFile(S.walks, S.pins, now, settingsMeta(), S.blocked);
    const print = await Sync.fingerprint(file);
    if ((file.walks.length || file.pins.length || file.blocked.length) && print !== conf.sent) {
      const sha = await Sync.sendBackup(conf, file);
      sent = true;
      S.meta.lastBackupAt = now;
      if (S.meta.sync) Object.assign(S.meta.sync, { sent: print, sentSha: sha });
      await saveMeta();
    }
    if (S.meta.sync) S.meta.sync.at = new Date().toISOString();
    await saveMeta();
    const kinds = Sync.news(list, S.meta.have);
    offered = kinds.length ? { list, kinds } : null;
    if (asked) {
      declined = "";
      toast(`✓ Synced: ${merged ? "changes from another device merged, " : ""}${sent ? "backup sent" : "backup up to date"}${offered ? "" : ", no new map files"}`);
    } else if (merged) toast("✓ Changes from another device merged");
    else if (sent) toast("✓ Backup sent home");
    showOffer();
  } catch (e) {
    if (S.viewer && (asked || conf.at)) S.syncTrouble = e.kind === "away" ? await whyAway() : e.message;
    if (asked) toast(e.kind === "away" ? "✕ No answer. Are you on your home Wi-Fi?" : `✕ Sync failed: ${e.message}`);
    else if (e.kind === "passcode") toast("✕ Home sync: the passcode is wrong");
  } finally { syncing = false; }
  if (S.viewer || (sent && (S.mode === "plan" || S.mode === "saved"))) render();      // the "not backed up" lines go
}
const offerKey = () => (offered ? offered.kinds.map((k) => offered.list[k].sha256).join() : "");
function showOffer() {
  const show = !!offered && !syncBusy() && S.mode !== "saved" && $("updateToast").hidden && offerKey() !== declined;
  if (show) {
    const mb = offered.kinds.reduce((sum, k) => sum + offered.list[k].size, 0) / 1e6;
    $("syncText").textContent = `⇩ New at home: ${offered.kinds.map((k) => (k === "seed" ? "street map" : "satellite photos")).join(" and ")} (${mb.toFixed(1)} MB)`;
  }
  $("syncToast").hidden = !show;
}
async function getOffered() {
  if (syncing || !offered) return;
  syncing = true;
  const { list, kinds } = offered, conf = { ...S.meta.sync };
  offered = null;
  showOffer();
  try {
    for (const k of kinds) {
      toast(`… Fetching the ${k === "seed" ? "street map" : "satellite photos"}`);
      const f = await Sync.download(conf, k, list[k].sha256);
      if (syncBusy()) { toast("New map files wait until after this walk"); break; }
      await importText(f.text, f.sha, true);
    }
  } catch (e) {
    toast(e.kind === "away" ? "✕ The connection to home was lost. Try Sync again." : `✕ Sync failed: ${e.message}`);
  } finally { syncing = false; }
}
function openSync(back = "files") {
  const s = S.meta.sync || {};
  menuPage("Home sync", back);
  $("menuBody").innerHTML = `
    <p class="small">At home, opening the app sends a backup of your walks to your own server and offers new map files. The address and
      passcode stay on this device.</p>
    <p><input id="syncAddr" class="text" type="text" inputmode="url" placeholder="name.local:8786" aria-label="Server address"
      autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck="false"></p>
    <p><input id="syncCode" class="text" type="text" placeholder="passcode" aria-label="Passcode"
      autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck="false"></p>
    <div class="col"><button id="syncSave">✓ Save and sync now</button>
      ${syncOn() ? `<button id="syncOff" class="secondary">✕ Turn off</button>` : ""}</div>
    <p class="small">${s.at ? `Last synced ${new Date(s.at).toLocaleString()}.` : "Not synced yet."}</p>`;
  if (!$("menu").open) $("menu").showModal();      // the big-screen page opens it straight from a button
  $("syncAddr").value = s.addr || "";
  $("syncCode").value = s.code || "";
  $("syncSave").onclick = async () => {
    const addr = Sync.cleanAddr($("syncAddr").value), code = $("syncCode").value.trim();
    if (!addr || !code) return alert("Type the address and the passcode first.");
    S.meta.sync = { ...(addr === s.addr ? s : {}), addr, code };      // another server starts without a backup
    await saveMeta();
    $("menu").close();
    syncNow(true);
  };
  if ($("syncOff")) $("syncOff").onclick = async () => {
    delete S.meta.sync;
    offered = null;
    await saveMeta();
    $("menu").close();
    showOffer();
  };
}

function toast(text) {
  const t = $("toast");
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 4000);
}

// ---------- new-version toast ----------
// Re-fetch index.html past every cache (?t= gets past the Pages CDN, no-store past the browser) and compare its
// shared.js?v= with the one this page loaded. Never shown mid-walk: it appears once the walk is saved or dropped.
const UPDATE_EVERY_MS = 20 * 60 * 1000, UPDATE_MIN_GAP_MS = 60 * 1000;
let lastUpdateCheck = 0, pendingUpdate = null;
function loadedVersion() {
  const s = document.querySelector('script[src*="shared.js"]');
  const m = s && s.getAttribute("src").match(/shared\.js\?v=(\d+)/);
  return m ? m[1] : null;
}
async function checkForUpdate() {
  if (Date.now() - lastUpdateCheck < UPDATE_MIN_GAP_MS) return;
  lastUpdateCheck = Date.now();
  const current = loadedVersion();
  if (!current) return;
  try {
    const res = await fetch("index.html?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return;
    const m = (await res.text()).match(/shared\.js\?v=(\d+)/);
    if (m && m[1] !== current) { pendingUpdate = m[1]; maybeShowUpdate(); }
  } catch { /* offline: try again next time */ }
}
function maybeShowUpdate() {
  if (!pendingUpdate || S.mode === "walk" || S.mode === "edit") return;
  let dismissed = null;
  try { dismissed = sessionStorage.getItem("updateDismissed"); } catch {}
  if (dismissed !== pendingUpdate) $("updateToast").hidden = false;
}

// ---------- map layers ----------
const LAYERS = [["map", "Map"], ["satellite", "Satellite"], ["plain", "Plain"]];
const photos = () => (S.imagery && S.seed && Imagery.sameOrigin(S.imagery, S.seed) ? S.imagery : null);
const shownLayer = () => (S.meta.layer === "satellite" && !photos() ? "map" : S.meta.layer || "map");

const TRAIL_COLOURS = [["Blue", "#4da3ff"], ["White", "#ffffff"], ["Yellow", "#ffd84d"], ["Pink", "#ff6fb5"], ["Green", "#5fe08a"]];
const trailColour = () => S.meta.trailColour || TRAIL_COLOURS[0][1];

// The title line; back: the page ‹ Back leads to ("" = the first one), or null on the first page.
function menuPage(title, back) {
  $("menuTitle").textContent = title;
  $("menuBack").hidden = back === null;
  $("menuBack").onclick = () => openMenu(back);
  $("menu").scrollTop = 0;
}

// ---------- start, on either page ----------
// Asks the browser not to clear the saved data. Firefox puts a question on screen for it, so the big-screen page waits until
// it has something to keep: the question about the home network comes first.
function keepData() { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); }
function wirePage() {
  $("menuClose").onclick = () => $("menu").close();
  $("menu").addEventListener("click", (e) => { if (e.target === $("menu")) $("menu").close(); });   // a tap outside closes
  $("fileIn").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importFile(f); });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(() => {});
  }
  $("updateNow").onclick = () => location.reload();
  $("updateLater").onclick = () => {
    try { sessionStorage.setItem("updateDismissed", pendingUpdate); } catch {}
    $("updateToast").hidden = true;
    showOffer();
  };
  $("syncGet").onclick = getOffered;
  $("syncLater").onclick = () => { declined = offerKey(); showOffer(); };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(false); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForUpdate(); });
  setInterval(() => { if (document.visibilityState === "visible") checkForUpdate(); }, UPDATE_EVERY_MS);
  checkForUpdate();
  if (!S.viewer) keepData();
}
// Everything saved on this device, or the invented data of ?demo.
async function loadSaved() {
  if (new URLSearchParams(location.search).has("demo")) {
    S.seed = demoSeed();
    S.walks = Store.seedWalks(S.seed);
    S.meta = {};
    S.imagery = await demoImagery(S.seed);
    S.pins = [114, 143].map((n, i) => {      // two invented displays near the demo home
      const [lat, lon] = toLatLon(...S.seed.nodes[n]);
      return { id: `demo-${i}`, date: "", savedAt: "", lat, lon, name: i ? "Big snowman" : "" };
    });
    Store.put = async () => {};        // demo: never save
    $("demoTag").hidden = false;
  } else {
    S.seed = (await Store.get("seed")) || null;
    S.walks = (await Store.get("walks")) || [];
    S.pins = (await Store.get("pins")) || [];
    S.blocked = (await Store.get("blocked")) || [];
    S.meta = (await Store.get("meta")) || {};
    S.imagery = (await Store.get("imagery")) || null;
  }
}
