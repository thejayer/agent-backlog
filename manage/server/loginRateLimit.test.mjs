import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie, hasValidLoginToken } from "./auth.mjs";
import {
  completeLoginAttempt,
  createLoginRateLimiter,
  inspectLoginRateLimit,
  normalizeClientIp,
  recordLoginFailure,
  resetLoginRateLimiter,
} from "./loginRateLimit.mjs";
import { routeManageRequest } from "./manageRoutes.mjs";

const ENV_KEYS = [
  "MANAGE_AUTH_SECRET",
  "MANAGE_AUTH_TOKEN",
  "MANAGE_OPERATOR_TOKEN",
  "MANAGE_LOGIN_RATE_LIMIT_MAX",
  "MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS",
  "MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS",
  "MANAGE_TRUST_PROXY",
  "MANAGE_TRUST_PROXY_HOPS",
];

let savedEnv;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.MANAGE_AUTH_SECRET = "login-rate-secret";
  process.env.MANAGE_AUTH_TOKEN = "agent-token";
  process.env.MANAGE_OPERATOR_TOKEN = "operator-token";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  resetLoginRateLimiter();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function reqFor(ip, extra = {}) {
  return {
    headers: extra.headers || {},
    socket: { remoteAddress: ip },
  };
}

async function loginRequest({
  token = "wrong-token",
  remoteAddress = "203.0.113.10",
  method = "POST",
  headers = {},
} = {}) {
  const payload = JSON.stringify({ token });
  const req = {
    method,
    url: "/api/auth/login",
    headers: { "content-type": "application/json", ...headers },
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(payload);
    },
  };
  const res = {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    end(body = "") {
      this.body = body;
    },
  };
  await routeManageRequest(req, res, "http://127.0.0.1");
  return {
    status: res.statusCode,
    headers: res.headers,
    json: res.body ? JSON.parse(res.body) : null,
    req,
  };
}

