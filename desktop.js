// The big-screen page: looking back over walks and fixing them. Planning and walking are on the phone page (app.js).
// It keeps its own data on this device and picks up the phone's walks by home sync or an imported backup.
"use strict";

S.viewer = true;
Store.use("walks-desktop");

// Walks being compared: each place has a letter, a dash pattern and a colour, kept while the walk stays ticked.
const LOOKS = [["A", "#ffffff", []], ["B", "#56b4e9", [9, 5]], ["C", "#f0e442", [2.5, 4]], ["D", "#e79fc4", [14, 4, 3, 4]],
  ["E", "#35c796", [5, 3]], ["F", "#ff8a4c", [18, 6]]];
const places = LOOKS.map(() => null);      // walk ids
const RANGES = [["all", "All"], ["year", "This year"], ["90", "90 days"], ["30", "30 days"], ["7", "7 days"]];
const SORTS = [["new", "Newest first"], ["old", "Oldest first"], ["long", "Longest first"], ["fresh", "Most new streets first"]];
let tab = "walks", undo = [];

// ---------- which walks are shown ----------
const view = () => S.meta.view || (S.meta.view = { range: "all", from: "", to: "", sort: "new" });
function bounds() {                          // [from, to] in ms; a typed date counts whole days
  const v = view(), day = (d, t) => (d ? new Date(`${d}T${t}`).getTime() : NaN);
  if (v.range === "dates") return [day(v.from, "00:00:00") || 0, day(v.to, "23:59:59.999") || Infinity];
  if (v.range === "year") return [new Date(new Date().getFullYear(), 0, 1).getTime(), Infinity];
  return [v.range === "all" ? 0 : Date.now() - Number(v.range) * DAY, Infinity];
}
function shownRows() {
  const [from, to] = bounds(), by = view().sort;
  const rows = histRows().filter(({ w }) => { const t = Date.parse(w.date); return t >= from && t <= to; });
  if (by === "old") rows.reverse();
  if (by === "long") rows.sort((a, b) => b.st.m - a.st.m);
  if (by === "fresh") rows.sort((a, b) => b.st.newM - a.st.newM);
  return rows;
}
const isOn = (id) => places.includes(id);
function tick(id, on) {
  if (on && !isOn(id)) {
    const free = places.indexOf(null);
    if (free < 0) return toast(`${places.length} walks at a time is the most: untick one first`);
    places[free] = id;
  } else if (!on) places.forEach((p, i) => { if (p === id) places[i] = null; });
}
function only(id) { places.fill(null); if (id) places[0] = id; }
function fitShown(rows = shownRows()) {
  const picked = rows.filter(({ w }) => isOn(w.id));
  fitEdges((picked.length ? picked : rows).flatMap(({ w }) => w.edges));
}

