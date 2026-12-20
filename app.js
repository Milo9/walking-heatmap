// Walking Heatmap app: plan tonight's loop, walk it, save it, back it up.
"use strict";

// Entrances: corners where walks start and end instead of at home, kept as places (a new map file renumbers corners).
const gateNodes = () => (S.meta.gates || []).map((p) => Planner.nodeNear(S.g, ...toLocal(p.lat, p.lon)));
const gated = () => !S.g.gates.includes(S.g.home);
const closedOff = () => S.g.edges.some((e) => e.inside);
async function tapGate(x, y) {
  const list = S.meta.gates || [], nodes = gateNodes();
  const far = (n) => Math.hypot(S.g.nodes[n][0] - x, S.g.nodes[n][1] - y);
  const hit = nodes.findIndex((n) => far(n) <= 20 / map.view.scale);
  const node = Planner.nodeNear(S.g, x, y);
  if (hit < 0 && node === S.g.home) return toast("That corner is home itself");
  if (hit < 0 && list.length >= 9) return toast("Nine is the most");
  const [lat, lon] = toLatLon(...S.g.nodes[node]);
  const next = hit < 0 ? [...list, { lat, lon }] : list.filter((_, i) => i !== hit);
  await setGates(next);
}
async function setGates(list) {
  if (list.length) S.meta.gates = list; else delete S.meta.gates;
  Planner.setGates(S.g, gateNodes());
  delete S.meta.plan;                    // tonight's loop started somewhere else
  S.plan = null; S.avoid = []; spotUndo = null;
  render();
  await saveMeta();
}
// ---------- planning ----------
// The walk length: the usual one from the seed, until another is picked (kept as minutes, saved).
const targetM = () => (S.meta.walkMin ? Planner.metresFor(S.meta.walkMin) : S.seed.target_m);
function setLength(minutes) {          // null: back to the usual length
  const tour = !!(S.plan && S.plan.visited);
  if (minutes) S.meta.walkMin = minutes; else delete S.meta.walkMin;
  delete S.meta.plan;                  // tonight's loop had the old length
  S.avoid = [];
  if (tour) makeTour(false);
  if (!tour || !S.plan) makePlan(false);
  saveMeta();
  render();
  map.fitPoints(planPoints());
}
function lengthRow() {
  const min = Planner.minutesFor(targetM());
  return `<div id="lenRow" class="row tight len"${S.lenOpen ? "" : " hidden"}>
    <button id="lenLess" class="secondary" aria-label="Shorter"${min <= Planner.LENGTH_MIN ? " disabled" : ""}>−</button>
    <span>about <b>${min} min</b><br>${km(targetM())}</span>
    <button id="lenMore" class="secondary" aria-label="Longer"${min >= Planner.LENGTH_MAX ? " disabled" : ""}>＋</button>
    <button id="lenUsual" class="secondary"${S.meta.walkMin ? "" : " disabled"}>${S.meta.walkMin ? "" : "✓ "}Usual</button></div>`;
}
function lengthControls() {
  const min = Planner.minutesFor(targetM());
  $("lenBtn").onclick = () => { S.lenOpen = !S.lenOpen; $("lenRow").hidden = !S.lenOpen; };
  $("lenLess").onclick = () => setLength(Planner.stepLength(min, -1));
  $("lenMore").onclick = () => setLength(Planner.stepLength(min, 1));
  $("lenUsual").onclick = () => setLength(null);
}
const savedSteps = () => S.plan.steps.map((s) => S.g.edges[s.e].key);   // street keys only: they survive a new map file
function makePlan(another) {
  if (another && S.plan) S.avoid.push(S.plan.edgeSet);
  const walks = Planner.walksToIds(S.g, liveWalks());
  const seed = (Date.now() & 0xffff) + S.avoid.length * 7919;
  S.plan = Planner.plan(S.g, { target: targetM(), walks, seed, avoid: S.avoid, stops: spotIds() });
  spotUndo = null;
  if (S.plan) {
    S.meta.plan = { day: todayKey(), steps: savedSteps() };
    saveMeta();
  }
}

// Spots tonight's walk must pass: tapped on the plan map, kept for today only, outside the plan (a new loop keeps them).
// Each is a street (by key, so it survives a new map file) and where on it the tap was.
let spotUndo = null;                     // the last spot added and the loop before it: taking it off brings that loop back
const spots = () => (S.meta.spots && S.meta.spots.day === todayKey() ? S.meta.spots.list : []);
const spotIds = () => spots().map((p) => S.g.keyIndex.get(p.key)).filter((id) => id !== undefined && !S.g.edges[id].blocked);
const setSpots = (list) => { if (list.length) S.meta.spots = { day: todayKey(), list }; else delete S.meta.spots; };
async function tapSpot(x, y) {
  if (S.plan && S.plan.visited) return toast("To send the walk past a spot, tap ↻ New streets first");
  const list = spots(), near = (p) => { const [px, py] = toLocal(p.lat, p.lon); return Math.hypot(px - x, py - y); };
  const hit = list.filter((p) => near(p) <= 20 / map.view.scale).sort((p, q) => near(p) - near(q))[0];
  const before = S.plan, avoid = S.avoid;
  S.avoid = [];
  if (hit) {
    const undo = spotUndo;
    setSpots(list.filter((p) => p !== hit));
    if (undo && undo.key === hit.key && undo.plan) {
      S.plan = undo.plan; S.avoid = undo.avoid; spotUndo = null;
      S.meta.plan = { day: todayKey(), steps: savedSteps() };
    } else makePlan(false);
    toast("◆ Spot removed");
  } else {
    const ids = Planner.edgesNear(S.g, x, y, 18 / map.view.scale), id = ids.find((i) => !S.g.edges[i].off);
    if (id === undefined) { S.avoid = avoid; return toast(ids.length && S.g.edges[ids[0]].inside ? "That's inside your entrances: walks start past it" : ids.length ? "That street is marked ✕ can't walk here" : "No street there: tap on or next to one"); }
    const e = S.g.edges[id], [lat, lon] = toLatLon(...Planner.onEdge(S.g, id, x, y));
    if (list.some((p) => p.key === e.key)) { S.avoid = avoid; return toast("That street already has a ◆ spot"); }
    setSpots([...list, { key: e.key, lat, lon }]);
    makePlan(false);
    if (!S.plan || !S.plan.edgeSet.has(id)) {          // an island of streets with no way there
      setSpots(list);
      S.plan = before; S.avoid = avoid;
      if (before) S.meta.plan = { day: todayKey(), steps: savedSteps() };
      toast("✕ No way to walk there from home");
    } else {
      spotUndo = { key: e.key, plan: before, avoid };
      toast(`◆ Tonight's walk now passes ${e.name || "that spot"}`);
    }
  }
  render();                              // before saving: a quick next tap must meet the map as it will stay
  map.fitPoints(planPoints());
  await saveMeta();
}
async function clearSpots() {
  setSpots([]);
  S.avoid = [];
  makePlan(false);
  render();                              // before saving: a quick next tap must meet the map as it will stay
  map.fitPoints(planPoints());
  await saveMeta();
  toast("◆ Spots cleared");
}
const CLEAR = `<button id="clearSpots" class="link">✕ Clear spots</button>`;
function spotLine(p) {
  const n = spotIds().length;
  if (!n) return `Tap a street to send the walk past it${livePins().length ? ", or a ★ to go there" : ""}.`;
  const long = p.length > targetM() * 1.1 ? " Longer than usual, to get there." : "";
  return `Passes your ${n === 1 ? "spot" : `${n} spots`}. Tap a ◆ to remove it.${long} ${CLEAR}`;
}

