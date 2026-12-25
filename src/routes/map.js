const express = require("express");
const { asyncRoute, badRequest } = require("../helpers");
const { authRequired } = require("../access");

const router = express.Router();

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

function cleanKey(value) {
  return String(value || "").trim();
}

module.exports = router;
