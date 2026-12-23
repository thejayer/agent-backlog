import { describe, expect, it } from "vitest";
import {
  MANAGE_CONTENT_SECURITY_POLICY,
  applyManageSecurityHeaders,
  isSensitiveManagePath,
  manageRequestPathname,
} from "./securityHeaders.mjs";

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
  it("sets the four baseline headers and no-store only on sensitive paths", () => {
    const spa = headerRes();
    applyManageSecurityHeaders({ url: "/" }, spa);
    expect(spa.headers["x-content-type-options"]).toBe("nosniff");
    expect(spa.headers["x-frame-options"]).toBe("DENY");
    expect(spa.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(spa.headers["content-security-policy"]).toBe(MANAGE_CONTENT_SECURITY_POLICY);
    expect(spa.headers["cache-control"]).toBeUndefined();

    const api = headerRes();
    applyManageSecurityHeaders({ url: "/api/health" }, api);
    expect(api.headers["cache-control"]).toBe("no-store");
    expect(api.headers["content-security-policy"]).toBe(MANAGE_CONTENT_SECURITY_POLICY);
  });
});