function restorePlan() {
  const p = S.meta.plan;
  if (!p || p.day !== todayKey() || (p.midWalk && !S.meta.walk)) return false;
  const steps = Planner.chainSteps(S.g, p.steps.map((s) => S.g.keyIndex.get(Array.isArray(s) ? s[0] : s)));   // older builds saved [key, from, to]
  if (!steps || (!S.meta.walk && steps.some((s) => S.g.edges[s.e].off))) return false;   // mid-walk, the route stays
  const walks = Planner.walksToIds(S.g, liveWalks());
  const hist = Planner.history(walks);
  const s = Planner.scoreRoute(S.g, steps, (id) => Planner.freshness(hist, id, Date.now()));
  S.plan = { steps, ...s, minutes: Math.round(s.length / Planner.PACE_MPS / 60), turns: Planner.turns(S.g, steps) };
  if (p.tour) {                      // a lights tour: which pins it passes follows today's pins
    S.tourCap = p.tour.cap;
    Object.assign(S.plan, Planner.tourPins(S.g, steps, pinNodes()));
  }
  return true;
}
const pinNodes = () => livePins().map((p) => Planner.nodeNear(S.g, ...pinLocal(p)));

// Lights tour through the pinned displays, padded with new streets when short; each "Longer" tap allows 25% more distance.
function makeTour(longer) {
  S.tourCap = longer ? S.tourCap * 1.25 : targetM() * 1.1;
  S.plan = Planner.tour(S.g, pinNodes(), { maxM: S.tourCap, padTo: targetM(), seed: Date.now() & 0xffff,
    walks: Planner.walksToIds(S.g, liveWalks()) });
  if (S.plan) S.meta.plan = { day: todayKey(), steps: savedSteps(), tour: { cap: S.tourCap } };
  saveMeta();
}