describe("createLoginRateLimiter", () => {
  it("allows attempts under the limit and blocks the failure after the max", () => {
    const limiter = createLoginRateLimiter({ max: 3, windowMs: 60_000, now: () => 1_000 });
    const req = reqFor("192.0.2.10");

    expect(limiter.inspect(req).limited).toBe(false);
    limiter.recordFailure(req);
    limiter.recordFailure(req);
    limiter.recordFailure(req);
    expect(limiter.inspect(req)).toMatchObject({ limited: true, retryAfter: 60 });
  });

  it("slides the window when the clock advances", () => {
    let nowMs = 0;
    const limiter = createLoginRateLimiter({
      max: 2,
      windowMs: 1_000,
      now: () => nowMs,
    });
    const req = reqFor("192.0.2.11");

    limiter.recordFailure(req);
    nowMs = 100;
    limiter.recordFailure(req);
    expect(limiter.inspect(req).limited).toBe(true);

    nowMs = 1_000;
    expect(limiter.inspect(req).limited).toBe(false);
    limiter.recordFailure(req);
    expect(limiter.inspect(req).limited).toBe(true);
    expect(limiter.inspect(req).retryAfter).toBe(1);
  });

  it("clears failures after a success", () => {
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    const req = reqFor("192.0.2.12");
    limiter.recordFailure(req);
    expect(limiter.inspect(req).limited).toBe(true);
    limiter.recordSuccess(req);
    expect(limiter.inspect(req).limited).toBe(false);
  });

  it("keeps separate IPs independent", () => {
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    limiter.recordFailure(reqFor("192.0.2.13"));
    expect(limiter.inspect(reqFor("192.0.2.13")).limited).toBe(true);
    expect(limiter.inspect(reqFor("192.0.2.14")).limited).toBe(false);
  });

  it("never exceeds the key cap after many distinct IPs", () => {
    const limiter = createLoginRateLimiter({
      max: 2,
      windowMs: 60_000,
      maxKeys: 5,
      now: () => 5_000,
    });

    for (let i = 0; i < 40; i += 1) {
      limiter.recordFailure(reqFor(`203.0.113.${i}`));
    }

    expect(limiter.size()).toBeLessThanOrEqual(5);
  });

  it("reads env overrides and falls back for invalid values", () => {
    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX = "4";
    process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS = "2000";
    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS = "7";
    const configured = createLoginRateLimiter();
    expect(configured.max).toBe(4);
    expect(configured.windowMs).toBe(2000);
    expect(configured.maxKeys).toBe(7);

    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX = "0";
    process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS = "nope";
    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS = "-3";
    const fallback = createLoginRateLimiter();
    expect(fallback.max).toBe(10);
    expect(fallback.windowMs).toBe(900_000);
    expect(fallback.maxKeys).toBe(10_000);

    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX = "2.9";
    process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS = "1e3";
    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS = "10abc";
    const partial = createLoginRateLimiter();
    expect(partial.max).toBe(10);
    expect(partial.windowMs).toBe(900_000);
    expect(partial.maxKeys).toBe(10_000);

    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX = "abc";
    process.env.MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS = "2ms";
    process.env.MANAGE_LOGIN_RATE_LIMIT_MAX_KEYS = "-3";
    process.env.MANAGE_TRUST_PROXY_HOPS = "2.9";
    const junk = createLoginRateLimiter();
    expect(junk.max).toBe(10);
    expect(junk.windowMs).toBe(900_000);
    expect(junk.maxKeys).toBe(10_000);
    expect(junk.trustProxyHops).toBe(1);
  });

  it("normalizes IPv4-mapped IPv6 addresses", () => {
    expect(normalizeClientIp("::ffff:192.0.2.8")).toBe("192.0.2.8");
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    limiter.recordFailure(reqFor("::ffff:192.0.2.8"));
    expect(limiter.inspect(reqFor("192.0.2.8")).limited).toBe(true);
    expect(limiter.inspect(reqFor("::FFFF:192.0.2.8")).limited).toBe(true);
  });

  it("ignores X-Forwarded-For unless trust proxy is opted in", () => {
    const untrusted = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    untrusted.recordFailure(reqFor("10.0.0.1", { headers: { "x-forwarded-for": "198.51.100.9" } }));
    expect(untrusted.inspect(reqFor("10.0.0.1", { headers: { "x-forwarded-for": "198.51.100.10" } })).limited).toBe(true);
    expect(untrusted.inspect(reqFor("10.0.0.2", { headers: { "x-forwarded-for": "198.51.100.9" } })).limited).toBe(false);

    for (const value of ["TRUE", "1", "yes"]) {
      process.env.MANAGE_TRUST_PROXY = value;
      const ignored = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
      ignored.recordFailure(reqFor("10.0.0.1", { headers: { "x-forwarded-for": "198.51.100.9" } }));
      expect(ignored.inspect(reqFor("10.0.0.1", { headers: { "x-forwarded-for": "198.51.100.10" } })).limited).toBe(true);
      expect(ignored.inspect(reqFor("10.0.0.2", { headers: { "x-forwarded-for": "198.51.100.9" } })).limited).toBe(false);
    }

    process.env.MANAGE_TRUST_PROXY = "true";
    const trusted = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    trusted.recordFailure(reqFor("10.0.0.1", {
      headers: { "x-forwarded-for": "198.51.100.9, 203.0.113.7" },
    }));
    expect(trusted.inspect(reqFor("10.0.0.8", {
      headers: { "x-forwarded-for": "198.51.100.10, 203.0.113.7" },
    })).limited).toBe(true);
    expect(trusted.inspect(reqFor("10.0.0.8", {
      headers: { "x-forwarded-for": "203.0.113.7, 198.51.100.10" },
    })).limited).toBe(false);
  });

  it("does not let a spoofed leftmost X-Forwarded-For entry bypass a trusted proxy", () => {
    const limiter = createLoginRateLimiter({
      max: 1,
      windowMs: 60_000,
      now: () => 5_000,
      trustProxy: true,
    });
    limiter.recordFailure(reqFor("10.0.0.1", {
      headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.7" },
    }));
    expect(limiter.inspect(reqFor("10.0.0.1", {
      headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.7" },
    })).limited).toBe(true);
    expect(limiter.inspect(reqFor("10.0.0.1", {
      headers: { "x-forwarded-for": "203.0.113.8, 203.0.113.7" },
    })).limited).toBe(true);
  });

  it("keys MANAGE_TRUST_PROXY_HOPS=2 from the right and falls back to the socket IP", () => {
    const twoHops = createLoginRateLimiter({
      max: 1,
      windowMs: 60_000,
      now: () => 5_000,
      trustProxy: true,
      trustProxyHops: 2,
    });
    twoHops.recordFailure(reqFor("10.0.0.9", {
      headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.7, 10.0.0.2" },
    }));
    expect(twoHops.clientKey(reqFor("10.0.0.8", {
      headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.7, 10.0.0.2" },
    }))).toBe("203.0.113.7");
    expect(twoHops.inspect(reqFor("10.0.0.8", {
      headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.7, 10.0.0.2" },
    })).limited).toBe(true);

    const short = createLoginRateLimiter({
      max: 1,
      windowMs: 60_000,
      now: () => 5_000,
      trustProxy: true,
      trustProxyHops: 2,
    });
    expect(short.clientKey(reqFor("192.0.2.55", {
      headers: { "x-forwarded-for": "198.51.100.1" },
    }))).toBe("192.0.2.55");
  });

  it("normalizes IPv6 client keys so casing variants share a bucket", () => {
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 5_000 });
    limiter.recordFailure(reqFor("2001:DB8::1"));
    expect(limiter.clientKey(reqFor("2001:db8::1"))).toBe("2001:db8::1");
    expect(limiter.inspect(reqFor("2001:db8::1")).limited).toBe(true);
    expect(limiter.inspect(reqFor("2001:DB8::1")).limited).toBe(true);
  });

  it("reserves in-flight login attempts so concurrent bodies cannot exceed the max", () => {
    const limiter = createLoginRateLimiter({ max: 2, windowMs: 60_000, now: () => 1_000 });
    const first = reqFor("192.0.2.50");
    const second = reqFor("192.0.2.50");
    const third = reqFor("192.0.2.50");

    expect(limiter.begin(first).limited).toBe(false);
    expect(limiter.begin(second).limited).toBe(false);
    expect(limiter.begin(third).limited).toBe(true);

    limiter.complete(first, "failure");
    limiter.complete(second, "failure");
    expect(limiter.inspect(reqFor("192.0.2.50")).limited).toBe(true);
  });

  it("releases the reserved key even if the socket address is gone", () => {
    const limiter = createLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 1_000 });
    const req = reqFor("192.0.2.77");
    const begun = limiter.begin(req);
    expect(begun.limited).toBe(false);
    expect(begun.key).toBe("192.0.2.77");
    req.socket.remoteAddress = null;
    limiter.complete(req, "release", begun.key);
    limiter.complete(req, "release", begun.key);
    expect(limiter.inFlightCount("192.0.2.77")).toBe(0);
    expect(limiter.inspect(reqFor("192.0.2.77")).limited).toBe(false);
    expect(limiter.begin(reqFor("192.0.2.77")).limited).toBe(false);
  });

  it("evicts unlocked keys before lockouts when the map is full", () => {
    const limiter = createLoginRateLimiter({
      max: 2,
      windowMs: 60_000,
      maxKeys: 3,
      now: () => 5_000,
    });
    const locked = reqFor("10.0.0.1");
    limiter.recordFailure(locked);
    limiter.recordFailure(locked);
    expect(limiter.inspect(locked).limited).toBe(true);

    limiter.recordFailure(reqFor("10.0.0.2"));
    limiter.recordFailure(reqFor("10.0.0.3"));
    limiter.recordFailure(reqFor("10.0.0.4"));

    expect(limiter.size()).toBeLessThanOrEqual(3);
    expect(limiter.inspect(locked).limited).toBe(true);
  });

  it("fails closed for a new key when every stored key is locked out", () => {
    const limiter = createLoginRateLimiter({
      max: 2,
      windowMs: 60_000,
      maxKeys: 3,
      now: () => 5_000,
    });

    for (const ip of ["10.0.0.1", "10.0.0.2", "10.0.0.3"]) {
      limiter.recordFailure(reqFor(ip));
      limiter.recordFailure(reqFor(ip));
      expect(limiter.inspect(reqFor(ip)).limited).toBe(true);
    }

    expect(limiter.begin(reqFor("10.0.0.4")).limited).toBe(true);
    expect(limiter.size()).toBe(3);
    expect(limiter.inspect(reqFor("10.0.0.1")).limited).toBe(true);
    expect(limiter.inspect(reqFor("10.0.0.2")).limited).toBe(true);
    expect(limiter.inspect(reqFor("10.0.0.3")).limited).toBe(true);
  });
});

