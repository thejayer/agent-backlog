import { afterEach, describe, expect, it } from "vitest";
import {
  MANAGE_CONTENT_SECURITY_POLICY,
  MANAGE_PERMISSIONS_POLICY,
  MANAGE_STRICT_TRANSPORT_SECURITY,
  applyManageSecurityHeaders,
  isSensitiveManagePath,
  manageRequestPathname,
} from "./securityHeaders.mjs";

const TRUST_PROXY = "MANAGE_TRUST_PROXY";
const savedTrustProxy = process.env[TRUST_PROXY];

afterEach(() => {
  if (savedTrustProxy === undefined) {
    delete process.env[TRUST_PROXY];
  } else {
    process.env[TRUST_PROXY] = savedTrustProxy;
  }
});

function headerRes() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
  };
}

describe("isSensitiveManagePath", () => {
  it.each([
    ["/api", true],
    ["/api/health", true],
    ["/agent/TASK-101.md", true],
    ["/agent/instructions.md", true],
    ["/", false],
    ["/assets/x.js", false],
    ["/apiary", false],
    ["/agents", false],
  ])("%s -> %s", (pathname, expected) => {
    expect(isSensitiveManagePath(pathname)).toBe(expected);
  });
});

describe("manageRequestPathname", () => {
  it("does not throw on a malformed req.url and falls back to /", () => {
    expect(() => manageRequestPathname({ url: "http://[" })).not.toThrow();
    expect(manageRequestPathname({ url: "http://[" })).toBe("/");
    expect(manageRequestPathname({ url: "http://[::1" })).toBe("/");
    expect(() => applyManageSecurityHeaders({ url: "http://" }, headerRes())).not.toThrow();
  });

  it("uses the URL pathname without throwing on odd but parseable values", () => {
    expect(manageRequestPathname({ url: "/api/health?x=1" })).toBe("/api/health");
    expect(manageRequestPathname({ url: undefined })).toBe("/");
  });
});

describe("MANAGE_CONTENT_SECURITY_POLICY", () => {
  it("denies framing, forbids eval, and keeps script-src free of unsafe-inline", () => {
    expect(MANAGE_CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(MANAGE_CONTENT_SECURITY_POLICY).not.toContain("unsafe-eval");

    const scriptSrc = MANAGE_CONTENT_SECURITY_POLICY
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src"));

    expect(scriptSrc).toBe("script-src 'self'");
    expect(scriptSrc).not.toContain("unsafe-inline");
  });
});

describe("applyManageSecurityHeaders", () => {
  it("sets the baseline headers and no-store only on sensitive paths", () => {
    const spa = headerRes();
    applyManageSecurityHeaders({ url: "/" }, spa);
    expect(spa.headers["x-content-type-options"]).toBe("nosniff");
    expect(spa.headers["x-frame-options"]).toBe("DENY");
    expect(spa.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(spa.headers["content-security-policy"]).toBe(MANAGE_CONTENT_SECURITY_POLICY);
    expect(spa.headers["permissions-policy"]).toBe(MANAGE_PERMISSIONS_POLICY);
    expect(spa.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(spa.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(spa.headers["cache-control"]).toBeUndefined();
    expect(spa.headers["strict-transport-security"]).toBeUndefined();

    const api = headerRes();
    applyManageSecurityHeaders({ url: "/api/health" }, api);
    expect(api.headers["cache-control"]).toBe("no-store");
    expect(api.headers["content-security-policy"]).toBe(MANAGE_CONTENT_SECURITY_POLICY);
  });

  it("emits HSTS only for HTTPS requests", () => {
    const encrypted = headerRes();
    applyManageSecurityHeaders({ url: "/", socket: { encrypted: true } }, encrypted);
    expect(encrypted.headers["strict-transport-security"]).toBe(MANAGE_STRICT_TRANSPORT_SECURITY);

    delete process.env[TRUST_PROXY];
    const forwardedUntrusted = headerRes();
    applyManageSecurityHeaders({
      url: "/",
      headers: { "x-forwarded-proto": "https" },
    }, forwardedUntrusted);
    expect(forwardedUntrusted.headers["strict-transport-security"]).toBeUndefined();

    process.env[TRUST_PROXY] = "true";
    const forwarded = headerRes();
    applyManageSecurityHeaders({
      url: "/",
      headers: { "x-forwarded-proto": "https, http" },
    }, forwarded);
    expect(forwarded.headers["strict-transport-security"]).toBe(MANAGE_STRICT_TRANSPORT_SECURITY);

    const lastHttps = headerRes();
    applyManageSecurityHeaders({
      url: "/",
      headers: { "x-forwarded-proto": "http, https" },
    }, lastHttps);
    expect(lastHttps.headers["strict-transport-security"]).toBe(MANAGE_STRICT_TRANSPORT_SECURITY);
  });

  it("normalizes odd paths before applying no-store", () => {
    for (const url of [
      "/API/health",
      "//api/health",
      "/%61pi/health",
      "/api%2Fhealth",
      "/%2Fapi",
      "/%2Fapi/health",
      "/api/health?x=1#y",
      "/x/../api/work-items",
      "/./api/work-items",
      "/%2e%2e/api/work-items",
      "/x/%2e%2e/api/work-items",
      "/x/..\\api/work-items",
      "/x/../agent/TASK-101.md",
      "/%252e%252e/api/work-items",
      "/%ZZ",
      "/%E0%A4%A",
    ]) {
      const res = headerRes();
      applyManageSecurityHeaders({ url }, res);
      expect(res.headers["cache-control"], url).toBe("no-store");
    }

    const home = headerRes();
    applyManageSecurityHeaders({ url: "/" }, home);
    expect(home.headers["cache-control"]).toBeUndefined();

    const asset = headerRes();
    applyManageSecurityHeaders({ url: "/assets/app.js" }, asset);
    expect(asset.headers["cache-control"]).toBeUndefined();
  });
});