// ---------- rendering ----------
// Fold the sheet down to its first line (plan, walk and heatmap screens) for a bigger map; the map keeps its view.
function toggleFold() {
  S.folded = !S.folded;
  $("sheet").classList.toggle("folded", S.folded);
}
function render() {
  const sheet = $("sheet");
  map.heat = heatMap(heatSince());     // the range picked in Heatmap applies on every screen
  map.plan = S.mode === "plan" || S.mode === "walk" ? S.plan : null;
  map.done = S.mode === "walk" && S.walk ? { step: S.walk.progress, m: S.walk.into } : null;
  if (S.mode === "pins" || S.mode === "home" || S.mode === "gates" || S.mode === "blocked") map.plan = null;
  $("lgBlocked").hidden = !map.blocked.size;
  showUpBtn();
  const picked = S.mode === "history" && S.hist.sel ? histRows().find((r) => r.w.id === S.hist.sel) : null;
  map.highlight = S.mode === "edit" ? S.edit.edges : picked ? new Set(picked.w.edges) : new Set();
  const track = S.walk ? S.walk.track : S.mode === "edit" && S.edit.track ? S.edit.track : picked && picked.w.track ? picked.w.track : [];
  const walkedNow = S.mode === "edit" ? S.edit.edges : picked ? new Set(picked.w.edges) : null;      // planned streets left out of it
  const plannedNow = S.mode === "edit" ? [...S.edit.planned] : picked ? plannedIds(picked.w) : [];
  map.skipped = new Set(walkedNow ? plannedNow.filter((id) => !walkedNow.has(id) && !S.g.edges[id].blocked) : []);
  $("lgSkipped").hidden = !map.skipped.size;
  map.track = track.map((p) => toLocal(p[1], p[2]));
  map.trailColour = trailColour();
  map.layer = shownLayer();
  $("credit").hidden = !map.photosOn();
  $("credit").textContent = map.photosOn() ? map.imagery.credit || "" : "";
  showPins();
  map.spots = S.g && (S.mode === "plan" || S.mode === "walk") && !(S.plan && S.plan.visited) && !(S.walk && S.walk.free) ? spots().map(pinLocal) : [];
  map.gates = S.g ? gateMarks() : [];
  $("lgSpot").hidden = !map.spots.length;
  $("legend").hidden = !S.g;
  $("legend").classList.toggle("folded", !!S.meta.keyFolded);
  $("lgRange").textContent = heatRange() === "all" ? "" : ` · ${heatRange()} days`;
  $("lgPlan").textContent = S.mode === "edit" ? "to save" : picked ? "this walk" : S.mode === "walk" && S.walk.free ? (S.walk.goTo ? "to the display" : "way home") : "tonight";
  $("lgHeat").textContent = `walked (brighter = more)${heatRange() === "all" ? "" : `, last ${heatRange()} days`}`;
  $("lgPlan").parentElement.hidden = S.mode === "pins" || S.mode === "home" || S.mode === "gates" || S.mode === "blocked" || S.mode === "heat" || (S.mode === "history" && !picked)
    || (S.mode === "walk" && S.walk.free && !S.plan);

  if (S.mode !== "walk") sheet.dataset.mode = S.mode;
  sheet.classList.toggle("folded", !!S.folded && (S.mode === "plan" || S.mode === "walk" || S.mode === "heat"));
  if (S.mode === "start") {
    sheet.innerHTML = `<h2>Welcome</h2>
      <p>Import your seed file (made on the computer) to start. It stays on this phone.</p>
      <button id="imp1">Import file</button>`;
    $("imp1").onclick = () => $("fileIn").click();
  } else if (S.mode === "plan") {
    const p = S.plan;
    const nudge = unbackedCount();
    const nPins = livePins().length;
    const isTour = p && p.visited;
    sheet.innerHTML = p ? `
      <h2 class="fold" id="foldBtn">${isTour ? "★ Lights tour" : "Tonight"}: ${km(p.length)} · about ${p.minutes} min</h2>
      <p class="small">${isTour ? `Passes ${p.visited.length} of ${nPins} pinned display${nPins === 1 ? "" : "s"}. ` : ""}${km(p.newM)} new${p.houses ? `, about ${p.houses} houses` : ""}, ${p.turns.length} turns. <button id="hideRoute" class="link">Hide route</button></p>
      ${isTour ? "" : `<p class="small">${spotLine(p)}</p>`}
      <div class="row tight"><button id="startWalk">▶ Start</button><button id="walked" class="secondary">✓ Walked it</button>
        <button id="showTurns" class="secondary">☰ Turns</button></div>
      <div class="row tight">${isTour
        ? `<button id="newStreets" class="secondary">↻ New streets</button>${p.skipped.length ? `<button id="longer" class="secondary">＋ Longer</button>` : ""}`
        : `<button id="another" class="secondary">↻ Another one</button>${nPins ? `<button id="tour" class="secondary">★ Lights tour</button>` : ""}`}
        <button id="lenBtn" class="secondary">⏱ Length</button></div>
      ${lengthRow()}
      <ol id="turnList" class="turns" hidden>${p.turns.map((t) => `<li>${t.text}</li>`).join("")}</ol>
      ${nudge ? `<p class="nudge">⚠ ${nudge} walk${nudge > 1 ? "s" : ""} not backed up yet. <button id="backup2" class="link">Back up now</button></p>` : ""}`
      : `<h2>No loop found</h2><p>Try again, or pick another length.${spots().length ? ` Your spots may be in the way. ${CLEAR}` : ""}</p>
      <div class="row tight"><button id="another">↻ Try again</button><button id="lenBtn" class="secondary">⏱ Length</button></div>${lengthRow()}`;
    lengthControls();
    if (!p) S.tourCap = 0;
    if ($("clearSpots")) $("clearSpots").onclick = clearSpots;
    if ($("another")) $("another").onclick = () => { makePlan(true); render(); map.fitPoints(planPoints()); };
    if ($("tour")) $("tour").onclick = () => { makeTour(false); render(); map.fitPoints(planPoints()); if (!S.plan) toast("No pinned display is in reach"); };
    if ($("newStreets")) $("newStreets").onclick = () => toPlan(true);
    if ($("longer")) $("longer").onclick = () => { makeTour(true); render(); map.fitPoints(planPoints()); };
    if (p) {
      $("startWalk").onclick = () => startWalk(null);
      $("walked").onclick = () => startEdit(new Set(p.steps.map((s) => s.e)), null);
      $("showTurns").onclick = () => { $("turnList").hidden = !$("turnList").hidden; };
      $("foldBtn").onclick = toggleFold;
      $("hideRoute").onclick = showHeat;          // the map stays where it is
      if ($("backup2")) $("backup2").onclick = backup;
    }
  } else if (S.mode === "walk") {
    // Buttons are built once per walk; each GPS fix only updates the two text lines (a rebuild mid-tap loses the tap).
    if (sheet.dataset.mode !== "walk") {
      sheet.innerHTML = `
        <p class="next fold" id="nextLine"></p>
        <p class="small" id="walkInfo"></p>
        <div class="row tight"><button id="finish">■ Finish</button>${S.walk.sim ? "" : `<button id="pinHere" class="secondary">★ Pin display</button>`}
        <button id="recentre" class="secondary">◎ Centre</button>
        <button id="cancelWalk" class="secondary" aria-label="Cancel walk">✕</button></div>
        <div class="row tight">${S.walk.free ? `<button id="wayHome" class="secondary">⌂ Way home</button>` : `<button id="replan" class="secondary">↻ New route from here</button>`}</div>
        ${S.walk.sim ? `<div class="row tight"><button id="simSpeed" class="secondary">⏩ ${S.walk.sim.speed}×</button>
          <button id="simPause" class="secondary">⏸ Stop</button><button id="simDetour" class="secondary">↪ Detour</button>
          <button id="simLose" class="secondary">📶 No GPS</button></div>` : ""}`;
      $("finish").onclick = finishWalk;
      if (S.walk.free) $("wayHome").onclick = wayHome; else $("replan").onclick = replanWalk;
      $("nextLine").onclick = toggleFold;
      if (S.walk.sim) simControls();
      else $("pinHere").onclick = async () => {
        if (!map.pos) return toast("Waiting for GPS…");
        const saved = addPin(map.pos.x, map.pos.y);
        showPins(); map.draw();
        await saved;
      };
      $("recentre").onclick = () => { startCompass(); unlockAudio(); map.follow = true; centreOnMe(); };
      $("cancelWalk").onclick = () => { if (confirm("Stop without saving this walk?")) stopWalk(false); };
      sheet.dataset.mode = "walk";
    }
    const w = S.walk;
    const next = nextTurn();
    const mins = Math.floor(((w.sim ? w.sim.clock : Date.now()) - w.started) / 60000);
    const goal = w.goTo && target(), left = goal && S.plan && w.on ? Planner.metresLeft(S.g, S.plan, { step: w.progress, m: w.into }) : null;
    if (w.free && !S.plan) $("nextLine").textContent = goal ? `Finding the way to ★ ${pinTitle(goal)}…` : w.reached ? `You're at ★ ${w.reached}` : "Walking without a route";
    else if (goal && !next) $("nextLine").textContent = `★ ${pinTitle(goal)}${left === null ? "" : `: ${Math.round(left / 10) * 10} m ahead`}`;
    else if (!w.begun) $("nextLine").innerHTML = `Walk to the start: <b>S</b> on the map`;
    else $("nextLine").innerHTML = next ? `<b>${next.n}</b><span class="dir">${Planner.turnGlyph(next.dir)}</span>`
      + `<span class="dist">${distWords(next)}</span> ${next.text}${next.then ? ` <span class="then">then ${Planner.turnGlyph(next.then.dir)}</span>` : ""}`
      : "Last stretch: head home";
    if (w.begun) turnCue(next);
    $("walkInfo").textContent = `${w.sim ? "Simulated · " : ""}${mins} min walking · GPS ${w.status}${w.begun ? "" : " · Went another way? Tap ↻ once you're out"}${goal && next && left !== null ? ` · ${left < 1000 ? `${Math.round(left / 10) * 10} m` : km(left)} to ★ ${pinTitle(goal)}` : ""}`;
  } else if (S.mode === "edit") {
    const e = S.edit;
    const m = [...e.edges].reduce((sum, id) => sum + S.g.edges[id].m, 0);
    const left = [...e.planned].filter((id) => !e.edges.has(id) && !S.g.edges[id].blocked).length;
    sheet.innerHTML = `
      <h2>${e.walk ? `Fix ${walkDate(e.walk)}` : "Check the route"}: ${km(m)}</h2>
      ${e.free ? `<p class="small">${e.edges.size ? "Streets found from GPS. Add any it missed." : "GPS found no streets. Tap the ones you walked."}</p>` : gpsNote(e.gps)}
      <p class="small">${e.tool === "block" ? "Tap a street that can't be walked (private, closed). It gets crosses and is never planned again; tap again to undo."
        : "White = will be saved as walked. Tap a street to add or remove it."}${left && e.tool !== "block" ? ` ${left} planned street${left === 1 ? " was" : "s were"} left out (dotted): if one can't be walked at all, mark it.` : ""}</p>
      <div class="row tight"><button id="toolWalked" class="${e.tool === "block" ? "secondary" : ""}">${e.tool === "block" ? "" : "✓ "}Tap = walked</button>
        <button id="toolBlock" class="${e.tool === "block" ? "" : "secondary"}">${e.tool === "block" ? "✓ " : ""}✕ Tap = can't walk here</button></div>
      <div class="row"><button id="saveWalk">${e.sim ? "✓ Done (simulated, not saved)" : "✓ Save walk"}</button>${e.sim ? "" : `<button id="discard" class="secondary">${e.walk ? "✕ Cancel" : "✕ Don't save"}</button>`}</div>`;
    $("saveWalk").onclick = saveEdit;
    $("toolWalked").onclick = () => { e.tool = "walked"; render(); };
    $("toolBlock").onclick = () => { e.tool = "block"; render(); };
    if ($("discard")) $("discard").onclick = () => {
      if (e.walk) { S.edit = null; S.mode = "history"; render(); }      // fixing a saved walk: back to it, unchanged
      else if (confirm("Throw this walk away?")) { S.edit = null; S.walk = null; delete S.meta.walk; saveMeta(); toPlan(false); }
    };
  } else if (S.mode === "home") {
    sheet.innerHTML = `<h2>⌂ Move home</h2>
      <p class="small">Tap the map where home is. The ring snaps to the nearest street corner.</p>
      <div class="row"><button id="homeDone" class="secondary">✕ Cancel</button></div>`;
    $("homeDone").onclick = () => toPlan(false);
  } else if (S.mode === "gates") {
    const n = (S.meta.gates || []).length;
    sheet.innerHTML = `<h2>▣ Start and end points: ${n || "home"}</h2>
      <p class="small">${!n ? "Every way out of your complex or driveway: tap the corner where it meets the street. Walks then start and end at one of them instead of at home."
        : closedOff() ? "✓ Walks start and end at these corners, and the streets between them and home are left out. Tap a ▣ to remove it."
        : "Walks start and end at these corners, but there is another way out, so a loop may still go past home. Tap that corner too, if you want it closed off."}</p>
      <div class="row"><button id="gatesDone">✓ Done</button>${n ? `<button id="gatesClear" class="secondary">✕ Back to home</button>` : ""}</div>`;
    $("gatesDone").onclick = () => toPlan(false);
    if (n) $("gatesClear").onclick = () => setGates([]);
  } else if (S.mode === "blocked") {
    const n = map.blocked.size;
    sheet.innerHTML = `<h2>✕ Can't walk here: ${n} street${n === 1 ? "" : "s"}</h2>
      <p class="small">Tap a street that can't be walked (private, closed). It gets crosses and is never planned again. Tap it again to undo.</p>
      <div class="row"><button id="blockedDone">✓ Done</button></div>`;
    $("blockedDone").onclick = () => toPlan(false);
  } else if (S.mode === "pins") {
    const n = livePins().length;
    sheet.innerHTML = `<h2>★ Display pins: ${n}</h2>
      <p class="small">Tap the map to pin a great display. Tap a ★ to go there, name it or remove it.</p>
      <div class="row"><button id="pinsDone">✓ Done</button></div>`;
    $("pinsDone").onclick = () => toPlan(false);
  } else if (S.mode === "history") {
    if (picked) {
      const { w, st } = picked;
      const how = w.source === "seed" ? "Imported from the walk history file." : w.track ? "Saved from GPS." : "Saved from the plan.";
      sheet.innerHTML = `<h2>${walkDate(w)} · ${km(st.m)}</h2>
        <p>${st.newM >= 10 ? `${km(st.newM)} walked for the first time.` : "No streets walked for the first time."} ${how}${map.skipped.size ? ` ${map.skipped.size} planned street${map.skipped.size === 1 ? " was" : "s were"} not walked (dotted).` : ""}</p>
        ${w.source === "seed" ? "" : `<div class="row"><button id="histFix" class="secondary">✎ Fix this walk</button></div>`}
        <div class="row"><button id="histBack" class="secondary">← All walks</button><button id="histDone" class="secondary">✓ Done</button></div>`;
      $("histBack").onclick = () => { S.hist.sel = null; render(); };
      if ($("histFix")) $("histFix").onclick = () => fixWalk(w.id);
    } else {
      const rows = histRows();
      const shown = rows.slice(0, S.hist.limit);
      sheet.innerHTML = `<h2>Past walks: ${rows.length}</h2>
        ${rows.length ? `<ul class="hist">${shown.map(({ w, st }) => `<li><button class="secondary" data-id="${w.id}">
          <span><b>${walkDate(w)}</b>${w.source === "seed" ? ' <span class="small">imported</span>' : ""}</span>
          <span>${km(st.m)} · ${st.newM >= 10 ? km(st.newM) + " new" : "no new"}</span></button></li>`).join("")}
          ${rows.length > shown.length ? `<li><button id="histMore" class="link">Show more</button></li>` : ""}</ul>`
        : "<p>No walks saved yet.</p>"}
        <p class="small">Tap a walk to see it on the map. "New" = streets walked for the first time.</p>
        <div class="row">${rows.some(({ w }) => w.source !== "seed") ? `<button id="histUndo" class="secondary">↶ Undo last saved</button>` : ""}<button id="histDone" class="secondary">✓ Done</button></div>`;
      if ($("histUndo")) $("histUndo").onclick = undoLast;
      sheet.querySelectorAll(".hist [data-id]").forEach((b) => { b.onclick = () => showWalk(b.dataset.id); });
      if ($("histMore")) $("histMore").onclick = () => { S.hist.limit += 40; render(); };
    }
    $("histDone").onclick = () => toPlan(false);
  } else if (S.mode === "heat") {
    const since = heatSince();
    const walks = Planner.walksToIds(S.g, liveWalks());
    const n = walks.filter((w) => Date.parse(w.date) >= since).length;
    const c = Planner.coverage(S.g, walks, since, COVER_M);
    sheet.innerHTML = `<h2 class="fold" id="foldBtn">◐ Heatmap</h2>
      <div class="row">${HEAT_RANGES.map(([key, label]) => `<button id="heat-${key}" class="${heatRange() === key ? "" : "secondary"}">${heatRange() === key ? "✓ " : ""}${label}</button>`).join("")}</div>
      <p>${n} walk${n === 1 ? "" : "s"}. Side streets walked within ${COVER_M / 1000} km of home: ${Math.round(c.share * 100)}% (${km(c.done)} of ${km(c.total)}).</p>
      <p class="small">Brighter and thicker = walked more often. Tonight's map shows the same range; plans still use every walk.</p>
      <div class="row tight"><button id="startFree">▶ Start without a route</button><button id="heatDone" class="secondary">← Tonight's route</button></div>`;
    $("startFree").onclick = () => startWalk(null, false, true);
    for (const [key] of HEAT_RANGES) $(`heat-${key}`).onclick = () => setHeatRange(key);
    $("foldBtn").onclick = toggleFold;
    $("heatDone").onclick = () => toPlan(false);
  } else if (S.mode === "saved") {
    const safe = syncOn() && !unbackedCount();
    sheet.innerHTML = safe ? `<h2>✓ Walk saved</h2>
      <p>A backup was sent home.</p>
      <div class="row"><button id="later">✓ Done</button></div>` : `<h2>✓ Walk saved</h2>
      <p>This phone holds the only copy. Send a backup to yourself now?</p>
      <div class="row"><button id="backup1">⇪ Share backup</button><button id="later" class="secondary">Later</button></div>`;
    if (!safe) $("backup1").onclick = async () => { await backup(); toPlan(true); };
    $("later").onclick = () => toPlan(true);
  }
  map.draw();
  maybeShowUpdate();
  showOffer();
}

