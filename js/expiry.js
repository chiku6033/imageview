import { TTL_MS } from "./storage.js";

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function isExpired(record, now = Date.now()) {
  if (!record || typeof record.expiresAt !== "number") return true;
  return now >= record.expiresAt;
}

export function formatExactTime(epochMs) {
  try {
    return timeFormatter.format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toLocaleString();
  }
}

export function formatRemaining(remainingMs) {
  const clamped = Math.max(0, remainingMs);
  const progress = Math.min(1, clamped / TTL_MS);

  if (clamped <= 0) {
    return { label: "Expired", urgency: "urgent", progress: 0 };
  }

  let urgency = "normal";
  if (clamped <= FIFTEEN_MINUTES_MS) {
    urgency = "urgent";
  } else if (clamped <= TWO_HOURS_MS) {
    urgency = "warning";
  }

  if (clamped <= FIFTEEN_MINUTES_MS) {
    const totalSec = Math.ceil(clamped / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return {
      label: `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")} left`,
      urgency,
      progress,
    };
  }

  if (clamped < ONE_HOUR_MS) {
    const mins = Math.ceil(clamped / ONE_MINUTE_MS);
    return {
      label: `${mins}m left`,
      urgency,
      progress,
    };
  }

  const totalMins = Math.ceil(clamped / ONE_MINUTE_MS);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return {
    label: `${hours}h ${String(mins).padStart(2, "0")}m left`,
    urgency,
    progress,
  };
}

/**
 * Coordinates drift-safe expiry timer + wake/tab-switch sweeps + adaptive UI countdown.
 */
export function createExpiryMonitor({ onExpire, onTick }) {
  let expiresAt = null;
  let expiryTimerId = null;
  let tickTimerId = null;
  let expireFired = false;

  function clearTimers() {
    if (expiryTimerId !== null) {
      window.clearTimeout(expiryTimerId);
      expiryTimerId = null;
    }
    if (tickTimerId !== null) {
      window.clearTimeout(tickTimerId);
      tickTimerId = null;
    }
  }

  function triggerExpire() {
    if (expireFired || expiresAt === null) return;
    expireFired = true;
    const expiredTarget = expiresAt;
    expiresAt = null;
    clearTimers();
    onExpire(expiredTarget);
  }

  function scheduleExpiryCheck() {
    if (expiryTimerId !== null) {
      window.clearTimeout(expiryTimerId);
      expiryTimerId = null;
    }
    if (expiresAt === null) return;

    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      triggerExpire();
      return;
    }

    // Clamp to max safe 32-bit timeout delay (~24.8 days), re-checking wall clock on fire.
    const delay = Math.min(remaining, 2_147_483_647);
    expiryTimerId = window.setTimeout(() => {
      expiryTimerId = null;
      if (expiresAt === null) return;
      if (Date.now() >= expiresAt) {
        triggerExpire();
      } else {
        scheduleExpiryCheck();
      }
    }, delay);
  }

  function scheduleNextTick() {
    if (tickTimerId !== null) {
      window.clearTimeout(tickTimerId);
      tickTimerId = null;
    }
    if (expiresAt === null) return;

    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      triggerExpire();
      return;
    }

    onTick(remaining);

    // Tick every second during the final 15 minutes; otherwise align cleanly to minute updates.
    const nextDelay =
      remaining <= FIFTEEN_MINUTES_MS
        ? (remaining % 1000) + 25
        : Math.min((remaining % ONE_MINUTE_MS) + 200, 30_000);

    tickTimerId = window.setTimeout(() => {
      tickTimerId = null;
      scheduleNextTick();
    }, Math.max(250, nextDelay));
  }

  function checkNow() {
    if (expiresAt === null) return false;
    if (Date.now() >= expiresAt) {
      triggerExpire();
      return true;
    }
    scheduleExpiryCheck();
    scheduleNextTick();
    return false;
  }

  function start(targetExpiresAt) {
    clearTimers();
    expiresAt = targetExpiresAt;
    expireFired = false;

    if (Date.now() >= expiresAt) {
      triggerExpire();
      return;
    }

    scheduleExpiryCheck();
    scheduleNextTick();
  }

  function stop() {
    expiresAt = null;
    expireFired = false;
    clearTimers();
  }

  function handleWake() {
    if (document.visibilityState === "hidden") return;
    checkNow();
  }

  document.addEventListener("visibilitychange", handleWake);
  window.addEventListener("focus", handleWake);
  window.addEventListener("pageshow", handleWake);

  function destroy() {
    stop();
    document.removeEventListener("visibilitychange", handleWake);
    window.removeEventListener("focus", handleWake);
    window.removeEventListener("pageshow", handleWake);
  }

  return { start, stop, checkNow, destroy };
}