describe("POST /api/auth/login rate limit", () => {
  it("returns 429 with Retry-After after the configured failures and does not evaluate the token", async () => {
    let nowMs = 0;
    resetLoginRateLimiter({ max: 2, windowMs: 15_000, now: () => nowMs });

    const first = await loginRequest();
    const second = await loginRequest();
    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(first.json).toEqual({ error: "Invalid access token" });

    const blocked = await loginRequest({ token: "operator-token" });
    expect(blocked.status).toBe(429);
    expect(blocked.json).toEqual({
      error: "Too many login attempts. Try again later.",
      code: "LOGIN_RATE_LIMITED",
    });
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(hasValidLoginToken("operator-token")).toBe(true);

    nowMs = 15_000;
    const afterWindow = await loginRequest({ token: "operator-token" });
    expect(afterWindow.status).toBe(200);
    expect(String(afterWindow.headers["set-cookie"] || "")).toContain("manage_session");
  });

  it("resets on a successful login so the same IP can fail again later", async () => {
    resetLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 1_000 });
    const success = await loginRequest({ token: "operator-token" });
    expect(success.status).toBe(200);

    const fail = await loginRequest();
    expect(fail.status).toBe(401);
    const blocked = await loginRequest();
    expect(blocked.status).toBe(429);
  });

  it("does not count non-POST methods", async () => {
    resetLoginRateLimiter({ max: 1, windowMs: 60_000, now: () => 1_000 });
    const get = await loginRequest({ method: "GET" });
    expect(get.status).toBe(405);
    const fail = await loginRequest();
    expect(fail.status).toBe(401);
  });

  it("rate-limits more than max concurrent slow-body wrong-token POSTs from one IP", async () => {
    resetLoginRateLimiter({ max: 2, windowMs: 60_000, now: () => 1_000 });

    function startHeldLogin() {
      let release;
      const released = new Promise((resolve) => {
        release = resolve;
      });
      const res = {
        statusCode: 0,
        headers: {},
        body: "",
        setHeader(name, value) {
          this.headers[String(name).toLowerCase()] = value;
        },
        end(body = "") {
          this.body = body;
        },
      };
      const req = {
        method: "POST",
        url: "/api/auth/login",
        headers: { "content-type": "application/json" },
        socket: { remoteAddress: "203.0.113.10" },
        async *[Symbol.asyncIterator]() {
          await released;
          yield Buffer.from(JSON.stringify({ token: "wrong-token" }));
        },
      };
      const pending = routeManageRequest(req, res, "http://127.0.0.1").then(() => res.statusCode);
      return { release, pending };
    }

    const held = [startHeldLogin(), startHeldLogin(), startHeldLogin(), startHeldLogin()];
    await Promise.resolve();
    for (const job of held) job.release();
    const statuses = await Promise.all(held.map((job) => job.pending));
    expect(statuses.filter((status) => status === 401)).toHaveLength(2);
    expect(statuses.filter((status) => status === 429)).toHaveLength(2);
  });

  it("does not permanently lock out an IP after oversized login bodies", async () => {
    const limiter = resetLoginRateLimiter({ max: 10, windowMs: 60_000, now: () => 1_000 });

    async function oversizedLogin() {
      const req = {
        method: "POST",
        url: "/api/auth/login",
        headers: { "content-type": "application/json" },
        socket: { remoteAddress: "203.0.113.10" },
        async *[Symbol.asyncIterator]() {
          yield Buffer.alloc(1_000_001, 97);
          req.socket.remoteAddress = null;
        },
      };
      const res = {
        statusCode: 0,
        headers: {},
        body: "",
        setHeader(name, value) {
          this.headers[String(name).toLowerCase()] = value;
        },
        end(body = "") {
          this.body = body;
        },
      };
      await routeManageRequest(req, res, "http://127.0.0.1");
      return res.statusCode;
    }

    const statuses = [];
    for (let i = 0; i < limiter.max; i += 1) {
      statuses.push(await oversizedLogin());
    }
    expect(statuses.every((status) => status === 413)).toBe(true);
    expect(limiter.inFlightCount("203.0.113.10")).toBe(0);

    const valid = await loginRequest({ token: "operator-token" });
    expect(valid.status).toBe(200);

    const extra = reqFor("203.0.113.10");
    const begun = limiter.begin(extra);
    expect(begun.limited).toBe(false);
    limiter.complete(extra, "release", begun.key);
    limiter.complete(extra, "release", begun.key);
    completeLoginAttempt(extra, "release", begun.key);
    expect(limiter.inFlightCount("203.0.113.10")).toBe(0);
  });
});

describe("session cookie helper still works alongside the limiter", () => {
  it("can mint an operator cookie after a successful login", () => {
    expect(createSessionCookie()).toContain("manage_session");
    expect(inspectLoginRateLimit(reqFor("127.0.0.1")).limited).toBe(false);
    recordLoginFailure(reqFor("127.0.0.1"));
  });
});