// The map without a route: walked streets only. Tonight's loop is kept for the way back.
function showHeat() {
  S.folded = false;                  // its range buttons are under the fold
  S.mode = "heat";
  render();
}
const HEAT_RANGES = [["7", "7 days"], ["90", "90 days"], ["all", "All"]];
function setHeatRange(key) {         // on any screen, also mid-walk
  S.meta.heatRange = key;
  saveMeta();
  render();
}

function showWalk(id) {
  S.hist.sel = id;
  render();
  const r = histRows().find((x) => x.w.id === id);
  if (r) fitEdges(r.w.edges);
}

function gpsNote(gps) {
  if (!gps) return "";
  const n = (k, word) => `${k} street${k === 1 ? "" : "s"} ${word}`;
  return `<p class="small">From GPS: ${gps.added || gps.dropped ? `${n(gps.added, "added")}, ${n(gps.dropped, "left out")}` : "the route as planned"}.</p>`;
}

function planPoints() {
  if (!S.plan) return [];
  return S.plan.steps.flatMap((s) => Planner.stepPoints(S.g, s));
}

function toPlan(fresh) {
  S.mode = "plan";
  if (!S.plan && !fresh) restorePlan();           // put aside for a walk without a route
  const midWalk = S.plan && S.plan.at;            // planned again on a walk that was dropped: no loop to start from home
  if (fresh || midWalk || (S.meta.plan && S.meta.plan.midWalk) || planBlocked() || !S.plan) { S.avoid = []; makePlan(false); }   // a loop through a street marked since is no use
  render();
  map.fitPoints(planPoints());
}

