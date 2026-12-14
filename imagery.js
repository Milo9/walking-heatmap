// Aerial photo layer from an imported imagery file: which tiles to draw and where (pure, tested in node).
// The file holds a pyramid of JPEG tiles over a square of the street map, in the same local metres
// (x east, y north of the street map's origin). Level 0 is the sharpest; each next level is half the size.
// Tile "z/i/j" starts i*tile px east of x0 and j*tile px south of y1 on level z.
(function (root) {
  "use strict";

  function check(obj) {
    return !!(obj && obj.kind === "walks-imagery" && obj.v === 1 && Array.isArray(obj.levels) && obj.levels.length &&
      obj.tiles && typeof obj.tiles === "object" && Number.isFinite(obj.x0) && Number.isFinite(obj.y1) && obj.tile > 0);
  }

  // Made for this street map? (the same origin, so the photos line up with the streets)
  function sameOrigin(im, seed) {
    return !!(im && seed && im.origin && seed.origin &&
      Math.abs(im.origin[0] - seed.origin[0]) < 1e-6 && Math.abs(im.origin[1] - seed.origin[1]) < 1e-6);
  }

  // The coarsest level still sharp enough for devPxPerM screen pixels a metre (up to 1.25 screen px a photo px).
  function levelFor(im, devPxPerM) {
    let z = 0;
    im.levels.forEach((L, i) => { if (Math.max(L.mx, L.my) * devPxPerM <= 1.25) z = i; });
    return z;
  }

  // [x0, y0, x1, y1] in metres of tile (i, j) on level z (edge tiles are smaller).
  function tileRect(im, z, i, j) {
    const L = im.levels[z], T = im.tile;
    const w = Math.min(T, L.w - i * T), h = Math.min(T, L.h - j * T);
    const x0 = im.x0 + i * T * L.mx, y1 = im.y1 - j * T * L.my;
    return [x0, y1 - h * L.my, x0 + w * L.mx, y1];
  }

  // Tiles of level z that overlap box [x0, y0, x1, y1] (metres), north row first.
  function tilesIn(im, z, box) {
    const L = im.levels[z], T = im.tile, out = [];
    const nx = Math.ceil(L.w / T), ny = Math.ceil(L.h / T);
    const i0 = Math.max(0, Math.floor((box[0] - im.x0) / (T * L.mx))), i1 = Math.min(nx - 1, Math.floor((box[2] - im.x0) / (T * L.mx)));
    const j0 = Math.max(0, Math.floor((im.y1 - box[3]) / (T * L.my))), j1 = Math.min(ny - 1, Math.floor((im.y1 - box[1]) / (T * L.my)));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const key = `${z}/${i}/${j}`;
      const rect = tileRect(im, z, i, j);
      if (key in im.tiles && rect[2] > box[0] && rect[0] < box[2] && rect[3] > box[1] && rect[1] < box[3]) out.push({ key, rect });
    }
    return out;
  }

  function bytes(b64) {               // base64 → bytes, without any request
    const s = atob(b64), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  const api = { check, sameOrigin, levelFor, tileRect, tilesIn, bytes };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Imagery = api;
})(this);
