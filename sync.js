// Home sync: sends backups to, and fetches map files from, the one server whose address was typed in on this phone.
// No DOM here (tested in node). conf: { addr, code }.
(function (root) {
  "use strict";

  // Drops a pasted "https:" prefix, capitals and a trailing slash; null when it isn't a host with an optional port.
  function cleanAddr(text) {
    const a = String(text || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
    return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(a) ? a : null;
  }

  async function sha256(data) {        // of a string or bytes, as hex
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // Errors carry a kind: "away" (no answer: not at home, or the certificate isn't trusted), "passcode", "server" or "damaged".
  function fail(kind, message) { return Object.assign(new Error(message), { kind }); }

  async function request(conf, path, { method = "GET", body, timeoutMs = 8000 } = {}) {
    const addr = cleanAddr(conf.addr);
    if (!addr) throw fail("server", "the address isn't valid");
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs);
    try {
      const r = await fetch(`https://${addr}${path}`, { method, body, cache: "no-store", credentials: "omit", redirect: "error",
        signal: stop.signal, headers: { "X-Passcode": conf.code } });
      const bytes = await r.arrayBuffer();
      if (r.status === 401) throw fail("passcode", "the passcode is wrong");
      if (!r.ok) throw fail("server", `the server answered ${r.status}`);
      return { bytes, sha: r.headers.get("X-Sha256") };
    } catch (e) {
      throw e.kind ? e : fail("away", "no answer");
    } finally { clearTimeout(timer); }
  }
  const json = (r) => JSON.parse(new TextDecoder().decode(r.bytes));

  // What a backup's walks, pins and settings amount to, so an unchanged record isn't sent again.
  const fingerprint = (file) => sha256(JSON.stringify([file.walks, file.pins, file.settings, ...(file.blocked && file.blocked.length ? [file.blocked] : [])]));

  async function sendBackup(conf, file) {
    const body = JSON.stringify(file), want = await sha256(body);
    const got = json(await request(conf, "/api/backups", { method: "POST", body, timeoutMs: 120000 }));
    if (got.sha256 !== want) throw fail("damaged", "the backup arrived damaged");
    return want;
  }

  // { seed: { size, sha256 }, imagery: {…}, backup: {…} }: only the files the server holds. backup: the newest backup
  // any device sent (a server that hands them back lists it), so two devices can pick up each other's changes.
  async function listing(conf, timeoutMs) { return json(await request(conf, "/api/files", { timeoutMs })); }

  async function download(conf, kind, want) {
    const r = await request(conf, `/api/files/${kind}`, { timeoutMs: 180000 });
    const sha = await sha256(r.bytes);
    if (sha !== r.sha || (want && sha !== want)) throw fail("damaged", "the file arrived damaged");
    return { text: new TextDecoder().decode(r.bytes), sha };
  }

  // Files on the server that differ from the ones on the phone (have: kind → hash), street map first.
  function news(list, have = {}) {
    return ["seed", "imagery"].filter((k) => list[k] && list[k].sha256 !== have[k]);
  }

  const api = { cleanAddr, sha256, request, fingerprint, sendBackup, listing, download, news };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Sync = api;
})(this);