// ---------- walking ----------
let watchId = null, wake = null, tick = null;
async function keepAwake() {
  try { if ("wakeLock" in navigator) wake = await navigator.wakeLock.request("screen"); } catch { wake = null; }
}
// free: a walk without a route. S.plan is empty, or the way home once that was asked for; tonight's loop stays saved in S.meta.plan.
function startWalk(resume, sim, free = !!(resume && resume.free)) {
  if (!resume) { startCompass(); unlockAudio(); }   // from the Start tap; a resumed walk gets them from ◎ Centre
  const started = resume ? resume.started : Date.now(), track = resume ? resume.track || [] : [];
  const at = (resume && resume.at) || { step: 0, m: 0 };      // a re-planned walk goes on from its new part
  const totalM = (resume && resume.totalM) || (S.plan ? S.plan.length : targetM());        // sets when to be home
  if (free) {
    const way = resume && resume.way, steps = way && Planner.chainFrom(S.g, way.keys.map((k) => S.g.keyIndex.get(k)), way.start);
    S.plan = steps ? { steps, turns: Planner.turns(S.g, steps) } : null;
  }
  S.walk = { started, track, free, status: "starting…", progress: at.step, into: at.m, on: false, totalM, begun: free || !gated() || !!(resume && resume.begun), sim: sim ? newSim(started) : null };
  S.mode = "walk";
  map.follow = true;
  if (sim) {                         // simulated: fixes come from a timer, and nothing is kept for a resume
    simTimer = setInterval(simTick, 250);
    render();
    return;
  }
  S.meta.walk = { day: todayKey(), started, track, totalM, at, begun: S.walk.begun, free, way: (resume && resume.way) || null, goTo: (resume && resume.goTo) || null };
  Object.assign(S.walk, { goTo: S.meta.walk.goTo, tries: 0, lost: 0 });      // the way there is found again from the first good fix
  keepAwake();
  if (navigator.geolocation) {
    watchId = navigator.geolocation.watchPosition(onFix, (e) => { S.walk.status = "unavailable (" + (e.message || e.code) + ")"; render(); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  } else S.walk.status = "not available";
  tick = setInterval(render, 15000);
  saveMeta();
  render();
}
function onFix(p) {
  if (!S.walk) return;
  addFix(p);
  if (map.follow) centreOnMe();
  render();
}
function addFix(p) {
  const w = S.walk;
  w.track.push([p.timestamp || Date.now(), p.coords.latitude, p.coords.longitude, Math.round(p.coords.accuracy)]);
  const [x, y] = toLocal(p.coords.latitude, p.coords.longitude);
  map.pos = { x, y, acc: p.coords.accuracy };
  trackProgress();
  if (w.goTo) towardsPin(p.coords.accuracy);
  else if (w.reached && Math.hypot(w.reachedAt[0] - x, w.reachedAt[1] - y) > 60) w.reached = null;
  const { heading, speed } = p.coords;   // GPS course while moving, when the compass is off or quiet
  if (heading != null && !isNaN(heading) && speed > 0.6 && !(S.compassAt > Date.now() - 3000)) setHeading(heading);
  w.status = `±${Math.round(p.coords.accuracy)} m`;
  if (!w.sim && w.track.length % 10 === 0) { S.meta.walk.track = w.track; saveMeta(); }
}

// The trail in map metres, and where the walker was some 20 m ago: tells which way they go.
function trail() {
  const pts = S.walk.track.map(([t, lat, lon, acc]) => [t, ...toLocal(lat, lon), acc]), { x, y } = map.pos;
  let before = null;
  for (let i = pts.length - 1; i >= 0 && !before; i--) if (Math.hypot(pts[i][1] - x, pts[i][2] - y) >= 20) before = [pts[i][1], pts[i][2]];
  return { pts, before, x, y };
}
// "Go there" on a display: the shortest way from where the walker is, on a walk without a route (one is started, or the walk
// under way gives its route up; GPS finds its streets at the end, as on any walk without a route).
const pinTitle = (p) => Store.pinName(p) || "the display";
const target = () => livePins().find((p) => p.id === S.walk.goTo);
function goToPin(id) {
  if (S.walk && !S.walk.free && !confirm("Leave tonight's route and go to this display?")) return;
  if (!S.walk) startWalk(null, false, true);
  const w = S.walk;
  Object.assign(w, { goTo: id, free: true, begun: true, reached: null, tries: 0, lost: 0, rough: false, on: false });
  S.plan = null;
  Object.assign(S.meta.walk, { goTo: id, free: true, begun: true, way: null, at: { step: 0, m: 0 } });
  saveMeta();
  map.follow = true;
  $("sheet").dataset.mode = "";          // its buttons are those of a walk without a route
  if (map.pos) { centreOnMe(); towardsPin(map.pos.acc); }
  render();
}
function endGoTo() { S.walk.goTo = null; S.meta.walk.goTo = null; saveMeta(); }
const ARRIVED_M = 25;
function towardsPin(acc) {               // at every fix: the way there once the place is known well enough, then whether they're there
  const w = S.walk, pin = target(), { x, y } = map.pos;
  if (!pin) { S.plan = null; return endGoTo(); }       // removed on the way
  const [px, py] = pinLocal(pin);
  if (acc > 35 && (S.plan || ++w.tries < 5)) return;
  const left = S.plan && w.on ? Planner.metresLeft(S.g, S.plan, { step: w.progress, m: w.into }) : Infinity;
  if (Math.hypot(px - x, py - y) <= ARRIVED_M || left <= 10) {
    S.plan = null;
    w.reached = pinTitle(pin); w.reachedAt = [x, y];
    endGoTo();
    chime();
    return toast(`★ You're at ${pinTitle(pin)}`);
  }
  // Found again when the first place was vague, or after some fixes off the way.
  w.lost = w.on ? 0 : w.lost + 1;
  const again = !!S.plan;
  if (again && !w.rough && w.lost < 5) return;
  const { before } = trail(), p = Planner.wayTo(S.g, { x, y, before }, [px, py]);
  w.lost = 0; w.rough = acc > 35;
  if (!p && again) return;
  if (!p) { endGoTo(); return toast("✕ No way there found from here"); }
  S.plan = p;
  w.progress = 0; w.into = p.at.m; w.cued = null;
  trackProgress();
  if (again) return;
  const back = before && p.steps[0].from !== Planner.standing(S.g, x, y, before).from;
  toast(`${back ? "↶ Turn around. " : ""}★ About ${Math.max(1, Math.round(p.leftM / Planner.PACE_MPS / 60))} min to ${pinTitle(pin)}`);
}
// On a walk without a route: close to the shortest way home, past the most houses not passed before. Another tap starts again from here.
function wayHome() {
  const w = S.walk;
  if (!map.pos || !w.track.length) return toast("Waiting for GPS…");
  const { pts, before, x, y } = trail();
  if (S.g.edges[Planner.standing(S.g, x, y, before).e].inside) return toast("You're inside your entrances already");
  const p = Planner.wayHome(S.g, { x, y, before, walked: Planner.matchTrack(S.g, pts, []).edges, walks: Planner.walksToIds(S.g, liveWalks()) });
  if (!p) return toast("✕ No way home found from here");
  S.plan = p;
  w.progress = p.at.step; w.into = p.at.m;
  w.cued = null;                         // turn numbers start over
  w.goTo = w.reached = null;
  Object.assign(S.meta.walk, { goTo: null, way: { start: p.steps[0].from, keys: savedSteps() }, at: p.at, track: w.track });
  saveMeta();
  trackProgress();
  render();
  const min = (m) => Math.max(1, Math.round(m / Planner.PACE_MPS / 60)), back = before && p.steps[0].from !== Planner.standing(S.g, x, y, before).from;
  toast(`${back ? "↶ Turn around. " : ""}⌂ About ${min(p.leftM)} min home${p.unseen ? `, past ${p.unseen} new house${p.unseen === 1 ? "" : "s"}` : ""}`
    + (min(p.leftM) > min(p.shortestM) ? ` (shortest: ${min(p.shortestM)} min)` : ""));
}

// "New route from here": the rest of the walk planned again from the walker's place, through streets not walked yet,
// to be home when the first plan would have been. The walked part stays in the plan.
function replanWalk() {
  const w = S.walk;
  if (!S.plan || !map.pos || !w.track.length) return toast("Waiting for GPS…");
  const now = w.sim ? w.sim.clock : Date.now(), { pts, before, x, y } = trail();
  const behind = S.plan.steps.slice(0, w.progress).map((s) => s.e);
  const walked = Planner.matchTrack(S.g, pts, behind).edges;
  if (S.g.edges[Planner.standing(S.g, x, y, before).e].inside && !w.on) return toast("Walk out to the street first");
  const begin = w.begun ? undefined : S.g.gates.reduce((a, b) => {      // set out another way than planned
    const far = (n) => Math.hypot(S.g.nodes[n][0] - x, S.g.nodes[n][1] - y); return far(b) < far(a) ? b : a; });
  w.tails = w.tails || [];               // parts planned on this walk: another tap gives a different one
  const p = Planner.replan(S.g, { steps: S.plan.steps, at: { step: w.progress, m: w.into }, on: w.on, begin, x, y, before, walked, now,
    leftM: w.totalM - (now - w.started) / 1000 * Planner.PACE_MPS, stops: spotIds(), walks: Planner.walksToIds(S.g, liveWalks()),
    seed: (Date.now() & 0xffff) + w.tails.length * 7919, avoid: w.tails });
  if (!p) return toast("✕ No way home found from here; the route stays");
  w.tails.push(p.tailSet);
  S.plan = p;
  w.progress = p.at.step; w.into = p.at.m;
  w.begun = true;
  w.cued = null;                         // turn numbers start over
  if (w.sim) simFollow(p);
  else {
    S.meta.plan = { day: todayKey(), steps: savedSteps(), midWalk: true };
    Object.assign(S.meta.walk, { at: p.at, track: w.track, begun: true });
    saveMeta();
  }
  trackProgress();
  render();
  toast(`${p.turnBack ? "↶ Turn around. " : ""}${p.direct ? "Shortest way home" : "New route"}: about ${Math.max(1, Planner.minutesFor(p.leftM))} min to home`
    + (p.lostStops ? ". No time left for your ◆ spot" : ""));
}

// ---------- walking simulator (for testing at a desk) ----------
// Walks tonight's route at 1 fix per simulated second, 1.4 m apart, with a few metres of jitter, through the same
// code as real GPS. Detour, standing still and a GPS gap can be triggered; a simulated walk is never saved.
let simTimer = null;
const SIM_SPEEDS = [1, 10, 30];
function newSim(started) {
  const steps = S.plan.steps;
  return { steps, ...Planner.simPoints(S.g, steps), idx: 0, speed: 10, paused: false, lose: 0, due: 0, clock: started,
    rand: Planner.rng(started & 0xffff) };
}
function simFollow(p) {                  // the simulated walker takes the new route from where it stands
  const sim = S.walk.sim, next = Planner.simPoints(S.g, p.steps);
  const idx = next.stepOf.indexOf(p.at.step) + Math.floor(p.at.m / 1.4);
  Object.assign(sim, { steps: p.steps, pts: next.pts, stepOf: next.stepOf, idx: Math.max(0, Math.min(idx, next.pts.length - 1)) });
}
function simTick() {
  const w = S.walk, sim = w && w.sim;
  if (!sim) return;
  sim.due += sim.speed / 4;
  let fixes = 0;
  for (; sim.due >= 1; sim.due -= 1) {
    sim.clock += 1000;
    if (!sim.paused && sim.idx < sim.pts.length - 1) sim.idx += 1;
    if (sim.lose > 0) { sim.lose -= 1; w.status = "lost (simulated)"; continue; }
    const [x, y] = sim.pts[sim.idx], [px, py] = sim.pts[Math.max(0, sim.idx - 1)];
    const [lat, lon] = toLatLon(x + (sim.rand() - 0.5) * 8, y + (sim.rand() - 0.5) * 8);
    const moving = !sim.paused && (x !== px || y !== py);
    addFix({ timestamp: sim.clock, coords: { latitude: lat, longitude: lon, accuracy: 5,
      heading: moving ? (Math.atan2(x - px, y - py) * 180 / Math.PI + 360) % 360 : null, speed: moving ? 1.4 : 0 } });
    fixes++;
  }
  if (sim.idx >= sim.pts.length - 1) w.status = "home: tap Finish walk";
  if (fixes || sim.lose) { if (map.follow) centreOnMe(); render(); }
}
function simControls() {
  const sim = S.walk.sim;
  $("simSpeed").onclick = () => {
    sim.speed = SIM_SPEEDS[(SIM_SPEEDS.indexOf(sim.speed) + 1) % SIM_SPEEDS.length];
    $("simSpeed").textContent = `⏩ ${sim.speed}×`;
  };
  $("simPause").onclick = () => {
    sim.paused = !sim.paused;
    $("simPause").textContent = sim.paused ? "▶ Walk on" : "⏸ Stop";
  };
  $("simDetour").onclick = () => {
    const steps = Planner.detour(S.g, sim.steps, sim.stepOf[sim.idx]);
    if (!steps) return toast("No detour from here");
    const next = Planner.simPoints(S.g, steps);    // same route up to the next corner, so the index carries over
    Object.assign(sim, { steps, pts: next.pts, stepOf: next.stepOf });
    toast("↪ Taking a side street at the next corner");
  };
  $("simLose").onclick = () => { sim.lose = 30; toast("📶 No GPS for 30 s (simulated)"); };
}
function centreOnMe() {
  if (!map.pos) return;
  map.view.cx = map.pos.x; map.view.cy = map.pos.y;
  map.view.scale = Math.max(map.view.scale, 0.6);
  map.draw();
}
// Where the walker is on the plan: S.walk.progress (step index), S.walk.into (metres into it) and S.walk.on (on the
// route now; while off it, the last place on it is kept).
function trackProgress() {
  const w = S.walk;
  if (!S.plan) return;
  if (!w.begun && !setOut(w)) return;
  const at = Planner.follow(S.g, S.plan.steps, { step: w.progress, m: w.into }, map.pos.x, map.pos.y);
  w.on = !!at;
  if (at) { w.progress = at.step; w.into = at.m; }
}

// With entrances, the route counts from the moment the walker gets to one: on the way there from the door, a later part
// of the loop may run close by. Leaving by the corner where it ends turns the route round.
const SET_OUT_M = 20;
function setOut(w) {
  const { steps } = S.plan, { x, y } = map.pos, far = (n) => Math.hypot(S.g.nodes[n][0] - x, S.g.nodes[n][1] - y);
  const s = far(steps[0].from), e = far(steps[steps.length - 1].to);
  if (Math.min(s, e) > SET_OUT_M) {
    if (S.g.edges[Planner.standing(S.g, x, y, null).e].inside) return false;
    const at = Planner.follow(S.g, steps, { step: 0, m: 0 }, x, y);           // or joined it a little further on
    if (!at || Planner.routeMetresTo(S.g, steps, 0, 0, at.step) + at.m > 150) return false;
  } else if (e < s) {
    S.plan = Planner.reversed(S.g, S.plan);
    if (!w.sim) S.meta.plan = { ...S.meta.plan, steps: savedSteps() };
  }
  w.begun = true;
  if (!w.sim) { S.meta.walk.begun = true; saveMeta(); }
  return true;
}
// Entrance markers: S and E on tonight's route; on the marking screen all of them, unlettered.
function gateMarks() {
  if (!gated()) return [];
  if (S.mode === "gates") return S.g.gates.map((n) => [...S.g.nodes[n], ""]);
  if ((S.mode !== "plan" && S.mode !== "walk") || !S.plan) return [];
  const s = S.plan.steps[0].from, e = S.plan.steps[S.plan.steps.length - 1].to;
  if (S.walk && S.walk.goTo) return [];
  if (S.walk && S.walk.free) return [[...S.g.nodes[e], "E"]];        // the way home starts in the street
  return s === e ? [[...S.g.nodes[s], "S/E"]] : [[...S.g.nodes[e], "E"], [...S.g.nodes[s], "S"]];
}

// The next numbered turn ahead of the walker. dist: metres along the route, or straight-line when off it (onRoute
// false). then: the turn after it, when it comes within THEN_M.
const CUE_M = 20, NOW_M = 15, THEN_M = 60;
function nextTurn() {
  const p = S.plan, w = S.walk;
  if (!p || !p.turns.length) return null;
  if (!map.pos) return { ...p.turns[0], dist: null };
  const i = p.turns.findIndex((tt) => tt.step > w.progress);
  if (i < 0) return null;
  const t = p.turns[i], along = Planner.routeMetresTo(S.g, p.steps, w.progress, w.on ? w.into : null, t.step);
  const after = p.turns[i + 1];
  const gap = after ? Planner.routeMetresTo(S.g, p.steps, t.step, 0, after.step) : Infinity;
  return { ...t, onRoute: along !== null, dist: along !== null ? along : Math.hypot(t.at[0] - map.pos.x, t.at[1] - map.pos.y),
    then: gap <= THEN_M ? after : null };
}
function distWords(next) {
  if (next.dist == null) return "";
  if (next.onRoute && next.dist <= NOW_M) return "now";
  const m = next.dist < 200 ? Math.round(next.dist / 10) * 10 : Math.round(next.dist / 50) * 50;
  return `${next.onRoute ? "" : "≈"}${m} m`;
}

// A short sound (and a buzz where the phone allows it) once per turn, CUE_M before it. Off-route: no cue.
let audio = null;
const turnSound = () => S.meta.turnSound !== false;
function unlockAudio() {             // must run inside a tap: phones only start sound after a user gesture
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
  } catch { audio = null; }
}
function chime() {
  if (navigator.vibrate) navigator.vibrate(200);
  if (!audio || !turnSound()) return;
  const t0 = audio.currentTime;
  [[880, 0], [1175, 0.16]].forEach(([f, dt]) => {
    const o = audio.createOscillator(), v = audio.createGain();
    o.frequency.value = f;
    v.gain.setValueAtTime(0.0001, t0 + dt);
    v.gain.exponentialRampToValueAtTime(0.25, t0 + dt + 0.02);
    v.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.3);
    o.connect(v).connect(audio.destination);
    o.start(t0 + dt); o.stop(t0 + dt + 0.32);
  });
}
function turnCue(next) {
  const w = S.walk;
  if (!w || !next || !next.onRoute || next.dist == null || next.dist > CUE_M || w.cued === next.n) return;
  w.cued = next.n;
  chime();
}