// ---------- drawing ----------
const html = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function look(i) {
  const [letter, colour, dash] = LOOKS[i];
  return `<span class="look">${letter}<svg width="46" height="8" aria-hidden="true"><line x1="0" y1="4" x2="46" y2="4" stroke="${colour}" stroke-width="4" stroke-dasharray="${dash.join(" ")}"/></svg></span>`;
}
function render() {
  const ready = !!S.g, editing = S.mode === "edit", rows = ready ? shownRows() : [];
  places.forEach((id, i) => { if (id && !rows.some(({ w }) => w.id === id)) places[i] = null; });      // gone, or outside the dates
  const picked = editing ? [] : places.flatMap((id, i) => (id ? [{ ...rows.find(({ w }) => w.id === id), i }] : []));
  const one = picked.length === 1 ? picked[0] : null;

  map.heat = new Map();
  for (const { w } of rows) for (const id of w.edges) map.heat.set(id, (map.heat.get(id) || 0) + 1);
  map.heatAlpha = picked.length || editing ? 0.35 : 1;
  map.overlays = picked.map(({ w, i }) => ({ edges: w.edges, letter: LOOKS[i][0], colour: LOOKS[i][1], dash: LOOKS[i][2] }));
  map.highlight = editing ? S.edit.edges : new Set();
  const walked = editing ? S.edit.edges : one ? new Set(one.w.edges) : null;
  const planned = editing ? [...S.edit.planned] : one ? plannedIds(one.w) : [];
  map.skipped = new Set(walked ? planned.filter((id) => !walked.has(id) && !S.g.edges[id].blocked) : []);
  map.track = ready ? ((editing ? S.edit.track : one && one.w.track) || []).map((p) => toLocal(p[1], p[2])) : [];
  map.layer = shownLayer();
  showPins();
  $("map").classList.toggle("pick", editing || tab !== "walks");
  $("credit").hidden = !map.photosOn();
  $("credit").textContent = map.photosOn() ? map.imagery.credit || "" : "";
  $("key").hidden = !ready;
  $("keySkipped").hidden = !map.skipped.size;
  $("tools").hidden = !ready;
  $("layers").innerHTML = LAYERS.map(([k, name]) => `<button data-layer="${k}" class="${k === map.layer ? "" : "secondary"}"${k === "satellite" && !photos() ? " disabled title=\"No photos on this device yet\"" : ""}>${k === map.layer ? "✓ " : ""}${name}</button>`).join("");
  const at = S.meta.sync && S.meta.sync.at;
  $("syncLine").textContent = !syncOn() ? "Home sync is off" : at ? `Synced ${new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "Not synced yet";
  $("trouble").hidden = !S.syncTrouble;
  $("trouble").textContent = S.syncTrouble ? `⚠ Sync failed. ${S.syncTrouble}` : "";
  $("syncBtn").disabled = $("importBtn").disabled = editing;
  $("tabs").hidden = !ready || editing;
  $("tabs").innerHTML = [["walks", `Walks (${liveWalks().length})`], ["pins", `★ Displays (${shownPins().length})`], ["blocked", `✕ Can't walk (${map.blocked.size})`]]
    .map(([k, name]) => `<button data-tab="${k}" aria-pressed="${k === tab}">${name}</button>`).join("");

  const side = $("side"), list = side.querySelector(".list"), top = list ? list.scrollTop : 0, was = side.dataset.shows;
  const held = document.activeElement && side.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  side.dataset.shows = !ready ? "start" : editing ? "edit" : tab;
  if (!ready) sideStart(side); else if (editing) sideEdit(side); else if (tab === "pins") sidePins(side); else if (tab === "blocked") sideBlocked(side);
  else sideWalks(side, rows, picked, one);
  if (side.dataset.shows === was) {          // redrawn, not changed: the list stays where it was, and the keyboard too
    const now = side.querySelector(".list"), el = held && [...side.querySelectorAll("[data-key]")].find((b) => b.dataset.key === held);
    if (now) now.scrollTop = top;
    if (el) el.focus({ preventScroll: true });
  }
  map.draw();
  maybeShowUpdate();
  showOffer();
}

function sideStart(side) {
  side.innerHTML = `<h2>Welcome</h2>
    <p>This page shows your walks on a big map. It needs the street map and your walks, in one of two ways:</p>
    <div class="card2"><h2>Home sync</h2><p>Type the address and passcode of your own server. If the browser asks to reach devices on your local network, allow it.</p>
      <button id="startSync">⇄ Set up home sync</button></div>
    <div class="card2"><h2>By hand</h2><p>Import the street map (seed) file first, then a backup from the phone.</p>
      <button id="startImport" class="secondary">⇩ Import a file</button></div>`;
  $("startSync").onclick = () => openSync(null);
  $("startImport").onclick = () => $("fileIn").click();
}

