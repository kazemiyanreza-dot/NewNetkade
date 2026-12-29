const express = require("express");
const { asyncRoute, badRequest } = require("../helpers");
const { authRequired } = require("../access");

const router = express.Router();

/**
 * map.ir "Shiveh" raster tiles (XYZ / EPSG:3857 / PNG), per the official map.ir tile docs.
 * The API key is only ever added on the server, so it never reaches the browser.
 */
const MAPIR_TILE = "https://map.ir/shiveh/xyz/1.0.0/Shiveh:Shiveh@EPSG:3857@png/{z}/{x}/{y}.png";
const OSM_TILE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

/**
 * Tells the browser which tile source to use. When MAP_IR_API_KEY is configured the client is
 * pointed at our own /api/map/tile proxy (so the map.ir key stays on the server); otherwise it
 * falls back to public OpenStreetMap tiles so the map never goes blank.
 */
router.get("/api/map/config", authRequired, asyncRoute(async (req, res) => {
  if (!cleanKey(process.env.MAP_IR_API_KEY)) {
    return res.json({ provider: "osm", tiles: OSM_TILE, attribution: "© OpenStreetMap", maxZoom: 19 });
  }
  res.json({
    provider: "mapir",
    tiles: "/api/map/tile/{z}/{x}/{y}.png",
    attribution: "© نقشهٔ مپ (map.ir)",
    maxZoom: 19,
    maxNativeZoom: 18
  });
}));

/**
 * Server-side proxy for map.ir raster tiles so x-api-key is never exposed to the browser.
 * Path matches both "/api/map/tile/6/36/24" and "/api/map/tile/6/36/24.png".
 */
router.get("/api/map/tile/:z/:x/:y", authRequired, asyncRoute(async (req, res) => {
  const key = cleanKey(process.env.MAP_IR_API_KEY);
  if (!key) return res.status(404).end();
  const z = tileCoord(req.params.z);
  const x = tileCoord(req.params.x);
  const y = tileCoord(req.params.y);
  if (z === null || x === null || y === null || z > 22) return res.status(400).end();
  const limit = Math.pow(2, z);
  if (x >= limit || y >= limit) return res.status(400).end();
  const url = MAPIR_TILE.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  try {
    const upstream = await fetch(`${url}?x-api-key=${encodeURIComponent(key)}`, {
      headers: { "x-api-key": key, "Accept": "image/*" },
      signal: AbortSignal.timeout(10000)
    });
    if (!upstream.ok) return res.status(upstream.status === 404 ? 404 : 502).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (!buf.length) return res.status(502).end();
    const upstreamType = String(upstream.headers.get("content-type") || "");
    res.set("Content-Type", upstreamType.indexOf("image/") === 0 ? upstreamType : "image/png");
    res.set("Cache-Control", "public, max-age=604800");
    res.end(buf);
  } catch (_) {
    res.status(502).end();
  }
}));

/**
 * Server-side proxy for map.ir reverse geocoding so the API key never reaches the browser.
 * Requires MAP_IR_API_KEY in environment (.env / host panel).
 */
router.get("/api/map/reverse", authRequired, asyncRoute(async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw badRequest("مختصات جغرافیایی نامعتبر است.");
  }
  const key = cleanKey(process.env.MAP_IR_API_KEY);
  if (!key) {
    return res.json({ address: "", configured: false });
  }
  try {
    const url = `https://map.ir/reverse/no?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`;
    const upstream = await fetch(url, {
      headers: { "x-api-key": key, "Accept": "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!upstream.ok) {
      return res.json({ address: "", configured: true, error: `map.ir ${upstream.status}` });
    }
    const data = await upstream.json();
    const address = String(data.address || data.postal_address || "").trim();
    res.json({ address, configured: true, city: data.city || null, province: data.province || null, district: data.district || null });
  } catch (error) {
    res.json({ address: "", configured: true, error: "سرویس نقشه در دسترس نیست." });
  }
}));

/** "24" or "24.png" -> 24, anything else -> null. */
function tileCoord(value) {
  const m = /^(\d+)(?:\.(?:png|jpg|jpeg))?$/i.exec(String(value || ""));
  return m ? Number(m[1]) : null;
}

function cleanKey(value) {
  return String(value || "").trim();
}

module.exports = router;
