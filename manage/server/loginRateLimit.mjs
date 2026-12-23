export const DEFAULT_LOGIN_RATE_LIMIT_MAX = 10;
export const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_LOGIN_RATE_LIMIT_MAX_KEYS = 10_000;

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function normalizeClientIp(value) {
  const ip = String(value || "").trim();
  return ip.replace(/^::ffff:/i, "");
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

  return ip.includes(":") && /^[0-9a-fA-F:]+$/.test(ip) && ip.length <= 45;
}

function headerValue(headers, name) {
  const raw = headers?.[name];
  if (Array.isArray(raw)) {
    return raw.join(",");
  }
  return String(raw || "");
}

function firstValidForwardedIp(req) {
  for (const part of headerValue(req?.headers, "x-forwarded-for").split(",")) {
    const candidate = normalizeClientIp(part);
    if (isValidIp(candidate)) {
      return candidate;
    }
  }
  return "";
}

export function createLoginRateLimiter({
  now = () => Date.now(),
  max = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_MAX, DEFAULT_LOGIN_RATE_LIMIT_MAX),
  windowMs = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS, DEFAULT_LOGIN_RATE_LIMIT_WINDOW_MS),
  maxKeys = parsePositiveInt(process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS, DEFAULT_LOGIN_RATE_LIMIT_MAX_KEYS),
  trustProxy = process.env.MANAGE_TRUST_PROXY === "true",
} = {}) {
  const failures = new Map();

  function clientKey(req) {
    if (trustProxy) {
      const forwarded = firstValidForwardedIp(req);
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

  function evictOldest(count) {
    const keys = failures.keys();
    for (let i = 0; i < count; i += 1) {
      const oldest = keys.next();
      if (oldest.done) {
        break;
      }
      failures.delete(oldest.value);
    }
  }

  function inspect(req) {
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

    if (timestamps.length >= max) {
      return {
        limited: true,
        retryAfter: Math.max(1, Math.ceil((timestamps[0] + windowMs - nowMs) / 1000)),
        key,
      };
    }

    return { limited: false, retryAfter: 0, key };
  }

  function recordFailure(req) {
    const key = clientKey(req);
    const nowMs = now();
    let timestamps = pruneTimestamps(failures.get(key) || [], nowMs);
    timestamps.push(nowMs);
    if (timestamps.length > max) {
      timestamps = timestamps.slice(-max);
    }

    if (!failures.has(key) && failures.size >= maxKeys) {
      pruneExpiredKeys(nowMs);
      if (failures.size >= maxKeys) {
        evictOldest(failures.size - maxKeys + 1);
      }
    }

    failures.set(key, timestamps);
    return key;
  }

  function recordSuccess(req) {
    failures.delete(clientKey(req));
  }

  return {
    inspect,
    recordFailure,
    recordSuccess,
    clientKey,
    size: () => failures.size,
    max,
    windowMs,
    maxKeys,
    trustProxy,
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

export function recordLoginFailure(req) {
  return loginRateLimiter.recordFailure(req);
}

export function recordLoginSuccess(req) {
  loginRateLimiter.recordSuccess(req);
}