function sideWalks(side, rows, picked, one) {
  const v = view(), m = rows.reduce((sum, { st }) => sum + st.m, 0), fresh = rows.reduce((sum, { st }) => sum + st.newM, 0);
  const c = Planner.coverage(S.g, rows.map(({ w }) => w), 0, COVER_M), stat = (value, name, title = "") => `<div title="${title}"><b>${value}</b>${name}</div>`;
  side.innerHTML = `
    <div class="bar">${RANGES.map(([k, name]) => `<button data-range="${k}" data-key="r-${k}" class="${v.range === k ? "" : "secondary"}">${v.range === k ? "✓ " : ""}${name}</button>`).join("")}</div>
    <div class="bar"><label>From <input type="date" id="from" data-key="from"></label><label>to <input type="date" id="to" data-key="to"></label></div>
    <div class="stats">${stat(rows.length, `walk${rows.length === 1 ? "" : "s"}`)}${stat(`${(m / 1000).toFixed(1)} km`, "in all")}${stat(rows.length ? km(m / rows.length) : "–", "average")}
      ${stat(`${(fresh / 1000).toFixed(1)} km`, "new streets", "Streets walked for the first time on these walks")}${stat(`${Math.round(c.share * 100)}%`, "of side streets", `${km(c.done)} of ${km(c.total)} within ${COVER_M / 1000} km of home`)}
      ${stat(rows.length ? km(Math.max(...rows.map(({ st }) => st.m))) : "–", "longest")}</div>
    ${one ? detail(one) : ""}
    <div class="bar"><select id="sort" data-key="sort" aria-label="Order">${SORTS.map(([k, name]) => `<option value="${k}"${v.sort === k ? " selected" : ""}>${name}</option>`).join("")}</select>
      ${picked.length ? `<button id="none" class="secondary">✕ Untick all</button>` : `<span class="small">Tick up to ${places.length} to compare</span>`}</div>
    <ul class="list">${rows.map(({ w, st }) => { const i = places.indexOf(w.id), id = html(w.id); return `<li class="${i < 0 ? "" : "on"}">
      <input type="checkbox" data-tick="${id}" data-key="t-${id}" aria-label="Show ${walkDate(w)}"${i < 0 ? "" : " checked"}>${i < 0 ? "" : look(i)}
      <button data-only="${id}" data-key="o-${id}" title="Show only this walk"><span>${walkDate(w)}${w.source === "seed" && i < 0 ? ` <span class="small">imported</span>` : ""}</span>
      <span>${km(st.m)}${i < 0 ? ` · ${st.newM >= 10 ? `${km(st.newM)} new` : "no new"}` : ""}</span></button></li>`; }).join("")}</ul>
    ${rows.length ? "" : "<p>No walks in these dates.</p>"}`;
  $("from").value = v.range === "dates" ? v.from : ""; $("to").value = v.range === "dates" ? v.to : "";
  const setView = (change) => { Object.assign(v, change); saveMeta(); render(); };
  side.querySelectorAll("[data-range]").forEach((b) => { b.onclick = () => setView({ range: b.dataset.range }); });
  for (const k of ["from", "to"]) $(k).onchange = () => setView({ range: $("from").value || $("to").value ? "dates" : "all", from: $("from").value, to: $("to").value });
  $("sort").onchange = (e) => setView({ sort: e.target.value });
  side.querySelectorAll("[data-tick]").forEach((b) => { b.onchange = () => { tick(b.dataset.tick, b.checked); render(); }; });
  side.querySelectorAll("[data-only]").forEach((b) => { b.onclick = () => { only(b.dataset.only); render(); fitShown(); }; });
  if ($("none")) $("none").onclick = () => { only(null); render(); };
  if ($("fix")) $("fix").onclick = () => { undo = []; if (editWalk(one.w.id)) render(); };
}
function detail({ w, st }) {
  const left = map.skipped.size;
  return `<div class="card2"><h2>${walkDate(w)} · ${km(st.m)}</h2>
    <p class="small">${st.newM >= 10 ? `${km(st.newM)} walked for the first time.` : "No streets walked for the first time."}
      ${w.source === "seed" ? "Imported with the street map: it can't be changed." : w.track ? "Saved from GPS (dotted trail)." : "Saved from the plan."}
      ${left ? `${left} planned street${left === 1 ? "" : "s"} not walked (dotted).` : ""}</p>
    ${w.source === "seed" ? "" : `<div class="bar"><button id="fix">✎ Fix this walk</button></div>`}</div>`;
}

const PAINT = "<b>Shift + drag</b> does several streets at once. <b>Ctrl + Z</b> takes the last change back.";
function sideEdit(side) {
  const e = S.edit, m = [...e.edges].reduce((sum, id) => sum + S.g.edges[id].m, 0), block = e.tool === "block", left = map.skipped.size;
  side.innerHTML = `<h2>Fix ${walkDate(e.walk)}: ${km(m)}</h2>
    <p>${block ? "Click a street that can't be walked (private, closed): it gets crosses and is never planned again. Click again to undo." : "White = walked. Click a street to add it or take it out."}</p>
    <p class="small">${PAINT}${left ? ` ${left} planned street${left === 1 ? " was" : "s were"} left out (dotted).` : ""}</p>
    <div class="bar"><button id="toolWalked" class="${block ? "secondary" : ""}">${block ? "" : "✓ "}Click = walked</button>
      <button id="toolBlock" class="${block ? "" : "secondary"}">${block ? "✓ " : ""}✕ Click = can't walk</button></div>
    <div class="bar"><button id="saveWalk">✓ Save walk</button><button id="undo" class="secondary"${undo.length ? "" : " disabled"}>↶ Undo</button>
      <button id="discard" class="secondary">✕ Cancel</button></div>`;
  $("toolWalked").onclick = () => { e.tool = "walked"; render(); };
  $("toolBlock").onclick = () => { e.tool = "block"; render(); };
  $("undo").onclick = undoStep;
  $("discard").onclick = cancelEdit;
  $("saveWalk").onclick = async () => {
    if (paint) await paint.busy;             // streets still being painted count
    if (!S.edit) return;                     // a second click
    undo = [];
    S.mode = "browse";
    only(await saveFixed());
    render();
    toast("✓ Walk fixed");
    syncSoon();                              // also when nothing but this screen held a sync back
  };
}
function cancelEdit() {
  if (editChanged() && !confirm("Drop the changes to this walk?")) return;
  S.edit = null; S.mode = "browse"; undo = [];
  render();
  syncSoon();
}
function editChanged() {
  if (S.mode !== "edit") return false;
  const was = new Set(S.edit.walk.edges), now = [...S.edit.edges].map((id) => S.g.edges[id].key);
  return now.some((k) => !was.has(k)) || now.length !== S.edit.walk.edges.filter((k) => S.g.keyIndex.has(k)).length;
}