// Which way the phone faces, for the arrow on the walker's dot: the compass when allowed, else the GPS course.
let compassOn = false;
function onCompass(ev) {
  const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  const h = Planner.compassHeading(ev, angle);
  if (h === null) return;
  S.compassAt = Date.now();
  setHeading(h);
}
function setHeading(h) {
  const prev = map.heading;
  map.heading = Planner.easeHeading(prev, h);
  if (prev === null || Math.abs(((map.heading - prev + 540) % 360) - 180) >= 2) map.requestDraw();
  if (S.meta.facingUp && S.mode === "walk") map.aim(map.heading);
}
// The button under the menu, on a walk only: north at the top of the map, or the way the phone faces (saved).
function showUpBtn() {
  const b = $("upBtn"), up = !!S.meta.facingUp;
  b.hidden = S.mode !== "walk";
  $("upText").textContent = up ? "Facing up" : "North up";
  b.setAttribute("aria-label", up ? "The way you face is up; tap for north up" : "North is up; tap for the way you face up");
}
function toggleUp() {
  startCompass();                    // inside the tap: a resumed walk hasn't asked for the compass yet
  S.meta.facingUp = !S.meta.facingUp;
  saveMeta();
  showUpBtn();
  if (!S.meta.facingUp) map.aim(0, true);
  else if (map.heading !== null) map.aim(map.heading);
  else toast("The map will turn once the compass or GPS knows which way you face");
}
function startCompass() {            // call inside a tap: iPhones ask for permission once
  if (compassOn) return;
  const listen = () => {
    compassOn = true;
    window.addEventListener("deviceorientationabsolute", onCompass);
    window.addEventListener("deviceorientation", onCompass);
  };
  const D = window.DeviceOrientationEvent;
  if (D && typeof D.requestPermission === "function") {
    D.requestPermission().then((r) => { if (r === "granted") listen(); }).catch(() => {});
  } else if (D) listen();
}
function stopCompass() {
  window.removeEventListener("deviceorientationabsolute", onCompass);
  window.removeEventListener("deviceorientation", onCompass);
  compassOn = false;
  map.heading = null;
}
function stopWalk(keepTrack) {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  clearInterval(simTimer);
  simTimer = null;
  clearInterval(tick);
  if (S.walk.free) S.plan = null;          // the way home was not a plan for the walk; toPlan() brings tonight's loop back
  if (wake) wake.release().catch(() => {});
  wake = null;
  map.pos = null;
  stopCompass();
  map.level();
  // Without a route the GPS trail is all there is: kept until the check screen is done, so closing the app there loses nothing.
  if (keepTrack && S.walk.free) { S.meta.walk.track = S.walk.track; saveMeta(); } else if (S.meta.walk) { delete S.meta.walk; saveMeta(); }
  if (!keepTrack) { S.walk = null; toPlan(false); }
}
function finishWalk() {
  const track = S.walk.track, sim = !!S.walk.sim, free = S.walk.free;
  stopWalk(true);
  // Pre-fill the check screen from GPS: detours added, skipped streets dropped (the plan as is without usable fixes).
  const pts = track.map(([t, lat, lon, acc]) => [t, ...toLocal(lat, lon), acc]);
  const m = Planner.matchTrack(S.g, pts, free ? [] : S.plan.steps.map((s) => s.e));
  for (const id of [...m.edges]) if (S.g.edges[id].inside) m.edges.delete(id);       // the way to the entrance isn't part of the walk
  m.added = m.added.filter((id) => !S.g.edges[id].inside);
  startEdit(m.edges, track, m.matched ? { added: m.added.length, dropped: m.dropped.length } : null);
  Object.assign(S.edit, { sim, free });
  render();
}

