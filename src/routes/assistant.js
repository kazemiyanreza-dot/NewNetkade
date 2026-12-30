const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { asyncRoute, badRequest } = require("../helpers");
const { authRequired, requireAnyPerm, requirePerm, can } = require("../access");
const { isConfigured, gapgptConfig } = require("../assistant/llm");
const { chat, applyProposal, cancelProposal } = require("../assistant/service");

const router = express.Router();
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "تعداد درخواست‌های شما به دستیار زیاد بود؛ یک دقیقه صبر کنید و دوباره تلاش کنید." }
});
const ASSISTANT_PERMS = ["assistant.use", "assistant.manage"];

router.get("/api/assistant/status", authRequired, asyncRoute(async (req, res) => {
  const cfg = gapgptConfig();
  res.json({
    configured: isConfigured(),
    model: cfg.model,
    canManage: can(req.user, "assistant.manage"),
    canUse: can(req.user, "assistant.use") || can(req.user, "assistant.manage")
  });
}));

router.post("/api/assistant/chat", authRequired, requireAnyPerm(ASSISTANT_PERMS), chatLimiter, asyncRoute(async (req, res) => {
  if (!isConfigured()) throw badRequest("کلید API دستیار هوشمند (GAPGPT_API_KEY) روی سرور تنظیم نشده است.");
  const data = await chat({ user: req.user, messages: req.body && req.body.messages });
  res.json(data);
}));

router.post("/api/assistant/proposals/:id/apply", authRequired, requirePerm("assistant.manage"), asyncRoute(async (req, res) => {
  const data = await applyProposal({ user: req.user, id: req.params.id });
  res.json(data);
}));

router.post("/api/assistant/proposals/:id/cancel", authRequired, requirePerm("assistant.manage"), asyncRoute(async (req, res) => {
  const data = await cancelProposal({ user: req.user, id: req.params.id });
  res.json(data);
}));

module.exports = router;
