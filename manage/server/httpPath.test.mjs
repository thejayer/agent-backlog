import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRequestPathname, isPathInsideRoot, unhandledRequestError } from "./httpPath.mjs";
import { apiErrorPayload } from "./manageRoutes.mjs";

describe("decodeRequestPathname", () => {
  it("decodes valid percent-encoding", () => {
    expect(decodeRequestPathname("/agent/TASK-101.md")).toBe("/agent/TASK-101.md");
    expect(decodeRequestPathname("/assets/logo%20mark.js")).toBe("/assets/logo mark.js");
  });

  it("returns 400 for malformed percent-encoding", () => {
    expect(() => decodeRequestPathname("/%c0%af")).toThrow(expect.objectContaining({
      message: "Bad Request",
      statusCode: 400,
    }));
    expect(() => decodeRequestPathname("/%E0%A4%A")).toThrow(expect.objectContaining({
      message: "Bad Request",
      statusCode: 400,
    }));
    expect(() => decodeRequestPathname("/%")).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

describe("isPathInsideRoot", () => {
  const distRoot = path.resolve("/workspace/dist/manage");

  it("allows the dist root and files inside it", () => {
    expect(isPathInsideRoot(distRoot, distRoot)).toBe(true);
    expect(isPathInsideRoot(path.resolve(distRoot, "index.html"), distRoot)).toBe(true);
    expect(isPathInsideRoot(path.resolve(distRoot, "assets", "index.js"), distRoot)).toBe(true);
  });

  it("rejects sibling directories that share a prefix", () => {
    expect(isPathInsideRoot(path.resolve("/workspace/dist/manage-secret", "token.txt"), distRoot)).toBe(false);
    expect(isPathInsideRoot(path.resolve("/workspace/dist/manage.backup", "index.html"), distRoot)).toBe(false);
    expect(isPathInsideRoot(path.resolve("/workspace/dist", "index.html"), distRoot)).toBe(false);
  });
});

describe("unhandledRequestError", () => {
  it("hides internals in production and keeps the message otherwise", () => {
    const error = new Error("disk exploded at /secret");
    expect(unhandledRequestError(error, { production: true })).toEqual({
      status: 500,
      body: "Internal server error",
    });
    expect(unhandledRequestError(error, { production: false })).toEqual({
      status: 500,
      body: "disk exploded at /secret",
    });
  });
});

describe("apiErrorPayload", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps 4xx messages in production", () => {
    const error = Object.assign(new Error("githubPrUrl must be an http or https URL"), { statusCode: 400 });
    expect(apiErrorPayload(error, { production: true })).toEqual({
      status: 400,
      body: { error: "githubPrUrl must be an http or https URL" },
    });
  });

  it("returns a generic 500 in production and logs the original error", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("ENOENT: /var/data/work-items.json");
    expect(apiErrorPayload(error, { production: true })).toEqual({
      status: 500,
      body: { error: "Internal server error" },
    });
    expect(errorSpy).toHaveBeenCalledWith(error);
  });

  it("keeps unexpected 500 messages outside production", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("ENOENT: /var/data/work-items.json");
    expect(apiErrorPayload(error, { production: false })).toEqual({
      status: 500,
      body: { error: "ENOENT: /var/data/work-items.json" },
    });
  });

  it("maps URIError to 400", () => {
    const error = new URIError("URI malformed");
    expect(apiErrorPayload(error, { production: true })).toEqual({
      status: 400,
      body: { error: "URI malformed" },
    });
  });
});