// ---------- confirm/fix, then save ----------
function startEdit(edges, track, gps) {
  S.edit = { edges, track, gps, tool: "walked", planned: new Set(S.plan ? S.plan.steps.map((s) => s.e) : []) };
  S.mode = "edit";
  render();
  map.fitPoints([...edges].flatMap((id) => { const xy = S.g.edges[id].xy; return [[xy[0], xy[1]], [xy[xy.length - 2], xy[xy.length - 1]]]; }));
}
// Fix a saved walk (which streets it walked): saved again under the same id, so the newer copy wins on every device.
function fixWalk(id) {
  if (editWalk(id)) render();
}
async function onMapTap(x, y) {
  if (S.mode === "home") {
    const node = Planner.nodeNear(S.g, x, y);
    Planner.setHome(S.g, node);
    const [lat, lon] = toLatLon(...S.g.nodes[node]);
    S.meta.home = { lat, lon };
    delete S.meta.plan;
    const had = !!S.meta.gates;
    delete S.meta.gates;                 // they belonged to the old home
    await saveMeta();
    toast(had ? "⌂ Home moved; mark its start and end points again if it needs them" : "⌂ Home moved; here is a new loop from there");
    toPlan(true);
    return;
  }
  if (S.mode === "plan") {               // a display opens its box, unless one of tonight's spots is nearer
    const hit = pinAt(x, y, 20 / map.view.scale), far = (p) => { const [px, py] = pinLocal(p); return Math.hypot(px - x, py - y); };
    return hit && !spots().some((p) => far(p) < far(hit)) ? nameBox(hit, false) : tapSpot(x, y);
  }
  if (S.mode === "gates") return tapGate(x, y);
  if (S.mode === "walk") {               // a display on the way: go there, or name it
    const hit = !S.walk.sim && pinAt(x, y, 20 / map.view.scale);
    return hit ? nameBox(hit, false) : undefined;
  }
  if (S.mode === "pins") {
    const hit = pinAt(x, y, 20 / map.view.scale);
    if (hit) return nameBox(hit, false);
    const saved = addPin(x, y);
    render();
    return saved;
  }
  if (S.mode === "edit" || S.mode === "blocked") await tapStreet(x, y);
}
async function saveEdit() {
  if (S.edit.sim) {                  // a simulated walk only shows the check screen; it never joins the real walks
    S.edit = null; S.walk = null;
    toast("Simulated walk: nothing saved");
    toPlan(false);
    return;
  }
  if (S.edit.free && !S.edit.edges.size) return toast("Tap the streets you walked first");
  const now = new Date().toISOString(), keys = (ids) => [...ids].map((id) => S.g.edges[id].key);
  if (S.edit.walk) {                 // a saved walk, fixed
    S.hist.sel = await saveFixed();
    S.mode = "history";
    render();
    toast("✓ Walk fixed");
    lastSync = 0;
    syncNow(false);
    return;
  }
  const w = { id: uid("w"), date: now, edges: keys(S.edit.edges), source: S.edit.track ? "walk" : "plan", savedAt: now };
  if (S.edit.planned.size) w.planned = keys(S.edit.planned);      // what the plan asked for: a review shows what was left out
  if (S.edit.track && S.edit.track.length) w.track = S.edit.track;
  S.walks = Store.mergeWalks(S.walks, [w]);
  await saveWalks();
  delete S.meta.plan;
  delete S.meta.spots;                   // they were for this walk
  delete S.meta.walk;
  await saveMeta();
  S.edit = null; S.walk = null; S.plan = null;
  S.mode = "saved";
  render();
  lastSync = 0;
  syncNow(false);
}