function sidePins(side) {
  const pins = [...shownPins()].reverse();
  side.innerHTML = `<p>Click the map to pin a display. Click a ★, or its ✎ here, to name, move or remove it. <b>Ctrl + Z</b> takes a move back.</p>${seasonRow()}<ul class="list"></ul>`;
  wireSeason(side);
  for (const p of pins) {
    const li = document.createElement("li"), go = document.createElement("button"), name = document.createElement("span"), day = document.createElement("span"), edit = document.createElement("button");
    name.textContent = `${oldPin(p) ? "☆" : "★"} ${Store.pinName(p) || "No name"}`;
    day.textContent = p.date ? new Date(p.date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
    go.append(name, day); go.title = "Show on the map"; go.dataset.key = `g-${p.id}`;
    go.onclick = () => map.fitRadius(250, ...pinLocal(p));
    edit.textContent = "✎"; edit.className = "small-btn"; edit.title = "Name, move or remove"; edit.setAttribute("aria-label", "Name, move or remove"); edit.dataset.key = `e-${p.id}`;
    edit.onclick = () => { map.fitRadius(250, ...pinLocal(p)); nameBox(p, false); };
    li.append(go, edit);
    side.querySelector(".list").append(li);
  }
}
function sideBlocked(side) {
  const n = map.blocked.size;
  side.innerHTML = `<h2>✕ Can't walk: ${n} street${n === 1 ? "" : "s"}</h2>
    <p>Click a street that can't be walked (private, closed). It gets crosses, is never planned again and is left out of the percentage. Click it again to undo.</p>
    <p class="small">${PAINT}</p><div class="bar"><button id="undo" class="secondary"${undo.length ? "" : " disabled"}>↶ Undo</button></div>`;
  $("undo").onclick = undoStep;
}

// ---------- changing streets ----------
// tapStreet() and onPaint() work for the edit and can't-walk screens, told apart by S.mode.
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const noteUndo = () => undo.push({ edges: S.edit ? new Set(S.edit.edges) : null, blocked: new Set(map.blocked), merges: S.merges });
async function undoStep() {
  if (tab === "pins") {
    let was;                                 // a display removed since is passed over
    do was = undo.pop(); while (was && !livePins().some((p) => p.id === was.id));
    if (!was) return;
    await changePin(was.id, { lat: was.lat, lon: was.lon });
    render();
    return toast("↶ Display moved back");
  }
  if (paint) await paint.busy;
  let u;                                     // a click that changed nothing is passed over, and so is anything from before a merge
  do u = undo.pop(); while (u && (u.merges !== S.merges || (same(u.blocked, map.blocked) && (!u.edges || same(u.edges, S.edit.edges)))));
  if (!u) return render();
  if (S.edit && u.edges) S.edit.edges = u.edges;
  for (const id of [...map.blocked, ...u.blocked]) if (map.blocked.has(id) !== u.blocked.has(id)) await toggleBlocked(id);
  render();
}
async function onMapTap(x, y) {
  if (!S.g) return;
  if (S.mode === "edit" || S.mode === "blocked") { noteUndo(); return tapStreet(x, y); }
  if (tab !== "pins") return;
  const hit = pinAt(x, y, 20 / map.view.scale);
  if (hit) return hit.id === S.pinOpen ? undefined : nameBox(hit, false);
  if (S.pinOpen) return $("pinBox").close();         // a click beside the star being edited only ends that
  const saved = addPin(x, y);
  render();
  return saved;
}
// The ★ whose name box is open can be dragged; any other drag moves the map. It is saved when it is let go; the phone gets the new place by home sync.
function grabPin(x, y) {
  if (tab !== "pins" || S.mode !== "browse") return null;
  const pin = livePins().find((p) => p.id === S.pinOpen);
  if (!pin) return null;
  const [px, py] = pinLocal(pin);
  if (Math.hypot(px - x, py - y) > 20 / map.view.scale) return null;
  let to = null;
  return {
    move(dx, dy) {
      to = [px + dx, py + dy];
      showPins();
      const i = shownPins().findIndex((p) => p.id === pin.id);
      if (i >= 0) map.pins[i].splice(0, 2, ...to);
      map.requestDraw();
    },
    async drop() {
      if (!to) return;
      const [lat, lon] = toLatLon(...to);
      undo.push({ id: pin.id, lat: pin.lat, lon: pin.lon });
      await changePin(pin.id, { lat, lon });
      render();                              // the list leads to the new place
      toast(`★ ${Store.pinName(pin) || "Display"} moved`);
    },
    cancel() { showPins(); map.requestDraw(); },
  };
}
// The name box sits in a corner of the map: the upper one when the star is under the lower one.
function placeBox(pin) {
  const box = $("pinBox"), r = $("map").getBoundingClientRect(), [sx, sy] = map.toScreen(...pinLocal(pin));
  box.classList.remove("up");
  const b = box.getBoundingClientRect();
  box.classList.toggle("up", sx + r.x > b.x - 30 && sy + r.y > b.y - 30);
}
function showTab(k) { if ($("pinBox").open) $("pinBox").close(); tab = k; undo = []; S.mode = k === "blocked" ? "blocked" : "browse"; if (k !== "walks") only(null); render(); }

// ---------- sync ----------
let soon = null;
function syncSoon() {                        // a few seconds after the last change, so that several go together
  clearTimeout(soon);
  soon = setTimeout(() => { lastSync = 0; syncNow(false); }, 3000);
}

// ---------- start ----------
function load() {
  if (!S.seed) { S.mode = "start"; render(); return; }
  keepData();
  S.g = Planner.buildGraph(S.seed);
  placeHome();
  map.setGraph(S.g, S.seed.base);
  applyBlocked();
  map.setImagery(photos());
  S.mode = tab === "blocked" ? "blocked" : "browse";
  render();
  fitShown();
}
async function main() {
  map = new MapView($("map"), onMapTap);
  map.onPaint = (x, y, first) => { if (S.mode !== "edit" && S.mode !== "blocked") return; if (first) noteUndo(); return onPaint(x, y, first); };
  map.onGrab = grabPin;
  $("map").addEventListener("pointermove", (e) => {      // the star being edited shows that it can be moved
    if (!e.buttons) $("map").classList.toggle("over", !!S.g && !!grabPin(...map.toWorld(e.offsetX, e.offsetY)));
  });
  wirePage();
  await loadSaved();
  const put = Store.put;                     // every change to walks, displays or marks goes home by itself
  Store.put = async (k, v) => { await put(k, v); if (k === "walks" || k === "pins" || k === "blocked") syncSoon(); };
  $("syncBtn").onclick = () => openSync(null);
  $("importBtn").onclick = () => $("fileIn").click();
  $("backupBtn").onclick = backup;
  $("tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); };
  $("layers").onclick = (e) => { const b = e.target.closest("[data-layer]"); if (b) { S.meta.layer = b.dataset.layer; saveMeta(); render(); } };
  const zoom = (k) => { map.view.scale = Math.max(0.05, Math.min(6, map.view.scale * k)); map.draw(); };
  $("zoomIn").onclick = () => zoom(1.4);
  $("zoomOut").onclick = () => zoom(1 / 1.4);
  $("fit").onclick = () => (S.mode === "edit" ? fitEdges([...S.edit.edges]) : fitShown());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("pinBox").open) return $("pinBox").close();
    if (!S.g || document.querySelector("dialog[open]:not(#pinBox)") || /^(INPUT|SELECT)$/.test(e.target.tagName) && e.target.type !== "checkbox") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undoStep(); }
    if (e.key === "Escape") { if (S.mode === "edit") cancelEdit(); else if (tab === "walks") { only(null); render(); } }
  });
  window.addEventListener("beforeunload", (e) => { if (editChanged()) e.preventDefault(); });
  setInterval(() => { if (document.visibilityState === "visible") syncNow(false); }, 5 * 60 * 1000);
  load();
  syncNow(false);
}
main();
