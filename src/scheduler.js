/**
 * Lightweight in-process scheduler for the orders module.
 * Started once after DB migrations are ready:
 *  - pull WordPress bridge queue every WP_PULL_INTERVAL_MINUTES (default 5)
 *  - send queued SMS notifications every minute (only when SMS is configured)
 *  - queue automatic unpaid-order reminders every 5 minutes (only when SMS is configured)
 * Every job is guarded against overlapping runs and never throws to the caller.
 */
const { getPool } = require("./db");
const { bridgeConfig, pullFromWordpress } = require("./bridge/wp");
const { processNotifications, processAutoSms } = require("./orders/service");
const { isSmsConfigured } = require("./sms");

const timers = [];
const running = { pull: false, sms: false, autoSms: false };
let started = false;

function minutesEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

async function safeRun(key, label, fn) {
  if (running[key]) return;
  running[key] = true;
  try {
    await fn();
  } catch (error) {
    console.error(`[scheduler] ${label} failed:`, error.message);
  } finally {
    running[key] = false;
  }
}

async function pullJob() {
  if (!getPool() || !bridgeConfig().configured) return;
  await pullFromWordpress({ maxPages: 12, batchSize: 25 });
}

async function smsJob() {
  if (!getPool() || !isSmsConfigured()) return;
  await processNotifications(30);
}

async function autoSmsJob() {
  if (!getPool() || !isSmsConfigured()) return;
  await processAutoSms();
}

function startScheduler() {
  if (started) return;
  started = true;
  const pullMinutes = minutesEnv("WP_PULL_INTERVAL_MINUTES", 5);
  const pullMs = pullMinutes * 60 * 1000;

  // First pull shortly after startup to catch anything the site failed to push while we were down.
  const firstPull = setTimeout(() => safeRun("pull", "WP pull", pullJob), 20 * 1000);
  const firstSms = setTimeout(() => safeRun("sms", "SMS outbox", smsJob), 15 * 1000);
  if (firstPull.unref) firstPull.unref();
  if (firstSms.unref) firstSms.unref();
  timers.push(firstPull, firstSms);

  timers.push(setInterval(() => safeRun("pull", "WP pull", pullJob), pullMs));
  timers.push(setInterval(() => safeRun("sms", "SMS outbox", smsJob), 60 * 1000));
  timers.push(setInterval(() => safeRun("autoSms", "unpaid auto SMS", autoSmsJob), 5 * 60 * 1000));

  const bridge = bridgeConfig();
  console.log(
    `[scheduler] started (pull every ${pullMinutes}m, bridge ${bridge.configured ? "configured" : "not configured"}, SMS ${isSmsConfigured() ? "configured" : "not configured"})`
  );
}

function stopScheduler() {
  while (timers.length) {
    const t = timers.pop();
    clearTimeout(t);
    clearInterval(t);
  }
  started = false;
}

module.exports = { startScheduler, stopScheduler, pullJob, smsJob, autoSmsJob };