// ---------- menu ----------
async function setLayer(l) {
  S.meta.layer = l;
  $("menu").close();                 // straight back to the map to see it
  render();
  await saveMeta();
}
async function setTrailColour(c) {
  S.meta.trailColour = c;
  await saveMeta();
  map.trailColour = c;
  map.draw();
  openMenu("settings");              // redraw the page so the tick moves
}
// The first page has what a walk needs; "settings" and "files" hold the rest.
function openMenu(page = "") {
  const busy = S.mode === "walk" || S.mode === "edit";     // mid-walk or checking: no switching to another screen
  const screens = S.g && !busy, item = (id, text, on = true) => (on ? `<button id="${id}" class="secondary">${text}</button>` : "");
  if (page === "settings") {
    const n = liveWalks().filter((w) => w.source !== "seed").length;
    menuPage("Settings", "");
    $("menuBody").innerHTML = `
      <div class="grid">${item("mHome", "⌂ Move home", screens)}${item("mGates", `▣ Start and end${S.meta.gates ? ` (${S.meta.gates.length})` : ""}`, screens)}</div>
      <div class="col">${item("mSound", turnSound() ? "🔔 Sound before turns: on" : "🔕 Sound before turns: off")}</div>
      <p class="menuLabel">Footprints colour</p>
      <div class="swatches">${TRAIL_COLOURS.map(([name, c]) => `<button class="secondary" data-colour="${c}">
        <i style="background:${c}"></i>${c === trailColour() ? "✓ " : ""}${name}</button>`).join("")}
        <label class="btn secondary"><i style="background:${trailColour()}"></i>${TRAIL_COLOURS.some(([, c]) => c === trailColour()) ? "" : "✓ "}Other…
          <input type="color" id="mColour" value="${trailColour()}"></label></div>
      <p class="menuLabel">Testing</p>
      <div class="grid">${item("mSim", "🧪 Simulate a walk", S.mode === "plan" && S.plan)}<a class="btn secondary" href="check.html">Device check</a><a class="btn secondary wideOnly" href="desktop.html">🖥 Big-screen page</a></div>
      <p class="small">${n} walk${n === 1 ? "" : "s"} saved in the app · build ${BUILD}</p>`;
  } else if (page === "files") {
    menuPage("Backup and files", "");
    $("menuBody").innerHTML = `<div class="col">
      ${item("mSync", `⇄ Home sync: ${syncOn() ? "on" : "off"}`, !busy)}
      ${item("mBackup", "⇪ Share a backup")}
      ${item("mImport", "⇩ Import a file", !busy)}</div>
      ${busy ? "" : `<p class="small">Import takes a street map (seed), a backup or satellite photos.</p>`}`;
  } else {
    menuPage("Menu", null);
    $("menuBody").innerHTML = `
      <div class="swatches">${LAYERS.map(([k, name]) => `<button class="secondary" data-layer="${k}"${k === "satellite" && !photos()
        ? " disabled" : ""}>${k === shownLayer() ? "✓ " : ""}${name}</button>`).join("")}</div>
      ${S.g ? `<p class="menuLabel">Heatmap shows</p><div class="swatches">${HEAT_RANGES.map(([k, name]) => `<button class="secondary" data-range="${k}">${
        k === heatRange() ? "✓ " : ""}${name}</button>`).join("")}</div>` : ""}
      ${screens ? `<div class="grid">${item("mHeat", "◐ Heatmap")}${item("mHistory", `🗓 Past walks (${liveWalks().length})`)}
        ${item("mPins", `★ Displays (${livePins().length})`)}${item("mBlocked", `✕ Can't walk (${map.blocked.size})`)}</div>` : ""}
      <div class="col menuMore">${item("mSettings", "⚙\uFE0E Settings <span>›</span>")}${item("mFiles", "⇄ Backup and files <span>›</span>")}</div>`;
  }
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  const go = (id, fn) => on(id, () => { $("menu").close(); fn(); });       // leaves the menu
  const screen = (mode) => () => { S.mode = mode; render(); };
  on("mSettings", () => openMenu("settings"));
  on("mFiles", () => openMenu("files"));
  on("mSync", () => openSync());
  go("mImport", () => $("fileIn").click());
  go("mBackup", backup);
  go("mSim", () => startWalk(null, true));
  go("mHeat", () => { showHeat(); fitEdges([...map.heat.keys()]); });
  go("mHistory", () => { S.hist = { sel: null, limit: 40 }; screen("history")(); });
  go("mPins", screen("pins"));
  go("mBlocked", screen("blocked"));
  go("mHome", () => { screen("home")(); map.fitRadius(250, ...S.g.nodes[S.g.home]); });
  go("mGates", () => { screen("gates")(); map.fitRadius(250, ...S.g.nodes[S.g.home]); });
  on("mSound", async () => {
    S.meta.turnSound = !turnSound();
    await saveMeta();
    if (turnSound()) { unlockAudio(); chime(); }   // a sample, so the volume can be checked
    openMenu("settings");
  });
  $("menuBody").querySelectorAll("[data-layer]").forEach((b) => { b.onclick = () => setLayer(b.dataset.layer); });   // closes the menu
  $("menuBody").querySelectorAll("[data-range]").forEach((b) => { b.onclick = () => { $("menu").close(); setHeatRange(b.dataset.range); }; });
  $("menuBody").querySelectorAll("[data-colour]").forEach((b) => { b.onclick = () => setTrailColour(b.dataset.colour); });
  if ($("mColour")) $("mColour").onchange = (e) => setTrailColour(e.target.value);
  if (!$("menu").open) $("menu").showModal();
}
async function undoLast() {
  const last = [...S.walks].reverse().find((w) => w.source !== "seed" && !w.deleted);
  if (!last || !confirm(`Remove the walk saved ${new Date(last.date).toLocaleString()}?`)) return;
  await removeWalk(last);
  render();
}

// ---------- start ----------
function load() {
  if (!S.seed) { S.mode = "start"; render(); return; }
  S.g = Planner.buildGraph(S.seed);
  placeHome();
  Planner.setGates(S.g, gateNodes());
  map.setGraph(S.g, S.seed.base);
  applyBlocked();
  map.setImagery(photos());
  S.mode = "plan";
  S.avoid = [];                        // street ids of the previous map file
  spotUndo = null;
  const w = S.meta.walk, going = w && w.day === todayKey();
  if (!(going && w.free) && !restorePlan()) makePlan(false);
  render();
  map.fitPoints(planPoints());
  if (going && (S.plan || w.free)) {
    toast("A walk was in progress: continuing it");
    startWalk(w);
  }
}

// Some iPhone versions report an installed full-screen app as shorter than the screen by the height of the clock
// strip, which leaves an unused band at the bottom. When exactly that gap is seen, use the screen's own height.
function fillScreen() {
  const portrait = window.innerHeight >= window.innerWidth;
  const inset = parseFloat(getComputedStyle($("insetProbe")).paddingTop) || 0;
  const gap = screen.height - window.innerHeight;
  const short = navigator.standalone === true && portrait && inset > 0 && Math.abs(gap - inset) <= 3;
  document.body.style.height = short ? `${screen.height}px` : "";
}

async function main() {
  fillScreen();
  window.addEventListener("resize", fillScreen);
  map = new MapView($("map"), onMapTap);
  $("menuBtn").onclick = () => openMenu();
  $("upBtn").onclick = toggleUp;
  map.onTurn = (deg) => { $("upNeedle").style.transform = `rotate(${-deg}deg)`; };   // the needle keeps pointing north
  $("legend").onclick = () => { S.meta.keyFolded = !S.meta.keyFolded; saveMeta(); $("legend").classList.toggle("folded", S.meta.keyFolded); };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.mode === "walk") keepAwake(); });
  wirePage();
  await loadSaved();
  load();
  syncNow(false);
}
main();
