export const DEFAULT_LOGIN_RATE_LIMIT_MAX = 10;
export const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_LOGIN_RATE_LIMIT_MAX_KEYS = 10_000;

function parsePositiveInt(value, fallback) {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

export function normalizeClientIp(value) {
  const ip = String(value || "").trim().replace(/^::ffff:/i, "");
  return ip.includes(":") ? ip.toLowerCase() : ip;
}

function isValidIp(value) {
  const ip = String(value || "");
  if (!ip) {
    return false;
  }

  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    return ip.split(".").every((part) => {
      const n = Number(part);
      return part === String(n) && n >= 0 && n <= 255;
    });
  }

  return ip.includes(":") && /^[0-9a-f:]+$/.test(ip) && ip.length <= 45;
}

function headerValue(headers, name) {
  const raw = headers?.[name];
  if (Array.isArray(raw)) {
    return raw.join(",");
  }
  return String(raw || "");
}

function forwardedClientIp(req, hops) {
  const parts = headerValue(req?.headers, "x-forwarded-for")
    .split(",")
    .map((part) => normalizeClientIp(part))
    .filter((part) => isValidIp(part));
  const offset = Math.max(1, hops);

  if (parts.length < offset) {
    return "";
  }

  return parts[parts.length - offset];
}

export function createLoginRateLimiter({
  now = () => Date.now(),
  max = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_MAX, DEFAULT_LOGIN_RATE_LIMIT_MAX),
  windowMs = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS, DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS),
  maxKeys = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS, DEFAULT_LOGIN_RATE_LIMIT_MAX_KEYS),
  trustProxy = process.env.MANAGE_TRUST_PROXY === "true",
  trustProxyHops = parsePositiveInt(process.env.MANAGE_TRUST_PROXY_HOPS, 1),
} = {}) {
  const failures = new Map();
  const inFlight = new Map();
  const attempts = new WeakMap();

  function clientKey(req) {
    if (trustProxy) {
      const forwarded = forwardedClientIp(req, trustProxyHops);
      if (forwarded) {
        return forwarded;
      }
    }

    return normalizeClientIp(req?.socket?.remoteAddress) || "unknown";
  }

  function pruneTimestamps(timestamps, nowMs) {
    const cutoff = nowMs - windowMs;
    return timestamps.filter((stamp) => stamp > cutoff);
  }

  function pruneExpiredKeys(nowMs) {
    for (const [key, timestamps] of failures) {
      const next = pruneTimestamps(timestamps, nowMs);
      if (next.length === 0) {
        failures.delete(key);
      } else if (next.length !== timestamps.length) {
        failures.set(key, next);
      }
    }
  }

  function inFlightCount(key) {
    return inFlight.get(key) || 0;
  }

  function addInFlight(key, delta) {
    const next = inFlightCount(key) + delta;
    if (next <= 0) {
      inFlight.delete(key);
    } else {
      inFlight.set(key, next);
    }
  }

  function evictOldestUnlocked(count, nowMs) {
    const unlocked = [];
    for (const [key, timestamps] of failures) {
      if (pruneTimestamps(timestamps, nowMs).length < max) {
        unlocked.push(key);
      }
    }

    let removed = 0;
    for (const key of unlocked) {
      if (removed >= count) {
        break;
      }
      failures.delete(key);
      removed += 1;
    }

    return removed;
  }

  function hasUnlockedKey(nowMs) {
    for (const timestamps of failures.values()) {
      if (pruneTimestamps(timestamps, nowMs).length < max) {
        return true;
      }
    }
    return false;
  }

  function canAdmitKey(key, nowMs) {
    if (failures.has(key) || inFlightCount(key) > 0 || failures.size < maxKeys) {
      return true;
    }

    pruneExpiredKeys(nowMs);
    if (failures.size < maxKeys) {
      return true;
    }

    return hasUnlockedKey(nowMs);
  }

  function ensureCapacity(key, nowMs) {
    if (failures.has(key) || failures.size < maxKeys) {
      return true;
    }

    pruneExpiredKeys(nowMs);
    if (failures.size < maxKeys) {
      return true;
    }

    evictOldestUnlocked(failures.size - maxKeys + 1, nowMs);
    return failures.size < maxKeys;
  }

  function limitedResult(key, timestamps, nowMs) {
    const retryAfter = timestamps.length > 0
      ? Math.max(1, Math.ceil((timestamps[0] + windowMs - nowMs) / 1000))
      : 1;
    return { limited: true, retryAfter, key };
  }

  function inspect(req, { reserve = false } = {}) {
    const key = clientKey(req);
    const nowMs = now();
    const timestamps = pruneTimestamps(failures.get(key) || [], nowMs);

    if (failures.has(key)) {
      if (timestamps.length === 0) {
        failures.delete(key);
      } else {
        failures.set(key, timestamps);
      }
    }

    if (timestamps.length >= max || timestamps.length + inFlightCount(key) >= max) {
      return limitedResult(key, timestamps, nowMs);
    }

    if (reserve && !canAdmitKey(key, nowMs)) {
      return limitedResult(key, timestamps, nowMs);
    }

    if (reserve) {
      addInFlight(key, 1);
    }

    return { limited: false, retryAfter: 0, key };
  }

  function begin(req) {
    const result = inspect(req, { reserve: true });
    if (!result.limited && req) {
      attempts.set(req, { key: result.key, completed: false });
    }
    return result;
  }

  function recordFailureForKey(key) {
    const nowMs = now();
    let timestamps = pruneTimestamps(failures.get(key) || [], nowMs);
    timestamps.push(nowMs);
    if (timestamps.length > max) {
      timestamps = timestamps.slice(-max);
    }

    if (!ensureCapacity(key, nowMs)) {
      return key;
    }

    failures.set(key, timestamps);
    return key;
  }

  function recordFailure(req) {
    return recordFailureForKey(clientKey(req));
  }

  function recordSuccess(req) {
    failures.delete(clientKey(req));
  }

  function complete(req, outcome = "release", key) {
    const attempt = req ? attempts.get(req) : undefined;
    if (attempt?.completed) {
      return;
    }

    const resolvedKey = attempt?.key || key;
    if (!resolvedKey) {
      return;
    }

    if (req) {
      attempts.set(req, { key: resolvedKey, completed: true });
    }

    addInFlight(resolvedKey, -1);
    if (outcome === "success") {
      failures.delete(resolvedKey);
      return;
    }
    if (outcome === "failure") {
      recordFailureForKey(resolvedKey);
    }
  }

  return {
    inspect: (req) => inspect(req),
    begin,
    complete,
    recordFailure,
    recordSuccess,
    clientKey,
    inFlightCount,
    size: () => failures.size,
    max,
    windowMs,
    maxKeys,
    trustProxy,
    trustProxyHops,
  };
}

let loginRateLimiter = createLoginRateLimiter();

export function resetLoginRateLimiter(options) {
  loginRateLimiter = createLoginRateLimiter(options);
  return loginRateLimiter;
}

export function inspectLoginRateLimit(req) {
  return loginRateLimiter.inspect(req);
}

export function beginLoginAttempt(req) {
  return loginRateLimiter.begin(req);
}

export function completeLoginAttempt(req, outcome, key) {
  loginRateLimiter.complete(req, outcome, key);
}

export function recordLoginFailure(req) {
  return loginRateLimiter.recordFailure(req);
}

export function recordLoginSuccess(req) {
  loginRateLimiter.recordSuccess(req);
}
